import { useEffect, useMemo, useState } from "react";
import type { CSSProperties } from "react";
import { motion, useReducedMotion } from "motion/react";
import { EASE_OUT } from "../../motion";
import { PHASE_META, VERDICT_META, fmtInt, fmtNum, fmtPct } from "../../format";
import {
  assumptionsOf,
  gateDigits,
  gateLabel,
  gateQuestion,
  isV1,
  known,
  outcomesFor,
  runOrder,
} from "../../flow";
import type { PhaseState, TrialRun } from "../../trialState";
import type { EdgeReport } from "../../types";
import { NumberTicker, PathDraw, seeded } from "../motion/Motion";
import { PlaceboHistogram } from "../PlaceboHistogram";
import { PaceStrip } from "../speed/PaceStrip";

export interface SceneProps {
  p: PhaseState;
  run: TrialRun;
  source: string;
}

// ------------------------------------------------------------------ intake

export function IntakeScene({ p }: SceneProps) {
  const s = (p.summary ?? {}) as { format?: string; bars?: number; range?: [string, string] };
  const reduce = useReducedMotion();
  const done = p.status === "done";
  const bars = useMemo(() => Array.from({ length: 64 }, (_, i) => 0.22 + seeded(i * 13 + 5)() * 0.78), []);
  return (
    <div className="sc-intake">
      <div className={`sc-intake-strip ${done ? "done" : "loading"}`}>
        <div className="sc-intake-bars">
          {bars.map((h, i) => (
            <motion.span
              key={i}
              className={i >= 51 ? "hold" : ""}
              style={{ height: `${h * 100}%` }}
              initial={reduce ? false : { scaleY: 0 }}
              animate={{ scaleY: 1 }}
              transition={{ delay: i * 0.012, duration: 0.55, ease: EASE_OUT }}
            />
          ))}
        </div>
        <motion.div
          className="sc-intake-split"
          initial={reduce ? false : { scaleY: 0 }}
          animate={{ scaleY: 1 }}
          transition={{ delay: 0.55, duration: 0.6, ease: EASE_OUT }}
        >
          <span className="micro">holdout · 20%</span>
        </motion.div>
        <span className="sc-intake-is micro">in-sample · 80%</span>
      </div>
      <div className="sc-readout">
        {s.bars ? (
          <>
            <span className="sc-readout-big">{fmtInt(s.bars)}</span>
            <span className="micro">bars</span>
            <i className="sc-sep" />
            <span className="mono sc-readout-mid">
              {s.range ? `${String(s.range[0]).slice(0, 10)} → ${String(s.range[1]).slice(0, 10)}` : ""}
            </span>
            <i className="sc-sep" />
            <span className="micro">{s.format}</span>
          </>
        ) : (
          <span className="micro">loading cached klines…</span>
        )}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ translate

type Cond = Record<string, unknown> | null | undefined;

function featureText(f: Record<string, unknown>): string {
  if (f.op === "arith") return "expression";
  const args = [f.src, f.window ?? f.n].filter((x) => x !== undefined && x !== null);
  return `${String(f.op)}(${args.join(", ")})`;
}

function condText(c: Cond): string {
  if (!c) return "—";
  if (Array.isArray(c.all)) return `all of ${c.all.length} conditions`;
  if (Array.isArray(c.any)) {
    const parts = (c.any as Record<string, unknown>[]).map((x) => {
      if (x.stop_loss_pct !== undefined) return `stop ${x.stop_loss_pct}%`;
      if (x.take_profit_pct !== undefined) return `target ${x.take_profit_pct}%`;
      if (x.max_hold_bars !== undefined) return `max ${x.max_hold_bars} bars`;
      return null;
    });
    const named = parts.filter(Boolean) as string[];
    const rest = parts.length - named.length;
    if (named.length) return [...named, ...(rest ? [`${rest} rule${rest === 1 ? "" : "s"}`] : [])].join(" · ");
    return `any of ${c.any.length} conditions`;
  }
  if (c.cmp) return `${String(c.a)} ${String(c.cmp)} ${String(c.b)}`;
  return "rule";
}

/** Translation: what Claude produced, only once it exists. While Claude works the right column
 *  holds empty slots — never a guessed translation — and a replay without source says so. */
export function TranslateScene({ p, run, source }: SceneProps) {
  const reduce = useReducedMotion();
  const rep = known(run);
  const strategy = rep?.translation?.strategy as Record<string, any> | undefined;
  const assumptions = assumptionsOf(rep);
  const hint = run.sourceHint;
  const fmt = hint?.format ?? rep?.input?.format_detected ?? null;
  const chars = hint?.chars ?? rep?.input?.source_chars ?? null;

  const lines = useMemo(() => {
    const raw = source.split("\n").filter((l) => l.trim().length > 0);
    return raw.slice(0, 6).map((l) => (l.length > 56 ? l.slice(0, 56) + "…" : l));
  }, [source]);
  const firstLine = !lines.length && hint?.line ? (hint.line.length > 56 ? hint.line.slice(0, 56) + "…" : hint.line) : null;

  const tokens = useMemo(() => {
    if (!strategy) return null;
    const out: { k: string; v: string }[] = [];
    const feats = Array.isArray(strategy.features) ? (strategy.features as Record<string, unknown>[]) : [];
    for (const f of feats.slice(0, 4)) out.push({ k: String(f.id ?? "f"), v: featureText(f) });
    if (feats.length > 4) out.push({ k: "+", v: `${feats.length - 4} more features` });
    out.push({ k: "entry", v: condText(strategy.entry) });
    out.push({ k: "exit", v: condText(strategy.exit) });
    if (strategy.execution?.fill) out.push({ k: "fill", v: String(strategy.execution.fill) });
    if (strategy.direction) out.push({ k: "side", v: String(strategy.direction).replace("_", " ") });
    return out;
  }, [strategy]);

  const translating = p.status === "running";
  return (
    <div className="sc-translate-wrap">
      <div className="sc-translate">
        <div className="sc-tr-col">
          <span className="micro sc-tr-cap">source{fmt ? ` · ${fmt}` : ""}</span>
          {lines.map((l, i) => (
            <motion.div
              key={i}
              className={`sc-tr-line mono ${translating ? "reading" : ""}`}
              style={{ animationDelay: `${i * 0.35}s` }}
              initial={reduce ? false : { opacity: 0, x: -8 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ delay: i * 0.07, duration: 0.45, ease: EASE_OUT }}
            >
              {l}
            </motion.div>
          ))}
          {!lines.length && (
            <>
              {firstLine && <div className="sc-tr-line mono">{firstLine}</div>}
              {Array.from({ length: firstLine ? 3 : 4 }, (_, i) => (
                <span key={i} className="sc-tr-skel" style={{ width: `${88 - i * 14}%` }} aria-hidden="true" />
              ))}
              <span className="micro sc-tr-note">
                {chars ? `${fmtInt(chars)} characters · ` : ""}
                {firstLine ? "first line shown — replays don't store the source" : "source not stored with the trial"}
              </span>
            </>
          )}
        </div>
        <div className="sc-tr-link" aria-hidden="true">
          <span className="sc-tr-rail" />
          <span className="sc-tr-dot" />
          <svg viewBox="0 0 12 12" width="10" height="10">
            <path d="M3 2l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </div>
        <div className="sc-tr-col right">
          <span className="micro sc-tr-cap">strategy language · causal by construction</span>
          {tokens ? (
            tokens.map((t, i) => (
              <motion.div
                key={i}
                className="sc-tr-token mono"
                initial={reduce ? false : { opacity: 0, x: 10, filter: "blur(4px)" }}
                animate={{ opacity: 1, x: 0, filter: "blur(0px)" }}
                transition={{ delay: 0.3 + i * 0.08, duration: 0.45, ease: EASE_OUT }}
              >
                <b>{t.k}</b>
                <span>{t.v}</span>
              </motion.div>
            ))
          ) : (
            <>
              {Array.from({ length: 5 }, (_, i) => (
                <span key={i} className="sc-tr-slot" style={{ width: `${46 + ((i * 23) % 40)}%`, animationDelay: `${i * 0.18}s` }} aria-hidden="true" />
              ))}
              <span className="micro sc-tr-note">
                {translating ? "claude is writing the rules" : "translated · shown in the dossier"}
                {translating && <span className="dots" aria-hidden="true"><i /><i /><i /></span>}
              </span>
            </>
          )}
        </div>
      </div>
      {assumptions.length > 0 && tokens && (
        <motion.div
          className="sc-assume"
          initial={reduce ? false : { opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.3 + tokens.length * 0.08 + 0.2, duration: 0.5, ease: EASE_OUT }}
        >
          <span className="micro">interpreted from plain english · claude assumed</span>
          <ol>
            {assumptions.slice(0, 3).map((a, i) => (
              <li key={i}>{a}</li>
            ))}
          </ol>
        </motion.div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ fidelity

function buildTraces(fidelity: number): { orig: string; trans: string } {
  const rng = seeded(77);
  const n = 72;
  const states: number[] = [];
  let s = 0;
  for (let i = 0; i < n; i++) {
    if (rng() < 0.16) s = s ? 0 : 1;
    states.push(s);
  }
  const trans = states.map((v, i) => {
    if (i < 42 || fidelity >= 1) return v;
    return rng() < fidelity ? v : v ? 0 : 1;
  });
  const toPath = (arr: number[]) =>
    arr
      .map((st, i) => {
        const x = (i / (n - 1)) * 720;
        const y = st ? 42 : 138;
        return i === 0 ? `M${x.toFixed(1)} ${y}` : `H${x.toFixed(1)} V${y}`;
      })
      .join(" ");
  return { orig: toPath(states), trans: toPath(trans) };
}

export function FidelityScene({ p, run }: SceneProps) {
  const kf = known(run)?.fidelity;
  const s = (p.summary ??
    (kf ? { pass: kf.pass, match: kf.daily_signal_match, verifiable: kf.verifiable, error: kf.error } : {})) as {
    pass?: boolean | null;
    match?: number;
    error?: string;
    verifiable?: boolean;
  };
  const notVerifiable = s.verifiable === false;
  const pass = s.pass;
  const failed = pass === false;
  const traces = useMemo(() => buildTraces(failed ? 0.35 : 1), [failed]);

  return (
    <div className="sc-fid">
      <svg viewBox="0 0 720 180" className="sc-fid-svg" preserveAspectRatio="none" aria-hidden="true">
        <line x1="0" y1="42" x2="720" y2="42" className="sc-grid-line" />
        <line x1="0" y1="90" x2="720" y2="90" className="sc-grid-line" />
        <line x1="0" y1="138" x2="720" y2="138" className="sc-grid-line" />
        {notVerifiable ? (
          <PathDraw d={traces.orig} stroke="var(--blue)" strokeWidth={1.5} dashed duration={1.2} />
        ) : (
          <>
            <PathDraw d={traces.orig} stroke="var(--blue)" strokeWidth={1.6} duration={1.25} />
            <PathDraw
              d={traces.trans}
              stroke={failed ? "var(--red)" : "var(--text)"}
              strokeWidth={1.5}
              duration={1.45}
              delay={0.3}
            />
          </>
        )}
      </svg>
      <div className="sc-fid-foot">
        <div className="sc-fid-legend">
          <span className="micro">
            <i className="sw blue" /> original
          </span>
          {!notVerifiable && (
            <span className="micro">
              <i className={`sw ${failed ? "red" : "white"}`} /> translated
            </span>
          )}
        </div>
        <div className={`sc-fid-result ${failed ? "bad" : pass ? "good" : ""}`}>
          {notVerifiable ? (
            <>
              <b className="dim">not verifiable</b>
              <span className="micro">plain-English source — nothing to execute and compare</span>
            </>
          ) : pass === undefined ? (
            <span className="micro">comparing daily signal states…</span>
          ) : pass ? (
            <>
              <b>{s.match !== undefined ? fmtPct(s.match, 1) : "—"}</b>
              <span className="micro">daily signal match</span>
            </>
          ) : (
            <>
              <b>mismatch</b>
              <span className="micro">{s.error ?? "translated signals diverge from the original"}</span>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ safety

const CP_FRACTIONS = Array.from({ length: 8 }, (_, i) => (i + 1) / 9);

export function SafetyScene({ p, run, source }: SceneProps) {
  const s = (p.summary ?? {}) as { pass?: boolean; error?: string | null };
  const reportSafety = known(run)?.safety;
  const reduce = useReducedMotion();
  const running = p.status === "running";
  const done = p.status === "done" || p.status === "failed";
  const runError = s.error || reportSafety?.error || null;
  const failed = done && !runError && (s.pass === false || reportSafety?.pass === false);
  const couldNotRun = done && !!runError && (s.pass === false || reportSafety?.pass === false);
  const [scan, setScan] = useState(0);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (done) {
      setScan(8);
      return;
    }
    if (!running || reduce) return;
    const id = window.setInterval(() => {
      setScan((v) => (v >= 8 ? 0 : v + 1));
      setTick((t) => t + 1);
    }, 180);
    return () => window.clearInterval(id);
  }, [running, done, reduce]);

  const barHeights = useMemo(() => {
    const rng = seeded(19);
    return Array.from({ length: 64 }, () => 0.15 + rng() * 0.85);
  }, []);

  // What actually failed, once known: dynamic checkpoint mismatches, or a static violation found
  // before any run (then no checkpoint ran at all).
  const cps = reportSafety?.dynamic?.checkpoints ?? null;
  const badIdx = cps ? cps.map((c, i) => (c.match ? -1 : i)).filter((i) => i >= 0) : [];
  const fd = reportSafety?.first_diff;
  const staticCatch = failed && !!reportSafety && !reportSafety.dynamic && (reportSafety.static?.violations?.length ?? 0) > 0;
  const firstBad = badIdx.length ? badIdx[0] : failed && !staticCatch ? 7 : null;
  const fractureAt = failed ? (firstBad !== null ? CP_FRACTIONS[Math.min(firstBad, 7)] - 0.055 : 0.02) : null;
  const curFraction = done ? (fractureAt ?? 1) : scan > 0 ? Math.min(scan, 8) / 9 : 0;
  const codeLine = fd?.line && source ? source.split("\n")[fd.line - 1]?.trim() : null;

  return (
    <div className="sc-safety">
      <div className="sc-safety-labels">
        <span className="micro">past · frozen</span>
        <span className="micro">future · shuffled</span>
      </div>
      <div className="sc-safety-timeline">
        <div className="sc-safety-track" />
        <div className="sc-safety-fill" style={{ width: `${(Math.min(scan, 8) / 8) * 100}%` }} />
        {CP_FRACTIONS.map((f, i) => {
          const ran = !staticCatch && !couldNotRun;
          const on = ran && (i < scan || done);
          const bad = failed && (badIdx.length ? badIdx.includes(i) : !staticCatch && i === 7);
          return (
            <span
              key={i}
              className={`sc-cp ${on ? (done ? "on" : "sweep") : ""} ${bad ? "bad" : ""} ${staticCatch || couldNotRun ? "idle" : ""}`}
              style={{ left: `${f * 100}%` }}
            >
              {/* a ✓ is a result: only once the phase has passed, never during the sweep */}
              {on && !bad && done && (
                <svg viewBox="0 0 16 16" width="9" height="9" aria-hidden="true">
                  <path d="M3.2 8.4l3.1 3.1 6.5-6.8" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              )}
              {on && !done && <i className="sc-cp-pulse" aria-hidden="true" />}
              {bad && (
                <svg viewBox="0 0 16 16" width="8" height="8" aria-hidden="true">
                  <path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
                </svg>
              )}
            </span>
          );
        })}
        {fractureAt !== null && <div className="sc-safety-fracture" style={{ left: `${fractureAt * 100}%` }} />}
      </div>
      <div className="sc-safety-bars" aria-hidden="true">
        {barHeights.map((h, i) => {
          const pos = i / 64;
          const isPast = pos <= curFraction;
          const jitter = isPast ? h : 0.12 + seeded(i * 31 + tick * 101)() * 0.88;
          return (
            <span
              key={i}
              className={`sc-sbar ${isPast ? "past" : "future"} ${fractureAt !== null && pos > fractureAt ? "broken" : ""}`}
              style={{ height: `${jitter * 100}%` }}
            />
          );
        })}
      </div>
      <div className={`sc-safety-foot ${failed ? "bad" : couldNotRun ? "stopped" : done ? "good" : ""}`}>
        {couldNotRun ? (
          <>
            <b>could not run the original</b>
            <span className="micro">{runError} — nothing was learned about look-ahead</span>
          </>
        ) : failed ? (
          <>
            <b>{staticCatch ? "caught before any run" : badIdx.length ? `${badIdx.length} / 8 checkpoints moved` : "check failed"}</b>
            <span className="micro">
              {fd?.line ? `line ${fd.line} · ${fd.rule ?? ""}` : s.error ?? "signals changed when the future was altered"}
              {fd?.reason ? ` — ${fd.reason}` : ""}
            </span>
          </>
        ) : done ? (
          <>
            <b>8 / 8 identical</b>
            <span className="micro">no look-ahead · no same-bar fill</span>
          </>
        ) : (
          <>
            <b>sweeping 8 checkpoints</b>
            <span className="micro">comparing truncated vs shuffled runs · results land together</span>
          </>
        )}
      </div>
      {failed && codeLine && (
        <motion.div
          className="sc-code"
          initial={reduce ? false : { opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.45, ease: EASE_OUT, delay: 0.2 }}
        >
          <span className="sc-code-ln mono">{fd?.line}</span>
          <code>{codeLine}</code>
        </motion.div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ placebo

export function PlaceboScene({ p, run }: SceneProps) {
  // once the phase is done the backend reports how many distinct siblings survived de-duplication
  const nDistinct = (p.summary as { n_distinct?: number } | null | undefined)?.n_distinct;
  const final = p.status === "done" && typeof nDistinct === "number" ? nDistinct : undefined;
  return (
    <div className="sc-placebo">
      <PlaceboHistogram
        sharpes={run.siblings.map((s) => s.sharpe)}
        candidate={run.candidateSharpe}
        live
        final={final}
        rank={run.liveRank}
        of={run.liveOf}
        height={250}
      />
      <PaceStrip pace={run.pace} />
    </div>
  );
}

// ------------------------------------------------------------------ random null

/** Backtest & random null. With the run's own nulls in hand (replay / dossier) the real
 *  256 random-entry Sharpes are drawn and the candidate sits at its true position. Live, the
 *  nulls are not streamed: the bell is illustrative and the candidate is a ghost until the verdict. */
export function NullScene({ p, run }: SceneProps) {
  const s = (p.summary ?? {}) as { n?: number; trade_count?: number };
  const reduce = useReducedMotion();
  const rep = known(run);
  const nulls = rep?.random_null?.sharpes;
  const cand = rep?.stats?.candidate_is_sharpe ?? rep?.candidate?.is_sharpe ?? run.candidateSharpe ?? null;
  const real = Array.isArray(nulls) && nulls.length > 0 && cand !== null;

  const model = useMemo(() => {
    if (!real || !nulls || cand === null) return null;
    let lo = Math.min(cand, ...nulls);
    let hi = Math.max(cand, ...nulls);
    const pad = (hi - lo) * 0.06 || 0.5;
    lo -= pad;
    hi += pad;
    const N = 44;
    const counts = new Array(N).fill(0);
    for (const v of nulls) counts[Math.min(N - 1, Math.max(0, Math.floor(((v - lo) / (hi - lo)) * N)))] += 1;
    const max = Math.max(1, ...counts);
    return { lo, hi, bars: counts.map((c) => (c === 0 ? 0 : 0.06 + (c / max) * 0.94)), candX: ((cand - lo) / (hi - lo)) * 100 };
  }, [real, nulls, cand]);

  const illustrative = useMemo(() => {
    const rng = seeded(4242);
    const N = 44;
    const bs = Array.from({ length: N }, (_, i) => {
      const x = (i + 0.5) / N;
      const z = (x - 0.5) / 0.15;
      return 0.14 + Math.exp(-0.5 * z * z) * 0.86 * (0.8 + rng() * 0.32);
    });
    const ds = Array.from({ length: 150 }, () => {
      const u = Math.max(rng(), 1e-9);
      const g = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng());
      const x = Math.max(2, Math.min(98, 50 + g * 15));
      const z = (x - 50) / 15;
      return { x, y: 10 + rng() * 74 * Math.exp(-0.5 * z * z) + rng() * 10 };
    });
    return { bars: bs, dots: ds };
  }, []);

  const bars = model ? model.bars : illustrative.bars;
  return (
    <div className={`sc-null ${model ? "real" : "sampling"}`}>
      <div className="sc-null-field">
        <div className="sc-null-bars" aria-hidden="true">
          {bars.map((h, i) => (
            <motion.span
              key={i}
              style={{ height: `${Math.min(100, h * 100)}%` }}
              initial={reduce ? false : { scaleY: 0 }}
              animate={{ scaleY: 1 }}
              transition={{ delay: i * 0.012, duration: 0.5, ease: EASE_OUT }}
            />
          ))}
        </div>
        {!model && (
          <div className="sc-null-dots" aria-hidden="true">
            {illustrative.dots.map((d, i) => (
              <motion.i
                key={i}
                style={{ left: `${d.x}%`, top: `${d.y}%` }}
                initial={reduce ? false : { opacity: 0 }}
                animate={{ opacity: 0.5 }}
                transition={{ delay: 0.3 + i * 0.004, duration: 0.4 }}
              />
            ))}
          </div>
        )}
        {model ? (
          <motion.div
            className="sc-null-cand"
            style={{ left: `${Math.max(1, Math.min(99, model.candX))}%`, right: "auto" }}
            initial={reduce ? false : { opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.75, duration: 0.5, ease: EASE_OUT }}
          >
            <span className={`sc-null-cand-label ${model.candX > 70 ? "flip" : ""}`}>your strategy · {fmtNum(cand, 2)}</span>
            <i />
          </motion.div>
        ) : (
          <motion.div
            className="sc-null-ghost"
            initial={reduce ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ delay: 0.9, duration: 0.5 }}
          >
            <span className="sc-null-cand-label">your strategy · placed with the verdict</span>
            <i />
          </motion.div>
        )}
      </div>
      {model && (
        <div className="sc-null-axis mono">
          <span>{fmtNum(model.lo, 1)}</span>
          <span className="micro">in-sample sharpe · annualised</span>
          <span>{fmtNum(model.hi, 1)}</span>
        </div>
      )}
      <div className="sc-null-foot micro">
        {s.n
          ? `${fmtInt(s.n)} random-entry nulls · matched to ${fmtInt(s.trade_count)} trades${model ? "" : " · drawn, not streamed"}`
          : "sampling random-entry nulls…"}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ statistics

interface RailDef {
  label: string;
  value: number | null;
  th: number;
  signed?: boolean;
  digits: number;
  /** Rail full-scale for values that are not 0..1 (e.g. trade counts). */
  scale?: number;
}

export function StatsScene({ p, run }: SceneProps) {
  const s = (p.summary ?? {}) as {
    rank?: number;
    of?: number;
    dsr?: number;
    random_pct?: number;
    holdout_random_pct?: number | null;
    is_trades?: number;
    n_trials?: number;
  };
  const rep = run.verdictEvent?.stats ?? run.report?.stats;
  const th = known(run)?.thresholds ?? known(run)?.protocol?.thresholds;
  const pct = s.rank && s.of ? (s.of - s.rank) / s.of : null;
  // Decided up front, not from the finished summary: a running v2 stage must not show v1 rows.
  const v2 = s.random_pct !== undefined || !isV1(run);
  // Protocol v2.1 adds E6 (enough distinct look-alikes). Its value is the look-alike count the
  // stats already carry, so it shows here; E5 waits for the diagnosis. Live runs follow the
  // server's current protocol (v2.1), like `isV1`'s assumption.
  const rep0 = known(run);
  const hasE6 =
    !!rep0?.verdict?.gates?.some((g) => g.id === "E6") ||
    th?.min_lookalikes !== undefined ||
    (!rep0 && run.mode === "live");
  const rows: RailDef[] = v2
    ? [
        { label: gateLabel("E1"), value: s.random_pct ?? null, th: th?.random_pct ?? 0.95, digits: 3 },
        {
          label: `${gateLabel("E2")}${s.n_trials && !hasE6 ? ` · N ${s.n_trials}` : ""}`,
          value: s.dsr ?? null,
          th: th?.dsr ?? 0.95,
          digits: 3,
        },
        {
          label: gateLabel("E3"),
          value: s.holdout_random_pct ?? null,
          th: th?.holdout_random_pct ?? 0.5,
          digits: 3,
        },
        { label: gateLabel("E4"), value: s.is_trades ?? null, th: th?.min_trades ?? 30, digits: 0, scale: 60 },
        ...(hasE6
          ? [{ label: gateLabel("E6"), value: s.n_trials ?? null, th: th?.min_lookalikes ?? 30, digits: 0, scale: 60 }]
          : []),
      ]
    : [
        { label: "placebo percentile", value: pct, th: th?.placebo_pct ?? 0.95, digits: 3 },
        { label: "deflated sharpe", value: s.dsr ?? null, th: th?.dsr ?? 0.95, digits: 3 },
        { label: "holdout sharpe", value: rep?.holdout_sharpe ?? null, th: th?.holdout_sharpe ?? 0, signed: true, digits: 2 },
        { label: "random-placebo pct", value: rep?.random_percentile ?? null, th: th?.random_pct ?? 0.95, digits: 3 },
      ];
  return (
    <div className="sc-stats">
      {rows.map((r, i) => {
        const pass = r.value === null ? null : r.signed ? r.value > r.th : r.value >= r.th;
        const sc = r.scale ?? 1;
        const clamped = r.value === null ? 0 : Math.max(0, Math.min(1, r.value / sc));
        const signedWidth = r.value === null ? 0 : Math.min(Math.abs(r.value) / 2, 1) * 70;
        return (
          <div key={r.label} className="sc-stat">
            <div className="sc-stat-top">
              <span className="micro">{r.label}</span>
              <span className="sc-stat-th micro">{r.signed ? `> ${r.th}` : `≥ ${r.th}`}</span>
              <span className={`sc-stat-val ${pass === true ? "good" : pass === false ? "bad" : "dim"}`}>
                {r.value === null ? (
                  <span className="micro sealed-word">
                    {p.status === "done" && v2 ? "n/a · not enough data" : "sealed until the verdict"}
                  </span>
                ) : (
                  <NumberTicker value={r.value} digits={r.digits} delay={i * 0.08} />
                )}
              </span>
            </div>
            <div className="sc-stat-rail">
              {r.signed ? (
                <>
                  <motion.div
                    className={`sc-stat-fill ${pass ? "good" : "bad"}`}
                    initial={{ width: 0 }}
                    animate={{ width: `${signedWidth}%` }}
                    transition={{ duration: 0.9, ease: EASE_OUT, delay: 0.1 }}
                    style={{
                      left: r.value !== null && r.value < 0 ? undefined : "30%",
                      right: r.value !== null && r.value < 0 ? "70%" : undefined,
                    }}
                  />
                  <span className="sc-stat-tick" style={{ left: "30%" }} />
                </>
              ) : (
                <>
                  <motion.div
                    className={`sc-stat-fill ${pass === true ? "good" : "bad"}`}
                    initial={{ width: 0 }}
                    animate={{ width: `${clamped * 100}%` }}
                    transition={{ duration: 0.9, ease: EASE_OUT, delay: 0.1 }}
                  />
                  <span className="sc-stat-tick" style={{ left: `${(r.th / sc) * 100}%` }} />
                </>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ------------------------------------------------------------------ verdict

const STOP_REASON: Record<string, string> = {
  safety: "the signals moved when the future was hidden",
  fidelity: "the translation did not reproduce the original",
  translate: "no faithful translation into the strategy language",
  intake: "the source could not be read",
};

interface Criterion {
  key: string;
  label: string;
  value: number | null;
  th: number;
  signed?: boolean;
  digits: number;
  /** Protocol v2 gates carry their own pass/fail (E5 has two ways to pass). */
  pass?: boolean;
  /** Tooltip: the question the gate asks. */
  title?: string;
  /** E5's second route ("or rank ≥ 0.95"), when the report is known. */
  alt?: string;
}

// ------------------------------------------------------------------ diagnosis

const short = (asset: string) => asset.replace("USDT", "");

/** The seven measurements the diagnosis runs (backend/pipeline.py `_diagnose`), each with the
 *  number it produced — shown only when the report is known (replay, peek). */
const DIAG_CHECKS: { key: string; label: string; result: (e: EdgeReport) => string | null }[] = [
  {
    key: "costs",
    label: "costs",
    result: (e) => {
      const c = e.costs;
      if (!c) return null;
      if (c.breakeven_bps_per_side != null) return `break-even ${fmtNum(c.breakeven_bps_per_side, 1)} bps/side`;
      return c.net_is_sharpe != null ? `net sharpe ${fmtNum(c.net_is_sharpe, 2)}` : null;
    },
  },
  {
    key: "market",
    label: "market exposure",
    result: (e) => {
      const m = e.market;
      if (!m?.is) return null;
      return `β ${fmtNum(m.is.beta, 2)} · ${fmtPct(m.exposure_is, 0)} in market`;
    },
  },
  {
    key: "years",
    label: "calendar years",
    result: (e) => (e.years ? `${e.years.years_positive} of ${e.years.years} positive` : null),
  },
  {
    key: "regimes",
    label: "regimes",
    result: (e) => {
      const rows = [...(e.regimes?.trend ?? []), ...(e.regimes?.volatility ?? [])].filter(
        (r) => r.strategy_ann_return != null,
      );
      if (rows.length < 2) return null;
      const sorted = [...rows].sort((a, b) => (b.strategy_ann_return ?? 0) - (a.strategy_ann_return ?? 0));
      return `best ${sorted[0].regime} · worst ${sorted[sorted.length - 1].regime}`;
    },
  },
  {
    key: "drawdowns",
    label: "trades & drawdowns",
    result: (e) => {
      const dd = e.drawdowns?.max_drawdown;
      const n = e.trades?.n;
      if (dd == null && !n) return null;
      return [n ? `${fmtInt(n)} trades` : null, dd != null ? `max dd ${fmtPct(dd, 0)}` : null].filter(Boolean).join(" · ");
    },
  },
  {
    key: "replication",
    label: "other coins",
    result: (e) => {
      const rows = (e.replication ?? []).filter((r) => !r.error && r.random_pct != null).slice(0, 2);
      if (!rows.length) return null;
      return rows.map((r) => `${short(r.asset)} ${fmtPct(r.random_pct, 0)}`).join(" · ") + " vs random";
    },
  },
  {
    key: "family",
    label: "look-alike family",
    result: (e) => (e.family?.rate != null ? `${fmtPct(e.family.rate, 0)} share the edge` : null),
  },
];

const SEV_RANK: Record<string, number> = { critical: 0, warning: 1, info: 2, positive: 3 };

/** The diagnosis act. While the backend measures, a scan walks the seven checks (no ✓ until the
 *  phase is done). When the diagnosis lands, the checks resolve one by one — with their numbers
 *  when the report is known — then the diagnosis, the gates and the top findings arrive. */
export function DiagnoseScene({ p, run }: SceneProps) {
  const reduce = useReducedMotion();
  const rep = known(run);
  const ev = run.diagnosisEvent;
  const diagnosis = ev?.diagnosis ?? rep?.diagnosis ?? rep?.verdict?.diagnosis ?? null;
  const gates = ev?.gates ?? rep?.verdict?.gates ?? null;
  const verdict = ev?.verdict ?? rep?.verdict?.code ?? null;
  const findings = (ev?.findings?.length ? ev.findings : rep?.findings ?? [])
    .slice()
    .sort((a, b) => (SEV_RANK[a.severity] ?? 9) - (SEV_RANK[b.severity] ?? 9))
    .slice(0, 3);
  const failed = p.status === "failed";
  const done = !failed && (p.status === "done" || !!ev);
  const meta = verdict ? VERDICT_META[verdict] : null;
  // live runs carry the measurements on the diagnosis event; restored runs read the report
  const edge = ev?.edge ?? rep?.edge ?? null;
  const n = DIAG_CHECKS.length;

  // running: a scan walks the checks; done: ticks land one by one.
  const [scan, setScan] = useState(0);
  const [landed, setLanded] = useState(done && reduce ? n : 0);
  useEffect(() => {
    if (done || failed || reduce) return;
    const id = window.setInterval(() => setScan((v) => (v + 1) % n), 260);
    return () => window.clearInterval(id);
  }, [done, failed, reduce, n]);
  useEffect(() => {
    if (!done) {
      setLanded(0);
      return;
    }
    if (reduce) {
      setLanded(n);
      return;
    }
    let k = 0;
    const id = window.setInterval(() => {
      k += 1;
      setLanded(k);
      if (k >= n) window.clearInterval(id);
    }, 90);
    return () => window.clearInterval(id);
  }, [done, reduce, n]);
  const resolved = landed >= n;

  return (
    <div className="sc-diag" style={meta ? ({ ["--vcolor" as string]: meta.color } as CSSProperties) : undefined}>
      <ul className={`sc-diag-steps ${done ? "" : failed ? "halted" : "scanning"}`}>
        {DIAG_CHECKS.map((c, i) => {
          const ticked = done && i < landed;
          const value = ticked && edge ? c.result(edge) : null;
          return (
            <motion.li
              key={c.key}
              className={ticked ? "done" : !done && !failed && !reduce && i === scan ? "scan" : ""}
              initial={reduce ? false : { opacity: 0, x: -6 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ duration: 0.3, ease: EASE_OUT, delay: reduce ? 0 : i * 0.07 }}
            >
              {/* a ✓ is a result: only once the diagnosis is in */}
              <i aria-hidden="true">{ticked ? "✓" : "·"}</i>
              <span className="sc-diag-step-label">{c.label}</span>
              {value && (
                <motion.b
                  className="sc-diag-step-val"
                  initial={reduce ? false : { opacity: 0, x: -4 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ duration: 0.25, ease: EASE_OUT }}
                >
                  {value}
                </motion.b>
              )}
            </motion.li>
          );
        })}
      </ul>
      <div className="sc-diag-side">
        {failed ? (
          <p className="sc-diag-wait micro">the diagnosis could not finish — the verdict still stands on the gates</p>
        ) : diagnosis && resolved ? (
          <motion.div
            className="sc-diag-out"
            initial={reduce ? false : { opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.45, ease: EASE_OUT }}
          >
            <span className="micro">diagnosis</span>
            <h3>{diagnosis.title}</h3>
            <p>{diagnosis.headline}</p>
            {gates && (
              <div className="sc-diag-gates">
                {gates.map((g, i) => (
                  <motion.span
                    key={g.id}
                    className={g.pass ? "pass" : "fail"}
                    title={gateQuestion(g.id, g.question)}
                    initial={reduce ? false : { opacity: 0, scale: 0.9 }}
                    animate={{ opacity: 1, scale: 1 }}
                    transition={{ duration: 0.25, ease: EASE_OUT, delay: reduce ? 0 : 0.2 + i * 0.06 }}
                  >
                    {gateLabel(g.id, g.name)} {g.pass ? "✓" : "✕"}
                  </motion.span>
                ))}
              </div>
            )}
            {findings.length > 0 && (
              <ul className="sc-diag-findings">
                {findings.map((f, i) => (
                  <motion.li
                    key={`${f.id}-${i}`}
                    className={f.severity}
                    initial={reduce ? false : { opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.3, ease: EASE_OUT, delay: reduce ? 0 : 0.55 + i * 0.14 }}
                  >
                    <i aria-hidden="true" />
                    <span className="micro">{f.severity}</span>
                    {f.title}
                  </motion.li>
                ))}
              </ul>
            )}
          </motion.div>
        ) : (
          <p className="sc-diag-wait micro">
            {done ? "reading the measurements" : "measuring what the returns are made of"}
            <span className="dots" aria-hidden="true"><i /><i /><i /></span>
          </p>
        )}
      </div>
    </div>
  );
}

/** The verdict act. While Claude writes the explanation the stage deliberates: the criteria known
 *  from the statistics phase are resolved, the rest stay sealed. The verdict event carries all
 *  four — the sealed ones resolve, then the stamp lands (and later hands off to the dossier). */
export function VerdictScene({ run }: SceneProps) {
  const v = run.verdictEvent;
  const reduce = useReducedMotion();
  const statsRan = run.phases.stats.startSeq !== undefined;
  const [landed, setLanded] = useState(false);

  useEffect(() => {
    if (!v) {
      setLanded(false);
      return;
    }
    const t = window.setTimeout(() => setLanded(true), statsRan && !reduce ? 700 : 60);
    return () => window.clearTimeout(t);
  }, [v, statsRan, reduce]);

  const meta = v ? VERDICT_META[v.verdict] : null;
  const ss = (run.phases.stats.summary ?? {}) as { rank?: number; of?: number; dsr?: number };
  const vs = v?.stats;
  const th = run.report?.thresholds;
  const pct =
    vs?.placebo_percentile ?? (ss.rank && ss.of ? (ss.of - ss.rank) / ss.of : null);
  const gates = v?.gates ?? run.diagnosisEvent?.gates ?? null;
  // The verdict event's gates are slim (no unit / question / alt route); the known report has them.
  const fullGates = known(run)?.verdict?.gates ?? null;
  const criteria: Criterion[] = gates
    ? gates.map((g) => {
        const full = fullGates?.find((x) => x.id === g.id);
        const alt =
          full?.alt_value != null
            ? `or rank ${fmtNum(full.alt_value, 2)} (≥ ${fmtNum(full.alt_threshold ?? 0.95, 2)})`
            : undefined;
        return {
          key: g.id,
          label: gateLabel(g.id, g.name),
          value: g.value,
          th: g.threshold,
          digits: gateDigits({ id: g.id, unit: g.unit ?? full?.unit }),
          pass: g.pass,
          title: gateQuestion(g.id, full?.question ?? g.question),
          alt,
        };
      })
    : [
        { key: "pct", label: "placebo pct", value: pct ?? null, th: th?.placebo_pct ?? 0.95, digits: 3 },
        { key: "dsr", label: "deflated sharpe", value: vs?.dsr ?? ss.dsr ?? null, th: th?.dsr ?? 0.95, digits: 3 },
        { key: "hold", label: "holdout sharpe", value: vs?.holdout_sharpe ?? null, th: th?.holdout_sharpe ?? 0, signed: true, digits: 2 },
        { key: "rand", label: "random pct", value: vs?.random_percentile ?? null, th: th?.random_pct ?? 0.95, digits: 3 },
      ];
  const diag = v?.diagnosis ?? run.diagnosisEvent?.diagnosis ?? null;

  const outcomes = outcomesFor(run);
  const stopGate = runOrder(run.phases).find((n) => outcomes[n] === "failed" || outcomes[n] === "stopped");

  return (
    <div className="sc-verdict" style={meta ? ({ ["--vcolor" as string]: meta.color, ["--vtint" as string]: meta.tint } as CSSProperties) : undefined}>
      <div className="sc-verdict-stage">
        {!landed && (
          <motion.div
            className="stamp-ghost"
            initial={{ opacity: 0, scale: 0.96 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: 0.5, ease: EASE_OUT }}
          >
            <span className="micro">{v ? "sealing" : "deliberating"}</span>
          </motion.div>
        )}
        {landed && v && meta && (
          <>
            {!reduce && (
              <>
                <motion.span
                  className="sc-verdict-ring"
                  initial={{ scale: 0.4, opacity: 0.7 }}
                  animate={{ scale: 2.6, opacity: 0 }}
                  transition={{ duration: 1.1, ease: EASE_OUT }}
                />
                <motion.span
                  className="sc-verdict-ring"
                  initial={{ scale: 0.4, opacity: 0.5 }}
                  animate={{ scale: 3.4, opacity: 0 }}
                  transition={{ duration: 1.4, ease: EASE_OUT, delay: 0.12 }}
                />
              </>
            )}
            <motion.div
              layoutId="stamp"
              className="stamp-big"
              initial={reduce ? false : { scale: 2.4, rotate: -10, opacity: 0, filter: "blur(4px)" }}
              animate={{ scale: 1, rotate: -3.5, opacity: 1, filter: "blur(0px)" }}
              transition={{ type: "spring", stiffness: 170, damping: 18 }}
            >
              <div className="stamp-inner">
                <div className="stamp-kicker">placebo · verdict</div>
                <div className="stamp-label">
                  {v.emoji && <span className="stamp-emoji">{v.emoji}</span>}
                  {meta.short}
                </div>
                <div className="stamp-rule" />
                <div className="stamp-sub">
                  pre-registered thresholds{run.report?.seed != null ? ` · seed ${run.report.seed}` : ""}
                </div>
              </div>
            </motion.div>
            {diag && (
              <motion.p
                className="sc-verdict-diag"
                initial={reduce ? false : { opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.4, ease: EASE_OUT, delay: 0.5 }}
              >
                <b>{diag.title}</b> — {diag.headline}
              </motion.p>
            )}
          </>
        )}
      </div>

      {statsRan ? (
        <div
          className={`sc-crit n${criteria.length}`}
          role="list"
          style={{ ["--n" as string]: criteria.length } as CSSProperties}
        >
          {criteria.map((c, i) => {
            const known = c.value !== null || c.pass !== undefined;
            const pass = c.pass !== undefined ? c.pass : !known ? null : c.signed ? (c.value as number) > c.th : (c.value as number) >= c.th;
            return (
              <div
                key={c.key}
                role="listitem"
                title={c.title}
                className={`sc-crit-cell ${known ? (pass ? "pass" : "fail") : "sealed"}`}
              >
                <span className="micro">{c.label}</span>
                <span className="sc-crit-val">
                  {known && c.value !== null ? (
                    <NumberTicker value={c.value as number} digits={c.digits} delay={v ? i * 0.12 : 0} duration={0.6} />
                  ) : known ? (
                    <span className="micro">n/a</span>
                  ) : (
                    <span className="sc-crit-seal" aria-label="sealed" />
                  )}
                </span>
                <span className="sc-crit-th micro">
                  <span>
                    {c.signed ? ">" : "≥"} {fmtNum(c.th, c.signed ? 1 : c.digits === 0 ? 0 : 2)}
                  </span>
                  <i className="sc-crit-mark" aria-hidden="true">
                    {known ? (pass ? "✓" : "✕") : "·"}
                  </i>
                </span>
                {c.alt && <span className="sc-crit-alt micro">{c.alt}</span>}
              </div>
            );
          })}
        </div>
      ) : v && stopGate ? (
        <p className="sc-verdict-reason">
          stopped at <b>{PHASE_META[stopGate].label}</b> —{" "}
          {(run.phases[stopGate].summary as { error?: string | null } | null | undefined)?.error
            ? `could not run the original (${(run.phases[stopGate].summary as { error?: string }).error})`
            : STOP_REASON[stopGate] ?? "the trial could not continue"}
        </p>
      ) : null}

      <p className={`sc-verdict-note micro ${v ? "done" : ""}`}>
        {v ? "explanation written · opening the dossier" : "claude is writing the explanation"}
        {!v && <span className="dots" aria-hidden="true"><i /><i /><i /></span>}
      </p>
    </div>
  );
}

export function sceneFor(phase: string) {
  switch (phase) {
    case "intake":
      return IntakeScene;
    case "translate":
      return TranslateScene;
    case "fidelity":
      return FidelityScene;
    case "safety":
      return SafetyScene;
    case "placebo":
      return PlaceboScene;
    case "backtest":
      return NullScene;
    case "stats":
      return StatsScene;
    case "diagnose":
      return DiagnoseScene;
    case "verdict":
      return VerdictScene;
    default:
      return IntakeScene;
  }
}
