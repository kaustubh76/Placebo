import { useMemo, useRef, useState } from "react";
import { motion, useReducedMotion } from "motion/react";
import { buildHistogram, fmtInt, fmtNum } from "../format";

function ordinal(n: number): string {
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

function quantile(sorted: number[], p: number): number {
  const pos = (sorted.length - 1) * p;
  const base = Math.floor(pos);
  const rest = pos - base;
  const next = sorted[Math.min(base + 1, sorted.length - 1)];
  return sorted[base] + (next - sorted[base]) * rest;
}

const BINS = 26;

interface Props {
  sharpes: number[];
  candidate: number | null;
  live?: boolean;
  expected?: number;
  rank?: number | null;
  of?: number | null;
  height?: number;
  showHead?: boolean;
  /** Protocol v2: the inert arm (random-timing Sharpes) drawn as an outline on the same axis. */
  nulls?: number[] | null;
  /** Live: the distinct sibling count once the placebo phase is done (duplicates removed). */
  final?: number;
}

export function PlaceboHistogram({
  sharpes,
  candidate,
  live = false,
  expected = 128,
  rank,
  of,
  height = 240,
  showHead = true,
  nulls = null,
  final,
}: Props) {
  const [hovered, setHovered] = useState<number | null>(null);
  const rangeRef = useRef<[number, number] | null>(null);
  const reduce = useReducedMotion();

  // The domain is robust to stray siblings: Tukey-style fences around the bulk, always widened
  // to include the candidate. Siblings beyond the fences are counted at the edges, not plotted —
  // one -6 outlier must not squash a hundred siblings into a third of the chart.
  const model = useMemo(() => {
    const finite = sharpes.filter((v) => Number.isFinite(v));
    if (!finite.length) return null;
    const sorted = [...finite].sort((a, b) => a - b);
    const q1 = quantile(sorted, 0.25);
    const q3 = quantile(sorted, 0.75);
    const iqr = Math.max(q3 - q1, 0.25);
    let lo = Math.max(sorted[0], q1 - 1.5 * iqr);
    let hi = Math.min(sorted[sorted.length - 1], q3 + 1.5 * iqr);
    if (candidate !== null && Number.isFinite(candidate)) {
      lo = Math.min(lo, candidate);
      hi = Math.max(hi, candidate);
    }
    const nullSorted = (nulls ?? []).filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
    if (nullSorted.length > 8) {
      lo = Math.min(lo, quantile(nullSorted, 0.03));
      hi = Math.max(hi, quantile(nullSorted, 0.97));
    }
    lo = Math.floor((lo - 0.15) * 2) / 2;
    hi = Math.ceil((hi + 0.15) * 2) / 2;
    if (hi - lo < 1) hi = lo + 1;
    // While streaming, keep the previous frame unless the new one is meaningfully different,
    // so bars don't re-bin on every sibling.
    const prev = rangeRef.current;
    if (prev && prev[0] <= lo && prev[1] >= hi && prev[1] - prev[0] <= (hi - lo) * 1.35) {
      lo = prev[0];
      hi = prev[1];
    }
    rangeRef.current = [lo, hi];
    const inside = finite.filter((v) => v >= lo && v <= hi);
    const hist = buildHistogram(inside.length ? inside : [lo], BINS, [lo, hi]);
    if (!inside.length) hist.bins.forEach((b) => (b.count = 0));
    let nullCounts: number[] | null = null;
    let nullP95: number | null = null;
    if (nullSorted.length > 8) {
      nullCounts = new Array(BINS).fill(0);
      const w = (hi - lo) / BINS;
      for (const v of nullSorted) {
        if (v < lo || v > hi) continue;
        nullCounts[Math.min(BINS - 1, Math.max(0, Math.floor((v - lo) / w)))] += 1;
      }
      nullP95 = quantile(nullSorted, 0.95);
    }
    return {
      ...hist,
      under: finite.filter((v) => v < lo).length,
      over: finite.filter((v) => v > hi).length,
      min: sorted[0],
      max: sorted[sorted.length - 1],
      higher: candidate === null ? null : finite.filter((v) => v > candidate).length,
      nullCounts,
      nullP95,
      nullN: nullSorted.length,
    };
  }, [sharpes, candidate, nulls]);

  const maxCount = model ? Math.max(1, ...model.bins.map((b) => b.count)) : 1;
  const markerLeft =
    candidate !== null && model
      ? Math.max(0, Math.min(100, ((candidate - model.lo) / (model.hi - model.lo)) * 100))
      : null;
  const scored = sharpes.length;
  const progress = final !== undefined ? 100 : Math.min(100, (scored / Math.max(1, expected)) * 100);
  const dropped = final !== undefined ? Math.max(0, expected - final) : 0;
  const pct = rank && of ? (of - rank) / of : null;
  const higher = model?.higher ?? null;
  const washWide = markerLeft !== null && 100 - markerLeft >= 22;
  const higherText =
    higher === null
      ? null
      : higher === 0
        ? live
          ? "ahead of every sibling so far"
          : "no sibling scored higher"
        : live
          ? `${fmtInt(higher)} ahead so far`
          : `${fmtInt(higher)} sibling${higher === 1 ? "" : "s"} scored higher`;

  return (
    <div className={`hx ${live ? "live" : ""}`}>
      {showHead && (
        <div className="hx-head">
          <div className="hx-head-left">
            <span className="micro">{live ? "placebo group · streaming" : "placebo group"}</span>
            <span className="hx-sub">
              {live
                ? "the noise floor, building live"
                : `${fmtInt(scored)} sibling${scored === 1 ? "" : "s"} backtested on the same data`}
            </span>
          </div>
          {rank && of ? (
            <div className="hx-rank" aria-live="polite">
              <div className="hx-rank-big">
                {ordinal(rank)} <span>of {of}</span>
              </div>
              <div className="hx-rank-sub">
                {live ? "currently · " : ""}
                {pct !== null ? `placebo percentile ${pct.toFixed(3)}` : ""}
              </div>
            </div>
          ) : live ? (
            <div className="hx-rank waiting">
              <div className="hx-rank-big dim">awaiting siblings</div>
              <div className="hx-rank-sub">rank appears with the first</div>
            </div>
          ) : null}
        </div>
      )}

      {!model ? (
        <div className="hx-empty" style={{ height }}>
          <div className="hx-empty-bars" aria-hidden="true">
            {Array.from({ length: 17 }, (_, i) => (
              <span key={i} style={{ height: `${18 + ((i * 37) % 58)}%`, animationDelay: `${i * 0.08}s` }} />
            ))}
          </div>
          <p className="micro">
            {live ? "siblings stream in as they are generated and backtested" : "no placebo group for this trial"}
          </p>
        </div>
      ) : (
        <div className="hx-chart">
          <div className="hx-plot" style={{ height }}>
            <div className="hx-grid" aria-hidden="true">
              <span style={{ bottom: "25%" }} />
              <span style={{ bottom: "50%" }} />
              <span style={{ bottom: "75%" }} />
            </div>
            {markerLeft !== null && (
              <motion.div
                className="hx-wash"
                initial={false}
                animate={{ left: `${markerLeft}%` }}
                transition={{ type: "spring", stiffness: 140, damping: 22 }}
                aria-hidden="true"
              >
                {washWide && higherText && <span className="hx-wash-label">{higherText} →</span>}
              </motion.div>
            )}
            <div className="hx-bars" role="img" aria-label="Histogram of placebo sibling Sharpe ratios">
              {model.bins.map((b, i) => {
                const h = b.count === 0 ? 0 : Math.max(2.5, (b.count / maxCount) * 100);
                const ahead = candidate !== null && b.lo >= candidate;
                return (
                  <div
                    key={i}
                    className={`hx-col ${hovered === i ? "hover" : ""} ${ahead ? "ahead" : ""}`}
                    onMouseEnter={() => setHovered(i)}
                    onMouseLeave={() => setHovered(null)}
                  >
                    <motion.div
                      className={`hx-bar ${b.count > 0 ? "has" : ""}`}
                      initial={reduce ? false : { height: "0%" }}
                      animate={{ height: `${h}%` }}
                      transition={{ type: "spring", stiffness: 180, damping: 26 }}
                    />
                    {hovered === i && b.count > 0 && (
                      <div
                        className="hx-tip"
                        style={{
                          left: `${((i + 0.5) / model.bins.length) * 100}%`,
                          transform: `translateX(${i < 4 ? "0%" : i > model.bins.length - 5 ? "-100%" : "-50%"})`,
                        }}
                      >
                        <strong>{b.count}</strong> sibling{b.count === 1 ? "" : "s"}
                        <span>
                          sharpe {fmtNum(b.lo, 2)} → {fmtNum(b.hi, 2)}
                        </span>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            {model.nullCounts && (
              <svg className="hx-null" viewBox={`0 0 ${model.bins.length} 100`} preserveAspectRatio="none" aria-hidden="true">
                <path
                  d={(() => {
                    const nmax = Math.max(1, ...model.nullCounts!);
                    let d = `M0 100`;
                    model.nullCounts!.forEach((c, i) => {
                      const y = 100 - (c / nmax) * 92;
                      d += ` L${i} ${y.toFixed(2)} L${i + 1} ${y.toFixed(2)}`;
                    });
                    return d + ` L${model.bins.length} 100 Z`;
                  })()}
                />
              </svg>
            )}
            {model.nullP95 !== null && model.nullP95 !== undefined && (() => {
              const at = Math.max(0, Math.min(100, ((model.nullP95 - model.lo) / (model.hi - model.lo)) * 100));
              return (
                <div className={`hx-p95 ${at > 62 ? "flip" : ""}`} style={{ left: `${at}%` }} aria-hidden="true">
                  <span>95% of random timing</span>
                </div>
              );
            })()}
            {model.under > 0 && (
              <span className="hx-edge left" title={`${model.under} beyond the left edge, down to ${fmtNum(model.min, 2)}`} aria-hidden="true" />
            )}
            {model.over > 0 && (
              <span className="hx-edge right" title={`${model.over} beyond the right edge, up to ${fmtNum(model.max, 2)}`} aria-hidden="true" />
            )}
            {markerLeft !== null && candidate !== null && (
              <motion.div
                className="hx-cand"
                initial={reduce ? false : { left: `${markerLeft}%`, opacity: 0 }}
                animate={{ left: `${markerLeft}%`, opacity: 1 }}
                transition={{ type: "spring", stiffness: 140, damping: 22 }}
                aria-label={`Your strategy Sharpe ${fmtNum(candidate, 2)}`}
              >
                <span className={`hx-flag ${markerLeft > 66 ? "flip" : ""}`}>
                  <span className="hx-flag-label">your strategy ·</span> {fmtNum(candidate, 2)}
                  {!washWide && higherText && <em className="hx-flag-sub"> · {higherText}</em>}
                </span>
              </motion.div>
            )}
          </div>
          {model.nullCounts && (
            <div className="hx-legend micro">
              <span><i className="lg-bar" /> AI look-alikes ({fmtInt(scored)})</span>
              <span><i className="lg-null" /> random timing, same exposure ({fmtInt(model.nullN)})</span>
              <span><i className="lg-p95" /> E1 bar: beat 95% of random timing</span>
            </div>
          )}
          <div className="hx-axis">
            <span>
              {model.under > 0 && (
                <em className="hx-ovf">
                  ‹ {model.under} to {fmtNum(model.min, 2)}
                </em>
              )}
              {fmtNum(model.lo, 2)}
            </span>
            <span className="hx-axis-label">in-sample sharpe · annualised</span>
            <span>
              {fmtNum(model.hi, 2)}
              {model.over > 0 && (
                <em className="hx-ovf">
                  {model.over} to {fmtNum(model.max, 2)} ›
                </em>
              )}
            </span>
          </div>
        </div>
      )}

      {live && (
        <div className="hx-progress">
          <div className="hx-progress-row">
            {final !== undefined ? (
              <>
                <span className="micro">
                  <strong>{fmtInt(final)}</strong> distinct siblings scored
                </span>
                <span className="micro">{dropped > 0 ? `${fmtInt(dropped)} duplicates dropped` : "complete"}</span>
              </>
            ) : (
              <>
                <span className="micro">
                  <strong>{fmtInt(scored)}</strong> of {expected} requested
                </span>
                <span className="micro">{Math.round(progress)}%</span>
              </>
            )}
          </div>
          <div className="hx-track">
            <div className="hx-fill" style={{ width: `${progress}%` }} />
          </div>
        </div>
      )}
    </div>
  );
}
