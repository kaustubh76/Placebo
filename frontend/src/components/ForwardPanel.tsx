import { useEffect, useMemo, useState } from "react";
import { motion, useReducedMotion } from "motion/react";
import { ApiError, enrollForward, getTrialForward } from "../api";
import { fmtDate, fmtNum, fmtSignedPct, timeAgo } from "../format";
import { EASE_OUT } from "../motion";
import { Link } from "../router";
import type { ForwardRun, ForwardSnapshot, TrialReport } from "../types";

const STATUS_TONE: Record<string, string> = {
  "WITHIN EXPECTATIONS": "good",
  "AHEAD OF BACKTEST": "good",
  "DRIFT ALERT": "bad",
  "TOO EARLY": "dim",
  WAITING: "dim",
};

/** Forward equity, buy & hold and the backtest's 90% band, on a days-since-start axis. */
export function ForwardChart({ snap, height = 200 }: { snap: ForwardSnapshot; height?: number }) {
  const model = useMemo(() => {
    const c = snap.curve;
    if (!c || c.t.length < 2) return null;
    const t0 = new Date(snap.start).getTime();
    const days = c.t.map((t) => (new Date(t).getTime() - t0) / 86_400_000);
    const D = Math.max(days[days.length - 1], 1);
    const band = snap.band;
    const vals = [...c.strategy, ...c.buy_hold, ...(band ? [...band.p5, ...band.p95] : [])].filter((v) => v != null) as number[];
    const lo = Math.min(...vals, 1) * 0.995;
    const hi = Math.max(...vals, 1) * 1.005;
    const X = (d: number) => (d / D) * 100;
    const Y = (v: number) => 100 - ((v - lo) / (hi - lo)) * 100;
    const path = (ds: number[], vs: number[]) => vs.map((v, i) => `${i ? "L" : "M"}${X(ds[i]).toFixed(2)} ${Y(v).toFixed(2)}`).join(" ");
    let area = "";
    if (band && band.day.length > 1) {
      const bd = band.day.filter((d) => d <= D + 0.5);
      const n = bd.length;
      if (n > 1) {
        const up = bd.map((d, i) => `${i ? "L" : "M"}${X(d).toFixed(2)} ${Y(band.p95[i]).toFixed(2)}`).join(" ");
        const dn = bd
          .map((d, i) => ({ d, v: band.p5[i] }))
          .reverse()
          .map((p) => `L${X(p.d).toFixed(2)} ${Y(p.v).toFixed(2)}`)
          .join(" ");
        area = `${up} ${dn} Z`;
      }
    }
    return {
      s: path(days, c.strategy),
      b: path(days, c.buy_hold),
      area,
      one: Y(1),
      D,
    };
  }, [snap]);
  if (!model) return null;
  return (
    <div className="fw-chart" style={{ height }}>
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label="Forward equity vs backtest band">
        {model.area && <path className="fw-band" d={model.area} />}
        <line className="fw-one" x1="0" x2="100" y1={model.one} y2={model.one} vectorEffect="non-scaling-stroke" />
        <path className="fw-line b" d={model.b} vectorEffect="non-scaling-stroke" />
        <path className="fw-line s" d={model.s} vectorEffect="non-scaling-stroke" />
      </svg>
      <span className="fw-axis micro">day 0</span>
      <span className="fw-axis r micro">day {fmtNum(model.D, 1)}</span>
    </div>
  );
}

export function ForwardPanel({ trialId, report }: { trialId: string; report: TrialReport }) {
  const reduce = useReducedMotion();
  const [run, setRun] = useState<ForwardRun | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const eligible = !!report.translation?.strategy && !!report.data?.range_end;

  useEffect(() => {
    let alive = true;
    const load = () =>
      getTrialForward(trialId)
        .then((r) => alive && setRun(r))
        .catch(() => undefined)
        .finally(() => alive && setLoading(false));
    load();
    const t = window.setInterval(load, 60_000);
    return () => {
      alive = false;
      window.clearInterval(t);
    };
  }, [trialId]);

  async function enroll() {
    setBusy(true);
    setError(null);
    try {
      setRun(await enrollForward(trialId));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "could not start the forward trial");
    } finally {
      setBusy(false);
    }
  }

  if (!eligible) return null;
  const snap = run?.snapshot ?? null;
  const tone = snap ? STATUS_TONE[snap.status] ?? "dim" : "dim";
  const tf = report.input?.timeframe ?? "";
  const end = report.data?.range_end ? fmtDate(report.data.range_end) : "the trial's last bar";

  return (
    <div className="fw">
      {!run ? (
        <div className="fw-cta">
          <p>
            Run these exact rules on every new closed <b>{tf}</b> bar from Binance's public feed, starting right after this
            trial's data ended ({end}) — so the first fresh days show up at once. PLACEBO compares what happens with what the
            backtest promised and raises a <b>drift alert</b> when live results fall below its 1-in-20 worst case.{" "}
            <em>Paper only: no orders are placed, no keys are needed.</em>
          </p>
          <button type="button" className="dr-run" onClick={enroll} disabled={busy || loading}>
            {busy ? "fetching fresh bars…" : "start the paper forward trial"} <span aria-hidden="true">→</span>
          </button>
          {error && <p className="dr-err">{error}</p>}
        </div>
      ) : (
        <motion.div
          className="fw-card"
          initial={reduce ? false : { opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35, ease: EASE_OUT }}
        >
          <div className="fw-top">
            <div className={`fw-status ${tone}`}>
              <span className="micro">phase iv · paper forward trial</span>
              <b>{snap?.status ?? "WAITING"}</b>
              <span>{snap?.status_note ?? "waiting for the first fresh bars"}</span>
            </div>
            <div className="fw-pos">
              <span className="micro">paper position now</span>
              <b className={snap?.position === "LONG" ? "good" : ""}>{snap?.position ?? "—"}</b>
              <span className="micro">
                {snap?.since ? `since ${fmtDate(snap.since)}` : ""}
                {snap?.open_trade?.unrealised_pct != null ? ` · open ${fmtSignedPct(snap.open_trade.unrealised_pct / 100, 1)}` : ""}
              </span>
            </div>
          </div>
          {snap && snap.status !== "WAITING" && (
            <>
              <div className="ep-row fw-nums">
                <div className="ep-cell">
                  <span className="micro">forward return</span>
                  <b className={(snap.forward_return ?? 0) >= 0 ? "good" : "bad"}>{fmtSignedPct(snap.forward_return, 1)}</b>
                </div>
                <div className="ep-cell">
                  <span className="micro">buy &amp; hold, same days</span>
                  <b>{fmtSignedPct(snap.bh_return, 1)}</b>
                </div>
                <div className="ep-cell">
                  <span className="micro">backtest's 90% range</span>
                  <b>
                    {snap.band ? `${fmtSignedPct(snap.band.final_p5, 0)} … ${fmtSignedPct(snap.band.final_p95, 0)}` : "—"}
                  </b>
                </div>
                <div className="ep-cell">
                  <span className="micro">days live · trades</span>
                  <b>
                    {fmtNum(snap.days, 1)} · {snap.n_trades ?? 0}
                  </b>
                </div>
              </div>
              <ForwardChart snap={snap} />
              <div className="fw-legend micro">
                <span><i className="lg-s" /> strategy (paper)</span>
                <span><i className="lg-b" /> buy &amp; hold</span>
                <span><i className="lg-band" /> what the backtest promised (5–95%)</span>
              </div>
            </>
          )}
          <p className="dr-foot micro">
            started {fmtDate(run.start_ts)} · last bar {snap?.asof ? fmtDate(snap.asof) : "—"} · updated{" "}
            {run.last_update ? timeAgo(run.last_update) : "—"} · refreshes every minute ·{" "}
            <Link to="/forward" className="text-btn">
              all forward trials →
            </Link>
          </p>
          <p className="fw-disc micro">Paper forward test on live closed bars. No orders are placed. Not a recommendation.</p>
        </motion.div>
      )}
    </div>
  );
}
