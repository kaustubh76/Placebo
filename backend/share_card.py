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
# paper and ink, as in the app's dossier (frontend/src/theme.css --paper*, --ink-*)
PAPER = (246, 242, 234)
INK, INK_2, MUTED, FAINT = (27, 26, 23), (61, 58, 51), (98, 93, 84), (141, 134, 122)
RULE = (215, 211, 204)
LINK = (47, 74, 120)
VERDICT_COLOR = {"APPROVED": (29, 107, 71), "NO_BETTER_THAN_PLACEBO": (143, 90, 15),
                 "FAILED_SAFETY": (168, 38, 31), "UNTRIALABLE": (79, 89, 103)}
SAFETY_RULE_WORDS = {"same_bar_fill": "Same-bar fill"}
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


def _tracked(draw, xy, text, font, fill, tracking: float):
    """Small capitals with letter spacing (PIL has none): one glyph at a time."""
    x, y = xy
    for ch in safe_text(text, font):
        draw.text((x, y), ch, font=font, fill=fill, anchor="ls")
        x += draw.textlength(ch, font=font) + tracking
    return x


def _stamp(label: str, color: tuple, seed: int) -> Image.Image:
    """The verdict pressed in ink: double border, kicker, label; a fixed speckle (seeded, so the
    same report draws the same bytes), then rotated like a hand stamp."""
    lf = _font("sans", 34, 800)
    probe = ImageDraw.Draw(Image.new("L", (1, 1)))
    while lf.size > 18 and probe.textlength(label, font=lf) > 470:
        lf = _font("sans", lf.size - 2, 800)
    lw = int(probe.textlength(safe_text(label, lf), font=lf))
    w, h = lw + 76, 128
    im = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    ink = color + (255,)
    d.rounded_rectangle([2, 2, w - 3, h - 3], radius=14, outline=ink, width=4)
    d.rounded_rectangle([10, 10, w - 11, h - 11], radius=9, outline=ink, width=2)
    kf = _font("sans", 13, 700)
    kicker = "PLACEBO  ·  VERDICT"
    kw = sum(probe.textlength(c, font=kf) + 3 for c in kicker) - 3
    _tracked(d, ((w - kw) / 2, 40), kicker, kf, ink, 3)
    _text(d, (w / 2, 86), label, lf, ink, anchor="ms")
    d.line([(34, 100), (w - 34, 100)], fill=color + (150,), width=2)
    # speckle: tiny gaps in the ink, deterministic
    rnd = seed or 1
    px = im.load()
    for _ in range(int(w * h * 0.018)):
        rnd = (rnd * 1103515245 + 12345) & 0x7FFFFFFF
        x = rnd % w
        rnd = (rnd * 1103515245 + 12345) & 0x7FFFFFFF
        y = rnd % h
        r, g, b, a = px[x, y]
        if a:
            px[x, y] = (r, g, b, int(a * 0.35))
    return im.rotate(4, resample=Image.BICUBIC, expand=True)


def render_card(report: dict, *, claim: dict | None = None, fingerprint: str | None = None,
                url: str | None = None) -> bytes:
    """`claim` (optional): {"claimed", "label", "note", "net", "post", "bh", "market", "window"} as
    display strings, from the claim check. Without it the card shows the verdict's own evidence.
    Printed like the app's dossier: paper, ink, a stamp."""
    v = report.get("verdict") or {}
    code = v.get("code", "UNTRIALABLE")
    color = VERDICT_COLOR.get(code, MUTED)
    diag = report.get("diagnosis") or v.get("diagnosis") or {}
    img = Image.new("RGB", (W, H), PAPER)
    d = ImageDraw.Draw(img)
    d.rectangle([22, 22, W - 23, H - 23], outline=RULE, width=1)

    # masthead: the journal line and one rule of ink
    _tracked(d, (PAD, 84), "PLACEBO  ·  TRIAL DOSSIER", _font("sans", 17, 700), INK, 3.2)
    _text(d, (W - PAD, 84), "a control group for trading strategies", _font("sans", 17, 400), MUTED, anchor="rs")
    d.rectangle([PAD, 100, W - PAD, 102], fill=INK)

    label = VERDICT_SHORT.get(code, code.replace("_", " "))
    seed = sum(ord(c) for c in (report.get("trial_id") or code)) * 2654435761 % 2**31
    stamp = _stamp(label, color, seed)
    img.paste(stamp, (PAD - 6, 128), stamp)
    right = PAD + stamp.width + 28
    title = diag.get("title")
    if title:
        _tracked(d, (right, 160), "DIAGNOSIS", _font("sans", 14, 700), color, 2.4)
        tf = _fit(d, title, "sans", 46, 650, W - PAD - right)
        _text(d, (right, 214), title, tf, INK)
        head = diag.get("headline") or ""
        if head and not (claim and claim.get("claimed")):
            hf = _font("sans", 20, 400)
            for j, line in enumerate(_wrap(d, safe_text(head, hf), hf, W - PAD - right, 3)):
                _text(d, (right, 252 + j * 28), line, hf, INK_2)

    if claim and claim.get("claimed"):
        col_w = (W - 2 * PAD - 60) // 2
        top = 336
        d.line([(PAD, top - 22), (W - PAD, top - 22)], fill=RULE, width=1)
        # under the measured number: where it was measured, then (when the re-run gave them) the
        # post-style figure and buy & hold — two lines per column at most, so nothing collides
        extra = " · ".join(x for x in (
            f"as a post would show it {claim['post']}" if claim.get("post") else None,
            f"buy & hold {claim['bh']}" if claim.get("bh") else None) if x)
        where = " · ".join(x for x in (claim.get("market"), claim.get("window")) if x)
        for i, (cap, val, lines, fill) in enumerate((
                ("THE POST CLAIMED", claim["claimed"],
                 [f"{claim.get('label', '')}{' · ' + claim['note'] if claim.get('note') else ''}"], INK),
                ("SAME RULES · REAL FILLS + COSTS", claim.get("net") or "—", [where, extra], color))):
            x = PAD + i * (col_w + 60)
            _tracked(d, (x, top + 14), cap, _font("sans", 13, 700), MUTED, 2)
            vf = _fit(d, val, "sans", 80, 750, col_w)
            _text(d, (x, top + 96), val, vf, fill)
            sf = _font("sans", 18, 400)
            wrapped = [w for text in lines if text for w in _wrap(d, text, sf, col_w, 2)][:2]
            for j, line in enumerate(wrapped):
                _text(d, (x, top + 128 + j * 24), line, sf, INK_2)
    elif code == "FAILED_SAFETY" and ((report.get("safety") or {}).get("first_diff") or {}).get("rule"):
        fd = report["safety"]["first_diff"]
        d.line([(PAD, 392), (W - PAD, 392)], fill=RULE, width=1)
        where = f"CAUGHT ON LINE {fd['line']}" if fd.get("line") else "CAUGHT"
        _tracked(d, (PAD, 432), where, _font("sans", 14, 700), color, 2.4)
        rule = SAFETY_RULE_WORDS.get(fd["rule"]) or str(fd["rule"]).replace("_", " ").capitalize()
        _text(d, (PAD, 476), rule, _font("sans", 30, 650), INK)
        if fd.get("reason"):
            rx = PAD + int(d.textlength(safe_text(rule, _font("sans", 30, 650)), font=_font("sans", 30, 650))) + 24
            rf = _font("sans", 18, 400)
            for j, line in enumerate(_wrap(d, safe_text(str(fd["reason"]), rf), rf, W - PAD - rx, 2)):
                _text(d, (rx, 462 + j * 24), line, rf, INK_2)
    else:
        st = report.get("stats") or {}
        if st.get("placebo_rank") is not None:
            # rank and control sizes only: the headline above already states the percentages
            parts = [f"ranks {st['placebo_rank']} of {st.get('of')} against its AI look-alikes"]
            n_null = (report.get("random_null") or {}).get("n")
            if n_null:
                parts.append(f"{n_null} random-timing controls")
            d.line([(PAD, 392), (W - PAD, 392)], fill=RULE, width=1)
            _text(d, (PAD, 440), "   ·   ".join(parts), _font("sans", 22, 500), INK_2)

    d.line([(PAD, 528), (W - PAD, 528)], fill=RULE, width=1)
    if url:
        _text(d, (PAD, 566), url.replace("https://", "").replace("http://", ""), _font("mono", 19, 600), LINK)
    if fingerprint:
        _text(d, (W - PAD, 566), f"evidence {fingerprint}", _font("mono", 16, 500), FAINT, anchor="rs")
    _text(d, (PAD, 598), DISCLAIMER, _font("sans", 15, 400), MUTED)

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
