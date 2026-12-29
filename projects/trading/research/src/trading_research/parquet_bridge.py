"""DuckDB replay with stable physical row tie-breaking and bounded Python batches."""

import heapq
import json
from contextlib import ExitStack, closing
from dataclasses import dataclass
from itertools import groupby
from typing import Literal, TextIO

import duckdb

PRICE_SCALE = QTY_SCALE = 1_000_000


@dataclass
class BridgeStats:
    rows_read: int = 0
    events_emitted: int = 0
    rows_rejected: int = 0
    clock_synthesized: int = 0
    venue_clock_from_receive: int = 0

    @property
    def rejected_count(self) -> int:
        return self.rows_rejected


@dataclass(kw_only=True)
class ParquetSummary(BridgeStats):
    uri: str
    row_count: int
    columns: list[dict[str, str]]


@dataclass(frozen=True)
class ParquetSource:
    parquet_uri: str
    kind: Literal["trades", "l2_deltas", "pmdata_us", "kalshieye"]
    exchange: str
    market_id_prefix: str


def _schema(con, uri):
    return dict((r[0], r[1]) for r in con.execute("DESCRIBE SELECT * FROM read_parquet(?)", [str(uri)]).fetchall())


def inspect_parquet_summary(parquet_uri: str) -> ParquetSummary:
    with duckdb.connect() as con:
        cols = _schema(con, parquet_uri)
        n = con.execute("SELECT count(*) FROM read_parquet(?)", [str(parquet_uri)]).fetchone()[0]
        return ParquetSummary(
            uri=str(parquet_uri), row_count=n, rows_read=n, columns=[{"name": k, "type": v} for k, v in cols.items()]
        )


def _clock(cols, names):
    for name in names:
        if name in cols:
            if cols[name].startswith("TIMESTAMP"):
                return f'(epoch_ns("{name}") // 1000000)'
            value = f'try_cast("{name}" AS BIGINT)'
            return value if name.endswith("_ms") else f"({value} // 1000000)"
    return "NULL::BIGINT"


def _rows(con, source, market_filter, start, end, synthetic):
    uri = str(source.parquet_uri)
    cols = _schema(con, uri)
    symbol = next((k for k in ("market_symbol", "market_slug", "ticker", "market_ticker", "symbol") if k in cols), None)
    if symbol is None:
        raise ValueError("missing market identifier")
    venue = _clock(
        cols,
        (
            "exchange_ts_ms",
            "exchange_ts_ns",
            "venue_ts_ms",
            "venue_ts_ns",
            "timestamp_ns",
            "timestamp_ms",
            "timestamp",
            "ts_venue",
        ),
    )
    local = _clock(
        cols,
        (
            "recv_ts_ms",
            "recv_ts_ns",
            "local_ts_ms",
            "local_ts_ns",
            "local_timestamp_ns",
            "local_timestamp_ms",
            "local_timestamp",
            "ts_recv",
        ),
    )
    seq = "try_cast(seq AS UBIGINT)" if "seq" in cols else "NULL::UBIGINT"
    original = venue
    kalshi = source.kind == "kalshieye"
    if kalshi and "is_snapshot" in cols:
        venue = f"CASE WHEN is_snapshot AND {venue} IS NULL THEN {local} ELSE {venue} END"
    receive = f"coalesce({local},{venue})" if synthetic else local
    filters = []
    params = [uri]
    for clause, value in (("_symbol = ?", market_filter), ("_ex >= ?", None if kalshi else start), ("_ex <= ?", end)):
        if value is not None:
            filters.append(clause)
            params.append(value)
    where = " AND ".join(filters) or "TRUE"
    query = f"""
        SELECT * FROM (
          SELECT *, "{symbol}" AS _symbol, {venue} AS _ex, {receive} AS _rx,
            {seq} AS _seq, {local} IS NULL AS _missing_rx, {original} IS NULL AS _missing_ex
          FROM read_parquet(?,filename=true,file_row_number=true)
        ) WHERE {where}
        ORDER BY _ex, _rx, coalesce(_seq,0), filename, file_row_number
    """
    cur = con.execute(query, params)
    names = [desc[0] for desc in cur.description]
    while batch := cur.fetchmany(4096):
        for row in batch:
            yield dict(zip(names, row))


def _price(x):
    p = round(float(x) * PRICE_SCALE)
    if not 0 < p < PRICE_SCALE:
        raise ValueError("invalid price")
    return p


def _quantity(x):
    q = round(float(x) * QTY_SCALE)
    if not 0 <= q < 2**63 or (q == 0 and float(x) != 0):
        raise ValueError("invalid depth")
    return q


def _levels(row, side):
    if side + "s" in row:
        levels = row[side + "s"]
    else:
        stem = "offer" if side == "ask" and "offer_prices" in row else side
        levels = zip(row[stem + "_prices"], row[stem + "_sizes"], strict=True)
    result = []
    for level in levels:
        p, q = (level["price"], level["size"]) if isinstance(level, dict) else level
        result.append(dict(price_micros=_price(p), size_micros=_quantity(q)))
    return result


def _kalshi_level(row):
    side = {"yes": "bid", "no": "ask"}[row["side"].lower()]
    p = _price(row["price"])
    return side, p if side == "bid" else PRICE_SCALE - p


def _kalshi(group, book):
    row = group[0]
    if row.get("is_snapshot"):
        fresh = {}
        for level in group:
            if level["side"] is None and level["price"] is None and level["size"] is None:
                continue
            fresh[_kalshi_level(level)] = _quantity(level["size"])
        book.clear()
        book.update(fresh)
        snapshot = dict(kind="book_snapshot", seq=row["_seq"], bids=[], asks=[])
        for (side, p), q in book.items():
            snapshot[side + "s"].append(dict(price_micros=p, size_micros=q))
        return snapshot
    side, p = _kalshi_level(row)
    change = row.get("delta", row.get("size_delta", row.get("size")))
    q = max(0, book.get((side, p), 0) + round(float(change) * QTY_SCALE))
    if q >= 2**63:
        raise ValueError("depth overflow")
    if q:
        book[side, p] = q
    else:
        book.pop((side, p), None)
    return dict(kind="book_delta", seq=row["_seq"], side=side, price_micros=p, size_micros=q)


def _payload(kind, group, books):
    row = group[0]
    if kind == "pmdata_us":
        return dict(kind="book_snapshot", seq=row["_seq"], bids=_levels(row, "bid"), asks=_levels(row, "ask"))
    if kind == "trades":
        side = row["aggressor_side"].lower()
        q = _quantity(row["size"])
        if side not in ("buy", "sell") or not q:
            raise ValueError("invalid trade")
        return dict(kind="trade", aggressor_side=side, price_micros=_price(row["price"]), size_micros=q)
    if row["_seq"] is None and not (kind == "kalshieye" and row.get("is_snapshot")):
        raise ValueError("missing delta sequence")
    if kind == "kalshieye":
        return _kalshi(group, books.setdefault(row["_symbol"], {}))
    side = row["side"].lower()
    if side not in ("bid", "ask"):
        raise ValueError("invalid book side")
    return dict(
        kind="book_delta",
        seq=row["_seq"],
        side=side,
        price_micros=_price(row["price"]),
        size_micros=_quantity(row["size"]),
    )


def _events(source, ordinal, stats, market, start, end, httpfs, synthetic):
    if source.kind not in ("pmdata_us", "kalshieye", "trades", "l2_deltas"):
        raise ValueError("unknown parquet source")

    def key(item):
        i, row = item
        if source.kind == "kalshieye" and row.get("is_snapshot"):
            return row["_symbol"], row["_ex"], row["_rx"], row["_seq"]
        return i

    books = {}
    invalid_books = set()
    with duckdb.connect() as con:
        if httpfs:
            con.execute("INSTALL httpfs; LOAD httpfs;")
        rows = _rows(con, source, market, start, end, synthetic)
        for _, items in groupby(enumerate(rows), key):
            group = [r for _, r in items]
            row = group[0]
            ex, rx, symbol = row["_ex"], row["_rx"], row["_symbol"]
            stats.rows_read += len(group)
            if not isinstance(symbol, str) or not symbol.strip():
                stats.rows_rejected += len(group)
                continue
            try:
                if ex is None or rx is None:
                    raise ValueError("missing clock")
                if symbol in invalid_books and not row.get("is_snapshot"):
                    raise ValueError("cannot reconstruct depth after a rejected update")
                payload = _payload(source.kind, group, books)
            except (ValueError, TypeError, OverflowError, KeyError, AttributeError):
                if source.kind == "kalshieye":
                    invalid_books.add(symbol)
                stats.rows_rejected += len(group)
                continue
            invalid_books.discard(symbol)
            stats.clock_synthesized += sum(r["_missing_rx"] for r in group)
            stats.venue_clock_from_receive += sum(r["_missing_ex"] for r in group)
            # Kalshi incremental depth needs the history preceding a filtered slice.
            if start is not None and ex < start:
                continue
            event = dict(
                payload,
                market_id=f"{source.market_id_prefix}:{symbol}",
                exchange=source.exchange,
                exchange_ts_ms=ex,
                recv_ts_ms=rx,
            )
            yield (ex, rx, row["_seq"] or 0, ordinal, row["filename"], row["file_row_number"]), event


def stream_merged_normalized_parquet_to_ndjson(
    sources: list[ParquetSource],
    out_stream: TextIO,
    *,
    market_filter: str | None = None,
    start_ts_ms: int | None = None,
    end_ts_ms: int | None = None,
    enable_httpfs: bool = False,
    allow_synthetic_recv_ts: bool = False,
) -> BridgeStats:
    """Merge sorted sources. Missing optional sequences sort as zero, source order breaks ties."""
    if type(allow_synthetic_recv_ts) is not bool:
        raise ValueError("allow_synthetic_recv_ts must be a boolean")
    stats = BridgeStats()
    with ExitStack() as stack:
        streams = [
            stack.enter_context(
                closing(
                    _events(
                        src, i, stats, market_filter, start_ts_ms, end_ts_ms, enable_httpfs, allow_synthetic_recv_ts
                    )
                )
            )
            for i, src in enumerate(sources)
        ]
        for _, event in heapq.merge(*streams):
            out_stream.write(json.dumps(event, separators=(",", ":")) + "\n")
            stats.events_emitted += 1
    return stats


def stream_trades_parquet_to_ndjson(
    parquet_uri: str, *, exchange: str, market_id_prefix: str, out_stream: TextIO, **options
) -> BridgeStats:
    source = ParquetSource(parquet_uri, "trades", exchange, market_id_prefix)
    return stream_merged_normalized_parquet_to_ndjson([source], out_stream, **options)


def stream_l2_deltas_parquet_to_ndjson(
    parquet_uri: str, *, exchange: str, market_id_prefix: str, out_stream: TextIO, **options
) -> BridgeStats:
    source = ParquetSource(parquet_uri, "l2_deltas", exchange, market_id_prefix)
    return stream_merged_normalized_parquet_to_ndjson([source], out_stream, **options)


def stream_pmdata_us_l2_parquet_to_ndjson(
    parquet_uri: str, *, out_stream: TextIO, market_id_prefix: str = "polymarket_us", **options
) -> BridgeStats:
    source = ParquetSource(parquet_uri, "pmdata_us", "polymarket_us", market_id_prefix)
    return stream_merged_normalized_parquet_to_ndjson([source], out_stream, **options)


def stream_kalshieye_l2_parquet_to_ndjson(
    parquet_uri: str, *, out_stream: TextIO, market_id_prefix: str = "kalshi", **options
) -> BridgeStats:
    source = ParquetSource(parquet_uri, "kalshieye", "kalshi", market_id_prefix)
    return stream_merged_normalized_parquet_to_ndjson([source], out_stream, **options)
