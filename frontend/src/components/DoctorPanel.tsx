import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { motion, useReducedMotion } from "motion/react";
import { ApiError, getJob, listTrialJobs, startDoctor, trialFromStrategy } from "../api";
import { copyText, fmtInt, fmtNum, fmtPct } from "../format";
import { scrollReachable, toast } from "../hooks";
import { EASE_OUT } from "../motion";
import { navigate } from "../router";
import type { DoctorResult, DoctorTreatment, TrialReport } from "../types";
import { RX_LABEL } from "./V2Panels";

type Status = "idle" | "starting" | "running" | "done" | "failed";

const OUTCOME: Record<string, { title: string; tone: string; line: string }> = {
  improved: {
    title: "Found a better version",
    tone: "good",
    line:
      "Better on validation, beats random timing on the sealed holdout, and significant after counting every try. " +
      "Promote it to a full trial: all six gates still decide the verdict.",
  },
  promising: {
    title: "Promising, not yet significant",
    tone: "warn",
    line: "Better on validation and holds on the sealed holdout, but the deflated Sharpe is below 0.95 once every try is counted.",
  },
  not_better: {
    title: "Nothing beat the original honestly",
    tone: "bad",
    line: "The best validation treatment did not hold up on the sealed holdout or was not better than the original.",
  },
  no_survivor: {
    title: "No treatment survived validation",
    tone: "bad",
    line: "None of the top 5 on train beat the median random-timing strategy on validation, so the holdout stayed sealed.",
  },
};

function Scatter({ items, baseline }: { items: DoctorTreatment[]; baseline: DoctorResult["baseline"] | null }) {
  const pts = items.filter((t) => t.train_sharpe != null && t.train_pct != null);
  // robust x-domain: 5th..95th percentile plus the original; outliers are pinned to the edges
  const xs = pts.map((t) => t.train_sharpe as number).sort((a, b) => a - b);
  const q = (p: number) => (xs.length ? xs[Math.min(xs.length - 1, Math.max(0, Math.round(p * (xs.length - 1))))] : 0);
  const base = baseline?.train_sharpe ?? null;
  let lo = Math.min(q(0.05), base ?? Infinity, 0);
  let hi = Math.max(q(0.95), base ?? -Infinity, 0);
  const pad = Math.max(0.15, (hi - lo) * 0.08);
  lo -= pad;
  hi += pad;
  const X = (v: number) => Math.max(1.5, Math.min(98.5, ((v - lo) / (hi - lo)) * 100));
  const Y = (p: number) => 4 + (1 - p) * 92;
  return (
    <div className="dr-scatter">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label="Treatments: train Sharpe vs timing percentile">
        <line className="dr-axis" x1="0" x2="100" y1={Y(0.5)} y2={Y(0.5)} vectorEffect="non-scaling-stroke" />
        {lo < 0 && hi > 0 && <line className="dr-axis" x1={X(0)} x2={X(0)} y1="0" y2="100" vectorEffect="non-scaling-stroke" />}
      </svg>
      {pts.map((t) => (
        <motion.span
          key={t.i}
          className={`dr-pt ${t.finalist ? "fin" : ""}`}
          style={{ left: `${X(t.train_sharpe as number)}%`, top: `${Y(t.train_pct as number)}%` }}
          initial={{ scale: 0, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          transition={{ type: "spring", stiffness: 260, damping: 20 }}
          title={`#${t.i} ${t.rx} · ${t.change} · train sharpe ${fmtNum(t.train_sharpe, 2)} · beats ${fmtPct(t.train_pct, 0)} of random`}
        />
      ))}
      {baseline?.train_sharpe != null && baseline.train_pct != null && (
        <span className="dr-pt base" style={{ left: `${X(baseline.train_sharpe)}%`, top: `${Y(baseline.train_pct)}%` }} title="original strategy" />
      )}
      <span className="dr-lab x micro">train sharpe →</span>
      <span className="dr-lab y micro">beats % of random timing ↑</span>
    </div>
  );
}

export function DoctorPanel({ trialId, report, autoStart = 0 }: { trialId: string; report: TrialReport; autoStart?: number }) {
  const reduce = useReducedMotion();
  const [status, setStatus] = useState<Status>("idle");
  const [jobId, setJobId] = useState<string | null>(null);
  const [items, setItems] = useState<DoctorTreatment[]>([]);
  const [baseline, setBaseline] = useState<DoctorResult["baseline"] | null>(null);
  const [phase, setPhase] = useState<string>("");
  const [result, setResult] = useState<DoctorResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [promoting, setPromoting] = useState(false);
  const esRef = useRef<EventSource | null>(null);
  const pollRef = useRef<number | null>(null);
  const eligible = !!report.translation?.strategy && !!report.stats;

  const loadResult = useCallback(async (id: string) => {
    const job = await getJob(id);
    if (job.status === "done" && job.result && !job.result.error) {
      setResult(job.result);
      setItems(job.result.treatments ?? []);
      setBaseline(job.result.baseline ?? null);
      setStatus("done");
    } else if (job.status === "failed" || job.status === "done") {
      // failed, or "done" without a usable result: either way the run is over
      setError(job.result?.error ?? "the Doctor finished without a result");
      setStatus("failed");
    }
    return job;
  }, []);

  const stopPolling = useCallback(() => {
    if (pollRef.current !== null) window.clearTimeout(pollRef.current);
    pollRef.current = null;
  }, []);

  /** The live stream dropped: follow the job by polling until it ends (at most ~10 minutes). */
  const pollJob = useCallback(
    (id: string, tries = 0) => {
      stopPolling();
      pollRef.current = window.setTimeout(async () => {
        pollRef.current = null;
        try {
          const job = await loadResult(id);
          if (job.status === "done" || job.status === "failed") return;
        } catch {
          /* transient: try again */
        }
        if (tries < 200) pollJob(id, tries + 1);
        else {
          setError("lost track of the Doctor's run — reload the page to see its result");
          setStatus("failed");
        }
      }, tries === 0 ? 400 : 3000);
    },
    [loadResult, stopPolling],
  );

  const attach = useCallback(
    (id: string) => {
      esRef.current?.close();
      stopPolling();
      const es = new EventSource(`/api/jobs/${encodeURIComponent(id)}/events`);
      esRef.current = es;
      setStatus("running");
      es.onmessage = (msg) => {
        let ev: { type: string; payload: Record<string, unknown> };
        try {
          ev = JSON.parse(msg.data);
        } catch {
          return;
        }
        const p = ev.payload as Record<string, any>;
        if (ev.type === "phase_started") setPhase(String(p.label ?? p.phase ?? ""));
        if (ev.type === "phase_done" && p.phase === "baseline" && p.summary) setBaseline(p.summary as DoctorResult["baseline"]);
        if (ev.type === "treatment_scored") {
          setItems((prev) => (prev.some((t) => t.i === p.i) ? prev : [...prev, p as DoctorTreatment]));
        }
        if (ev.type === "finalist") {
          setItems((prev) => prev.map((t) => (t.i === p.i ? { ...t, ...p, finalist: true } : t)));
        }
        if (ev.type === "doctor_done") {
          es.close();
          loadResult(id).catch(() => undefined);
        }
        if (ev.type === "error") {
          es.close();
          setError(String(p.message ?? "the Doctor failed"));
          setStatus("failed");
        }
      };
      es.onerror = () => {
        // the stream closes after doctor_done; otherwise follow the job by polling until it ends
        es.close();
        pollJob(id);
      };
    },
    [pollJob, stopPolling],
  );

  useEffect(() => {
    let alive = true;
    listTrialJobs(trialId)
      .then(async (jobs) => {
        const doc = jobs.find((j) => j.kind === "doctor");
        if (!doc || !alive) return;
        setJobId(doc.id);
        if (doc.status === "running") attach(doc.id);
        else await loadResult(doc.id);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
      esRef.current?.close();
      stopPolling();
    };
  }, [trialId, attach, loadResult, stopPolling]);

  async function run() {
    setError(null);
    setStatus("starting");
    setItems([]);
    setResult(null);
    try {
      const r = await startDoctor(trialId);
      setJobId(r.job_id);
      attach(r.job_id);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "could not start the Doctor");
      setStatus("failed");
    }
  }

  useEffect(() => {
    if (autoStart > 0 && status === "idle" && eligible) {
      document.getElementById("doctor")?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
      run();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoStart]);

  async function promote() {
    if (!result?.winner) return;
    setPromoting(true);
    try {
      const r = await trialFromStrategy(result.winner.strategy, trialId, {
        fee_bps: report.input?.fee_bps,
        slippage_bps: report.input?.slippage_bps,
      });
      toast("full trial started for the treatment");
      navigate(`/trial/${r.trial_id}`);
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "could not start the trial");
    } finally {
      setPromoting(false);
    }
  }

  const targets = useMemo(() => {
    const out: string[] = [];
    for (const f of report.findings ?? []) {
      if (f.severity === "positive") continue;
      for (const r of f.rx ?? []) if (!out.includes(r)) out.push(r);
    }
    return out;
  }, [report.findings]);

  if (!eligible) return null;
  const finalists = items.filter((t) => t.finalist);
  const w = result?.winner ?? null;
  const oc = result ? OUTCOME[result.outcome] : null;
  const sp = result?.speed?.nexus;

  return (
    <div className="dr">
      <div className="dr-head">
        <p>
          Ultra-fast writes <b>48 targeted treatments</b> for what the diagnosis found
          {targets.length ? (
            <>
              {" "}
              — <em>{targets.map((r) => RX_LABEL[r] ?? r).join(" · ")}</em>
            </>
          ) : null}
          . PLACEBO then tests them honestly: chosen on <b>train</b>, checked on <b>validation</b>, and the sealed{" "}
          <b>holdout</b> is opened once, for the winner only. Every try is counted against you.
        </p>
        {(status === "idle" || status === "failed" || status === "done") && (
          <button type="button" className="dr-run" onClick={run}>
            {status === "done" ? "run the Doctor again" : "run the Strategy Doctor"} <span aria-hidden="true">→</span>
          </button>
        )}
      </div>

      {(status === "starting" || status === "running" || items.length > 0) && (
        <div className="dr-live">
          <div className="dr-live-head micro">
            <span>{status === "done" ? "treatments" : phase || "starting"}</span>
            <span>
              {fmtInt(items.length)} scored{finalists.length ? ` · ${finalists.length} finalists` : ""}
              {jobId ? ` · job ${jobId}` : ""}
            </span>
          </div>
          <Scatter items={items} baseline={baseline} />
        </div>
      )}

      {error && <p className="dr-err">{error}</p>}

      {result && oc && (
        <motion.div
          className={`dr-result ${oc.tone}`}
          initial={reduce ? false : { opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4, ease: EASE_OUT }}
        >
          <div className="dr-out">
            <span className="micro">doctor's verdict</span>
            <h3>{oc.title}</h3>
            <p>{oc.line}</p>
            <p className="dr-sum">{result.summary}</p>
          </div>
          <div className="tbl-wrap" ref={scrollReachable} role="region" aria-label="Doctor results: the original against each treatment">
            <table className="tbl compact">
              <thead>
                <tr>
                  <th>
                    <span className="sr-only">variant</span>
                  </th>
                  <th className="num">train sharpe</th>
                  <th className="num">validation sharpe</th>
                  <th className="num">validation vs random</th>
                  <th className="num">holdout sharpe</th>
                  <th className="num">holdout vs random</th>
                  <th className="num">DSR (N)</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>original</td>
                  <td className="num">{fmtNum(result.baseline.train_sharpe, 2)}</td>
                  <td className="num">{fmtNum(result.baseline.val_sharpe, 2)}</td>
                  <td className="num">{fmtPct(result.baseline.val_pct, 0)}</td>
                  <td className="num">{fmtNum(result.baseline.holdout_sharpe, 2)}</td>
                  <td className="num">{fmtPct(result.baseline.holdout_pct, 0)}</td>
                  <td className="num">{fmtNum(report.stats?.dsr, 2)} ({fmtInt(report.stats?.n_trials ?? report.stats?.dsr_detail?.N)})</td>
                </tr>
                {w && (
                  <tr className="dr-win">
                    <td>
                      #{w.i} · {RX_LABEL[w.rx] ?? w.rx}
                    </td>
                    <td className="num">{fmtNum(w.train_sharpe, 2)}</td>
                    <td className="num">{fmtNum(w.val_sharpe, 2)}</td>
                    <td className="num">{fmtPct(w.val_pct, 0)}</td>
                    <td className="num">{fmtNum(w.holdout_sharpe, 2)}</td>
                    <td className="num">{fmtPct(w.holdout_pct, 0)}</td>
                    <td className="num">
                      {fmtNum(w.dsr, 2)} ({fmtInt(w.n_trials)})
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          {w && (
            <div className="dr-win-foot">
              <span className="micro">what changed</span>
              <code>{w.change}</code>
              <div className="dr-actions">
                <button type="button" className="dr-run" onClick={promote} disabled={promoting}>
                  {promoting ? "starting…" : "put the treatment on a full trial"} <span aria-hidden="true">→</span>
                </button>
                <button
                  type="button"
                  className="text-btn"
                  onClick={async () => toast((await copyText(JSON.stringify(w.strategy, null, 2))) ? "strategy json copied" : "copy failed")}
                >
                  copy strategy json
                </button>
              </div>
            </div>
          )}
          <p className="dr-foot micro">
            {fmtInt(result.counts.requested)} requests · {fmtInt(result.n_scored)} valid treatments scored ·{" "}
            {fmtInt(result.n_eligible)} with ≥20 train trades · train {result.split.train[0]}→{result.split.train[1]} ·
            validation {result.split.validation[0]}→{result.split.validation[1]} · this lineage now carries{" "}
            {fmtInt(result.ledger.tries_before + result.ledger.tries_added)} tries into the next trial's DSR
            {sp?.calls
              ? ` · Ultra-fast: ${fmtInt(sp.calls)} calls, ${fmtInt(sp.output_tokens)} tokens in ${fmtNum(sp.wall_s, 1)} s (${fmtInt(sp.aggregate_tok_s)} tok/s)`
              : ""}
          </p>
        </motion.div>
      )}
    </div>
  );
}
