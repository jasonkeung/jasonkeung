"""Private observations from a fixed public venue calendar. No trading signals."""

import json
import re
import sqlite3
from collections import Counter
from datetime import timedelta
from urllib.request import HTTPRedirectHandler, build_opener

from .feed import instant, label
from .store import private

URL = "https://www.elsewhere.club/events"
LIMIT = 2_000_000


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def download():
    with build_opener(NoRedirect).open(URL, timeout=8) as response:
        return response.read(LIMIT + 1)


def key(value):
    return " ".join(re.findall(r"\w+", value.casefold()))


def parsed(raw, at):
    if len(raw) > LIMIT:
        raise ValueError("oversized calendar")
    match = re.search(rb'<script id="__NEXT_DATA__" type="application/json">(.*?)</script>', raw, re.S)
    if not match:
        raise ValueError("missing venue data")
    events = json.loads(match[1])["props"]["pageProps"]["initialEventData"]["events"]
    if not isinstance(events, list) or not 1 <= len(events) <= 500:
        raise ValueError("invalid event list")
    for e in events:
        if e.get("elsewhere_presents") is not False or e.get("status") != "visible":
            continue
        if e.get("provider") != "eventbrite" or not re.fullmatch(r"[0-9]+", str(e["id"])):
            continue
        start = instant(e["start_date"])
        if start <= at or type(e["sold_out"]) is not bool:
            continue
        tiers = {}
        for offer in e["tickets"]:
            name = label(offer["name"])
            amounts = [offer[k] for k in ("face_value", "fees", "total")]
            if (
                name in tiers
                or not all(type(v) is int and 0 <= v <= 10_000_000 for v in amounts)
                or sum(amounts[:2]) != amounts[2]
            ):
                tiers[name] = None
                continue
            tiers[name] = amounts
        indicative = e.get("representative_ticket_price")
        if type(indicative) is not int or not 0 <= indicative <= 10_000_000:
            indicative = None
        yield str(e["id"]), label(e["name"]), start, e["sold_out"], indicative, tiers


def collect(db, clock, fetch=download):
    db.execute("""CREATE TABLE IF NOT EXISTS primary_calendar (
        received TEXT, source_id TEXT, title TEXT, start TEXT, sold_out INTEGER,
        indicative_cents INTEGER, tiers TEXT, event TEXT, source TEXT, PRIMARY KEY(received,source_id))""")
    last = db.execute("SELECT max(received) FROM primary_calendar").fetchone()[0]
    if last and clock() - instant(last) < timedelta(hours=6):
        return 0
    raw = fetch()
    at = clock()
    records = list(parsed(raw, at))
    shows = db.execute("SELECT event,title,start FROM events WHERE lower(trim(venue))='elsewhere'").fetchall()
    matches = {}
    for source_id, name, start, _, _, _ in records:
        titles = " " + key(name) + " "
        hits = [
            event
            for event, title, date in shows
            if title and len(key(title)) >= 5 and instant(date) == start and " " + key(title) + " " in titles
        ]
        if len(hits) == 1:
            matches[source_id] = hits[0]
    counts = Counter(matches.values())
    with db:
        for sid, title, start, sold_out, indicative, tiers in records:
            event = matches.get(sid)
            db.execute(
                "INSERT INTO primary_calendar VALUES (?,?,?,?,?,?,?,?,?)",
                (
                    at.isoformat(),
                    sid,
                    title,
                    start.isoformat(),
                    sold_out,
                    indicative,
                    json.dumps(tiers),
                    event if counts[event] == 1 else None,
                    URL + "/" + sid,
                ),
            )
    return len(records)


def history(path, cutoff):
    """Use a local SQLite copy. Only observations linked at receipt qualify."""
    db = sqlite3.connect(private(path).as_uri() + "?mode=ro", uri=True)
    try:
        for event, start, received, sold_out, tiers in db.execute(
            "SELECT event,start,received,sold_out,tiers FROM primary_calendar WHERE event IS NOT NULL ORDER BY received"
        ):
            at = instant(received)
            if at <= cutoff:
                yield event, instant(start), at, bool(sold_out), json.loads(tiers)
    finally:
        db.close()
