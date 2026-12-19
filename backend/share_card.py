"""The link-preview card: a 1200×630 PNG for og:image (descriptive, built from stored numbers).

X, LinkedIn, Facebook, WhatsApp and iMessage do not render SVG link previews, so a shared trial
link needs a raster image. Fonts are bundled (Inter and JetBrains Mono, SIL OFL; licences next to
them) so the card renders the same on any host. A character the font lacks is replaced visibly,
never dropped. Same report in, same bytes out.
"""
from __future__ import annotations

import io
from functools import lru_cache
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

FONTS = Path(__file__).resolve().parent / "assets" / "fonts"
W, H = 1200, 630
PAD = 64
BG_TOP, BG_BOTTOM = (11, 16, 28), (7, 10, 18)
TEXT, TEXT_2, MUTED, FAINT, BLUE = (238, 243, 251), (195, 207, 226), (135, 152, 179), (90, 107, 134), (91, 141, 239)
# the app's verdict colours (frontend/src/styles.css --green/--amber/--red/--slate)
VERDICT_COLOR = {"APPROVED": (34, 160, 107), "NO_BETTER_THAN_PLACEBO": (217, 154, 43),
                 "FAILED_SAFETY": (229, 72, 77), "UNTRIALABLE": (135, 150, 173)}
VERDICT_SHORT = {"APPROVED": "APPROVED", "NO_BETTER_THAN_PLACEBO": "NO BETTER THAN PLACEBO",
                 "FAILED_SAFETY": "FAILED SAFETY", "UNTRIALABLE": "UNTRIALABLE"}
DISCLAIMER = "PLACEBO tests strategies. It does not recommend trades. Test rules, not people."


@lru_cache(maxsize=64)
def _font(family: str, size: int, weight: int) -> ImageFont.FreeTypeFont:
    path = FONTS / ("Inter.ttf" if family == "sans" else "JetBrainsMono.ttf")
    f = ImageFont.truetype(str(path), size)
    try:
        axes = f.get_variation_axes()
        vals = []
        for ax in axes:
            name = ax["name"].decode() if isinstance(ax["name"], bytes) else ax["name"]
            if name.lower().startswith("weight"):
                vals.append(max(ax["minimum"], min(ax["maximum"], weight)))
            elif name.lower().startswith("optical"):
                vals.append(max(ax["minimum"], min(ax["maximum"], size)))
            else:
                vals.append(ax["default"])
        f.set_variation_by_axes(vals)
    except (OSError, AttributeError):  # a FreeType without variation support: default instance
        pass
    return f


def _glyph(font: ImageFont.FreeTypeFont, ch: str) -> tuple:
    """A character's rendered pixels (what actually lands on the card)."""
    left, top, right, bottom = font.getbbox(ch)
    im = Image.new("L", (max(1, right - left) + 2, max(1, bottom - top) + 2))
    ImageDraw.Draw(im).text((1 - left, 1 - top), ch, font=font, fill=255)
    return im.size, im.tobytes()


@lru_cache(maxsize=64)
def _notdef(font: ImageFont.FreeTypeFont) -> tuple:
    return _glyph(font, "\U0010fffd")          # a private-use code point no font maps: the empty box


_COVERED: dict[tuple[int, str], bool] = {}


def safe_text(text: str, font: ImageFont.FreeTypeFont) -> str:
    """Replace characters the font cannot draw (they would render as empty boxes) with "?"."""
    nd = _notdef(font)
    out = []
    for ch in text:
        if ch.isspace():
            out.append(ch)
            continue
        key = (id(font), ch)
        if key not in _COVERED:
            _COVERED[key] = _glyph(font, ch) != nd
        out.append(ch if _COVERED[key] else "?")
    return "".join(out)


def _fit(draw: ImageDraw.ImageDraw, text: str, family: str, size: int, weight: int, max_w: int) -> ImageFont.FreeTypeFont:
    s = size
    while s > 14:
        f = _font(family, s, weight)
        if draw.textlength(safe_text(text, f), font=f) <= max_w:
            return f
        s -= 2
    return _font(family, 14, weight)


def _wrap(draw: ImageDraw.ImageDraw, text: str, font: ImageFont.FreeTypeFont, max_w: int, max_lines: int) -> list[str]:
    words, lines, cur = text.split(), [], ""
    for w in words:
        nxt = f"{cur} {w}".strip()
        if draw.textlength(nxt, font=font) <= max_w:
            cur = nxt
        else:
            if cur:
                lines.append(cur)
            cur = w
    if cur:
        lines.append(cur)
    if len(lines) > max_lines:
        lines = lines[:max_lines]
        last = lines[-1]
        while last and draw.textlength(last + "…", font=font) > max_w:
            last = last[:-1]
        lines[-1] = last.rstrip() + "…"
    return lines


def _text(draw, xy, text, font, fill, anchor="ls"):
    draw.text(xy, safe_text(text, font), font=font, fill=fill, anchor=anchor)


def render_card(report: dict, *, claim: dict | None = None, fingerprint: str | None = None,
                url: str | None = None) -> bytes:
    """`claim` (optional): {"claimed", "label", "note", "net", "post", "bh", "market", "window"} as
    display strings, from the claim check. Without it the card shows the verdict's own evidence."""
    v = report.get("verdict") or {}
    code = v.get("code", "UNTRIALABLE")
    color = VERDICT_COLOR.get(code, MUTED)
    diag = report.get("diagnosis") or v.get("diagnosis") or {}
    img = Image.new("RGB", (W, H), BG_BOTTOM)
    d = ImageDraw.Draw(img)
    for y in range(H):  # quiet vertical gradient, same as the app's ground
        t = y / (H - 1)
        d.line([(0, y), (W, y)], fill=tuple(round(BG_TOP[i] + (BG_BOTTOM[i] - BG_TOP[i]) * t) for i in range(3)))
    d.rectangle([0, 0, W, 7], fill=color)

    _text(d, (PAD, 78), "PLACEBO", _font("sans", 30, 800), TEXT)
    _text(d, (PAD + 172, 78), "a control group for every AI trading strategy", _font("sans", 19, 400), MUTED)

    label = VERDICT_SHORT.get(code, code.replace("_", " "))
    sf = _fit(d, label, "sans", 34, 800, 560)
    lw = d.textlength(safe_text(label, sf), font=sf)
    d.rounded_rectangle([PAD, 112, PAD + lw + 44, 172], radius=12, outline=color, width=3)
    _text(d, (PAD + 22, 154), label, sf, color)
    title = diag.get("title")
    if title:
        tf = _fit(d, title, "sans", 40, 700, W - 2 * PAD - lw - 90)
        _text(d, (PAD + lw + 76, 156), title, tf, TEXT)

    if claim and claim.get("claimed"):
        col_w = (W - 2 * PAD - 60) // 2
        for i, (cap, val, sub, fill) in enumerate((
                ("THE POST", claim["claimed"], f"{claim.get('label', '')}{' · ' + claim['note'] if claim.get('note') else ''}", TEXT),
                ("SAME RULES · REAL FILLS + COSTS", claim.get("net") or "—",
                 " · ".join(x for x in (claim.get("market"), claim.get("window")) if x), color))):
            x = PAD + i * (col_w + 60)
            _text(d, (x, 236), cap, _font("mono", 15, 600), MUTED)
            vf = _fit(d, val, "sans", 96, 800, col_w)
            _text(d, (x, 336), val, vf, fill)
            for j, line in enumerate(_wrap(d, sub, _font("sans", 19, 400), col_w, 2)):
                _text(d, (x, 374 + j * 26), line, _font("sans", 19, 400), TEXT_2)
        extra = "   ·   ".join(x for x in (
            f"as a post would show it: {claim['post']}" if claim.get("post") else None,
            f"buy & hold: {claim['bh']}" if claim.get("bh") else None) if x)
        if extra:
            _text(d, (PAD, 466), extra, _font("sans", 21, 500), MUTED)
    else:
        head = diag.get("headline") or report.get("explanation") or ""
        hf = _font("sans", 26, 400)
        for j, line in enumerate(_wrap(d, safe_text(head, hf), hf, W - 2 * PAD, 4)):
            _text(d, (PAD, 238 + j * 38), line, hf, TEXT_2)
        st = report.get("stats") or {}
        if st.get("placebo_rank") is not None:
            # rank and control sizes only: the headline above already states the percentages
            parts = [f"ranks {st['placebo_rank']} of {st.get('of')} against its AI look-alikes"]
            n_null = (report.get("random_null") or {}).get("n")
            if n_null:
                parts.append(f"{n_null} random-timing controls")
            _text(d, (PAD, 466), "   ·   ".join(parts), _font("sans", 21, 500), MUTED)

    d.line([(PAD, 506), (W - PAD, 506)], fill=(30, 37, 52), width=2)
    if url:
        _text(d, (PAD, 548), url.replace("https://", "").replace("http://", ""), _font("mono", 19, 600), BLUE)
    if fingerprint:
        _text(d, (W - PAD, 548), f"evidence {fingerprint}", _font("mono", 16, 500), FAINT, anchor="rs")
    _text(d, (PAD, 588), DISCLAIMER, _font("sans", 16, 400), FAINT)

    buf = io.BytesIO()
    img.save(buf, format="PNG", optimize=True)
    return buf.getvalue()


# ----------------------------------------------------------------------------- display strings
def pct(v: float | None, signed: bool = True) -> str | None:
    """Same rules as the frontend's pp(): ×100 values, 0 decimals from 100, a real minus sign."""
    if v is None:
        return None
    a = abs(float(v))
    s = f"{a:,.0f}" if a >= 100 else f"{a:,.1f}"
    sign = ("+" if v > 0 else "−" if v < 0 else "") if signed else ("−" if v < 0 else "")
    return f"{sign}{s}%"


def claimed_str(metric: str, value: float) -> str:
    """The post's number as entered (never rounded)."""
    t = f"{abs(value):,.6f}".rstrip("0").rstrip(".")
    if metric in ("profit_factor", "sharpe"):
        return ("−" if value < 0 else "") + t
    if metric == "win_rate_pct":
        return f"{t}%"
    return ("+" if value > 0 else "−" if value < 0 else "") + t + "%"


def metric_str(metric: str, v: float | None) -> str | None:
    if v is None:
        return None
    if metric in ("profit_factor", "sharpe"):
        return f"{'−' if v < 0 else ''}{abs(v):.2f}"
    return pct(v, signed=metric != "win_rate_pct")


METRIC_LABEL = {"total_return_pct": "total return", "monthly_return_pct": "monthly return",
                "win_rate_pct": "win rate", "profit_factor": "profit factor", "sharpe": "Sharpe ratio"}


def claim_display(report: dict, decomp: dict | None) -> dict | None:
    """Display strings for a trial filed with a claim; None without a claim or a usable re-run."""
    c = (report.get("input") or {}).get("claim") or {}
    metric, value = c.get("metric"), c.get("value")
    if not metric or value is None:
        return None
    steps = {s["id"]: s for s in ((decomp or {}).get("steps") or [])} if (decomp or {}).get("available") else {}
    net = steps.get("net", {}).get(metric)
    if net is None and metric == "total_return_pct" and (report.get("candidate") or {}).get("total_return") is not None:
        net = report["candidate"]["total_return"] * 100.0      # the re-run reproduces this exactly
    bh = ((decomp or {}).get("benchmarks") or {}).get("buy_hold", {}).get("total_return_pct") if steps else None
    data = report.get("data") or {}
    years = (str(data.get("range_start", ""))[:4], str(data.get("range_end", ""))[:4])
    inp = report.get("input") or {}
    return {
        "claimed": claimed_str(metric, float(value)), "label": METRIC_LABEL.get(metric, metric),
        "note": c.get("note"), "net": metric_str(metric, net),
        "post": metric_str(metric, steps.get("post_style", {}).get(metric)) if steps else None,
        "bh": pct(bh) if metric == "total_return_pct" else None,
        "market": f"{str(inp.get('asset', '')).replace('USDT', '')} {inp.get('timeframe', '')}".strip(),
        "window": (years[0] if years[0] == years[1] else f"{years[0]}–{years[1]}") if all(years) else None,
    }
