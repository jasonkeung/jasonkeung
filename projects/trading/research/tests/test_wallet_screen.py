from screen_wallets import screen


def test_screen_requires_all_windows_and_discards_partial_day():
    day = 86400
    now = 100 * day + 360
    points = [
        dict(timestamp=(100 - d) * day, position_pnl=value)
        for d, value in [(0, 9000), (7, 8000), (30, 3000), (60, 1100)]
    ]
    trades = [dict(timestamp=now - 60, condition_id=i) for i in range(10)]
    assert screen(points + [dict(timestamp=now, position_pnl=-10000)], trades, now) == [1000, 6000, 7900]
    assert screen(points[1:], trades, now) is None
    assert screen(points, trades[:9], now) is None
    points[1]["position_pnl"] = 10000
    assert screen(points, trades, now) is None
