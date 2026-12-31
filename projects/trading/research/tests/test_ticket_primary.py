import json
import sqlite3
from datetime import UTC, datetime, timedelta

from trading_research.tickets import primary, store, forecast

NOW = datetime(2032, 1, 1, tzinfo=UTC)
START = NOW + timedelta(days=4)


def page(**override):
    example = dict(
        id="1234",
        name="Fictional Show + Guest",
        provider="eventbrite",
        start_date=START.isoformat(),
        status="visible",
        elsewhere_presents=False,
        representative_ticket_price=999,
        sold_out=False,
        tickets=[dict(name="GA", face_value=5000, fees=100, total=5100)],
    )
    obj = dict(props=dict(pageProps=dict(initialEventData=dict(events=[example | override]))))
    return ('<script id="__NEXT_DATA__" type="application/json">' + json.dumps(obj) + "</script>").encode()


def test_price_evidence_is_separate_and_point_in_time(tmp_path):
    p = tmp_path / "test.sqlite"
    with sqlite3.connect(p) as db:
        db.executescript(store.SCHEMA)
        db.execute(
            "INSERT INTO events VALUES ('a',? ,?,'Fictional Show','Elsewhere',NULL)",
            (NOW.isoformat(), START.isoformat()),
        )
        assert primary.collect(db, lambda: NOW, page) == 1
        assert primary.collect(db, lambda: NOW, lambda: 1 / 0) == 0
        assert primary.collect(db, lambda: NOW + timedelta(hours=7), lambda: page(sold_out=True, tickets=[])) == 1
        assert db.execute("SELECT count(*) FROM signals").fetchone()[0] == 0
    history = list(primary.history(p, START))
    assert history[0][-1] == {"GA": [5000, 100, 5100]}

    def q(hours):
        return forecast.parse(
            dict(
                event="a",
                tier="GA",
                start=START.isoformat(),
                at=(NOW + timedelta(hours=hours)).isoformat(),
                bids=[dict(price="30", qty=1)],
                asks=[dict(price="40", qty=1)],
            )
        )

    samples = list(forecast.samples([q(-1), q(0), q(8)], START, history))
    assert [s.features["below_face"] for s in samples] == [None, 1, None]
    assert samples[1].outcomes["primary_sold_out_24h"] == 1


def test_bad_tier_or_ambiguous_match_never_produces_face_value():
    tier = dict(name="GA", face_value=5000, fees=100, total=5100)
    for offers in ([tier, tier], [tier | dict(total=5555)]):
        assert list(primary.parsed(page(tickets=offers), NOW))[0][-1] == {"GA": None}
    assert list(primary.parsed(page(elsewhere_presents=True), NOW)) == []
    with sqlite3.connect(":memory:") as db:
        db.executescript(store.SCHEMA)
        for event in ("a", "b"):
            db.execute(
                "INSERT INTO events VALUES (?,? ,?,'Fictional Show','Elsewhere',NULL)",
                (event, NOW.isoformat(), START.isoformat()),
            )
        primary.collect(db, lambda: NOW, page)
        assert db.execute("SELECT event FROM primary_calendar").fetchone() == (None,)
