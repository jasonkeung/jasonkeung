use super::{Frame, Inventory, Side, fee};

const MAX_UNITS: usize = 4;
const LAST_MINUTE: i64 = 240;
const ENTRY_CAP: i64 = 45;
const PAIR_CAP: i64 = 98;

fn valid(frame: &Frame) -> bool {
    (0..300).contains(&frame.elapsed)
        && frame.volume >= 0
        && 0 < frame.bid
        && frame.bid < frame.ask
        && frame.ask < 100
}

fn cost(price: i64) -> i64 {
    price + fee(price)
}

// Twice the midpoint preserves half-cent moves.
fn mid2(frame: &Frame, side: Side) -> i64 {
    match side {
        Side::Yes => frame.bid + frame.ask,
        Side::No => 200 - frame.bid - frame.ask,
    }
}

fn reversed(past: &[Frame], now: &Frame, side: Side) -> bool {
    let current = mid2(now, side);
    let mut low_time = None;
    for frame in past.iter().rev() {
        if frame.elapsed < now.elapsed - 120 {
            break;
        }
        if frame.elapsed >= now.elapsed || !valid(frame) {
            continue;
        }
        let mid = mid2(frame, side);
        if mid <= current - 2 * 3 {
            low_time.get_or_insert(frame.elapsed);
        } else if mid >= current + 2 * 10 && low_time.is_some_and(|t| frame.elapsed < t) {
            return true;
        }
    }
    false
}

pub fn decide(name: &str, history: &[Frame], inv: &Inventory) -> Option<Side> {
    let (now, past) = history.split_last()?;
    if !valid(now) || !matches!(name, "paired" | "inventory" | "reversal") {
        return None;
    }
    let yes = cost(now.ask);
    let no = cost(100 - now.bid);
    let paired = inv.yes.len().min(inv.no.len());
    if paired >= MAX_UNITS {
        return None;
    }
    if inv.yes.len() == inv.no.len() {
        if now.elapsed >= LAST_MINUTE || yes.min(no) > ENTRY_CAP {
            return None;
        }
        let side = if yes < no { Side::Yes } else { Side::No };
        return (name != "reversal" || reversed(past, now, side)).then_some(side);
    }

    // The first `paired` fills on each side are already matched FIFO.
    let (held, (add, add_cost), (hedge, hedge_cost)) = if inv.yes.len() > inv.no.len() {
        (&inv.yes, (Side::Yes, yes), (Side::No, no))
    } else {
        (&inv.no, (Side::No, no), (Side::Yes, yes))
    };
    let cap = if name == "inventory" && now.elapsed >= LAST_MINUTE {
        103
    } else {
        PAIR_CAP
    };
    if held[paired] + hedge_cost <= cap {
        return Some(hedge);
    }
    (name == "paired"
        && now.elapsed < LAST_MINUTE
        && held.len() < MAX_UNITS
        && add_cost <= ENTRY_CAP
        && add_cost + 5 <= *held.last()?)
    .then_some(add)
}

#[cfg(test)]
mod tests {
    use super::*;

    const POLICIES: [&str; 3] = ["paired", "inventory", "reversal"];

    fn quote(elapsed: i64, mid: i64) -> Frame {
        Frame {
            elapsed,
            bid: mid - 1,
            ask: mid + 1,
            volume: 0,
        }
    }

    fn inventory(yes: &[i64], no: &[i64]) -> Inventory {
        Inventory {
            yes: yes.to_vec(),
            no: no.to_vec(),
        }
    }

    #[test]
    fn rejects_bad_inputs_and_sits_out_at_parity() {
        let flat = inventory(&[], &[]);
        assert_eq!(decide("unknown", &[quote(0, 30)], &flat), None);
        for name in POLICIES {
            assert_eq!(decide(name, &[], &flat), None);
            for frame in [
                quote(-1, 30),
                quote(300, 30),
                quote(60, 50),
                Frame {
                    volume: -1,
                    ..quote(60, 30)
                },
                quote(60, 1),
                quote(60, 99),
                Frame {
                    bid: 30,
                    ask: 30,
                    ..quote(60, 30)
                },
                Frame {
                    bid: 31,
                    ask: 30,
                    ..quote(60, 30)
                },
            ] {
                assert_eq!(decide(name, &[frame], &flat), None);
            }
        }
    }

    #[test]
    fn entries_and_ladder_use_all_in_costs_in_both_directions() {
        let flat = inventory(&[], &[]);
        for name in ["paired", "inventory"] {
            assert_eq!(decide(name, &[quote(0, 30)], &flat), Some(Side::Yes));
            assert_eq!(decide(name, &[quote(0, 70)], &flat), Some(Side::No));
            assert_eq!(decide(name, &[quote(0, 44)], &flat), None);
        }
        let entry = cost(31);
        for (mid, side, inv) in [
            (30, Side::Yes, inventory(&[entry + 5], &[])),
            (70, Side::No, inventory(&[], &[entry + 5])),
        ] {
            assert_eq!(decide("paired", &[quote(60, mid)], &inv), Some(side));
            assert_eq!(decide("inventory", &[quote(60, mid)], &inv), None);
            assert_eq!(decide("paired", &[quote(240, mid)], &inv), None);
        }
        let held = inventory(&[entry + 4], &[]);
        assert_eq!(decide("paired", &[quote(60, 30)], &held), None);
    }

    #[test]
    fn hedges_oldest_unpaired_fill_including_both_fees() {
        let hedge = cost(61);
        for name in POLICIES {
            let yes = inventory(&[45, 98 - hedge, 25], &[49]);
            let no = inventory(&[49], &[45, 99 - hedge, 25]);
            assert_eq!(decide(name, &[quote(120, 40)], &yes), Some(Side::No));
            assert_eq!(decide(name, &[quote(120, 60)], &no), None);
            assert_eq!(decide(name, &[quote(120, 55)], &no), Some(Side::Yes));
        }
    }

    #[test]
    fn inventory_only_relaxes_hedge_budget_in_last_minute() {
        let held = inventory(&[103 - cost(61)], &[]);
        assert_eq!(decide("inventory", &[quote(239, 40)], &held), None);
        assert_eq!(
            decide("inventory", &[quote(240, 40)], &held),
            Some(Side::No)
        );
        assert_eq!(decide("inventory", &[quote(299, 39)], &held), None);
        for name in ["paired", "reversal"] {
            assert_eq!(decide(name, &[quote(240, 40)], &held), None);
        }
    }

    #[test]
    fn reversal_needs_a_decline_then_a_bounce_within_two_minutes() {
        let flat = inventory(&[], &[]);
        for (high, low, current, side) in [(45, 32, 35, Side::Yes), (55, 68, 65, Side::No)] {
            let sparse = [quote(0, high), quote(60, low), quote(120, current)];
            let dense = [
                quote(0, high),
                quote(59, high),
                quote(60, low),
                quote(61, current),
            ];
            assert_eq!(decide("reversal", &sparse, &flat), Some(side));
            assert_eq!(decide("reversal", &dense, &flat), Some(side));
        }
        for history in [
            [quote(0, 45), quote(60, 34), quote(120, 35)],
            [quote(0, 44), quote(60, 32), quote(120, 35)],
            [quote(0, 32), quote(60, 45), quote(120, 35)],
            [quote(0, 45), quote(60, 32), quote(121, 35)],
            [quote(0, 45), quote(0, 32), quote(60, 35)],
            [quote(0, 45), quote(60, 1), quote(120, 35)],
        ] {
            assert_eq!(decide("reversal", &history, &flat), None);
        }
    }

    #[test]
    fn caps_each_side_and_keeps_hedges_available_through_expiry() {
        let signal = [quote(0, 45), quote(60, 32), quote(120, 35)];
        let late = [quote(120, 45), quote(180, 32), quote(240, 35)];
        for name in POLICIES {
            assert_eq!(decide(name, &signal, &inventory(&[40; 4], &[50; 4])), None);
            assert_eq!(decide(name, &signal, &inventory(&[45; 4], &[])), None);
            assert_eq!(decide(name, &late, &inventory(&[], &[])), None);
            let held = inventory(&[35; 4], &[50; 3]);
            assert_eq!(decide(name, &[quote(299, 60)], &held), Some(Side::No));
        }
    }
}
