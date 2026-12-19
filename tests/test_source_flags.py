"""Pine/TradingView assumption flags and transplant labels (advisory, never verdicts)."""
from backend.safety.source_flags import pine_flags, transplant


def rules(src):
    return {f["rule"]: f for f in pine_flags(src)}


def test_lookahead_without_offset_is_a_warning_with_the_offset_idiom_info():
    leak = rules('x = request.security(syminfo.tickerid, "D", close, lookahead=barmerge.lookahead_on)')
    assert leak["lookahead"]["severity"] == "warning" and leak["lookahead"]["line"] == 1
    safe = rules('x = request.security(syminfo.tickerid, "D", close[1], lookahead=barmerge.lookahead_on)')
    assert "lookahead" not in safe and safe["lookahead_offset"]["severity"] == "info"
    v3 = rules('x = security(tickerid, "D", close, lookahead=true)')
    assert "lookahead" in v3
    off = rules('x = request.security(syminfo.tickerid, "D", close, lookahead=barmerge.lookahead_off)')
    assert "lookahead" not in off and "lookahead_offset" not in off


def test_multiline_security_call_and_comments():
    src = ('htf = request.security(\n    syminfo.tickerid, "240",\n    ta.ema(close, 50),\n'
           '    lookahead = barmerge.lookahead_on)\n'
           '// process_orders_on_close=true  <- only a comment\n'
           'x = close // calc_on_every_tick=true trailing comment\n'
           'strategy("EMA // cross", calc_on_order_fills=true)\n')
    r = rules(src)
    assert r["lookahead"]["line"] == 1
    assert [f["rule"] for f in pine_flags(src)].count("lookahead") == 1     # one call, one flag
    assert "same_close_fill" not in r and "every_tick" not in r      # both only in comments
    assert r["on_order_fills"]["line"] == 7          # "//" inside a string does not end the line


def test_strategy_declaration_costs_and_settings():
    r = rules('strategy("x", overlay=true, process_orders_on_close=true, pyramiding=3)')
    assert r["same_close_fill"]["severity"] == "warning"
    assert r["zero_costs"]["title"] == "No commission or slippage in the original backtest"
    assert r["pyramiding"]["title"].endswith("(pyramiding=3)")
    costed = rules('strategy("x", commission_type=strategy.commission.percent, commission_value=0.1, slippage=2)')
    assert "zero_costs" not in costed
    zero = rules('strategy("x", commission_value=0, slippage=2)')
    assert zero["zero_costs"]["title"] == "No commission in the original backtest"
    assert rules('strategy("x", default_qty_type=strategy.percent_of_equity, default_qty_value=300)')["leverage"]
    # strategy.entry(...) is not the declaration
    assert "zero_costs" not in rules('strategy.entry("L", strategy.long)')


def test_intrabar_exits_entries_and_realtime_idioms():
    r = rules('strategy.exit("x", "L", stop=close * 0.95, limit=close * 1.1)\n'
              'strategy.entry("L", strategy.long, limit=low)\nvarip float v = 0\n'
              'if barstate.isrealtime\n    v := 1\np = ta.pivothigh(high, 5, 5)\n'
              'strategy("x", calc_on_order_fills=true, commission_value=0.1, slippage=1)')
    for rule in ("intrabar_exit", "price_entry", "varip", "realtime_branch", "pivots", "on_order_fills"):
        assert rule in r, rule
    assert r["intrabar_exit"]["line"] == 1 and r["varip"]["line"] == 3
    assert pine_flags("") == [] and pine_flags(None) == []


def test_transplant_markets_timeframes_and_assets():
    tp = transplant("Buy when the 9 EMA crosses the 21 EMA", "english", "BTCUSDT", "1h",
                    "+44.54% on NIFTY 15m, 392 trades")
    assert tp["transplanted"] and tp["trialled_on"] == "BTCUSDT 1h"
    got = {(m["label"], m["where"]) for m in tp["mentioned"]}
    assert got == {("NIFTY", "claim"), ("15m", "claim")}
    tp = transplant("Trade Solana and ETH on the 4 hour chart, XAUUSD too", "english", "BTCUSDT", "4h")
    assert {m["label"] for m in tp["mentioned"]} == {"ETHUSDT", "SOLUSDT", "gold"}


def test_transplant_avoids_common_false_positives():
    clean = ["Go long BTC on a golden cross of the 50 and 200 SMA. Hold at least 15 bars.",
             "Exit after 1M of holding?",                       # TradingView's 1M is a month
             "Exit on the 28-day low; size 1 unit; the 200-day trend filter.",
             "Use the ES of the trend",                         # lower-case words only
             ]
    for text in clean[:3]:
        assert transplant(text, "english", "BTCUSDT", "1h")["mentioned"] == [], text
    assert transplant("daily = df.close.resample('1D').last()  # stocks", "python", "BTCUSDT", "1h")[
        "mentioned"][0]["label"] == "stocks"                    # python: markets only, never "daily"
    assert transplant('{"asset": "ETHUSDT"}', "dsl", "BTCUSDT", "1h")["mentioned"] == []
    assert transplant("same market, same timeframe: BTC hourly", "english", "BTCUSDT", "1h")["mentioned"] == []
