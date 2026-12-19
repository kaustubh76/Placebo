"""Source flags: what the original backtest assumed that a PLACEBO trial does not (advisory).

Two read-only scans of the pasted source, used by the claim check and the report's evidence:

* `pine_flags`: TradingView settings and idioms that change what TradingView's own strategy tester
  reports: look-ahead on higher-timeframe data, fills at the signal bar's close, realtime-only
  recalculation, zero default costs, intrabar exits, pyramiding, late-confirming pivots.
* `transplant`: markets and timeframes the source (or the post's claim) mentions that differ
  from the market the trial actually ran on.

Neither scan ever decides a verdict: PROTOCOL.md pre-registers that static warnings never decide.
A Pine or English trial tests PLACEBO's causal translation; these flags say how that translation
differs from what produced the original numbers. Every flag quotes the line and token that
triggered it, so a false positive is visible rather than silent.
"""
from __future__ import annotations

import re

MAX_TOKEN = 90


def _strip_pine_comment(line: str) -> str:
    """Drop a `//` comment unless it sits inside a string literal."""
    quote = None
    i = 0
    while i < len(line):
        ch = line[i]
        if quote:
            if ch == "\\":
                i += 2
                continue
            if ch == quote:
                quote = None
        elif ch in ("'", '"'):
            quote = ch
        elif ch == "/" and line.startswith("//", i):
            return line[:i]
        i += 1
    return line


def _code_lines(source: str) -> list[str]:
    return [_strip_pine_comment(ln) for ln in source.splitlines()]


def _call_args(code: str, open_paren: int) -> str:
    """Text between the parenthesis at `open_paren` and its matching close (may span lines)."""
    depth = 0
    quote = None
    for j in range(open_paren, len(code)):
        ch = code[j]
        if quote:
            if ch == quote:
                quote = None
            continue
        if ch in ("'", '"'):
            quote = ch
        elif ch == "(":
            depth += 1
        elif ch == ")":
            depth -= 1
            if depth == 0:
                return code[open_paren + 1:j]
    return code[open_paren + 1:]


def _line_of(code: str, pos: int) -> int:
    return code.count("\n", 0, pos) + 1


def _token(text: str) -> str:
    t = " ".join(text.split())
    return t if len(t) <= MAX_TOKEN else t[: MAX_TOKEN - 1] + "…"


def _flag(rule: str, severity: str, title: str, consequence: str, line: int | None, token: str) -> dict:
    return {"rule": rule, "severity": severity, "title": title, "consequence": consequence,
            "line": line, "token": _token(token)}


_LOOKAHEAD_ON = re.compile(r"lookahead\s*=\s*(barmerge\.lookahead_on|true)\b")
_OFFSET = re.compile(r"\[\s*[1-9]\d*\s*\]")
_SECURITY = re.compile(r"\b(?:request\.)?security\s*\(")
_STRATEGY_DECL = re.compile(r"(?<![\w.])strategy\s*\(")
_EXIT_CALL = re.compile(r"\bstrategy\.exit\s*\(")
_ENTRY_CALL = re.compile(r"\bstrategy\.(?:entry|order)\s*\(")
_SIMPLE_RULES = [
    (re.compile(r"\bprocess_orders_on_close\s*=\s*true\b"), "same_close_fill", "warning",
     "Fills at the signal bar's close",
     "TradingView filled each order at the close of the bar that produced the signal. PLACEBO fills "
     "at the next bar's open, which is what a live order can actually get."),
    (re.compile(r"\bcalc_on_every_tick\s*=\s*true\b"), "every_tick", "warning",
     "Recalculates on every realtime tick",
     "Live signals can appear and vanish inside a bar, while the historical backtest only saw bar "
     "closes: the backtest shows trades the live script would not have made the same way (repainting)."),
    (re.compile(r"\bcalc_on_order_fills\s*=\s*true\b"), "on_order_fills", "warning",
     "Recalculates after every fill",
     "Extra intrabar recalculations let the script trade again inside the same bar; TradingView's "
     "historical bars only approximate this with an assumed price path."),
    (re.compile(r"\bvarip\b"), "varip", "warning",
     "Realtime-only state (varip)",
     "varip variables keep intrabar updates on live bars only, so history and live trading follow "
     "different rules."),
    (re.compile(r"\bbarstate\.(?:isrealtime|islast)\b"), "realtime_branch", "info",
     "Different logic on the live bar",
     "The script branches on whether a bar is live or the last one; its backtest on history does not "
     "run the live branch."),
    (re.compile(r"\b(?:ta\.)?pivot(?:high|low)\s*\("), "pivots", "info",
     "Pivots confirm late",
     "A pivot is only known several bars after the pivot bar. Fine if the script acts on confirmation, "
     "but charts plot pivots back in time, which makes them look earlier than they were."),
]


def pine_flags(source: str | None) -> list[dict]:
    """Advisory flags for a Pine Script source; an empty list when nothing applies."""
    if not source:
        return []
    code = "\n".join(_code_lines(source))
    out: list[dict] = []

    # look-ahead on other-timeframe data; the `[1]` offset idiom is the documented non-repainting form
    spans: list[tuple[int, int]] = []          # character spans of parsed security(...) calls
    for m in _SECURITY.finditer(code):
        args = _call_args(code, m.end() - 1)
        spans.append((m.start(), m.end() + len(args) + 1))
        la = _LOOKAHEAD_ON.search(args)
        if not la:
            continue
        line = _line_of(code, m.start())
        if _OFFSET.search(args):
            out.append(_flag("lookahead_offset", "info", "Look-ahead with a [1] offset",
                             "lookahead_on combined with a one-bar offset is TradingView's documented "
                             "non-repainting form for higher-timeframe data.",
                             line, m.group(0) + args + ")"))
        else:
            out.append(_flag("lookahead", "warning", "Reads future bars on history (look-ahead)",
                             "request.security with lookahead_on and no [1] offset hands every "
                             "historical bar the higher-timeframe value from the end of that period, "
                             "which was not known yet. TradingView's backtest of it looks better than "
                             "anything tradable; PLACEBO tests a causal translation instead.",
                             line, m.group(0) + args + ")"))
    for m in _LOOKAHEAD_ON.finditer(code):
        line = _line_of(code, m.start())
        if not any(a <= m.start() < b for a, b in spans):
            out.append(_flag("lookahead", "warning", "Look-ahead setting",
                             "lookahead_on outside a recognisable request.security call: check that no "
                             "future higher-timeframe value reaches the signals.", line, m.group(0)))

    for rx, rule, sev, title, consequence in _SIMPLE_RULES:
        m = rx.search(code)
        if m:
            out.append(_flag(rule, sev, title, consequence, _line_of(code, m.start()), m.group(0)))

    decl = _STRATEGY_DECL.search(code)
    if decl:
        args = _call_args(code, decl.end() - 1)
        line = _line_of(code, decl.start())
        missing = []
        for name, key in (("commission", "commission_value"), ("slippage", "slippage")):
            mv = re.search(rf"\b{key}\s*=\s*([\d.]+)?", args)
            if not mv or (mv.group(1) is not None and float(mv.group(1)) == 0.0):
                missing.append(name)
        if missing:
            out.append(_flag("zero_costs", "warning",
                             "No " + " or ".join(missing) + " in the original backtest",
                             "TradingView's strategy tester charges 0 commission and 0 slippage unless "
                             "the strategy() call sets them, so its headline profit is before costs. "
                             "PLACEBO charges fee + slippage on every side.",
                             line, "strategy(" + args + ")"))
        pyr = re.search(r"\bpyramiding\s*=\s*([1-9]\d*)", args)
        if pyr:
            out.append(_flag("pyramiding", "warning", f"Adds to open positions (pyramiding={pyr.group(1)})",
                             "PLACEBO holds at most one position at a time; a pyramiding script cannot be "
                             "translated exactly.", line, pyr.group(0)))
        qty = re.search(r"\bdefault_qty_value\s*=\s*([\d.]+)", args)
        if qty and re.search(r"percent_of_equity", args) and float(qty.group(1)) > 100:
            out.append(_flag("leverage", "warning", f"Over 100% of equity per trade ({qty.group(1)}%)",
                             "The original sizes positions with leverage; PLACEBO uses no leverage.",
                             line, qty.group(0)))

    for m in _EXIT_CALL.finditer(code):
        args = _call_args(code, m.end() - 1)
        hit = re.search(r"\b(stop|limit|loss|profit|trail_points|trail_price|trail_offset)\s*=", args)
        if hit:
            out.append(_flag("intrabar_exit", "info", "Price-level exits checked intrabar",
                             "TradingView triggers strategy.exit stops and targets inside the bar from its "
                             "high/low. PLACEBO checks exits on bar closes and fills at the next open; the "
                             "claim check measures both.",
                             _line_of(code, m.start()), m.group(0) + args + ")"))
            break
    for m in _ENTRY_CALL.finditer(code):
        args = _call_args(code, m.end() - 1)
        hit = re.search(r"\b(stop|limit)\s*=", args)
        if hit:
            out.append(_flag("price_entry", "info", "Entries at a limit or stop price",
                             "The original enters at a chosen price inside the bar; PLACEBO enters at the "
                             "next bar's open.", _line_of(code, m.start()), m.group(0) + args + ")"))
            break
    return out


# ----------------------------------------------------------------------------- transplant
# (label, regex, case_sensitive). Labels are what the report prints next to the quoted token.
_MARKETS: list[tuple[str, str, bool]] = [
    ("BANKNIFTY", r"\bbank\s?nifty\b", False),
    ("NIFTY", r"\bnifty(?:\s?50)?\b|\bfinnifty\b", False),
    ("SENSEX", r"\bsensex\b", False),
    ("Indian equities", r"\b(?:NSE|BSE)\b", True),
    ("S&P 500", r"\bS&P\s?500\b|\bSPX\b|\bSPY\b|\bES1!|\bES\b|\bE-mini\b", True),
    ("NASDAQ", r"\bnasdaq(?:\s?100)?\b|\bNQ1?!?\b|\bQQQ\b|\bNDX\b", False),
    ("Dow Jones", r"\bdow\s?jones\b|\bDJI\b|\bUS30\b", False),
    ("Japan 225", r"\bnikkei\b|\bjapan\s?225\b|\bJP225\b", False),
    ("gold", r"\bXAU(?:USD)?\b|\bgold\b", False),
    ("silver", r"\bXAG(?:USD)?\b|\bsilver\b", False),
    ("crude oil", r"\bcrude(?:\s?oil)?\b|\bWTI\b|\bbrent\b|\bCL1!", False),
    ("forex", r"\b(?:EUR|GBP|USD|JPY|AUD|NZD|CAD|CHF)/?(?:EUR|GBP|USD|JPY|AUD|NZD|CAD|CHF)\b|\bforex\b",
     False),
    ("stocks", r"\bstocks?\b|\bequit(?:y|ies)\b", False),
]
_CRYPTO: list[tuple[str, str, bool]] = [
    ("BTCUSDT", r"\bBTC(?:USDT?)?\b|\bbitcoin\b|\bXBT\b", False),
    ("ETHUSDT", r"\bETH(?:USDT?)?\b|\bethereum\b|\bether\b", False),
    ("SOLUSDT", r"\bSOL(?:USDT?)?\b|(?i:\bsolana\b)", True),
]
_OTHER_CRYPTO = (r"\b(?:XRP|DOGE|BNB|ADA|AVAX|LINK|MATIC|DOT|LTC|SHIB|PEPE|TRX|TON)(?:USDT?)?\b", True)
# timeframe spellings -> canonical label. The bare "15m" form is case-sensitive (TradingView's "1M"
# is one month); word forms are case-insensitive. Pine-style "H1"/"D1" are left out because they
# collide with ordinary variable names such as `h1 = high[1]`.
def _minutes(k: int) -> str:
    return rf"\b{k}\s?(?i:min|mins|minute|minutes)\b|\b{k}m\b|\b{k}-(?i:minute)\b"


_TF_RX: list[tuple[str, re.Pattern]] = [
    *[(f"{k}m", re.compile(_minutes(k))) for k in (1, 3, 5, 15, 30, 45)],
    ("1h", re.compile(r"\b1\s?(?:h|hr|hour)\b|\bhourly\b|\b1-hour\b", re.I)),
    ("4h", re.compile(r"\b4\s?(?:h|hr|hour)\b|\b4-hour\b|\b240\s?(?:min|minutes)\b", re.I)),
    ("1d", re.compile(r"\b1\s?D\b|\bdaily\b|\b1-day\b", re.I)),
    ("1w", re.compile(r"\bweekly\b|\b1\s?W\b", re.I)),
]


def _scan(rx: re.Pattern, text: str) -> tuple[str, int] | None:
    m = rx.search(text)
    if not m:
        return None
    return m.group(0), text.count("\n", 0, m.start()) + 1


def transplant(source: str | None, fmt: str, asset: str, timeframe: str,
               claim_note: str | None = None) -> dict:
    """Markets/timeframes mentioned in the source or the claim note that differ from the trial's.

    Python sources are scanned for markets only (words like "daily" are routine variable names
    there); strategy-language JSON carries its own asset and is not scanned.
    """
    texts: list[tuple[str, str]] = []
    if source and fmt != "dsl":
        texts.append(("source", "\n".join(_code_lines(source)) if fmt == "pine" else source))
    if claim_note:
        texts.append(("claim", claim_note))
    mentioned: list[dict] = []
    seen: set[str] = set()

    def add(kind: str, label: str, where: str, hit: tuple[str, int]) -> None:
        if label in seen:
            return
        seen.add(label)
        mentioned.append({"kind": kind, "label": label, "token": _token(hit[0]),
                          "where": where, "line": hit[1] if where == "source" else None})

    for where, text in texts:
        for label, rx, cs in _MARKETS:
            hit = _scan(re.compile(rx, 0 if cs else re.I), text)
            if hit:
                add("market", label, where, hit)
        for label, rx, cs in _CRYPTO:
            if label == asset:
                continue
            hit = _scan(re.compile(rx, 0 if cs else re.I), text)
            if hit:
                add("asset", label, where, hit)
        hit = _scan(re.compile(_OTHER_CRYPTO[0]), text)
        if hit:
            add("asset", "other crypto", where, hit)
        if where == "claim" or fmt in ("english", "pine"):
            for label, rx in _TF_RX:
                if label == timeframe:
                    continue
                hit = _scan(rx, text)
                if hit:
                    add("timeframe", label, where, hit)
    return {"transplanted": bool(mentioned), "mentioned": mentioned,
            "trialled_on": f"{asset} {timeframe}"}
