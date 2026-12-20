// The control group, drawn. One dot per placebo: violet for the AI-written look-alikes, blue for the random-timing
// twins, and a bright marker for the strategy itself. In "drift" the dots float in a slow flow field and swerve
// around the pointer; in "histogram" they pour into stacked bins on the Sharpe axis, so the strategy's place in its
// own placebo group is visible at a glance. Every histogram position comes from a real stored score: dots whose
// score is not known yet (a live run's twins before its report) only ever drift.
//
// The canvas is decorative (aria-hidden); callers give the same facts as text and a real toggle button. It pauses
// off screen and in hidden tabs, rests once a histogram settles, and under reduced motion (the OS setting or the
// palette's toggle) it draws one still frame.
import { useEffect, useRef, type RefObject } from "react";
import { motionPref, onUi } from "./bus";

export interface FieldData {
  /** AI look-alike Sharpe ratios (in-sample, annualised) */
  ai: number[];
  /** random-timing twin Sharpe ratios */
  nulls: number[];
  /** twins known to exist but not scored yet: they drift and are never placed */
  pendingNulls?: number;
  /** the strategy's own Sharpe ratio */
  candidate: number | null;
}

export type FieldMode = "drift" | "histogram";

interface Inset {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

interface Props {
  data: FieldData | null;
  mode: FieldMode;
  /** the strategy marker's colour (a verdict colour) */
  tone?: string;
  /** the label beside the strategy's marker in the histogram */
  candidateLabel?: string;
  /** an element whose box (relative to the canvas) holds the histogram */
  plotRef?: RefObject<HTMLElement | null>;
  /** the plot's inset inside that box: room for chips above and the axis below */
  plotInset?: Inset;
  /** without a plotRef: the histogram's box as fractions of the canvas */
  plotFrac?: { left: number; right: number; top: number; bottom: number };
  /** share of drifting dots that live inside the plot box; the rest roam the whole canvas */
  bandBias?: number;
  /** overall opacity, 0..1 */
  intensity?: number;
  /** the pointer pushes dots aside (default on) */
  interactive?: boolean;
  className?: string;
}

const TAU = Math.PI * 2;
const AI_RGB = "155,123,255";
const NULL_RGB = "91,147,255";
const FADE_IN = 520;
const FADE_OUT = 420;

interface Dot {
  kind: 0 | 1;
  idx: number;
  v: number | null;
  x: number;
  y: number;
  vx: number;
  vy: number;
  hx: number;
  hy: number;
  inBand: boolean;
  ph: number;
  ph2: number;
  sx: number;
  sy: number;
  slotted: boolean;
  delay: number;
  born: number;
  dying: number;
}

/** a fixed pseudo-random number in [0, 1) per seed, so homes stay put across renders */
function seeded(n: number): number {
  const x = Math.sin(n * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

function fmtSharpe(v: number): string {
  return `${v < 0 ? "−" : ""}${Math.abs(v).toFixed(2)}`;
}

export function ControlField(props: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const live = useRef(props);
  live.current = props;
  const engine = useRef<{ update: () => void } | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const os = window.matchMedia("(prefers-reduced-motion: reduce)");
    let still = os.matches || motionPref() === "reduce";
    let W = 1;
    let H = 1;
    let dots: Dot[] = [];
    let raf = 0;
    let onScreen = true;
    let ptrX = -9999;
    let ptrY = -9999;
    let ptrIn = false;
    let plot = { L: 0, R: 1, T: 0, B: 1 };
    let lo = -1;
    let hi = 1;
    let dotR = 2.4;
    let mode: FieldMode = live.current.mode;
    let modeAt = -1e9;
    let axis = mode === "histogram" ? 1 : 0;
    let calm = 0;

    const measure = () => {
      const r = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      W = Math.max(1, r.width);
      H = Math.max(1, r.height);
      const cw = Math.round(W * dpr);
      const ch = Math.round(H * dpr);
      if (canvas.width !== cw || canvas.height !== ch) {
        canvas.width = cw;
        canvas.height = ch;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const inset = live.current.plotInset ?? { top: 20, right: 16, bottom: 30, left: 16 };
      const box = live.current.plotRef?.current?.getBoundingClientRect();
      plot = box
        ? {
            L: box.left - r.left + inset.left,
            R: box.right - r.left - inset.right,
            T: box.top - r.top + inset.top,
            B: box.bottom - r.top - inset.bottom,
          }
        : (() => {
            const f = live.current.plotFrac ?? { left: 0.06, right: 0.94, top: 0.38, bottom: 0.86 };
            return { L: W * f.left, R: W * f.right, T: H * f.top, B: H * f.bottom };
          })();
      if (plot.R - plot.L < 560) plot.B -= 14;
      if (plot.R - plot.L < 40) plot.R = plot.L + 40;
      if (plot.B - plot.T < 30) plot.T = plot.B - 30;
      dotR = W < 600 ? 1.9 : 2.4;
    };

    const home = (d: Dot) =>
      d.inBand
        ? { x: plot.L + d.hx * (plot.R - plot.L), y: plot.T + d.hy * (plot.B - plot.T) }
        : { x: d.hx * W, y: d.hy * H };

    const sync = (now: number) => {
      const data = live.current.data;
      const ai = data?.ai ?? [];
      const nulls = data?.nulls ?? [];
      const want = [ai.length, Math.max(nulls.length, Math.max(0, data?.pendingNulls ?? 0))];
      const bias = live.current.bandBias ?? 0.6;
      const alive: [Dot[], Dot[]] = [[], []];
      for (const d of dots) if (!d.dying) alive[d.kind].push(d);
      for (const kind of [0, 1] as const) {
        const list = alive[kind];
        for (let i = list.length; i < want[kind]; i++) {
          const seed = kind * 4096 + i + 1;
          const d: Dot = {
            kind,
            idx: i,
            v: null,
            x: 0,
            y: 0,
            vx: 0,
            vy: 0,
            hx: seeded(seed * 1.7),
            hy: seeded(seed * 2.3),
            inBand: seeded(seed * 3.1) < bias,
            ph: seeded(seed * 5.3) * TAU,
            ph2: seeded(seed * 7.9) * TAU,
            sx: 0,
            sy: 0,
            slotted: false,
            delay: 0,
            born: now,
            dying: 0,
          };
          const h = home(d);
          d.x = h.x;
          d.y = h.y;
          dots.push(d);
        }
        for (let i = want[kind]; i < list.length; i++) list[i].dying = now;
      }
      for (const d of dots) {
        if (d.dying) continue;
        const v = d.kind === 0 ? ai[d.idx] : nulls[d.idx];
        d.v = typeof v === "number" && Number.isFinite(v) ? v : null;
      }
    };

    const layout = () => {
      const c = live.current.data?.candidate;
      const placed = dots.filter((d) => !d.dying && d.v != null);
      const vals = placed.map((d) => d.v as number);
      if (c != null && Number.isFinite(c)) vals.push(c);
      if (vals.length) {
        let mn = Infinity;
        let mx = -Infinity;
        for (const v of vals) {
          if (v < mn) mn = v;
          if (v > mx) mx = v;
        }
        if (mx - mn < 0.5) {
          const mid = (mx + mn) / 2;
          mn = mid - 0.25;
          mx = mid + 0.25;
        }
        const pad = (mx - mn) * 0.04;
        lo = mn - pad;
        hi = mx + pad;
      }
      const width = plot.R - plot.L;
      const height = plot.B - plot.T;
      const pitch = dotR * 2 + (W < 600 ? 1.2 : 1.6);
      // one column of dots per bin, as many bins as fit with a little air between columns: a dot histogram
      const bins = Math.max(20, Math.min(110, Math.floor(width / (pitch + (W < 600 ? 1 : 2.5)))));
      const bw = width / bins;
      const cols = 1;
      const buckets: Dot[][] = Array.from({ length: bins }, () => []);
      // twins at the bottom of each bin, look-alikes stacked on top of them
      placed.sort((a, b) => b.kind - a.kind || (a.v as number) - (b.v as number));
      for (const d of placed) {
        const b = Math.min(bins - 1, Math.max(0, Math.floor((((d.v as number) - lo) / (hi - lo)) * bins)));
        buckets[b].push(d);
      }
      let rows = 1;
      for (const bk of buckets) rows = Math.max(rows, Math.ceil(bk.length / cols));
      const py = Math.min(pitch, height / rows);
      buckets.forEach((bk, b) => {
        const x0 = plot.L + b * bw + (bw - cols * pitch) / 2 + pitch / 2;
        bk.forEach((d, k) => {
          d.sx = x0 + (k % cols) * pitch;
          d.sy = plot.B - py / 2 - Math.floor(k / cols) * py;
          d.slotted = true;
          d.delay = (b / bins) * 420 + Math.floor(k / cols) * 5;
        });
      });
      for (const d of dots) if (d.v == null) d.slotted = false;
    };

    const xOf = (v: number) => plot.L + ((v - lo) / (hi - lo)) * (plot.R - plot.L);

    const alphaOf = (d: Dot, now: number, hist: number) => {
      let a = d.kind === 0 ? 0.92 : 0.72;
      if (d.v == null) a *= 1 - 0.55 * hist;
      a *= Math.min(1, (now - d.born) / FADE_IN);
      if (d.dying) a *= Math.max(0, 1 - (now - d.dying) / FADE_OUT);
      return a;
    };

    const drawAxis = (a: number) => {
      const y = plot.B + 3.5;
      ctx.strokeStyle = `rgba(214,206,255,${(0.3 * a).toFixed(3)})`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(plot.L, y);
      ctx.lineTo(plot.R, y);
      ctx.stroke();
      ctx.font = '500 10px "IBM Plex Mono", ui-monospace, monospace';
      ctx.fillStyle = `rgba(207,202,226,${(0.85 * a).toFixed(3)})`;
      ctx.textBaseline = "top";
      const tick = (v: number, align: CanvasTextAlign) => {
        const x = xOf(v);
        ctx.fillRect(x - 0.5, y, 1, 4);
        ctx.textAlign = align;
        ctx.fillText(fmtSharpe(v), x, y + 7);
      };
      tick(lo, "left");
      tick(hi, "right");
      if (lo < 0 && hi > 0 && xOf(0) - plot.L > 44 && plot.R - xOf(0) > 44) tick(0, "center");
      ctx.textAlign = "center";
      ctx.fillStyle = `rgba(163,158,189,${(0.85 * a).toFixed(3)})`;
      // a narrow plot puts the caption on its own line, clear of the tick labels
      ctx.fillText("Sharpe ratio, annualised", (plot.L + plot.R) / 2, plot.R - plot.L < 560 ? y + 21 : y + 7);
    };

    const drawCandidate = (now: number, hist: number, inten: number) => {
      const p = live.current;
      const c = p.data?.candidate;
      if (c == null || !Number.isFinite(c)) return;
      const tone = p.tone ?? "#f3f1fb";
      // in the histogram: a line from the axis, a ring at its head, and a label
      if (hist > 0.02) {
        const x = xOf(c);
        const top = plot.T + 6;
        ctx.globalAlpha = hist * inten;
        ctx.strokeStyle = tone;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(x, plot.B + 3);
        ctx.lineTo(x, top + 6);
        ctx.stroke();
        ctx.shadowColor = tone;
        ctx.shadowBlur = 14;
        ctx.beginPath();
        ctx.arc(x, top, 5.5, 0, TAU);
        ctx.stroke();
        ctx.shadowBlur = 0;
        const label = p.candidateLabel ?? `the strategy · ${fmtSharpe(c)}`;
        ctx.font = '600 11px "Archivo Variable", "Archivo", system-ui, sans-serif';
        const tw = ctx.measureText(label).width;
        const right = x + 12 + tw + 14 <= plot.R + 12;
        const bx = right ? x + 12 : x - 12 - tw - 14;
        ctx.fillStyle = "rgba(10,9,19,0.82)";
        ctx.beginPath();
        ctx.roundRect(bx, top - 10, tw + 14, 20, 10);
        ctx.fill();
        ctx.strokeStyle = tone;
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = tone;
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillText(label, bx + 7, top + 0.5);
        ctx.globalAlpha = 1;
      }
      // while drifting: the strategy is one bright ring lost among its placebos
      if (hist < 0.98) {
        const cx = (plot.L + plot.R) / 2 + Math.sin(now * 0.00013) * Math.min(160, (plot.R - plot.L) * 0.25);
        const cy = (plot.T + plot.B) / 2 + Math.cos(now * 0.00011) * Math.min(28, (plot.B - plot.T) * 0.3);
        ctx.globalAlpha = (1 - hist) * inten;
        ctx.strokeStyle = tone;
        ctx.lineWidth = 1.6;
        ctx.shadowColor = tone;
        ctx.shadowBlur = 16;
        ctx.beginPath();
        ctx.arc(cx, cy, 5, 0, TAU);
        ctx.stroke();
        ctx.shadowBlur = 0;
        ctx.globalAlpha = 1;
      }
    };

    const draw = (now: number) => {
      const p = live.current;
      const inten = Math.max(0, Math.min(1, p.intensity ?? 1));
      ctx.clearRect(0, 0, W, H);
      if (ptrIn && p.interactive !== false && !still) {
        const g = ctx.createRadialGradient(ptrX, ptrY, 0, ptrX, ptrY, 140);
        g.addColorStop(0, `rgba(139,108,255,${(0.15 * inten).toFixed(3)})`);
        g.addColorStop(1, "rgba(139,108,255,0)");
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(ptrX, ptrY, 140, 0, TAU);
        ctx.fill();
      }
      if (axis > 0.02) drawAxis(axis * inten);
      ctx.globalCompositeOperation = "lighter";
      for (const d of dots) {
        const a = alphaOf(d, now, axis) * inten;
        if (a < 0.01) continue;
        ctx.fillStyle = `rgba(${d.kind === 0 ? AI_RGB : NULL_RGB},${(a * 0.14).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(d.x, d.y, dotR * 2.7, 0, TAU);
        ctx.fill();
      }
      for (const d of dots) {
        const a = alphaOf(d, now, axis) * inten;
        if (a < 0.01) continue;
        ctx.fillStyle = `rgba(${d.kind === 0 ? AI_RGB : NULL_RGB},${a.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(d.x, d.y, dotR, 0, TAU);
        ctx.fill();
      }
      ctx.globalCompositeOperation = "source-over";
      drawCandidate(now, axis, inten);
    };

    const targetOf = (d: Dot, now: number, hist: boolean) => {
      if (hist && d.slotted && now - modeAt >= d.delay) return { x: d.sx, y: d.sy, slot: true };
      const h = home(d);
      return {
        x: h.x + Math.sin(now * 0.00021 + d.ph) * 22 + Math.sin(now * 0.000071 + d.ph2) * 34,
        y: h.y + Math.cos(now * 0.00017 + d.ph2) * 16 + Math.cos(now * 0.000053 + d.ph) * 26,
        slot: false,
      };
    };

    const frame = (now: number) => {
      raf = 0;
      const p = live.current;
      if (p.mode !== mode) {
        mode = p.mode;
        modeAt = now;
        calm = 0;
      }
      const hist = mode === "histogram";
      axis += ((hist ? 1 : 0) - axis) * 0.1;
      let energy = 0;
      const reach = 120;
      for (const d of dots) {
        const t = targetOf(d, now, hist);
        let tx = t.x;
        let ty = t.y;
        if (ptrIn && p.interactive !== false) {
          const dx = d.x - ptrX;
          const dy = d.y - ptrY;
          const d2 = dx * dx + dy * dy;
          if (d2 < reach * reach && d2 > 0.01) {
            const dist = Math.sqrt(d2);
            const f = 1 - dist / reach;
            const push = f * f * (t.slot ? 9 : 36);
            tx += (dx / dist) * push;
            ty += (dy / dist) * push;
          }
        }
        const k = t.slot ? 0.085 : 0.028;
        d.vx = (d.vx + (tx - d.x) * k) * 0.8;
        d.vy = (d.vy + (ty - d.y) * k) * 0.8;
        d.x += d.vx;
        d.y += d.vy;
        energy += Math.abs(d.vx) + Math.abs(d.vy);
      }
      dots = dots.filter((d) => !d.dying || now - d.dying < FADE_OUT);
      draw(now);
      const settled = hist && !ptrIn && energy < 0.015 * Math.max(1, dots.length) && axis > 0.995;
      calm = settled ? calm + 1 : 0;
      if (calm < 40) kick();
    };

    const drawStill = () => {
      const now = performance.now();
      const p = live.current;
      mode = p.mode;
      const hist = mode === "histogram";
      axis = hist ? 1 : 0;
      for (const d of dots) {
        d.born = now - FADE_IN;
        if (hist && d.slotted) {
          d.x = d.sx;
          d.y = d.sy;
        } else {
          const h = home(d);
          d.x = h.x;
          d.y = h.y;
        }
      }
      dots = dots.filter((d) => !d.dying);
      draw(now);
    };

    function kick() {
      if (still) {
        drawStill();
        return;
      }
      if (!raf && onScreen && !document.hidden) raf = requestAnimationFrame(frame);
    }

    const update = () => {
      const now = performance.now();
      measure();
      sync(now);
      layout();
      calm = 0;
      kick();
    };
    engine.current = { update };

    const onMove = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      const r = canvas.getBoundingClientRect();
      ptrX = e.clientX - r.left;
      ptrY = e.clientY - r.top;
      const inside = ptrX >= 0 && ptrY >= 0 && ptrX <= r.width && ptrY <= r.height;
      if (inside || ptrIn) {
        ptrIn = inside;
        calm = 0;
        if (!still) kick();
      }
    };
    const onVisibility = () => {
      if (!document.hidden) kick();
    };
    const onMotion = () => {
      still = os.matches || motionPref() === "reduce";
      if (still && raf) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
      kick();
    };
    const io = new IntersectionObserver(([en]) => {
      onScreen = en.isIntersecting;
      if (onScreen) kick();
    });
    io.observe(canvas);
    const ro = new ResizeObserver(() => update());
    ro.observe(canvas);
    window.addEventListener("pointermove", onMove, { passive: true });
    document.addEventListener("visibilitychange", onVisibility);
    os.addEventListener("change", onMotion);
    const offMotion = onUi("motion", onMotion);
    update();
    return () => {
      if (raf) cancelAnimationFrame(raf);
      io.disconnect();
      ro.disconnect();
      window.removeEventListener("pointermove", onMove);
      document.removeEventListener("visibilitychange", onVisibility);
      os.removeEventListener("change", onMotion);
      offMotion();
      engine.current = null;
    };
  }, []);

  useEffect(() => {
    engine.current?.update();
  }, [props.data, props.mode, props.tone, props.candidateLabel, props.intensity]);

  return <canvas ref={canvasRef} className={props.className ? `lf ${props.className}` : "lf"} aria-hidden="true" />;
}

/** Where the strategy stands in its placebo group, computed from the same arrays the field draws. */
export function fieldFacts(d: FieldData): { rank: number; of: number; beatsRandomPct: number | null } | null {
  if (d.candidate == null || !Number.isFinite(d.candidate)) return null;
  const c = d.candidate;
  const above = d.ai.filter((v) => v > c).length;
  const beats = d.nulls.length ? Math.round((d.nulls.filter((v) => v < c).length / d.nulls.length) * 100) : null;
  return { rank: above + 1, of: d.ai.length + 1, beatsRandomPct: beats };
}

/** A verdict's colour as a literal (a canvas cannot read CSS variables); matches theme.css on the dark ground. */
export function verdictHex(code?: string | null): string {
  switch (code) {
    case "APPROVED":
      return "#2bbd7e";
    case "NO_BETTER_THAN_PLACEBO":
      return "#f0ad3c";
    case "FAILED_SAFETY":
      return "#ff5f66";
    case "UNTRIALABLE":
      return "#97a3bb";
    default:
      return "#f3f1fb";
  }
}
