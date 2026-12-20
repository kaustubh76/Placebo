// The peek for one paper forward trial: where it stands against what its own backtest promised, and an
// equity chart you can scrub (strategy, buy & hold, the backtest's 5–95% band), plus its recent trades.
import { useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent } from "react";
import { getForwardRun } from "../../api";
import { fmtDate, fmtNum, fmtSignedPct, signTone, timeAgo } from "../../format";
import type { ForwardRun, ForwardSnapshot } from "../../types";

export const FW_TONE: Record<string, string> = {
  "WITHIN EXPECTATIONS": "good",
  "AHEAD OF BACKTEST": "good",
  "DRIFT ALERT": "bad",
  "TOO EARLY": "dim",
  WAITING: "dim",
};

function bandAt(snap: ForwardSnapshot, day: number): { p5: number; p50: number; p95: number } | null {
  const b = snap.band;
  if (!b || !b.day.length) return null;
  let i = b.day.findIndex((d) => d >= day);
  if (i < 0) i = b.day.length - 1;
  return { p5: b.p5[i], p50: b.p50[i], p95: b.p95[i] };
}

/** Forward equity against the backtest's band; drag or use ←/→ to read any day. */
export function ForwardScrubChart({ snap, height = 190 }: { snap: ForwardSnapshot; height?: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const box = useRef<HTMLDivElement>(null);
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
      if (bd.length > 1) {
        const up = bd.map((d, i) => `${i ? "L" : "M"}${X(d).toFixed(2)} ${Y(band.p95[i]).toFixed(2)}`).join(" ");
        const dn = bd
          .map((d, i) => ({ d, v: band.p5[i] }))
          .reverse()
          .map((p) => `L${X(p.d).toFixed(2)} ${Y(p.v).toFixed(2)}`)
          .join(" ");
        area = `${up} ${dn} Z`;
      }
    }
    return { days, c, D, X, Y, s: path(days, c.strategy), b: path(days, c.buy_hold), area, one: Y(1) };
  }, [snap]);
  if (!model) return <p className="peek-err">No fresh bars yet: the chart starts with the first closed bar.</p>;
  const n = model.days.length;
  const i = hover ?? n - 1;
  const band = bandAt(snap, model.days[i]);
  const pick = (e: PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const day = (Math.max(0, Math.min(1, (e.clientX - r.left) / r.width))) * model.D;
    let best = 0;
    for (let k = 1; k < n; k++) if (Math.abs(model.days[k] - day) < Math.abs(model.days[best] - day)) best = k;
    setHover(best);
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      const step = e.shiftKey ? 10 : 1;
      setHover((h) => Math.max(0, Math.min(n - 1, (h ?? n - 1) + (e.key === "ArrowLeft" ? -step : step))));
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      setHover(e.key === "Home" ? 0 : n - 1);
    } else if (e.key === "Escape") setHover(null);
  };
  return (
    <div className="fwx">
      <div className="fwx-read" aria-live="polite">
        <span className="mono">day {fmtNum(model.days[i], 1)}</span>
        <span className="fwx-s">
          strategy <b className={signTone(model.c.strategy[i] - 1)}>{fmtSignedPct(model.c.strategy[i] - 1, 1)}</b>
        </span>
        <span className="fwx-b">
          buy &amp; hold <b>{fmtSignedPct(model.c.buy_hold[i] - 1, 1)}</b>
        </span>
        {band && (
          <span className="fwx-band">
            promised {fmtSignedPct(band.p5 - 1, 0)} … {fmtSignedPct(band.p95 - 1, 0)}
          </span>
        )}
      </div>
      <div
        ref={box}
        className="fwx-plot"
        style={{ height }}
        tabIndex={0}
        role="slider"
        aria-label="Read the forward chart day by day"
        aria-valuemin={0}
        aria-valuemax={Math.round(model.D)}
        aria-valuenow={Math.round(model.days[i])}
        aria-valuetext={`day ${fmtNum(model.days[i], 1)}: strategy ${fmtSignedPct(model.c.strategy[i] - 1, 1)}, buy and hold ${fmtSignedPct(model.c.buy_hold[i] - 1, 1)}`}
        onPointerMove={pick}
        onPointerDown={pick}
        onPointerLeave={() => setHover(null)}
        onKeyDown={onKey}
      >
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          {model.area && <path className="fw-band" d={model.area} />}
          <line className="fw-one" x1="0" x2="100" y1={model.one} y2={model.one} vectorEffect="non-scaling-stroke" />
          <path className="fw-line b" d={model.b} vectorEffect="non-scaling-stroke" />
          <path className="fw-line s" d={model.s} vectorEffect="non-scaling-stroke" />
          <line className="fwx-cursor" x1={model.X(model.days[i])} x2={model.X(model.days[i])} y1="0" y2="100" vectorEffect="non-scaling-stroke" />
        </svg>
        <i className="fwx-dot" style={{ left: `${model.X(model.days[i])}%`, top: `${model.Y(model.c.strategy[i])}%` }} />
      </div>
      <div className="fwx-axis mono" aria-hidden="true">
        <span>day 0</span>
        <span>drag or ← → to read · day {fmtNum(model.D, 1)}</span>
      </div>
    </div>
  );
}

export function ForwardPeekBody({ runId }: { runId: string }) {
  const [run, setRun] = useState<ForwardRun | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let gone = false;
    setRun(null);
    setError(null);
    getForwardRun(runId)
      .then((r) => !gone && setRun(r))
      .catch((e) => !gone && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      gone = true;
    };
  }, [runId]);
  if (error) return <p className="peek-err">This forward trial could not be loaded ({error}).</p>;
  if (!run) {
    return (
      <div className="peek-sk" aria-busy="true" aria-label="Loading the forward trial">
        <span />
        <span />
      </div>
    );
  }
  const snap = run.snapshot;
  const tone = snap ? FW_TONE[snap.status] ?? "dim" : "dim";
  const trades = (snap?.trades ?? []).slice(-6).reverse();
  return (
    <div className="peek fwpk">
      <div className={`fwpk-status ${tone}`}>
        <b>{snap?.status ?? "WAITING"}</b>
        <span>{snap?.status_note ?? "waiting for the first fresh bars"}</span>
      </div>
      {snap && snap.status !== "WAITING" && (
        <>
          <dl className="fwpk-kpis">
            <div>
              <dt>Forward</dt>
              <dd className={signTone(snap.forward_return)}>{fmtSignedPct(snap.forward_return, 1)}</dd>
            </div>
            <div>
              <dt>Buy &amp; hold</dt>
              <dd>{fmtSignedPct(snap.bh_return, 1)}</dd>
            </div>
            <div>
              <dt>Promised (5–95%)</dt>
              <dd>{snap.band ? `${fmtSignedPct(snap.band.final_p5, 0)} … ${fmtSignedPct(snap.band.final_p95, 0)}` : "—"}</dd>
            </div>
            <div>
              <dt>Days · trades</dt>
              <dd>
                {fmtNum(snap.days, 1)} · {snap.n_trades ?? 0}
              </dd>
            </div>
          </dl>
          <ForwardScrubChart snap={snap} />
          <div className="fw-legend micro">
            <span>
              <i className="lg-s" /> strategy (paper)
            </span>
            <span>
              <i className="lg-b" /> buy &amp; hold
            </span>
            <span>
              <i className="lg-band" /> what the backtest promised
            </span>
          </div>
        </>
      )}
      <section className="peek-sec">
        <h3 className="peek-h">
          Paper position
          <span className={`mono ${snap?.position === "LONG" ? "good" : ""}`}>{snap?.position ?? "—"}</span>
        </h3>
        {trades.length > 0 ? (
          <ul className="fwpk-trades">
            {trades.map((t, k) => (
              <li key={`${t.entry}-${k}`}>
                <span className="mono">{fmtDate(t.entry).split(",")[0]}</span>
                <span className="fwpk-arrow">→</span>
                <span className="mono">{t.open ? "open" : t.exit ? fmtDate(t.exit).split(",")[0] : "—"}</span>
                <b className={signTone(t.return_pct == null ? null : t.return_pct / 100)}>
                  {t.return_pct == null ? "—" : fmtSignedPct(t.return_pct / 100, 1)}
                </b>
              </li>
            ))}
          </ul>
        ) : (
          <p className="peek-err">No trades since enrolment{snap?.since ? `; flat since ${fmtDate(snap.since).split(",")[0]}` : ""}.</p>
        )}
      </section>
      <dl className="peek-facts">
        <div>
          <dt>Market</dt>
          <dd>
            {run.asset} · {run.timeframe}
          </dd>
        </div>
        <div>
          <dt>Started</dt>
          <dd>{fmtDate(run.start_ts)}</dd>
        </div>
        <div>
          <dt>Last bar</dt>
          <dd>{snap?.asof ? fmtDate(snap.asof) : "—"}</dd>
        </div>
        <div>
          <dt>Updated</dt>
          <dd>{run.last_update ? timeAgo(run.last_update) : "—"}</dd>
        </div>
      </dl>
      <p className="fw-disc micro">Paper forward test on live closed bars. No orders are placed. Not a recommendation.</p>
    </div>
  );
}
