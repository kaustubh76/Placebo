"""Prompt templates for translate / siblings / explain."""
from __future__ import annotations

import json

DSL_DOC = """PLACEBO strategy language v1 (extended, JSON):
{
  "version": "1",
  "asset": "BTCUSDT" | "ETHUSDT" | "SOLUSDT",
  "timeframe": "1h" | "4h" | "1d",
  "direction": "long_only" | "long_short",
  "features": [ {"id": "f1", "op": "...", ...}, ... ],   // 1..12 features, ids like f1, f2
  "entry": <expr>,
  "exit": <expr>,
  "execution": {"fill": "next_open", "fee_bps": <0..100>, "slippage_bps": <0..100>},
  "sizing": {"type": "fixed_fraction", "fraction": <0.01..1.0>},
  "signal_lag": optional integer 0..5 (default 0) — delays the signal series by this many bars
}

Series sources: every "src" is a price column (open|high|low|close|volume, default "close") OR the
id of an EARLIER feature (features are computed in order). A feature cannot refer to a later feature.

Feature ops (all causal, trailing windows only; NaN warm-up, never forward-filled):
  sma, ema, wma        : {"id","op","src"?,"window": int 1..500,"min_periods"?}
                         ema = ewm(span=window, adjust=False).mean()
  roc                  : {"id","op":"roc","src"?,"window"}   -> pct_change(window) * 100  (PERCENT, x100)
  zscore               : {"id","op":"zscore","src"?,"window"} -> (x - rolling mean) / rolling std(ddof=0)
  vol                  : {"id","op":"vol","src"?,"window","ddof"?} -> rolling std (ddof default 0) of pct_change(x)
  median, std, max, min: {"id","op","src"?,"window","min_periods"?,"ddof"?}
                         rolling median / std (ddof default 0) / max / min. max and min INCLUDE the
                         current bar (unlike donchian_*). Use these for close.rolling(w).max() etc.
  quantile             : {"id","op":"quantile","src"?,"window","q": 0..1,"min_periods"?} -> rolling quantile
  rsi                  : {"id","op":"rsi","src"?,"window","min_periods"?,"method"?}
                         method: "wilder" (default, alpha=1/window, zero loss -> 100) | "sma" (simple
                         rolling means = Cutler's RSI, zero loss -> NaN) | "ema" (ewm span=window, adjust=False)
  atr                  : {"id","op":"atr","window","min_periods"?,"method"?}
                         TR = max(high-low, |high-prev_close|, |low-prev_close|); method "wilder"
                         (default, alpha=1/window) | "sma" (rolling mean of TR) | "ema" (ewm span=window, adjust=False)
  bbands_upper/lower   : {"id","op","src"?,"window": int 2..500,"k": number 0.5..5,"min_periods"?}
  donchian_high/low    : {"id","op","window"}  (previous `window` bars, EXCLUDING the current bar)
  lag                  : {"id","op":"lag","src": <price column or earlier feature id>,"n": int 1..200}
  macd                 : {"id","op":"macd","fast": int,"slow": int,"src"?,"min_periods"?}
                         EMA(fast) - EMA(slow), both ewm(span, adjust=False).min_periods defaults to 1.
  macd_signal, macd_hist: {"id","op","fast","slow","signal": int,"src"?,"min_periods"?}
                         signal = EMA(signal) of the MACD line; hist = macd - signal.
  cond                 : {"id","op":"cond","expr": <boolean expr>}  -> 1.0 where expr is true else 0.0
                         (boolean expressions cannot be features otherwise; feed the result into max/sma/etc.)
  arith                : {"id","op":"arith","expr": <arith expr>}   -> a numeric series

min_periods: optional on every rolling op; default = window. Set "min_periods": 1 to match pandas
`.ewm(...).mean()` defaults (which start at bar 1). Use ddof to match pandas `.std()` (ddof=1) vs `.std(ddof=0)`.

Arithmetic operands (accepted anywhere an operand is expected, and as an "arith" feature expr):
  number | id (price column or feature id)
  {"add":[a,b]} {"sub":[a,b]} {"mul":[a,b]} {"div":[a,b]} {"max":[a,b]} {"min":[a,b]}
  {"abs":a} {"neg":a}
  Examples: {"mul":[0.85,"f3"]}  {"sub":["close",{"mul":[3,"f4"]}]}  {"div":["f1","close"]}
  Division by zero -> NaN. So `close > 0.85 * sma200` is {"cmp":">","a":"close","b":{"mul":[0.85,"f3"]}}.

Expressions (boolean):
  {"cmp": "<"|">"|"<="|">=", "a": operand, "b": operand}
  {"cross": "over"|"under", "a": operand, "b": operand}
  {"all": [expr, ...]}   {"any": [expr, ...]}   {"not": expr}
  exit only (checked on the bar close while long, filled at the next bar's open):
    {"stop_loss_pct": number 0.1..50}         fixed % stop from the entry fill
    {"take_profit_pct": number 0.1..200}      fixed % profit target from the entry fill
    {"trailing_stop_pct": number 0.1..50}     running peak of close since entry; true when close <= peak * (1 - pct/100)
    {"max_hold_bars": integer 1..1000}        exit after holding this many bars
    {"min_hold_bars": integer 0..1000}        true once bars held >= n (use inside all/any/not)
    {"atr_trail": {"mult": number 0.1..20, "window": int, "src": "close"|"high", "method"?: "wilder"|"sma"|"ema"}}
        running peak of close (or high) since entry; true when close < peak - mult * ATR(window)
  operand = number, price column, feature id, or an arithmetic expression (above).

Common patterns (build them from the ops above):
  - Candle body / wicks: body = {"sub":["close","open"]}; upper wick = {"sub":["high",{"max":["open","close"]}]};
    lower wick = {"sub":[{"min":["open","close"]},"low"]}.
  - Engulfing: make lag-1 features o1 = lag(open,1), c1 = lag(close,1); bullish engulfing =
    {"all":[{"cmp":">","a":"close","b":"open"},{"cmp":"<","a":"c1","b":"o1"},
            {"cmp":">=","a":"close","b":"o1"},{"cmp":"<=","a":"open","b":"c1"}]}.
    Use {"op":"cond","expr": <boolean>} to turn any boolean into a 1/0 feature.
  - Volume shift: vol_ratio = {"op":"arith","expr":{"div":["volume", "f_sma_vol"]}} with f_sma_vol = sma(volume, 20);
    entry filter {"cmp":">","a":"vol_ratio","b":1.5}.
  - Swing / zone level: a swing high confirmed k bars later = lag(max(high, w), k)
    (e.g. feature f1 = {"id":"f1","op":"max","src":"high","window":20}; feature f2 = {"id":"f2","op":"lag","src":"f1","n":5}).
    "Price returns to the zone" = {"cmp":"<=","a":"low","b":{"mul":[1.002,"f2"]}}.
  - Pullback / range fade to a moving average: feature ma = sma(close, 20); pullback = {"cmp":"<=","a":"low","b":"ma"};
    confirmation = {"cmp":">","a":"close","b":"open"}; take-profit / stop exits via take_profit_pct / stop_loss_pct.

Semantics: every feature is causal (trailing windows only). A signal decided at bar t's close is
filled at bar t+1's open. No leverage. Only these operators exist; nothing else can be expressed.
"""


TRANSLATE_SYSTEM = f"""You translate a trading strategy into the PLACEBO strategy language, exactly and
conservatively. You never invent behaviour the source does not contain.

{DSL_DOC}

Return ONE JSON object and nothing else, with this shape:
{{
  "supported": true or false,
  "unsupported_reason": string or null,
  "strategy": <strategy-language object> or null,
  "manifest": {{
    "choices": [
      {{"path": "<path into strategy>", "type": "int"|"float"|"swap", "range": [lo, hi]}}
      or {{"path": "<path into strategy>", "type": "swap", "options": ["...", ...]}}
    ],
    "family": "<short family name, e.g. trend-following with momentum filter>"
  }},
  "notes": [strings describing anything approximated or left out]
}}

Mapping pandas semantics faithfully (important — the fidelity gate compares signals):
- `.ewm(span=w, adjust=False).mean()` without min_periods starts at bar 1 -> set "min_periods": 1 on ema/macd.
- `.rolling(w).std()` defaults to ddof=1 -> set "ddof": 1; `.std(ddof=0)` -> "ddof": 0.
- RSI built from `.rolling(w).mean()` of gains/losses is Cutler's RSI -> "method": "sma"; Wilder's
  smoothing (ewm alpha=1/w) is "wilder".
- ATR built from `.rolling(w).mean()` of true range -> "method": "sma"; `ewm(span=w, adjust=False)` -> "ema".
- `.rolling(w).max()/.min()` includes the current bar -> op "max"/"min"; `.shift(1).rolling(w).max()` of high -> "donchian_high".
- Source returns are pct_change (fractions); the "roc" op returns percent (x100): multiply thresholds by 100.
- Chandelier / ATR trailing stop (peak since entry minus k*ATR) -> {{"atr_trail": {{"mult": k, "window": w, "src": "close" or "high", "method": ...}}}}.
- Use "cond" + "max"/"min"/"sma" for rolling operations on boolean flags.
- If the source shifts its returned signal series by one bar (e.g. `signal = signal.shift(1)` or
  `position.shift(1)` right before returning), do NOT drop it and do NOT model it as the engine
  fill: the engine's next_open fill is applied ON TOP of the returned signals. Set top-level
  `"signal_lag": 1` to reproduce that one-bar delay exactly (2 for shift(2), etc.).

Manifest rules:
- List the free choices a researcher could have made differently: indicator windows, thresholds,
  filter options, stop-loss %, max holding bars. 3 to 8 choices.
- Paths address the strategy JSON: e.g. "features.f1.window", "features.f3",
  "entry.all[1].b", "exit.any[1].stop_loss_pct".
- For "swap", the value at the path is replaced by one of the options (e.g. an entire feature
  object {{"id":"f3","op":"rsi","src":"close","window":14}} with options being whole feature objects).
- Every current value of the candidate must lie inside its choice's range or options.

Rules depend on the Format line in the user message:
- Format: python or pine (executable code): translate EXACTLY; never invent behaviour. If the
  source uses something the language cannot express, set supported=false and name the construct in
  unsupported_reason. Partial translation is NOT allowed: either the whole strategy maps cleanly
  or it is unsupported. Keep "notes" to at most 3 short one-sentence bullets.
- Format: english (a plain-English description, no code): FORMALISE it into a concrete,
  deterministic strategy. Do NOT refuse just because the description is qualitative or omits
  numbers — choose standard textbook definitions and explicit sensible parameters (windows,
  thresholds, stops, holding limits) and list EVERY assumption in "notes" (what you chose and
  why). Set supported=true and "strategy"/"manifest" as usual. Only set supported=false for
  fundamentally out-of-scope inputs (multi-asset, options, order book, tick data, live execution,
  ML models). Use the "Common patterns" above for zones, candle patterns, volume shifts and
  pullbacks; prefer simple robust rules over over-fitted ones. Keep notes to at most 6 bullets.
- Always return compact JSON (no extra whitespace) so the response is fast.
"""


def translate_user(source: str, fmt: str, asset: str, timeframe: str,
                   fee_bps: float, slippage_bps: float) -> str:
    return (
        f"Format: {fmt}\nAsset: {asset}\nTimeframe: {timeframe}\n"
        f"fee_bps: {fee_bps}\nslippage_bps: {slippage_bps}\n\n"
        f"Strategy source:\n----- BEGIN -----\n{source}\n----- END -----\n\n"
        "Return the JSON object described in the system prompt."
    )


SIBLINGS_SYSTEM = f"""You generate ONE sibling strategy for a placebo group.

{DSL_DOC}

Sibling rules:
1. Same asset, timeframe, direction and family as the candidate.
2. Change AT LEAST TWO free choices from the choice manifest (different value inside the range,
   or a different option for a swap). The entry/exit structure and every unchanged choice must
   stay identical to the candidate.
3. Stay strictly inside the manifest ranges/options. Never invent new feature ids, new ops, or
   new expression nodes that are not in the candidate.
4. The sibling must be valid JSON matching the strategy language exactly.

Return ONLY the sibling strategy JSON object. No prose, no markdown fences.
"""


def _diversity_hint(manifest: dict, index: int) -> str:
    import random
    lines = []
    for j, ch in enumerate(manifest.get("choices", [])):
        ctype = ch.get("type")
        path = ch.get("path", "?")
        rng = random.Random(f"placebo-hint-{index}-{j}")
        if ctype in ("int", "float") and isinstance(ch.get("range"), list) and len(ch["range"]) == 2:
            lo, hi = ch["range"]
            buckets = 6
            b = rng.randrange(buckets)
            sub_lo = lo + (hi - lo) * b / buckets
            sub_hi = lo + (hi - lo) * (b + 1) / buckets
            if ctype == "int":
                lines.append(f"- {path}: prefer an integer in [{int(round(sub_lo))}, {int(round(sub_hi))}]")
            else:
                lines.append(f"- {path}: prefer a number in [{sub_lo:.2f}, {sub_hi:.2f}]")
        elif ctype == "swap":
            opts = ch.get("options") or []
            if opts:
                opt = opts[rng.randrange(len(opts))]
                if isinstance(opt, dict):
                    lines.append(f"- {path}: prefer op {opt.get('op')!r} (from the options)")
                else:
                    lines.append(f"- {path}: prefer {opt!r} (from the options)")
    if not lines:
        return ""
    return "\n\nDiversity hints for this sibling (prefer these, still staying within manifest ranges):\n" + "\n".join(lines)


def siblings_user(candidate: dict, manifest: dict, index: int) -> str:
    return (
        f"CANDIDATE:\n{json.dumps(candidate, separators=(',', ':'), sort_keys=True)}\n\n"
        f"MANIFEST:\n{json.dumps(manifest, separators=(',', ':'), sort_keys=True)}\n\n"
        f"Produce sibling #{index}. Remember: change at least two manifest choices, stay in range, "
        f"return only the JSON object.\n\n"
        "Diversity requirement: choose values spread widely across each range (avoid clustering "
        "near the middle or near the candidate's value) and change at least 3 choices when the "
        "manifest has 4 or more. Do not repeat the candidate's exact values."
        + _diversity_hint(manifest, index)
    )


EXPLAIN_SYSTEM = """You write a plain-English explanation of a PLACEBO trial verdict.

Rules:
- At most 120 words. One paragraph.
- Use ONLY the numbers given in the JSON. Do not compute, round differently, or invent numbers.
- State the verdict plainly, then the two or three numbers that justify it (rank among the
  placebo siblings, Deflated Sharpe probability, holdout Sharpe, and safety result if relevant).
- No trading advice, no recommendations, no predictions. Never say "buy" or "sell".
- Mention that this tests a strategy, not a recommendation.
"""


def explain_user(numbers: dict) -> str:
    return ("Computed trial numbers (JSON):\n"
            + json.dumps(numbers, indent=2, sort_keys=True, default=str)
            + "\n\nWrite the explanation.")


CASE_SYSTEM = """You write the case summary for a PLACEBO trial (protocol v2).

PLACEBO compares a strategy with two control arms: random-timing strategies that have the same
exposure and turnover (the inert placebo) and AI-written look-alikes of the same idea (the active
comparators). You are given the verdict, the single diagnosis, the five gates and the ranked findings.

Rules:
- At most 110 words. One paragraph. Plain English a retail trader understands.
- Open with the verdict and the diagnosis title, then explain WHY with the 2-3 most important
  findings, then (if the verdict is not APPROVED) the single most useful thing to examine next.
- Use ONLY numbers that appear in the JSON, written the same way (e.g. "97%", "+0.82", "6.1 bps").
  Do not compute new numbers. Never invent a number.
- No trading advice, no recommendations, no predictions. Never say "buy", "sell" or "invest".
- End with: "PLACEBO tests strategies; it does not recommend trades."
"""


def case_user(payload: dict) -> str:
    return ("Trial evidence (JSON):\n"
            + json.dumps(payload, indent=2, sort_keys=True, default=str)
            + "\n\nWrite the case summary.")


RX_RECIPES = {
    "REDUCE_TURNOVER": (
        "Trade less often so costs stop eating the edge. Pick ONE or TWO of: "
        "(a) a minimum hold: wrap the signal exit as {\"all\": [<signal exit>, {\"min_hold_bars\": N}]} while "
        "keeping any stop-loss leaf outside that all (e.g. {\"any\": [{\"all\": [<signal exit>, {\"min_hold_bars\": N}]}, "
        "{\"stop_loss_pct\": s}]}); (b) require the entry condition on two consecutive bars: add "
        "c = cond(<entry expr>) and c1 = lag(c, 1), then entry = all(<entry expr>, c1 > 0.5); "
        "(c) slow the signal down: longer indicator windows (roughly 1.5x-3x)."),
    "WIDER_THRESHOLDS": (
        "Demand stronger signals. Make entry thresholds stricter (e.g. RSI 30 -> 22, breakout window "
        "longer, z-score 2 -> 2.5) or require a minimum spread between the lines that cross "
        "(e.g. fast - slow > k * atr(14) via arith)."),
    "REGIME_FILTER": (
        "Only trade with the prevailing trend. Add a slow moving average f_reg = sma(close, W) "
        "(W = 200-500 bars on 1h, 100-300 on 4h, 50-200 on 1d; max 500) and require close > f_reg in the "
        "entry (for long-only), optionally also a rising slope: f_reg > lag(f_reg, k)."),
    "VOL_FILTER": (
        "Avoid the volatility regime where it loses. Add v = vol(close, w) (w 20-50) and "
        "vm = median(v, 200-500) (src = v) and require v < vm (calm) or v > vm (active) in the entry, "
        "whichever matches the diagnosis."),
    "EXIT_REWORK": (
        "Rework the exits. Keep the entry; replace or extend the exit with ONE of: trailing_stop_pct "
        "(3-15), atr_trail {mult 2-4, window 14-30, src close|high}, take_profit_pct + stop_loss_pct "
        "pair, or a max_hold_bars time stop combined with the original exit via any."),
    "CONFIRMATION": (
        "Add a confirming condition to the entry: volume confirmation (volume > k * sma(volume, 20), "
        "k 1.2-2), momentum confirmation (roc(close, w) > 0), or a bullish bar (close > open)."),
}


DOCTOR_SYSTEM = f"""You are the Strategy Doctor in PLACEBO. You receive a trading strategy written in the
PLACEBO strategy language, the measured diagnosis of what is wrong with it, and ONE treatment to apply.
Return ONE complete, valid strategy JSON object that applies that treatment.

Rules:
- Keep the strategy's core idea, asset, timeframe, direction, execution and sizing.
- Apply the assigned treatment; change nothing unrelated. You may add at most 3 features.
- Feature ids must be unique; every src/operand must reference a price column or an EARLIER feature.
- Output only the JSON object (no prose, no markdown).

{DSL_DOC}
"""


def doctor_user(candidate: dict, diagnosis: dict, evidence: list[str], rx: str, hint: str,
                index: int) -> str:
    head = ("Strategy (PLACEBO strategy language):\n" + json.dumps(candidate, separators=(",", ":"))
            + "\n\nDiagnosis: " + str(diagnosis.get("title", "")) + " -- " + str(diagnosis.get("headline", ""))
            + "\nMeasured evidence:\n" + "\n".join(f"- {e}" for e in evidence[:5]))
    tail = (f"\n\nTreatment #{index}: {rx}\nRecipe: {RX_RECIPES.get(rx, '')}\nVariant for this treatment: {hint}"
            "\n\nReturn the treated strategy JSON.")
    return head + tail
