import { VERDICT_META, safetyRuleWords, verdictColor, verdictShort } from "../format";
import type { ClaimCheck, TrialReport } from "../types";
import { claimedValue, filedClaim, measuredNet, metricLabel, metricValue, pp } from "./ClaimPanels";

/* One share model feeds both the post caption and the 1080×1350 card, so the words someone pastes
   and the picture they post can never disagree. Test rules, never people: no creator names. */

export interface ShareModel {
  verdict: string;
  color: string;
  /** the verdict's printing ink, for the paper card */
  ink: string;
  trialId: string;
  diagnosis: string | null;
  headline: string | null;
  market: string;
  window: string | null;
  claim: { claimed: string; label: string; note: string | null; net: string | null; post: string | null; bh: string | null } | null;
  stats: { rank: string; random: string | null; dsr: string | null } | null;
  /** what a safety failure was caught on (stored with the report) */
  safety: { rule: string; line: number | null; reason: string | null } | null;
  fingerprint: string | null;
  url: string;
  disclaimer: string;
}

function years(report: TrialReport): string | null {
  const a = report.data?.range_start?.slice(0, 4);
  const b = report.data?.range_end?.slice(0, 4);
  return a && b ? (a === b ? a : `${a}–${b}`) : null;
}

/** The verdict inks the paper card prints with (theme.css --ink-*). */
const VERDICT_INK: Record<string, string> = {
  APPROVED: "var(--ink-green)",
  NO_BETTER_THAN_PLACEBO: "var(--ink-amber)",
  FAILED_SAFETY: "var(--ink-red)",
  UNTRIALABLE: "var(--ink-slate)",
};

/** Canvas cannot read CSS variables: resolve "var(--amber)" to its value on :root. */
function resolveColor(c: string): string {
  const m = /^var\((--[\w-]+)\)$/.exec(c.trim());
  if (!m || typeof document === "undefined") return c;
  return getComputedStyle(document.documentElement).getPropertyValue(m[1]).trim() || "#8798b3";
}

export function shareModel(report: TrialReport, trialId: string, res: ClaimCheck | null): ShareModel {
  const code = report.verdict?.code ?? "UNTRIALABLE";
  const diag = report.diagnosis ?? report.verdict?.diagnosis ?? null;
  const c = filedClaim(report);
  const st = report.stats;
  let claim: ShareModel["claim"] = null;
  if (c) {
    const net = measuredNet(report, res, c.metric);
    const post = res?.steps?.find((s) => s.id === "post_style")?.[c.metric] as number | null | undefined;
    const bh = c.metric === "total_return_pct" ? res?.benchmarks?.buy_hold.total_return_pct : null;
    claim = {
      claimed: claimedValue(c.metric, c.value),
      label: metricLabel(c.metric),
      note: c.note ?? null,
      net: net === null ? null : metricValue(c.metric, net),
      post: post === null || post === undefined ? null : metricValue(c.metric, post),
      bh: bh === null || bh === undefined ? null : pp(bh),
    };
  }
  return {
    verdict: VERDICT_META[code]?.short ?? verdictShort(code),
    color: resolveColor(verdictColor(code)),
    ink: resolveColor(VERDICT_INK[code] ?? "var(--ink-slate)"),
    trialId,
    diagnosis: diag?.title ?? null,
    headline: diag?.headline ?? null,
    market: `${(report.input?.asset ?? "").replace("USDT", "")} ${report.input?.timeframe ?? ""}`.trim(),
    window: years(report),
    claim,
    // rank and control sizes only: the diagnosis headline already states the percentages, and a
    // second rounding of the same number on one card would contradict it
    stats: st
      ? {
          rank: `ranks ${st.placebo_rank} of ${st.of} against its AI look-alikes`,
          random: report.random_null?.n ? `${report.random_null.n} random-timing controls with the same exposure` : null,
          dsr: null,
        }
      : null,
    safety:
      code === "FAILED_SAFETY" && report.safety?.first_diff
        ? {
            rule: safetyRuleWords(report.safety.first_diff.rule) ?? "Look-ahead",
            line: report.safety.first_diff.line ?? null,
            reason: report.safety.first_diff.reason ?? null,
          }
        : null,
    fingerprint: report.derived?.fingerprint?.short ?? null,
    url: `${window.location.origin}/trial/${trialId}`,
    disclaimer: "PLACEBO tests strategies. It does not recommend trades. Past performance does not predict future results.",
  };
}

/** The ready-to-paste post. */
export function postCaption(m: ShareModel): string {
  const lines: string[] = [];
  if (m.claim) {
    lines.push(`The post: ${m.claim.claimed} ${m.claim.label}${m.claim.note ? ` (${m.claim.note})` : ""}.`);
    const parts = [
      m.claim.post ? `${m.claim.post} as a post would show it` : null,
      m.claim.net ? `${m.claim.net} with real fills and costs` : null,
    ].filter(Boolean);
    if (parts.length) lines.push(`Same rules on ${m.market}${m.window ? `, ${m.window}` : ""}: ${parts.join(" → ")}.${m.claim.bh ? ` Buy & hold: ${m.claim.bh}.` : ""}`);
  }
  lines.push(`PLACEBO verdict: ${m.verdict}${m.diagnosis ? ` · ${m.diagnosis}` : ""}.`);
  if (!m.claim && m.headline) lines.push(m.headline);
  lines.push("Test rules, not people. Put your own on trial:");
  lines.push(m.url);
  lines.push(m.disclaimer);
  return lines.join("\n");
}

// ----------------------------------------------------------------------------- the card
const W = 1080;
const H = 1350;
const SANS = `"Geist Variable", -apple-system, BlinkMacSystemFont, "SF Pro Display", Inter, "Segoe UI", Roboto, sans-serif`;
const SERIF = `"Instrument Serif", "Iowan Old Style", Georgia, serif`;
const MONO = `"Geist Mono Variable", ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace`;
// paper and ink, as in the dossier (theme.css)
const PAPER = "#f6f2ea";
const INK = "#1b1a17";
const INK_2 = "#3d3a33";
const MUTED = "#625d54";
const RULE = "rgba(27, 26, 23, 0.16)";
const LINK = "#2f4a78";

function wrap(ctx: CanvasRenderingContext2D, text: string, maxW: number, maxLines: number): string[] {
  const words = text.split(/\s+/);
  const out: string[] = [];
  let line = "";
  for (const w of words) {
    const next = line ? `${line} ${w}` : w;
    if (ctx.measureText(next).width <= maxW) line = next;
    else {
      if (line) out.push(line);
      line = w;
    }
    if (out.length === maxLines) break;
  }
  if (out.length < maxLines && line) out.push(line);
  if (out.length === maxLines && words.join(" ") !== out.join(" ")) {
    let last = out[maxLines - 1];
    while (last.length && ctx.measureText(`${last}…`).width > maxW) last = last.slice(0, -1);
    out[maxLines - 1] = `${last.trimEnd()}…`;
  }
  return out;
}

/** Fit one line by shrinking the font (never by cutting a number). */
function fitFont(ctx: CanvasRenderingContext2D, text: string, weight: number, size: number, maxW: number, family = SANS) {
  let s = size;
  ctx.font = `${weight} ${s}px ${family}`;
  while (s > 18 && ctx.measureText(text).width > maxW) {
    s -= 2;
    ctx.font = `${weight} ${s}px ${family}`;
  }
  return s;
}

/** Small capitals with tracking, drawn a glyph at a time (canvas letterSpacing is missing in older
 *  Safari, and Chrome ignores resetting it inside save()/restore()). Honours the current textAlign. */
function tracked(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, spacing: number) {
  const glyphs = [...text];
  const widths = glyphs.map((g) => ctx.measureText(g).width);
  const total = widths.reduce((a, b) => a + b, 0) + spacing * Math.max(0, glyphs.length - 1);
  const align = ctx.textAlign;
  let at = align === "center" ? x - total / 2 : align === "right" || align === "end" ? x - total : x;
  ctx.textAlign = "left";
  glyphs.forEach((g, i) => {
    ctx.fillText(g, at, y);
    at += widths[i] + spacing;
  });
  ctx.textAlign = align;
}

/** A small deterministic generator: the same trial draws the same speckle every time. */
function seeded(text: string) {
  let h = 2166136261;
  for (const ch of text) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  return () => {
    h = (Math.imul(h, 1103515245) + 12345) >>> 0;
    return h / 4294967296;
  };
}

/** The verdict pressed in ink: double border, kicker, label, rule; rotated like a hand stamp. */
function drawStamp(ctx: CanvasRenderingContext2D, m: ShareModel, x: number, y: number, maxW: number) {
  const size = fitFont(ctx, m.verdict, 800, 54, maxW - 90);
  const lw = ctx.measureText(m.verdict).width;
  const w = lw + 90;
  const h = 170;
  ctx.save();
  ctx.translate(x + w / 2, y + h / 2);
  ctx.rotate((-4 * Math.PI) / 180);
  ctx.translate(-w / 2, -h / 2);
  ctx.strokeStyle = m.ink;
  ctx.fillStyle = m.ink;
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.roundRect(0, 0, w, h, 18);
  ctx.stroke();
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.roundRect(12, 12, w - 24, h - 24, 11);
  ctx.stroke();
  ctx.textAlign = "center";
  ctx.font = `700 19px ${SANS}`;
  tracked(ctx, "PLACEBO · VERDICT", w / 2, 54, 5);
  ctx.font = `800 ${size}px ${SANS}`;
  ctx.fillText(m.verdict, w / 2, 112);
  ctx.globalAlpha = 0.55;
  ctx.fillRect(40, 128, w - 80, 3);
  ctx.globalAlpha = 1;
  ctx.textAlign = "left";
  // gaps in the ink, so it reads as pressed rather than drawn
  const rnd = seeded(`${m.trialId}${m.verdict}`);
  ctx.globalCompositeOperation = "destination-out";
  ctx.fillStyle = "rgba(0,0,0,0.6)";
  for (let i = 0; i < 900; i++) ctx.fillRect(rnd() * w, rnd() * h, 1.6, 1.6);
  ctx.globalCompositeOperation = "source-over";
  ctx.restore();
  return h + 30;
}

export async function drawCard(m: ShareModel): Promise<HTMLCanvasElement> {
  // the card's faces are the page's own; wait for them so the canvas never falls back mid-draw
  await Promise.all(
    [`400 96px ${SERIF}`, `800 54px ${SANS}`, `500 26px ${MONO}`].map((f) => document.fonts?.load?.(f).catch(() => undefined)),
  );
  if (document.fonts?.ready) await document.fonts.ready;
  const cv = document.createElement("canvas");
  cv.width = W;
  cv.height = H;
  const ctx = cv.getContext("2d");
  if (!ctx) throw new Error("canvas unavailable");
  const pad = 84;
  const inner = W - pad * 2;
  // paper, a hairline frame
  ctx.fillStyle = PAPER;
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = RULE;
  ctx.lineWidth = 2;
  ctx.strokeRect(36, 36, W - 72, H - 72);

  // masthead: the journal line over one rule of ink
  let y = 130;
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = INK;
  ctx.font = `700 24px ${SANS}`;
  tracked(ctx, "PLACEBO · TRIAL DOSSIER", pad, y, 6);
  ctx.fillStyle = MUTED;
  ctx.font = `400 22px ${SANS}`;
  ctx.textAlign = "right";
  ctx.fillText(m.market + (m.window ? ` · ${m.window}` : ""), W - pad, y);
  ctx.textAlign = "left";
  ctx.fillStyle = INK;
  ctx.fillRect(pad, y + 24, inner, 4);
  y += 92;

  // the diagnosis, in the dossier's serif
  if (m.diagnosis) {
    ctx.fillStyle = m.ink;
    ctx.font = `700 22px ${SANS}`;
    tracked(ctx, "DIAGNOSIS", pad, y, 4);
    y += 104;
    ctx.fillStyle = INK;
    fitFont(ctx, m.diagnosis, 400, 112, inner, SERIF);
    ctx.fillText(m.diagnosis, pad, y);
    y += 46;
  }

  // the stamp
  y += drawStamp(ctx, m, pad, y, inner);

  if (m.claim) {
    y += 34;
    ctx.fillStyle = RULE;
    ctx.fillRect(pad, y - 40, inner, 2);
    const half = (inner - 40) / 2;
    const cell = (label: string, value: string, sub: string | null, x: number, color: string) => {
      ctx.fillStyle = MUTED;
      ctx.font = `700 19px ${SANS}`;
      tracked(ctx, label.toUpperCase(), x, y, 3);
      ctx.fillStyle = color;
      fitFont(ctx, value, 400, 132, half, SERIF);
      ctx.fillText(value, x, y + 124);
      if (sub) {
        ctx.fillStyle = INK_2;
        ctx.font = `400 24px ${SANS}`;
        wrap(ctx, sub, half, 2).forEach((l, i) => ctx.fillText(l, x, y + 168 + i * 32));
      }
    };
    cell("the post claimed", m.claim.claimed, `${m.claim.label}${m.claim.note ? ` · ${m.claim.note}` : ""}`, pad, INK);
    cell("same rules · real costs", m.claim.net ?? "…", `${m.market}${m.window ? ` · ${m.window}` : ""}`, pad + half + 40, m.ink);
    y += 262;
    const extra = [m.claim.post ? `as a post would show it: ${m.claim.post}` : null, m.claim.bh ? `buy & hold: ${m.claim.bh}` : null]
      .filter(Boolean)
      .join("   ·   ");
    if (extra) {
      ctx.fillStyle = MUTED;
      ctx.font = `500 25px ${SANS}`;
      ctx.fillText(extra, pad, y);
      y += 40;
    }
  } else if (m.headline) {
    y += 20;
    ctx.fillStyle = INK_2;
    ctx.font = `400 34px ${SANS}`;
    wrap(ctx, m.headline, inner, 5).forEach((l, i) => ctx.fillText(l, pad, y + i * 48));
    y += 5 * 48;
  }

  if (m.safety && !m.claim) {
    y = Math.max(y + 30, 860);
    ctx.fillStyle = RULE;
    ctx.fillRect(pad, y - 52, inner, 2);
    ctx.fillStyle = m.ink;
    ctx.font = `700 21px ${SANS}`;
    tracked(ctx, m.safety.line != null ? `CAUGHT ON LINE ${m.safety.line}` : "CAUGHT", pad, y, 4);
    ctx.fillStyle = INK;
    const rule = m.safety.rule;
    fitFont(ctx, rule, 400, 72, inner, SERIF);
    ctx.fillText(rule, pad, y + 78);
    if (m.safety.reason) {
      ctx.fillStyle = INK_2;
      ctx.font = `400 28px ${SANS}`;
      wrap(ctx, m.safety.reason, inner, 3).forEach((l, i) => ctx.fillText(l, pad, y + 130 + i * 38));
    }
  }

  if (m.stats) {
    y = Math.max(y + 30, 1010);
    ctx.fillStyle = RULE;
    ctx.fillRect(pad, y - 52, inner, 2);
    ctx.fillStyle = INK_2;
    ctx.font = `500 28px ${SANS}`;
    [m.stats.rank, m.stats.random, m.stats.dsr].filter(Boolean).forEach((t, i) => ctx.fillText(t as string, pad, y + i * 42));
  }

  // footer: the link, the fingerprint, the disclaimer
  ctx.fillStyle = RULE;
  ctx.fillRect(pad, H - 196, inner, 2);
  ctx.fillStyle = LINK;
  ctx.font = `600 26px ${MONO}`;
  ctx.fillText(m.url.replace(/^https?:\/\//, ""), pad, H - 148);
  ctx.fillStyle = MUTED;
  ctx.font = `400 21px ${SANS}`;
  wrap(ctx, `${m.disclaimer} Test rules, not people.`, inner, 2).forEach((l, i) => ctx.fillText(l, pad, H - 104 + i * 28));
  if (m.fingerprint) {
    ctx.font = `500 20px ${MONO}`;
    ctx.textAlign = "right";
    ctx.fillText(`evidence ${m.fingerprint}`, W - pad, H - 148);
    ctx.textAlign = "left";
  }
  return cv;
}

export async function cardBlob(m: ShareModel): Promise<Blob> {
  const cv = await drawCard(m);
  return new Promise((resolve, reject) => cv.toBlob((b) => (b ? resolve(b) : reject(new Error("could not render the card"))), "image/png"));
}
