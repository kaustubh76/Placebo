import { useMemo, useState } from "react";
import { motion, useReducedMotion } from "motion/react";
import { copyText, fmtInt, fmtNum, fmtPct, fmtSignedPct, signTone } from "../format";
import { toast, usePrinting } from "../hooks";
import { EASE_OUT } from "../motion";
import type { BlindCurve, Finding, TrialReport } from "../types";
import { Button } from "../ui/Button";
import { IconChevronDown } from "../ui/icons";

export const RX_LABEL: Record<string, string> = {
  REDUCE_TURNOVER: "trade less often",
  WIDER_THRESHOLDS: "demand stronger signals",
  REGIME_FILTER: "trade with the trend",
  VOL_FILTER: "volatility filter",
  EXIT_REWORK: "rework the exits",
  CONFIRMATION: "add confirmation",
};

const SEV_LABEL: Record<string, string> = {
  critical: "critical",
  warning: "warning",
  info: "context",
  positive: "strength",
};

// ----------------------------------------------------------------------------- findings
/** A finding's measured numbers (its `evidence`), as label/value pairs for "The numbers". */
function evidenceRows(ev?: Record<string, unknown>): [string, string][] {
  if (!ev) return [];
  const out: [string, string][] = [];
  for (const [k, v] of Object.entries(ev)) {
    let text: string | null = null;
    if (typeof v === "number" && Number.isFinite(v)) text = Number.isInteger(v) ? fmtInt(v) : fmtNum(v, Math.abs(v) < 10 ? 3 : 1);
    else if (typeof v === "boolean") text = v ? "yes" : "no";
    else if (typeof v === "string" && v.length <= 60) text = v;
    else if (Array.isArray(v) && v.length && v.length <= 6 && v.every((x) => typeof x === "number" || typeof x === "string"))
      text = v.map((x) => (typeof x === "number" ? fmtNum(x, 2) : x)).join(", ");
    if (text !== null) out.push([k.replace(/_/g, " "), text]);
  }
  return out.slice(0, 10);
}

/** One finding as a card: its severity on the edge, the claim, and on demand the numbers it rests on. A
 *  prescription is a button that opens the Strategy Doctor, which tests it with the report's other ones. */
function FindingCard({ f, i, onTreat }: { f: Finding; i: number; onTreat?: () => void }) {
  const reduce = useReducedMotion();
  const printing = usePrinting();
  const [open, setOpen] = useState(false);
  const rows = evidenceRows(f.evidence);
  const rx = f.severity !== "positive" ? (f.rx ?? []) : [];
  return (
    <motion.article
      className={`fx ${f.severity}`}
      initial={reduce ? false : { opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.35, ease: EASE_OUT, delay: reduce ? 0 : Math.min(i, 8) * 0.04 }}
    >
      <div className="fx-top">
        <span className={`fx-sev ${f.severity}`}>{SEV_LABEL[f.severity] ?? f.severity}</span>
        <h3 className="fx-title">{f.title}</h3>
      </div>
      <p className="fx-detail">{f.detail}</p>
      {(open || printing) && rows.length > 0 && (
        <dl className="fx-ev">
          {rows.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd className="mono">{v}</dd>
            </div>
          ))}
        </dl>
      )}
      {(rows.length > 0 || rx.length > 0) && (
        <div className="fx-actions">
          {rows.length > 0 && (
            <Button
              size="sm"
              variant="ghost"
              aria-expanded={open}
              className="fx-more"
              iconRight={<IconChevronDown style={open ? { transform: "rotate(180deg)" } : undefined} />}
              onClick={() => setOpen((o) => !o)}
            >
              {open ? "Hide the numbers" : "The numbers"}
            </Button>
          )}
          {rx.map((r) =>
            onTreat ? (
              <Button
                key={r}
                size="sm"
                variant="secondary"
                cost="model"
                tip={`Prescription: ${RX_LABEL[r] ?? r}. Opens the Strategy Doctor, which tests it with this report's other prescriptions`}
                onClick={onTreat}
              >
                Rx · {RX_LABEL[r] ?? r}
              </Button>
            ) : (
              <span key={r} className="fx-rx">
                rx · {RX_LABEL[r] ?? r}
              </span>
            ),
          )}
        </div>
      )}
    </motion.article>
  );
}

export function FindingsPanel({
  findings,
  onTreat,
  rxFrom,
}: {
  findings: Finding[];
  onTreat?: () => void;
  /** every finding of the report, when only some are shown here: the treatments cover all of them */
  rxFrom?: Finding[];
}) {
  const rx = useMemo(() => {
    const out: string[] = [];
    for (const f of rxFrom ?? findings) {
      if (f.severity === "positive") continue;
      for (const r of f.rx ?? []) if (!out.includes(r)) out.push(r);
    }
    return out;
  }, [findings, rxFrom]);
  if (!findings.length) return null;
  return (
    <div className="fx-list">
      {findings.map((f, i) => (
        <FindingCard key={f.id + i} f={f} i={i} onTreat={onTreat} />
      ))}
      {onTreat && rx.length > 0 && (
        <button type="button" className="fd-treat" data-cost="model" onClick={onTreat}>
          Treat these with the Strategy Doctor <span aria-hidden="true">→</span>
          <em>{rx.map((r) => RX_LABEL[r] ?? r).join(" · ")}</em>
        </button>
      )}
    </div>
  );
}

// ----------------------------------------------------------------------------- equity chart
export function EquityChart({ report, height = 220 }: { report: TrialReport; height?: number }) {
  const eq = report.curves?.equity;
  const [hover, setHover] = useState<number | null>(null);
  const [showBH, setShowBH] = useState(true);
  const [showHO, setShowHO] = useState(true);
  const [zoom, setZoom] = useState(false);
  const model = useMemo(() => {
    if (!eq || eq.strategy.length < 2) return null;
    const ho = eq.holdout_start ? eq.t.findIndex((t) => t >= eq.holdout_start!) : -1;
    // zoomed: the unseen holdout only, rescaled
    const from = zoom && ho > 0 ? ho : 0;
    const to = eq.strategy.length - 1;
    const strat = eq.strategy.slice(from, to + 1);
    const bh = eq.buy_hold.slice(from, to + 1);
    const all = [...strat, ...(showBH ? bh : [])].filter((v) => v > 0 && Number.isFinite(v));
    const lmin = Math.log(Math.min(...all));
    const lmax = Math.log(Math.max(...all));
    const span = Math.max(lmax - lmin, 0.05);
    const n = to - from + 1;
    const x = (i: number) => ((i - from) / Math.max(1, n - 1)) * 100;
    const y = (v: number) => 100 - ((Math.log(Math.max(v, 1e-9)) - lmin) / span) * 92 - 4;
    const path = (vals: number[]) => vals.map((v, k) => `${k ? "L" : "M"}${x(from + k).toFixed(2)} ${y(v).toFixed(2)}`).join(" ");
    return { n, from, to, x, y, s: path(strat), b: path(bh), ho, zoomed: from > 0 };
  }, [eq, zoom, showBH]);
  if (!eq || !model) return null;
  const hi = hover !== null && hover >= model.from ? hover : model.to;
  const base = model.zoomed ? eq.strategy[model.from] : 1;
  const baseB = model.zoomed ? eq.buy_hold[model.from] : 1;
  const step = (d: number) => setHover((h) => Math.max(model.from, Math.min(model.to, (h ?? model.to) + d)));
  return (
    <div className="eqc">
      <div className="eqc-ctl" role="toolbar" aria-label="Equity chart">
        <Button size="sm" variant="secondary" pressed={showBH} onClick={() => setShowBH((v) => !v)}>
          Buy &amp; hold
        </Button>
        {model.ho > 0 && (
          <>
            <Button size="sm" variant="secondary" pressed={showHO} onClick={() => setShowHO((v) => !v)}>
              Holdout shade
            </Button>
            <Button size="sm" variant="secondary" pressed={zoom} onClick={() => setZoom((v) => !v)} tip="Rescale to the unseen holdout only">
              {zoom ? "Whole history" : "Zoom to holdout"}
            </Button>
          </>
        )}
      </div>
      <div className="eqc-read micro">
        <span>{eq.t[hi]}</span>
        <span className="eqc-s">strategy {fmtSignedPct(eq.strategy[hi] / base - 1, 0)}</span>
        {showBH && <span className="eqc-b">buy &amp; hold {fmtSignedPct(eq.buy_hold[hi] / baseB - 1, 0)}</span>}
        <span className="eqc-note">{model.zoomed ? "from the holdout's start · " : ""}log scale · net of fees and slippage</span>
      </div>
      <div
        className="eqc-plot"
        style={{ height }}
        tabIndex={0}
        role="slider"
        aria-label="Read the equity curve: ← → move through time"
        aria-valuemin={model.from}
        aria-valuemax={model.to}
        aria-valuenow={hi}
        aria-valuetext={`${eq.t[hi]}: strategy ${fmtSignedPct(eq.strategy[hi] / base - 1, 0)}`}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
            e.preventDefault();
            step((e.key === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? 20 : Math.max(1, Math.round(model.n / 100))));
          } else if (e.key === "Home" || e.key === "End") {
            e.preventDefault();
            setHover(e.key === "Home" ? model.from : model.to);
          } else if (e.key === "Escape") setHover(null);
        }}
        onMouseMove={(e) => {
          const r = (e.currentTarget as HTMLDivElement).getBoundingClientRect();
          const f = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
          setHover(model.from + Math.round(f * (model.n - 1)));
        }}
        onMouseLeave={() => setHover(null)}
      >
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label="Equity curve vs buy and hold">
          {showHO && model.ho > 0 && !model.zoomed && <rect className="eqc-ho" x={model.x(model.ho)} y="0" width={100 - model.x(model.ho)} height="100" />}
          {showBH && <path className="eqc-line b" d={model.b} vectorEffect="non-scaling-stroke" />}
          <path className="eqc-line s" d={model.s} vectorEffect="non-scaling-stroke" />
          {hover !== null && <line className="eqc-cursor" x1={model.x(hi)} x2={model.x(hi)} y1="0" y2="100" vectorEffect="non-scaling-stroke" />}
        </svg>
        {showHO && model.ho > 0 && !model.zoomed && (
          // near the right edge the label anchors to the plot's end instead of running off the page
          <span
            className="eqc-ho-label micro"
            style={model.x(model.ho) > 60 ? { right: 0, marginLeft: 0 } : { left: `${model.x(model.ho)}%` }}
          >
            unseen holdout{model.x(model.ho) > 60 ? "" : " →"}
          </span>
        )}
      </div>
      <div className="eqc-axis micro">
        <span>{eq.t[model.from]}</span>
        <span>{eq.t[model.to]}</span>
      </div>
    </div>
  );
}

// ----------------------------------------------------------------------------- edge profile
function Cell({ label, value, tone, sub }: { label: string; value: string; tone?: string; sub?: string }) {
  return (
    <div className="ep-cell">
      <span className="micro">{label}</span>
      <b className={tone ?? ""}>{value}</b>
      {sub && <span className="ep-sub">{sub}</span>}
    </div>
  );
}

export type EdgeCard = "costs" | "market" | "years" | "regimes" | "trades" | "drawdowns" | "replication" | "family";

/** The edge profile's cards that have data in this report, in display order. */
export function edgeCards(report: TrialReport): EdgeCard[] {
  const e = report.edge;
  if (!e) return [];
  const on: [EdgeCard, boolean][] = [
    ["costs", !!e.costs],
    ["market", !!e.market],
    ["years", (e.years?.rows?.length ?? 0) > 0],
    ["regimes", !!e.regimes],
    ["trades", !!(e.trades && e.trades.n > 0)],
    ["drawdowns", !!e.drawdowns],
    ["replication", (e.replication?.length ?? 0) > 0],
    ["family", !!(e.family && e.family.rate != null)],
  ];
  return on.filter(([, ok]) => ok).map(([k]) => k);
}

export function EdgeProfile({ report, only }: { report: TrialReport; only?: EdgeCard[] }) {
  const e = report.edge;
  if (!e) return null;
  const want = (k: EdgeCard) => !only || only.includes(k);
  const c = want("costs") ? e.costs : null;
  const m = want("market") ? e.market : null;
  const y = want("years") ? e.years : null;
  const t = want("trades") ? e.trades : null;
  const d = want("drawdowns") ? e.drawdowns : null;
  const fam = want("family") ? e.family : null;
  const regimes = want("regimes") ? e.regimes : null;
  const replication = want("replication") ? e.replication : null;
  const asset = (report.input?.asset ?? "").replace("USDT", "");
  const yrs = y?.rows ?? [];
  const ymax = Math.max(0.01, ...yrs.flatMap((r) => [Math.abs(r.strategy ?? 0), Math.abs(r.buy_hold ?? 0)]));
  // half-width cards fill rows in pairs; when they come out odd, the last one takes the whole row
  const halves = (
    [
      ["costs", !!c],
      ["market", !!m],
      ["regimes", !!regimes],
      ["trades", !!(t && t.n > 0)],
      ["drawdowns", !!d],
      ["replication", (replication?.length ?? 0) > 0],
      ["family", !!(fam && fam.rate != null)],
    ] as const
  )
    .filter(([, on]) => on)
    .map(([k]) => k);
  const lone = halves.length % 2 === 1 ? halves[halves.length - 1] : null;
  const card = (k: string) => (k === lone ? "ep-card wide" : "ep-card");
  return (
    <div className="ep">
      {c && (
        <div className={card("costs")}>
          <h3>Costs</h3>
          <div className="ep-row">
            <Cell label="gross sharpe" value={fmtNum(c.gross_is_sharpe, 2)} tone={signTone(c.gross_is_sharpe)} />
            <Cell label="net sharpe" value={fmtNum(c.net_is_sharpe, 2)} tone={signTone(c.net_is_sharpe)} />
            <Cell
              label="break-even / side"
              value={c.breakeven_status === "above 100 bps" ? ">100 bps" : c.breakeven_bps_per_side == null ? "—" : `${fmtNum(c.breakeven_bps_per_side, 1)} bps`}
              tone={c.breakeven_status === "above 100 bps" || (c.breakeven_bps_per_side ?? 0) > (c.assumed_bps_per_side ?? 15) ? "good" : "bad"}
              sub={`you assumed ${fmtNum(c.assumed_bps_per_side, 0)} bps`}
            />
            <Cell label="trades / year" value={fmtNum(c.trades_per_year, 0)} />
          </div>
        </div>
      )}
      {m && (
        <div className={card("market")}>
          <h3>Market exposure</h3>
          <div className="ep-row">
            <Cell label="time in market" value={fmtPct(m.exposure_is, 0)} />
            <Cell label={`beta to ${asset}`} value={fmtNum(m.is?.beta, 2)} />
            <Cell
              label="alpha / year"
              value={m.is?.alpha_ann == null ? "—" : fmtSignedPct(m.is.alpha_ann, 0)}
              tone={(m.is?.alpha_t ?? 0) >= 2 ? "good" : (m.is?.alpha_t ?? 0) <= -2 ? "bad" : ""}
              sub={m.is?.alpha_t == null ? undefined : `t-stat ${fmtNum(m.is.alpha_t, 1)}`}
            />
            <Cell
              label="holdout: it / market"
              value={`${fmtSignedPct(m.holdout_return, 0)} / ${fmtSignedPct(m.holdout_bh_return, 0)}`}
              tone={
                m.holdout_return == null || m.holdout_bh_return == null
                  ? ""
                  : signTone(m.holdout_return - m.holdout_bh_return)
              }
            />
          </div>
        </div>
      )}
      {yrs.length > 0 && (
        <div className="ep-card wide">
          <h3>
            Calendar years <span className="micro">strategy vs buy &amp; hold</span>
          </h3>
          <div className="ep-years">
            {yrs.map((r) => {
              // log-scaled heights so a +3800% year does not flatten every other year
              const sc = (v: number) => Math.log1p(Math.abs(v)) / Math.log1p(ymax);
              return (
                <div key={r.year} className="ep-year" title={`${r.year}: strategy ${fmtSignedPct(r.strategy, 0)} · buy & hold ${fmtSignedPct(r.buy_hold, 0)}`}>
                  <svg className="ep-ysvg" viewBox="0 0 40 100" preserveAspectRatio="none" aria-hidden="true">
                    <line x1="0" x2="40" y1="50" y2="50" className="ep-zero" />
                    {[r.strategy ?? 0, r.buy_hold ?? 0].map((v, k) => {
                      const h = Math.max(0.8, sc(v) * 48);
                      return (
                        <rect
                          key={k}
                          className={k ? "b" : "s"}
                          x={k ? 21 : 7}
                          width={12}
                          y={v >= 0 ? 50 - h : 50}
                          height={h}
                        />
                      );
                    })}
                  </svg>
                  <span className="micro">{r.year}</span>
                  <span className={`ep-yv ${signTone(r.strategy)}`}>{fmtSignedPct(r.strategy, 0)}</span>
                  <span className="ep-yb">{fmtSignedPct(r.buy_hold, 0)}</span>
                </div>
              );
            })}
          </div>
          <div className="fw-legend micro">
            <span><i className="lg-bar" /> strategy</span>
            <span><i className="lg-bh" /> buy &amp; hold</span>
            <span>log-scaled bars · {y?.years_positive ?? 0} of {y?.years ?? yrs.length} years positive</span>
          </div>
        </div>
      )}
      {regimes && (
        <div className={card("regimes")}>
          <h3>Regimes <span className="micro">annualised return</span></h3>
          <div className="ep-reg">
            {[...(regimes.trend ?? []), ...(regimes.volatility ?? [])].map((r) => (
              <div key={r.regime} className="ep-reg-row">
                <span>{r.regime}</span>
                <b className={signTone(r.strategy_ann_return)}>{fmtSignedPct(r.strategy_ann_return, 0)}</b>
                <span className="micro">{fmtInt(r.days)} d · mkt {fmtSignedPct(r.market_ann_return, 0)}</span>
              </div>
            ))}
          </div>
        </div>
      )}
      {t && t.n > 0 && (
        <div className={card("trades")}>
          <h3>Trades <span className="micro">in-sample</span></h3>
          <div className="ep-row">
            <Cell label="trades" value={fmtInt(t.n)} />
            <Cell label="win rate" value={fmtPct(t.win_rate, 0)} />
            <Cell label="payoff" value={t.payoff == null ? "—" : `${fmtNum(t.payoff, 2)}×`} />
            <Cell
              label="3 best trades"
              value={t.top3_share_of_net == null ? "—" : fmtPct(t.top3_share_of_net, 0)}
              tone={(t.top3_share_of_net ?? 0) >= 0.6 ? "bad" : ""}
              sub="share of net profit"
            />
          </div>
        </div>
      )}
      {d && (
        <div className={card("drawdowns")}>
          <h3>Drawdowns</h3>
          <div className="ep-row">
            <Cell label="worst drawdown" value={fmtPct(d.max_drawdown, 0)} tone={(d.max_drawdown ?? 0) <= -0.35 ? "bad" : ""} />
            <Cell label="longest under water" value={d.longest_underwater_days == null ? "—" : `${fmtInt(d.longest_underwater_days)} d`} />
            <Cell label="worst month" value={fmtSignedPct(d.worst_month_return, 0)} sub={d.worst_month ?? undefined} />
          </div>
        </div>
      )}
      {replication && replication.length > 0 && (
        <div className={card("replication")}>
          <h3>Replication <span className="micro">same rules, other coins</span></h3>
          <div className="ep-reg">
            {replication.map((r) => (
              <div key={r.asset} className="ep-reg-row">
                <span>{r.asset.replace("USDT", "")}</span>
                <b className={(r.random_pct ?? 0) >= 0.9 ? "good" : (r.random_pct ?? 0) < 0.5 ? "bad" : ""}>
                  {r.random_pct == null ? "—" : `beats ${fmtPct(r.random_pct, 0)}`}
                </b>
                <span className="micro">sharpe {fmtNum(r.is_sharpe, 2)} · {fmtInt(r.is_trades)} trades</span>
              </div>
            ))}
          </div>
        </div>
      )}
      {fam && fam.rate != null && (
        <div className={card("family")}>
          <h3>Look-alike family</h3>
          <div className="ep-row">
            <Cell
              label="share with timing skill"
              value={fmtPct(fam.rate, 0)}
              tone={fam.rate >= 0.5 ? "good" : fam.rate < 0.2 ? "bad" : ""}
              sub={`${fmtInt(fam.n_skilled)} of ${fmtInt(fam.n)} AI look-alikes`}
            />
            <Cell label="random-timing buckets" value={fmtInt(fam.buckets)} sub={`${fmtInt(fam.nulls_per_bucket)} nulls each`} />
          </div>
        </div>
      )}
    </div>
  );
}

// ----------------------------------------------------------------------------- double-blind game
function Spark({ v }: { v: number[] }) {
  const d = useMemo(() => {
    const vals = v.map((x) => Math.log(Math.max(x, 1e-6)));
    const lo = Math.min(...vals);
    const hi = Math.max(...vals);
    const span = Math.max(hi - lo, 0.02);
    return vals
      .map((x, i) => `${i ? "L" : "M"}${((i / Math.max(1, vals.length - 1)) * 100).toFixed(2)} ${(96 - ((x - lo) / span) * 92).toFixed(2)}`)
      .join(" ");
  }, [v]);
  return (
    <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      <path d={d} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

export function BlindTest({ report, trialId }: { report: TrialReport; trialId: string }) {
  const blind = report.curves?.blind;
  const [pick, setPick] = useState<string | null>(null);
  const reduce = useReducedMotion();
  if (!blind || blind.curves.length < 3 || !blind.answer) return null;
  const answer = blind.answer;
  const revealed = pick !== null;
  const right = pick === answer;
  const picked = blind.curves.find((c) => c.id === pick);
  const kindText = (c: BlindCurve) =>
    c.kind === "candidate" ? "your strategy" : c.kind === "random" ? "random timing" : "AI look-alike";
  async function share() {
    const line = right
      ? `I spotted my strategy among ${blind!.curves.length - 1} placebos in PLACEBO's double-blind test.`
      : `I couldn't tell my strategy from its placebos: I picked ${picked ? kindText(picked) : "a placebo"}.`;
    const ok = await copyText(`${line} ${window.location.origin}/trial/${trialId}`);
    toast(ok ? "result copied" : "copy failed");
  }
  return (
    <div className="bt">
      <p className="bt-q">
        {revealed ? (
          right ? (
            <>
              <b>You found it.</b> But look how close the others are: {blind.curves.length - 1} placebo curves from the
              same period, same exposure.
            </>
          ) : (
            <>
              <b>That was {picked ? kindText(picked) : "a placebo"}.</b> Your strategy is {answer}. A good-looking curve
              is cheap: placebos with no edge draw the same shapes.
            </>
          )
        ) : (
          <>
            Eight equity curves, in-sample {blind.period[0]} → {blind.period[1]}. One is your strategy; the rest are AI
            look-alikes and random timing with the same exposure. <b>Which one is yours?</b>
          </>
        )}
      </p>
      <div className="bt-grid">
        {blind.curves.map((c, i) => {
          const state = !revealed ? "" : c.id === answer ? "answer" : c.id === pick ? "wrong" : "other";
          return (
            <motion.button
              key={c.id}
              type="button"
              className={`bt-tile ${state} ${c.kind}`}
              onClick={() => !revealed && setPick(c.id)}
              disabled={revealed}
              initial={reduce ? false : { opacity: 0, scale: 0.97 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ duration: 0.3, ease: EASE_OUT, delay: reduce ? 0 : i * 0.04 }}
            >
              <span className="bt-id">{c.id}</span>
              <Spark v={c.v} />
              {revealed && (
                <span className="bt-label">
                  {c.kind === "candidate" ? "your strategy" : c.label}
                  <em>sharpe {fmtNum(c.sharpe, 2)}</em>
                </span>
              )}
            </motion.button>
          );
        })}
      </div>
      {revealed && (
        <div className="bt-foot">
          <button type="button" className="text-btn" onClick={share}>
            copy my result
          </button>
          <i />
          <button type="button" className="text-btn" onClick={() => setPick(null)}>
            play again
          </button>
        </div>
      )}
    </div>
  );
}
