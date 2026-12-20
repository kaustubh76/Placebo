// Every enrolled forward trial as a dot: what it made since enrolment (up) against what holding the coin made over
// the same days (across). Above the diagonal it beat holding the coin; the colour is its status against its own
// backtest band. Runs with identical numbers share one dot that shows their count (the tip lists them all), and
// neighbouring dots are nudged apart a few pixels so every dot stays a separate 24 px button; the table below keeps
// the exact figures. A click opens the run's peek; the axes are an SVG underlay.
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { fmtSignedPct } from "../format";
import type { ForwardBoardRow } from "../types";
import { cx } from "../ui/Button";

const COIN = (a: string) => a.replace(/USDT$/, "");
const DOT = 24;

/** Pushes boxes apart until no two overlap (Chebyshev distance ≥ gap), inside the plot. */
function relax(pts: { x: number; y: number }[], w: number, h: number, gap: number) {
  const p = pts.map((q) => ({ ...q }));
  for (let it = 0; it < 120; it++) {
    let moved = false;
    for (let i = 0; i < p.length; i++) {
      for (let j = i + 1; j < p.length; j++) {
        const dx = p[j].x - p[i].x;
        const dy = p[j].y - p[i].y;
        if (Math.abs(dx) >= gap || Math.abs(dy) >= gap) continue;
        moved = true;
        if (Math.abs(dx) >= Math.abs(dy)) {
          const push = (gap - Math.abs(dx)) / 2 + 0.1;
          const s = dx === 0 ? (i % 2 ? 1 : -1) : Math.sign(dx);
          p[i].x -= s * push;
          p[j].x += s * push;
        } else {
          const push = (gap - Math.abs(dy)) / 2 + 0.1;
          const s = Math.sign(dy);
          p[i].y -= s * push;
          p[j].y += s * push;
        }
      }
    }
    for (const q of p) {
      q.x = Math.min(w - DOT / 2, Math.max(DOT / 2, q.x));
      q.y = Math.min(h - DOT / 2, Math.max(DOT / 2, q.y));
    }
    if (!moved) break;
  }
  return p;
}

export function ForwardScatter({
  runs,
  toneOf,
  labelOf,
  onOpen,
  isOn,
}: {
  runs: ForwardBoardRow[];
  toneOf: (r: ForwardBoardRow) => string;
  labelOf: (r: ForwardBoardRow) => string;
  onOpen: (r: ForwardBoardRow) => void;
  /** inside the current filter */
  isOn: (r: ForwardBoardRow) => boolean;
}) {
  const plotRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  useEffect(() => {
    const el = plotRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setSize({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const pts = useMemo(() => runs.filter((r) => r.forward_return != null && r.bh_return != null), [runs]);
  const scale = useMemo(() => {
    const vals = pts.flatMap((r) => [r.bh_return as number, r.forward_return as number]);
    const lo = Math.min(0, ...vals);
    const hi = Math.max(0, ...vals);
    const pad = Math.max(0.02, (hi - lo) * 0.12);
    return { a: lo - pad, b: hi + pad };
  }, [pts]);
  const frac = (v: number) => (v - scale.a) / (scale.b - scale.a);
  // one dot per distinct position: identical numbers share it
  const groups = useMemo(() => {
    const m = new Map<string, ForwardBoardRow[]>();
    for (const r of pts) {
      const k = `${(r.bh_return as number).toFixed(4)}|${(r.forward_return as number).toFixed(4)}`;
      m.set(k, [...(m.get(k) ?? []), r]);
    }
    return [...m.values()];
  }, [pts]);
  const placed = useMemo(() => {
    if (!size) return null;
    const raw = groups.map((g) => ({ x: frac(g[0].bh_return as number) * size.w, y: (1 - frac(g[0].forward_return as number)) * size.h }));
    return relax(raw, size.w, size.h, DOT + 2);
    // frac is a pure function of scale
  }, [groups, size, scale]);

  if (!pts.length) return null;
  const zero = frac(0) * 100;
  return (
    <section className="fsc" aria-label="Forward return against holding the coin">
      <div className="fsc-head">
        <span className="vw-k">Forward return against holding the coin</span>
        <span className="fsc-key">
          <i className="fsc-diag-key" aria-hidden="true" /> above the line: beat holding the coin over the same days
        </span>
      </div>
      <div className="fsc-plot" ref={plotRef}>
        <svg className="fsc-axes" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <line x1="0" y1={100 - zero} x2="100" y2={100 - zero} />
          <line x1={zero} y1="0" x2={zero} y2="100" />
          <line className="fsc-diag" x1="0" y1="100" x2="100" y2="0" />
        </svg>
        <span className="fsc-ax fsc-ax-x mono">
          holding the coin {fmtSignedPct(scale.a, 0)} → {fmtSignedPct(scale.b, 0)}
        </span>
        <span className="fsc-ax fsc-ax-y mono">forward ↑</span>
        {placed &&
          groups.map((g, i) => {
            const r = g[0];
            const n = g.length;
            const ids = g.map((x) => `${x.trial_id} (${COIN(x.asset)} ${x.timeframe})`);
            const head = `forward ${fmtSignedPct(r.forward_return)} · holding ${fmtSignedPct(r.bh_return)}`;
            return (
              <button
                key={r.id}
                type="button"
                className={cx("fsc-dot", n > 1 && "many", !g.some(isOn) && "dim")}
                style={{ left: placed[i].x, top: placed[i].y, "--tone": toneOf(r) } as CSSProperties}
                data-tip={`${head}\n${labelOf(r)}\n${n > 1 ? `${n} runs: ${ids.join(", ")}` : ids[0]}`}
                aria-label={`${n > 1 ? `${n} forward trials` : `Forward trial ${r.trial_id}`}: ${head}, ${labelOf(r)}. Open ${r.trial_id}`}
                onClick={() => onOpen(r)}
              >
                {n > 1 && <span aria-hidden="true">{n}</span>}
              </button>
            );
          })}
      </div>
    </section>
  );
}
