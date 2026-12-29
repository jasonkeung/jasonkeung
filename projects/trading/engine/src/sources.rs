use std::io::BufRead;

use crate::types::{
    Exchange, MarketEvent, MarketEventSource, OrderSide, PriceLevel, to_price_micros, to_qty_micros,
};

pub struct VecEventSource {
    events: std::vec::IntoIter<MarketEvent>,
}

impl VecEventSource {
    pub fn new(mut events: Vec<MarketEvent>) -> Self {
        events.sort_by_key(MarketEvent::exchange_ts_ms);
        Self {
            events: events.into_iter(),
        }
    }
}

impl MarketEventSource for VecEventSource {
    fn next_event(&mut self) -> Option<MarketEvent> {
        self.events.next()
    }
}

pub struct NdjsonReplaySource<R: BufRead> {
    reader: R,
    buf: String,
}

impl<R: BufRead> NdjsonReplaySource<R> {
    pub fn new(reader: R) -> Self {
        Self {
            reader,
            buf: String::with_capacity(512),
        }
    }
}

impl<R: BufRead> MarketEventSource for NdjsonReplaySource<R> {
    fn next_event(&mut self) -> Option<MarketEvent> {
        loop {
            self.buf.clear();
            let bytes = self.reader.read_line(&mut self.buf).ok()?;
            if bytes == 0 {
                return None;
            }
            let trimmed = self.buf.trim();
            if trimmed.is_empty() {
                continue;
            }
            if let Ok(event) = serde_json::from_str::<MarketEvent>(trimmed) {
                return Some(event);
            }
        }
    }
}

pub fn synthetic_cross_exchange_events(
    leader_id: &str,
    follower_id: &str,
    steps: usize,
) -> Vec<MarketEvent> {
    let mut events = Vec::with_capacity(steps * 3);
    let start_ms: i64 = 1_800_025_200_000;
    let mut leader_mid: f64 = 0.50;
    let mut follower_mid: f64 = 0.50;

    for step in 0..steps {
        let ts = start_ms + (step as i64) * 5_000;
        let shock = if step % 15 == 3 {
            0.03
        } else if step % 15 == 10 {
            -0.025
        } else {
            0.0
        };
        leader_mid = ((leader_mid + shock).clamp(0.15, 0.85) * 1000.0).round() / 1000.0;
        let gap = leader_mid - follower_mid;
        follower_mid = ((follower_mid + gap * 0.35) * 1000.0).round() / 1000.0;

        let l_bid = to_price_micros((leader_mid - 0.01).max(0.01));
        let l_ask = to_price_micros((leader_mid + 0.01).min(0.99));
        let f_bid = to_price_micros((follower_mid - 0.01).max(0.01));
        let f_ask = to_price_micros((follower_mid + 0.01).min(0.99));

        events.push(MarketEvent::BookSnapshot {
            market_id: leader_id.to_string(),
            exchange: Exchange::Kalshi,
            exchange_ts_ms: ts,
            recv_ts_ms: ts,
            seq: Some((step + 1) as u64),
            bids: vec![PriceLevel {
                price_micros: l_bid,
                size_micros: to_qty_micros(400.0),
            }],
            asks: vec![PriceLevel {
                price_micros: l_ask,
                size_micros: to_qty_micros(400.0),
            }],
        });

        events.push(MarketEvent::BookSnapshot {
            market_id: follower_id.to_string(),
            exchange: Exchange::PolymarketUs,
            exchange_ts_ms: ts + 50,
            recv_ts_ms: ts + 50,
            seq: Some((step + 1) as u64),
            bids: vec![
                PriceLevel {
                    price_micros: f_bid,
                    size_micros: to_qty_micros(120.0),
                },
                PriceLevel {
                    price_micros: to_price_micros((follower_mid - 0.02).max(0.01)),
                    size_micros: to_qty_micros(300.0),
                },
            ],
            asks: vec![
                PriceLevel {
                    price_micros: f_ask,
                    size_micros: to_qty_micros(120.0),
                },
                PriceLevel {
                    price_micros: to_price_micros((follower_mid + 0.02).min(0.99)),
                    size_micros: to_qty_micros(300.0),
                },
            ],
        });

        let aggressor_side = if step % 2 == 0 {
            OrderSide::Sell
        } else {
            OrderSide::Buy
        };
        let trade_px = match aggressor_side {
            OrderSide::Sell => f_bid,
            OrderSide::Buy => f_ask,
        };
        let trade_qty = if step % 15 == 4 { 180.0 } else { 140.0 };
        events.push(MarketEvent::Trade {
            market_id: follower_id.to_string(),
            exchange: Exchange::PolymarketUs,
            exchange_ts_ms: ts + 500,
            recv_ts_ms: ts + 500,
            aggressor_side,
            price_micros: trade_px,
            size_micros: to_qty_micros(trade_qty),
        });
    }

    events
}

pub fn synthetic_null_events(
    leader_id: &str,
    follower_id: &str,
    steps: usize,
    seed: u64,
) -> Vec<MarketEvent> {
    let mut state = seed;
    let mut draw = || {
        state = state.wrapping_add(0x9e3779b97f4a7c15);
        let mut z = state;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58476d1ce4e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d049bb133111eb);
        z ^ (z >> 31)
    };
    let mut mids = [500_000; 2];
    let mut events = Vec::with_capacity(steps * 3);
    for i in 0..steps {
        let t = 1_800_025_200_000 + i as i64 * 5000;
        for (j, (market, exchange)) in [
            (leader_id, Exchange::Kalshi),
            (follower_id, Exchange::PolymarketUs),
        ]
        .into_iter()
        .enumerate()
        {
            let ts = t + j as i64 * 50;
            mids[j] = (mids[j] + (draw() % 3) as i64 * 10_000 - 10_000).clamp(50_000, 950_000);
            let level = |offset| PriceLevel {
                price_micros: mids[j] + offset,
                size_micros: to_qty_micros(120.0),
            };
            events.push(MarketEvent::BookSnapshot {
                market_id: market.into(),
                exchange,
                exchange_ts_ms: ts,
                recv_ts_ms: ts,
                seq: Some(i as u64 + 1),
                bids: vec![level(-10_000)],
                asks: vec![level(10_000)],
            });
        }
        let buy = draw() & 1 == 1;
        events.push(MarketEvent::Trade {
            market_id: follower_id.into(),
            exchange: Exchange::PolymarketUs,
            exchange_ts_ms: t + 500,
            recv_ts_ms: t + 500,
            aggressor_side: if buy { OrderSide::Buy } else { OrderSide::Sell },
            price_micros: mids[1] + if buy { 10_000 } else { -10_000 },
            size_micros: to_qty_micros(140.0),
        });
    }
    events
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn ndjson_replay_source_streams_normalized_events() {
        let events = synthetic_cross_exchange_events("kalshi:A", "polymarket_us:A", 2);
        let ndjson = events
            .iter()
            .map(|e| serde_json::to_string(e).unwrap())
            .collect::<Vec<_>>()
            .join("\n");
        let mut src = NdjsonReplaySource::new(Cursor::new(ndjson));
        let mut parsed = Vec::new();
        while let Some(ev) = src.next_event() {
            parsed.push(ev);
        }
        assert_eq!(parsed.len(), events.len());
    }

    #[test]
    fn seeded_null_walks_are_reproducible_and_uncorrelated() {
        let changes = |seed| {
            let mut prev = [500000; 2];
            synthetic_null_events("l", "f", 4096, seed)
                .as_chunks::<3>()
                .0
                .iter()
                .map(|chunk| {
                    std::array::from_fn::<_, 2, _>(|i| {
                        let MarketEvent::BookSnapshot { bids, .. } = &chunk[i] else {
                            panic!()
                        };
                        let mid = bids[0].price_micros + 10000;
                        let d = mid - prev[i];
                        prev[i] = mid;
                        d as f64 / 10000.
                    })
                })
                .collect::<Vec<_>>()
        };
        let d = changes(42);
        assert_eq!(d, changes(42));
        assert_ne!(d, changes(43));
        let dot = d.iter().map(|[a, b]| a * b).sum::<f64>();
        assert!(dot.abs() < 0.05 * d.len() as f64);
        assert!(d.iter().any(|[a, b]| a * b < 0.));
    }
}
