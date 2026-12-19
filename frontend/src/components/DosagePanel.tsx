import { useMemo, useState } from "react";
import { motion, useReducedMotion } from "motion/react";
import { ApiError, getDosage } from "../api";
import { fmtInt, fmtNum, fmtPct } from "../format";
import { EASE_OUT } from "../motion";
import type { DosageResult, DosageStats, TrialReport } from "../types";

const money = (v: number | null | undefined) =>
  v == null || !Number.isFinite(v) ? "—" : `$${Math.round(v).toLocaleString("en-US")}`;

/** The server sizes up to this much (backend DosageRequest.capital le=1e9). */
const MAX_CAPITAL = 1_000_000_000;

function Fan({ s, luck, capital }: { s: DosageStats; luck: DosageStats; capital: number }) {
  const m = useMemo(() => {
    const f = s.fan;
    const vals = [...f.p5, ...f.p95, ...luck.fan.p50, capital];
    const lo = Math.min(...vals);
    const hi = Math.max(...vals);
    const n = f.day.length;
    const X = (i: number) => (i / Math.max(1, n - 1)) * 100;
    const Y = (v: number) => 100 - ((v - lo) / Math.max(hi - lo, 1e-9)) * 100;
    const band = (a: number[], b: number[]) =>
      a.map((v, i) => `${i ? "L" : "M"}${X(i).toFixed(2)} ${Y(v).toFixed(2)}`).join(" ") +
      " " +
      b.map((v, i) => ({ v, i })).reverse().map((p) => `L${X(p.i).toFixed(2)} ${Y(p.v).toFixed(2)}`).join(" ") +
      " Z";
    const line = (a: number[]) => a.map((v, i) => `${i ? "L" : "M"}${X(i).toFixed(2)} ${Y(v).toFixed(2)}`).join(" ");
    return { outer: band(f.p95, f.p5), inner: band(f.p75, f.p25), mid: line(f.p50), luck: line(luck.fan.p50), cap: Y(capital) };
  }, [s, luck, capital]);
  return (
    <div className="ds-fan">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label="Range of outcomes over time">
        <path className="ds-outer" d={m.outer} />
        <path className="ds-inner" d={m.inner} />
        <line className="ds-cap" x1="0" x2="100" y1={m.cap} y2={m.cap} vectorEffect="non-scaling-stroke" />
        <path className="ds-luck" d={m.luck} vectorEffect="non-scaling-stroke" />
        <path className="ds-mid" d={m.mid} vectorEffect="non-scaling-stroke" />
      </svg>
    </div>
  );
}

function Scenario({ title, s, capital, tone }: { title: string; s: DosageStats | null; capital: number; tone?: string }) {
  if (!s) return null;
  return (
    <div className={`ds-sc ${tone ?? ""}`}>
      <h3>{title}</h3>
      <div className="ds-sc-main">
        <b>{money(s.final_p50)}</b>
        <span className="micro">median after the horizon</span>
      </div>
      <div className="ds-sc-rows micro">
        <span>
          1-in-20 worst <b>{money(s.final_p5)}</b>
        </span>
        <span>
          1-in-20 best <b>{money(s.final_p95)}</b>
        </span>
        <span>
          chance of a loss <b>{fmtPct(s.p_loss, 0)}</b>
        </span>
        <span>
          1-in-20 drawdown <b>{fmtPct(s.max_dd_1_in_20, 0)}</b>
        </span>
      </div>
      <span className="micro ds-sc-ret">{fmtPct(s.final_p50 / capital - 1, 1)} median</span>
    </div>
  );
}

export function DosagePanel({ trialId, report }: { trialId: string; report: TrialReport }) {
  const reduce = useReducedMotion();
  // held as typed, so the field can be cleared and retyped; checked against the server's 1e9 cap
  const [capitalText, setCapitalText] = useState("10000");
  const capital = Number(capitalText);
  const capitalOk = capitalText.trim() !== "" && Number.isFinite(capital) && capital > 0 && capital <= MAX_CAPITAL;
  const [horizon, setHorizon] = useState(90);
  const [maxDd, setMaxDd] = useState(20);
  const [res, setRes] = useState<DosageResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!report.translation?.strategy || !report.stats) return null;

  async function compute() {
    if (!capitalOk) return;
    setBusy(true);
    setError(null);
    try {
      setRes(await getDosage(trialId, { capital, horizon_days: horizon, max_drawdown_pct: maxDd }));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "could not compute");
    } finally {
      setBusy(false);
    }
  }

  const sc = res?.scenarios;
  return (
    <div className="ds">
      <form
        className="ds-form"
        // our own check (capitalOk) is the only gate: native step/range bubbles would block silently
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void compute();
        }}
      >
        <label>
          <span className="micro">if I put in</span>
          <input
            type="number"
            inputMode="numeric"
            min={0}
            max={MAX_CAPITAL}
            step={100}
            value={capitalText}
            aria-invalid={!capitalOk}
            onChange={(e) => setCapitalText(e.target.value)}
          />
        </label>
        <label>
          <span className="micro">for</span>
          <select value={horizon} onChange={(e) => setHorizon(Number(e.target.value))}>
            {[30, 90, 180, 365].map((d) => (
              <option key={d} value={d}>
                {d} days
              </option>
            ))}
          </select>
        </label>
        <label>
          <span className="micro">and can stomach a drawdown of</span>
          <select value={maxDd} onChange={(e) => setMaxDd(Number(e.target.value))}>
            {[5, 10, 15, 20, 30, 40, 50].map((d) => (
              <option key={d} value={d}>
                {d}%
              </option>
            ))}
          </select>
        </label>
        <button type="submit" className="dr-run" disabled={busy || !capitalOk}>
          {busy ? "simulating 2,000 paths…" : "show the range of outcomes"} <span aria-hidden="true">→</span>
        </button>
      </form>
      {!capitalOk && (
        <p className="ds-note micro">enter an amount above $0 and up to ${MAX_CAPITAL.toLocaleString("en-US")}</p>
      )}
      {error && <p className="dr-err">{error}</p>}
      {res && sc && (
        <motion.div
          className="ds-out"
          initial={reduce ? false : { opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35, ease: EASE_OUT }}
        >
          <div className="ds-scs">
            <Scenario title="if the backtest edge holds" s={sc.edge_holds} capital={res.capital} tone="holds" />
            <Scenario title="if the edge is luck (same risk, no edge)" s={sc.edge_is_luck} capital={res.capital} tone="luck" />
            <Scenario title={`buy & hold ${(report.input?.asset ?? "").replace("USDT", "")}`} s={sc.buy_hold} capital={res.capital} />
          </div>
          <Fan s={sc.edge_holds} luck={sc.edge_is_luck} capital={res.capital} />
          <div className="fw-legend micro">
            <span><i className="lg-band" /> edge holds: 5–95% and 25–75% of 2,000 paths</span>
            <span><i className="lg-s" /> median</span>
            <span><i className="lg-luck" /> median if the edge is luck</span>
          </div>
          <p className="ds-size">
            To keep a 1-in-20 drawdown within <b>{fmtInt(res.max_drawdown_pct)}%</b> over {fmtInt(res.horizon_days)} days, size
            this strategy at <b>{fmtPct(res.size_for_limit, 0)}</b> of the capital
            {res.at_size ? (
              <>
                {" "}
                — median {money(res.at_size.final_p50)}, 1-in-20 worst {money(res.at_size.final_p5)}
              </>
            ) : null}
            .
          </p>
          <p className="fw-disc micro">
            {res.disclaimer} Stationary block bootstrap of the strategy's own daily net returns (mean block{" "}
            {fmtNum(10, 0)} days, {fmtInt(res.paths)} paths). The verdict for this strategy is{" "}
            {res.context?.verdict ?? "—"}
            {res.context?.diagnosis ? ` (${res.context.diagnosis})` : ""}.
          </p>
        </motion.div>
      )}
    </div>
  );
}
