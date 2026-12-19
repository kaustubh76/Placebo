import { VERDICT_META, verdictColor, verdictShort } from "../format";
import type { ClaimCheck, TrialReport } from "../types";
import { claimedValue, filedClaim, measuredNet, metricLabel, metricValue, pp } from "./ClaimPanels";

/* One share model feeds both the post caption and the 1080×1350 card, so the words someone pastes
   and the picture they post can never disagree. Test rules, never people: no creator names. */

export interface ShareModel {
  verdict: string;
  color: string;
  diagnosis: string | null;
  headline: string | null;
  market: string;
  window: string | null;
  claim: { claimed: string; label: string; note: string | null; net: string | null; post: string | null; bh: string | null } | null;
  stats: { rank: string; random: string | null; dsr: string | null } | null;
  fingerprint: string | null;
  url: string;
  disclaimer: string;
}

function years(report: TrialReport): string | null {
  const a = report.data?.range_start?.slice(0, 4);
  const b = report.data?.range_end?.slice(0, 4);
  return a && b ? (a === b ? a : `${a}–${b}`) : null;
}

/** Canvas cannot read CSS variables: resolve "var(--amber)" to its value on :root. */
function resolveColor(c: string): string {
  const m = /^var\((--[\w-]+)\)$/.exec(c.trim());
  if (!m || typeof document === "undefined") return c;
  return getComputedStyle(document.documentElement).getPropertyValue(m[1]).trim() || "#8798b3";
}

export function shareModel(report: TrialReport, trialId: string, res: ClaimCheck | null, demo: boolean): ShareModel {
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
    fingerprint: report.derived?.fingerprint?.short ?? null,
    url: demo ? window.location.origin : `${window.location.origin}/trial/${trialId}`,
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
const SANS = `-apple-system, BlinkMacSystemFont, "SF Pro Display", Inter, "Segoe UI", Roboto, sans-serif`;
const MONO = `ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace`;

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

export async function drawCard(m: ShareModel): Promise<HTMLCanvasElement> {
  if (document.fonts?.ready) await document.fonts.ready;
  const cv = document.createElement("canvas");
  cv.width = W;
  cv.height = H;
  const ctx = cv.getContext("2d");
  if (!ctx) throw new Error("canvas unavailable");
  const pad = 80;
  const inner = W - pad * 2;
  // ground
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, "#0b101c");
  g.addColorStop(1, "#070a12");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = m.color;
  ctx.fillRect(0, 0, W, 10);

  let y = 120;
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = "#eef3fb";
  ctx.font = `800 44px ${SANS}`;
  ctx.fillText("PLACEBO", pad, y);
  ctx.fillStyle = "#8798b3";
  ctx.font = `400 24px ${SANS}`;
  ctx.fillText("a control group for every AI trading strategy", pad, y + 40);

  // verdict stamp
  y += 110;
  fitFont(ctx, m.verdict, 800, 52, inner - 60);
  const stampW = Math.min(inner, ctx.measureText(m.verdict).width + 60);
  ctx.strokeStyle = m.color;
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.roundRect(pad, y, stampW, 96, 16);
  ctx.stroke();
  ctx.fillStyle = m.color;
  ctx.fillText(m.verdict, pad + 30, y + 66);
  y += 96 + 64;

  if (m.diagnosis) {
    ctx.fillStyle = "#eef3fb";
    fitFont(ctx, m.diagnosis, 700, 56, inner);
    ctx.fillText(m.diagnosis, pad, y);
    y += 40;
  }

  if (m.claim) {
    y += 40;
    const half = (inner - 40) / 2;
    const cell = (label: string, value: string, sub: string | null, x: number, color: string) => {
      ctx.fillStyle = "#8798b3";
      ctx.font = `600 22px ${MONO}`;
      ctx.fillText(label.toUpperCase(), x, y);
      ctx.fillStyle = color;
      fitFont(ctx, value, 800, 108, half);
      ctx.fillText(value, x, y + 116);
      if (sub) {
        ctx.fillStyle = "#c3cfe2";
        ctx.font = `400 24px ${SANS}`;
        wrap(ctx, sub, half, 2).forEach((l, i) => ctx.fillText(l, x, y + 160 + i * 32));
      }
    };
    cell("the post", m.claim.claimed, `${m.claim.label}${m.claim.note ? ` · ${m.claim.note}` : ""}`, pad, "#eef3fb");
    cell("same rules · real fills + costs", m.claim.net ?? "…", `${m.market}${m.window ? ` · ${m.window}` : ""}`, pad + half + 40, m.color);
    y += 260;
    const extra = [m.claim.post ? `as a post would show it: ${m.claim.post}` : null, m.claim.bh ? `buy & hold: ${m.claim.bh}` : null]
      .filter(Boolean)
      .join("   ·   ");
    if (extra) {
      ctx.fillStyle = "#8798b3";
      ctx.font = `500 26px ${SANS}`;
      ctx.fillText(extra, pad, y);
      y += 40;
    }
  } else if (m.headline) {
    y += 30;
    ctx.fillStyle = "#c3cfe2";
    ctx.font = `400 34px ${SANS}`;
    wrap(ctx, m.headline, inner, 6).forEach((l, i) => ctx.fillText(l, pad, y + i * 48));
    y += 6 * 48;
  }

  if (m.stats) {
    y = Math.max(y + 40, 960);
    ctx.strokeStyle = "rgba(255,255,255,0.12)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(pad, y - 50);
    ctx.lineTo(W - pad, y - 50);
    ctx.stroke();
    ctx.fillStyle = "#c3cfe2";
    ctx.font = `500 28px ${SANS}`;
    [m.stats.rank, m.stats.random, m.stats.dsr].filter(Boolean).forEach((t, i) => ctx.fillText(t as string, pad, y + i * 42));
  }

  // footer
  ctx.fillStyle = "#5b8def";
  ctx.font = `600 26px ${MONO}`;
  ctx.fillText(m.url.replace(/^https?:\/\//, ""), pad, H - 150);
  ctx.fillStyle = "#5a6b86";
  ctx.font = `400 21px ${SANS}`;
  wrap(ctx, `${m.disclaimer} Test rules, not people.`, inner, 2).forEach((l, i) => ctx.fillText(l, pad, H - 100 + i * 28));
  if (m.fingerprint) {
    ctx.font = `500 20px ${MONO}`;
    ctx.textAlign = "right";
    ctx.fillText(`evidence ${m.fingerprint}`, W - pad, H - 150);
    ctx.textAlign = "left";
  }
  return cv;
}

export async function cardBlob(m: ShareModel): Promise<Blob> {
  const cv = await drawCard(m);
  return new Promise((resolve, reject) => cv.toBlob((b) => (b ? resolve(b) : reject(new Error("could not render the card"))), "image/png"));
}
