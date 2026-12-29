use std::collections::{BTreeMap, HashMap};

use crate::types::{
    BookSide, Exchange, MarketStatus, PRICE_SCALE, PriceLevel, PriceMicros, QtyMicros, TimestampMs,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BookDiff {
    pub side: BookSide,
    pub price_micros: PriceMicros,
    pub prev_size_micros: QtyMicros,
    pub new_size_micros: QtyMicros,
}

type LevelConsumption = HashMap<(BookSide, PriceMicros), (QtyMicros, TimestampMs)>;

#[derive(Default)]
pub(crate) struct DepthOverlay {
    levels: HashMap<String, LevelConsumption>,
}
impl DepthOverlay {
    pub fn consume(&mut self, id: &str, side: BookSide, price: i64, qty: i64, ts: i64) {
        let entry = self
            .levels
            .entry(id.into())
            .or_default()
            .entry((side, price))
            .or_default();
        entry.0 += qty;
        entry.1 = ts;
    }
    pub fn available(&self, id: &str, side: BookSide, level: PriceLevel) -> i64 {
        let used = self
            .levels
            .get(id)
            .and_then(|m| m.get(&(side, level.price_micros)))
            .map_or(0, |x| x.0);
        level.size_micros.saturating_sub(used).max(0)
    }
    pub fn snapshot(&mut self, id: &str, ts: i64) {
        if let Some(levels) = self.levels.get_mut(id) {
            levels.retain(|_, (_, last)| *last > ts);
        }
    }
    pub fn reconcile(&mut self, id: &str, diff: BookDiff, ts: i64) {
        let key = (diff.side, diff.price_micros);
        if let Some(levels) = self.levels.get_mut(id)
            && let Some((qty, last)) = levels.get_mut(&key)
            && *last <= ts
        {
            *qty -= (diff.prev_size_micros - diff.new_size_micros).max(0);
            if *qty <= 0 {
                levels.remove(&key);
            }
        }
    }
}
#[derive(Debug, Clone)]
pub struct L2OrderBook {
    pub market_id: String,
    pub exchange: Exchange,
    pub bids: BTreeMap<PriceMicros, QtyMicros>,
    pub asks: BTreeMap<PriceMicros, QtyMicros>,
    pub status: MarketStatus,
    pub last_exchange_ts_ms: Option<TimestampMs>,
    pub last_recv_ts_ms: Option<TimestampMs>,
    pub last_seq: Option<u64>,
    pub valid: bool,
    pub gap_count: u64,
    pub crossed_count: u64,
}

impl L2OrderBook {
    pub fn new(market_id: String, exchange: Exchange) -> Self {
        Self {
            market_id,
            exchange,
            bids: BTreeMap::new(),
            asks: BTreeMap::new(),
            status: MarketStatus::Open,
            last_exchange_ts_ms: None,
            last_recv_ts_ms: None,
            last_seq: None,
            valid: false,
            gap_count: 0,
            crossed_count: 0,
        }
    }

    pub fn apply_snapshot(
        &mut self,
        bids: &[PriceLevel],
        asks: &[PriceLevel],
        exchange_ts_ms: TimestampMs,
        recv_ts_ms: TimestampMs,
        seq: Option<u64>,
    ) -> Vec<BookDiff> {
        if self.obsolete(seq, exchange_ts_ms) {
            return vec![];
        }
        self.valid = true;
        let mut next_bids = BTreeMap::new();
        for level in bids {
            if level.size_micros > 0 {
                next_bids.insert(level.price_micros, level.size_micros);
            }
        }
        let mut next_asks = BTreeMap::new();
        for level in asks {
            if level.size_micros > 0 {
                next_asks.insert(level.price_micros, level.size_micros);
            }
        }

        let mut diffs = Vec::new();
        collect_side_diffs(BookSide::Bid, &self.bids, &next_bids, &mut diffs);
        collect_side_diffs(BookSide::Ask, &self.asks, &next_asks, &mut diffs);

        self.bids = next_bids;
        self.asks = next_asks;
        self.last_exchange_ts_ms = Some(exchange_ts_ms);
        self.last_recv_ts_ms = Some(recv_ts_ms);
        self.last_seq = seq;
        if self.is_crossed() {
            self.crossed_count += 1;
        }
        diffs
    }

    pub fn apply_delta(
        &mut self,
        side: BookSide,
        price_micros: PriceMicros,
        size_micros: QtyMicros,
        exchange_ts_ms: TimestampMs,
        recv_ts_ms: TimestampMs,
        seq: u64,
    ) -> (BookDiff, bool) {
        if self.obsolete(Some(seq), exchange_ts_ms) {
            let size = self.size_at(side, price_micros);
            return (
                BookDiff {
                    side,
                    price_micros,
                    prev_size_micros: size,
                    new_size_micros: size,
                },
                false,
            );
        }
        let seq_gap = self
            .last_seq
            .is_some_and(|prev| seq > prev.saturating_add(1));
        if seq_gap {
            self.gap_count += 1;
            self.valid = false;
        }

        let map = match side {
            BookSide::Bid => &mut self.bids,
            BookSide::Ask => &mut self.asks,
        };
        let prev_size_micros = map.get(&price_micros).copied().unwrap_or(0);
        if size_micros == 0 {
            map.remove(&price_micros);
        } else {
            map.insert(price_micros, size_micros);
        }

        self.last_exchange_ts_ms = Some(exchange_ts_ms);
        self.last_recv_ts_ms = Some(recv_ts_ms);
        self.last_seq = Some(seq);
        if self.is_crossed() {
            self.crossed_count += 1;
        }

        (
            BookDiff {
                side,
                price_micros,
                prev_size_micros,
                new_size_micros: size_micros,
            },
            seq_gap,
        )
    }

    pub fn size_at(&self, side: BookSide, price_micros: PriceMicros) -> QtyMicros {
        match side {
            BookSide::Bid => self.bids.get(&price_micros).copied().unwrap_or(0),
            BookSide::Ask => self.asks.get(&price_micros).copied().unwrap_or(0),
        }
    }

    pub fn best_bid(&self) -> Option<PriceLevel> {
        self.bids
            .iter()
            .next_back()
            .map(|(&price_micros, &size_micros)| PriceLevel {
                price_micros,
                size_micros,
            })
    }

    pub fn best_ask(&self) -> Option<PriceLevel> {
        self.asks
            .iter()
            .next()
            .map(|(&price_micros, &size_micros)| PriceLevel {
                price_micros,
                size_micros,
            })
    }

    pub fn sorted_levels(&self, side: BookSide, max_levels: Option<usize>) -> Vec<PriceLevel> {
        let limit = max_levels.unwrap_or(usize::MAX);
        match side {
            BookSide::Bid => self
                .bids
                .iter()
                .rev()
                .take(limit)
                .map(|(&price_micros, &size_micros)| PriceLevel {
                    price_micros,
                    size_micros,
                })
                .collect(),
            BookSide::Ask => self
                .asks
                .iter()
                .take(limit)
                .map(|(&price_micros, &size_micros)| PriceLevel {
                    price_micros,
                    size_micros,
                })
                .collect(),
        }
    }

    pub fn is_crossed(&self) -> bool {
        match (self.best_bid(), self.best_ask()) {
            (Some(b), Some(a)) => b.price_micros >= a.price_micros,
            _ => false,
        }
    }

    pub fn obsolete(&self, seq: Option<u64>, ts: i64) -> bool {
        seq.zip(self.last_seq).is_some_and(|(n, p)| n <= p)
            || self.last_exchange_ts_ms.is_some_and(|prev| ts < prev)
    }
    pub fn tradable(&self) -> bool {
        self.valid && self.status == MarketStatus::Open && !self.is_crossed()
    }
    pub fn is_stale(&self, now_ms: TimestampMs, max_age_ms: i64) -> bool {
        match self.last_recv_ts_ms {
            None => true,
            Some(ts) => !self.valid || now_ms < ts || now_ms.saturating_sub(ts) > max_age_ms,
        }
    }

    pub fn mid_price_micros(&self) -> Option<PriceMicros> {
        if !self.valid || self.status != MarketStatus::Open {
            return None;
        }
        let bid = self.best_bid()?;
        let ask = self.best_ask()?;
        if bid.price_micros >= ask.price_micros {
            return None;
        }
        Some((bid.price_micros + ask.price_micros + 1) / 2)
    }

    pub fn spread_micros(&self) -> Option<i64> {
        Some(self.best_ask()?.price_micros - self.best_bid()?.price_micros)
    }

    pub fn microprice_micros(&self) -> Option<PriceMicros> {
        if !self.valid || self.status != MarketStatus::Open {
            return None;
        }
        let bid = self.best_bid()?;
        let ask = self.best_ask()?;
        if bid.price_micros >= ask.price_micros {
            return None;
        }
        let denom = bid.size_micros as i128 + ask.size_micros as i128;
        if denom == 0 {
            return self.mid_price_micros();
        }
        let num = bid.price_micros as i128 * ask.size_micros as i128
            + ask.price_micros as i128 * bid.size_micros as i128;
        Some(((num + denom / 2) / denom) as i64)
    }

    pub fn top_imbalance(&self, depth_levels: usize) -> Option<f64> {
        let bid_qty: i128 = self
            .bids
            .iter()
            .rev()
            .take(depth_levels)
            .map(|(_, &sz)| sz as i128)
            .sum();
        let ask_qty: i128 = self
            .asks
            .iter()
            .take(depth_levels)
            .map(|(_, &sz)| sz as i128)
            .sum();
        let total = bid_qty + ask_qty;
        if total == 0 {
            return None;
        }
        Some((bid_qty - ask_qty) as f64 / total as f64)
    }
}

pub fn normalize_binary_yes_no_bids(
    yes_bids: &[PriceLevel],
    no_bids: &[PriceLevel],
) -> (Vec<PriceLevel>, Vec<PriceLevel>) {
    let asks = no_bids
        .iter()
        .map(|l| PriceLevel {
            price_micros: PRICE_SCALE - l.price_micros,
            size_micros: l.size_micros,
        })
        .collect();
    (yes_bids.to_vec(), asks)
}

fn collect_side_diffs(
    side: BookSide,
    prev: &BTreeMap<PriceMicros, QtyMicros>,
    next: &BTreeMap<PriceMicros, QtyMicros>,
    out: &mut Vec<BookDiff>,
) {
    for (&price_micros, &prev_size_micros) in prev {
        let new_size_micros = next.get(&price_micros).copied().unwrap_or(0);
        if prev_size_micros != new_size_micros {
            out.push(BookDiff {
                side,
                price_micros,
                prev_size_micros,
                new_size_micros,
            });
        }
    }
    for (&price_micros, &new_size_micros) in next {
        if !prev.contains_key(&price_micros) && new_size_micros > 0 {
            out.push(BookDiff {
                side,
                price_micros,
                prev_size_micros: 0,
                new_size_micros,
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::{to_price_micros, to_qty_micros};

    #[test]
    fn normalize_binary_yes_no_mirrors_asks() {
        let (bids, asks) = normalize_binary_yes_no_bids(
            &[PriceLevel {
                price_micros: to_price_micros(0.42),
                size_micros: to_qty_micros(100.0),
            }],
            &[PriceLevel {
                price_micros: to_price_micros(0.55),
                size_micros: to_qty_micros(250.0),
            }],
        );
        assert_eq!(bids[0].price_micros, to_price_micros(0.42));
        assert_eq!(asks[0].price_micros, to_price_micros(0.45));
        assert_eq!(asks[0].size_micros, to_qty_micros(250.0));
    }
}
