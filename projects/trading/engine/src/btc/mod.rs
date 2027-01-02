//! Independent settled-round diagnostics. Candles cannot demonstrate fillability.
mod pairs;
pub(crate) mod passive;

use serde::{Deserialize, Serialize};
use std::io::{self, BufRead, Write};
use trading_engine::types::PolymarketIntlCategory;

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
enum Side {
    Yes,
    No,
}

#[derive(Default, Debug)]
struct Inventory {
    yes: Vec<i64>,
    no: Vec<i64>,
}

#[derive(Debug, Clone, Copy)]
struct Frame {
    elapsed: i64,
    bid: i64,
    ask: i64,
    volume: i64,
}

fn fee(price: i64) -> i64 {
    crate::kalshi::single_taker_cents(price, true, PolymarketIntlCategory::CryptoBtcShort)
}

#[derive(Deserialize)]
struct Quote {
    at: i64,
    bid: i64,
    ask: i64,
    #[serde(default)]
    volume: i64,
    bid_qty: Option<i64>,
    ask_qty: Option<i64>,
    nowcast_bps: Option<i64>,
    impulse_bps: Option<i64>,
}

#[derive(Deserialize)]
struct Round {
    ticker: String,
    start: i64,
    end: i64,
    yes: Option<bool>,
    frames: Vec<Quote>,
    #[serde(default)]
    spot_models: bool,
}

impl Round {
    fn validate(&self, last_end: i64) -> bool {
        if self.start < 0 {
            return false;
        }
        let mut at = self.start - 1;
        self.ticker.starts_with("KXBTC5M-")
            && self.start >= last_end
            && self.start.checked_add(300) == Some(self.end)
            && self.frames.iter().all(|q| {
                let ok = q.at > at
                    && q.at < self.end
                    && q.bid >= 0
                    && q.ask <= 100
                    && q.bid < q.ask
                    && q.volume >= 0
                    && [q.nowcast_bps, q.impulse_bps]
                        .into_iter()
                        .flatten()
                        .all(|v| self.spot_models && (0..=10000).contains(&v))
                    && (q.nowcast_bps.is_none() || q.at >= self.end - 60)
                    && (q.impulse_bps.is_none() || (180..190).contains(&(q.at - self.start)))
                    && matches!(
                        (q.bid_qty, q.ask_qty),
                        (None, None) | (Some(0..), Some(0..))
                    );
                at = q.at;
                ok
            })
    }
}

impl Quote {
    fn offer(&self, side: Side) -> Option<i64> {
        let (price, depth) = match side {
            Side::Yes => (self.ask, self.ask_qty),
            Side::No => (100 - self.bid, self.bid_qty),
        };
        (price < 100 && depth != Some(0)).then_some(price)
    }
}

#[derive(Serialize)]
struct Execution {
    submitted: i64,
    at: i64,
    side: Side,
    limit: i64,
    price: i64,
    fee: i64,
    reported_volume: i64,
}

#[derive(Default, Serialize)]
struct Outcome {
    submitted: usize,
    fills: usize,
    fees: i64,
    pairs: usize,
    paired_net: i64,
    executions: Vec<Execution>,
    residual_net: i64,
    net: i64,
    yes_units: usize,
    no_units: usize,
}

impl Inventory {
    fn leg(&mut self, side: Side) -> &mut Vec<i64> {
        match side {
            Side::Yes => &mut self.yes,
            Side::No => &mut self.no,
        }
    }
    fn settle(&self, yes: bool, mut out: Outcome) -> Outcome {
        out.yes_units = self.yes.len();
        out.no_units = self.no.len();
        out.pairs = self.yes.len().min(self.no.len());
        out.paired_net = self
            .yes
            .iter()
            .zip(&self.no)
            .map(|(a, b)| 100 - a - b)
            .sum();
        let winning = if yes { self.yes.len() } else { self.no.len() };
        out.net = 100 * winning as i64 - self.yes.iter().chain(&self.no).sum::<i64>();
        out.residual_net = out.net - out.paired_net;
        out
    }
}

fn decide(name: &str, q: &Quote, history: &[Frame], inv: &Inventory) -> Option<Side> {
    if !matches!(name, "nowcast" | "impulse" | "cheap-control") {
        return pairs::decide(name, history, inv);
    }
    if !inv.yes.is_empty() || !inv.no.is_empty() {
        return None;
    }
    if name == "cheap-control" {
        return [Side::Yes, Side::No]
            .into_iter()
            .find(|&side| q.offer(side).is_some_and(|p| p <= 10));
    }
    if q.bid == 0 || q.ask == 100 {
        return None;
    }
    let estimate = if name == "nowcast" {
        q.nowcast_bps?
    } else {
        q.impulse_bps?
    };
    // Two cents beyond the executable offer and one-unit fee.
    [Side::Yes, Side::No].into_iter().find(|&side| {
        let fair = if side == Side::Yes {
            estimate
        } else {
            10000 - estimate
        };
        q.offer(side)
            .is_some_and(|price| fair >= (price + fee(price) + 2) * 100)
    })
}

fn simulate(round: &Round, delay: i64, name: &str) -> Outcome {
    let mut history = Vec::new();
    let mut inv = Inventory::default();
    let mut out = Outcome::default();
    let mut pending: Option<(Side, i64, i64)> = None;
    for q in &round.frames {
        history.push(Frame {
            elapsed: q.at - round.start,
            bid: q.bid,
            ask: q.ask,
            volume: q.volume,
        });
        if let Some((side, limit, submitted)) = pending {
            if q.at - submitted < delay {
                continue;
            }
            pending = None;
            // Each decision is an expiring marketable limit. A missing bar
            // cannot be replaced with a later, more convenient observation.
            let ttl = if q.ask_qty.is_some() {
                10
            } else {
                delay.max(60)
            };
            if q.at - submitted <= ttl
                && let Some(price) = q.offer(side).filter(|p| *p <= limit)
            {
                let charge = fee(price);
                inv.leg(side).push(price + charge);
                out.fees += charge;
                out.fills += 1;
                out.executions.push(Execution {
                    submitted,
                    at: q.at,
                    side,
                    limit,
                    price,
                    fee: charge,
                    reported_volume: history.last().unwrap().volume,
                });
            }
        }
        if let Some(side) = decide(name, q, &history, &inv)
            && inv.leg(side).len() < 4
            && let Some(limit) = q.offer(side)
            && limit + fee(limit) < 100
        {
            pending = Some((side, limit, q.at));
            out.submitted += 1;
        }
    }
    match round.yes {
        Some(yes) => inv.settle(yes, out),
        None => out,
    }
}

pub(crate) fn live() -> Result<(), Box<dyn std::error::Error>> {
    let r: Round = serde_json::from_reader(io::stdin().lock())?;
    if r.yes.is_some()
        || !r.validate(0)
        || r.frames.is_empty()
        || r.frames
            .iter()
            .any(|q| q.bid_qty.is_none() || q.ask_qty.is_none())
    {
        return Err("live rounds require depth and no result".into());
    }
    let mut reports = serde_json::Map::new();
    for name in [
        "paired",
        "inventory",
        "reversal",
        "cheap-control",
        "nowcast",
        "impulse",
    ] {
        let out = simulate(&r, 3, name);
        reports.insert(
            name.into(),
            serde_json::json!({"submitted":out.submitted,"executions":out.executions}),
        );
    }
    serde_json::to_writer(io::stdout().lock(), &reports)?;
    Ok(())
}

pub(crate) fn run() -> Result<(), Box<dyn std::error::Error>> {
    let mut last_end = 0;
    let mut seen = std::collections::HashSet::new();
    let mut output = io::BufWriter::new(io::stdout().lock());
    for line in io::stdin().lock().lines() {
        let r: Round = serde_json::from_str(&line?)?;
        if r.yes.is_none() || !r.validate(last_end) || !seen.insert(r.ticker.clone()) {
            return Err(format!("invalid or overlapping round {}", r.ticker).into());
        }
        last_end = r.end;
        let depth = r.frames.first().is_some_and(|q| q.ask_qty.is_some());
        if r.frames.iter().any(|q| q.ask_qty.is_some() != depth) {
            return Err("cannot mix candles and depth within a round".into());
        }
        for delay in if depth { [1, 5] } else { [60, 120] } {
            let policies = ["paired", "inventory", "reversal", "cheap-control"];
            let spot = ["nowcast", "impulse"];
            for name in policies
                .into_iter()
                .chain(spot.into_iter().filter(|_| r.spot_models))
            {
                let out = simulate(&r, delay, name);
                let report = serde_json::json!({"ticker":r.ticker,"start":r.start,"strategy":name,"delay":delay,
                    "frames":r.frames.len(),"depth":depth,"cents":out});
                writeln!(output, "{report}")?;
            }
        }
    }
    output.flush()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn round() -> Round {
        let frames = [(60, 39, 41), (120, 38, 40), (180, 65, 68), (240, 66, 69)]
            .into_iter()
            .map(|(at, bid, ask)| Quote {
                at,
                bid,
                ask,
                bid_qty: None,
                ask_qty: None,
                nowcast_bps: None,
                impulse_bps: None,
                volume: 2,
            })
            .collect();
        Round {
            ticker: "KXBTC5M-test".into(),
            start: 0,
            end: 300,
            yes: Some(false),
            spot_models: false,
            frames,
        }
    }

    fn paired(r: &Round) -> Outcome {
        simulate(r, 60, "paired")
    }

    #[test]
    fn both_legs_pay_fees_and_pair_pays_once() {
        let mut r = round();
        let o = paired(&r);
        assert_eq!(
            (o.fills, o.pairs, o.fees, o.net, o.residual_net),
            (2, 1, 4, 22, 0)
        );
        assert_eq!(o.executions[0].at, 120);
        r.yes = Some(true);
        assert_eq!(paired(&r).net, 22);
    }

    #[test]
    fn unpaired_position_keeps_all_downside() {
        let mut r = round();
        r.frames[3].bid = 64;
        let o = paired(&r);
        assert_eq!(
            (o.fills, o.paired_net, o.residual_net, o.net),
            (1, 0, -42, -42)
        );
        r.yes = Some(true);
        assert_eq!(paired(&r).net, 58);
    }

    #[test]
    fn spot_threshold_requires_fee_buffer_and_another_quote() {
        let mut r = round();
        r.spot_models = true;
        r.frames[2].nowcast_bps = Some(9000);
        assert!(!r.validate(0));
        r.frames[2].nowcast_bps = None;
        r.frames[3].nowcast_bps = Some(7299);
        assert_eq!(simulate(&r, 60, "nowcast").submitted, 0);
        r.frames[3].nowcast_bps = Some(7300);
        let o = simulate(&r, 60, "nowcast");
        assert_eq!((o.submitted, o.fills), (1, 0));
        r.frames[2].impulse_bps = Some(2000);
        let o = simulate(&r, 60, "impulse");
        assert_eq!((o.fills, o.net), (1, 64));
    }

    #[test]
    fn gaps_zero_size_and_expiry_cannot_confirm() {
        let mut r = round();
        r.frames.remove(1);
        r.frames.truncate(2);
        r.frames[1].bid = 37;
        r.frames[1].ask = 39;
        assert_eq!(paired(&r).fills, 0);
        let mut r = round();
        for q in &mut r.frames {
            q.ask_qty = Some(0);
            q.bid_qty = Some(0);
        }
        assert_eq!(paired(&r).fills, 0);
        assert!(r.validate(0));
        assert!(!r.validate(1));
        r.frames[3].at = 300;
        assert!(!r.validate(0));
        r.frames[3].at = 180;
        assert!(!r.validate(0));
    }
}
