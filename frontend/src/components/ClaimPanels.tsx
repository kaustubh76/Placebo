import { useEffect, useMemo, useRef, useState } from "react";
import { ApiError, claimCheck } from "../api";
import { fmtInt } from "../format";
import { scrollReachable } from "../hooks";
import type {
  ClaimCheck,
  ClaimMetric,
  ClaimSpec,
  ClaimStepMetrics,
  HonestN,
  Killer,
  KillerStatus,
  SourceFlag,
  TransplantInfo,
  TrialReport,
} from "../types";

/* Claim on trial: what a posted backtest is made of, next to this trial's evidence.
   Everything here is descriptive; the verdict above it never changes. */

export const CLAIM_METRICS: { id: ClaimMetric; label: string; unit: string }[] = [
  { id: "total_return_pct", label: "total return", unit: "%" },
  { id: "monthly_return_pct", label: "monthly return", unit: "%" },
  { id: "win_rate_pct", label: "win rate", unit: "%" },
  { id: "profit_factor", label: "profit factor", unit: "" },
  { id: "sharpe", label: "Sharpe ratio", unit: "" },
];

/** A percent value that is already ×100 ("+5,288%", "−36.2%"). */
function pp(v: number | null | undefined, signed = true): string {
  if (v === null || v === undefined || Number.isNaN(v)) return "—";
  const digits = Math.abs(v) >= 1000 ? 0 : Math.abs(v) >= 100 ? 0 : 1;
  const s = Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
  if (!signed) return `${v < 0 ? "−" : ""}${s}%`;
  return `${v > 0 ? "+" : v < 0 ? "−" : ""}${s}%`;
}

function num(v: number | null | undefined, digits = 2): string {
  if (v === null || v === undefined || Number.isNaN(v)) return "—";
  return `${v < 0 ? "−" : ""}${Math.abs(v).toFixed(digits)}`;
}

function metricValue(metric: ClaimMetric, v: number | null | undefined): string {
  if (metric === "profit_factor" || metric === "sharpe") return num(v, 2);
  if (metric === "win_rate_pct") return pp(v, false);
  return pp(v);
}

/** A share as a percent that never rounds onto 0% or 100% when it is not exactly that. */
function sharePct(x: number): string {
  const v = x * 100;
  if (v > 99 && v < 100) return `${Math.floor(v * 10) / 10}%`;
  if (v > 0 && v < 1) return `${Math.ceil(v * 10) / 10}%`;
  return `${Math.round(v)}%`;
}

/** The post's own number, quoted as entered (never rounded). */
function claimedValue(metric: ClaimMetric, v: number): string {
  const t = Math.abs(v).toLocaleString("en-US", { maximumFractionDigits: 6 });
  if (metric === "profit_factor" || metric === "sharpe") return `${v < 0 ? "−" : ""}${t}`;
  if (metric === "win_rate_pct") return `${t}%`;
  return `${v > 0 ? "+" : v < 0 ? "−" : ""}${t}%`;
}

function bigN(n: number | "unbounded" | null | undefined): string {
  if (n === null || n === undefined) return "—";
  if (n === "unbounded") return "any number of";
  if (n >= 1_000_000) return "over 1,000,000";
  return fmtInt(n);
}

/** A bar timestamp ("2019-01-01 00:00:00+00:00") as a UTC calendar day. */
function day(ts: string | null | undefined): string {
  if (!ts) return "—";
  const d = new Date(ts.replace(" ", "T"));
  if (Number.isNaN(d.getTime())) return ts.slice(0, 10);
  return d.toLocaleDateString("en-US", { timeZone: "UTC", year: "numeric", month: "short", day: "numeric" });
}

/** A bar timestamp as "YYYY-MM-DD HH:MM UTC". */
function stamp(ts: string): string {
  return `${ts.replace("T", " ").slice(0, 16)} UTC`;
}

function scrollTo(id: string) {
  document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
}

// ============================================================================ trust chips (hero)
export function TrustChips({ report }: { report: TrialReport }) {
  const tp = report.derived?.transplant;
  const ec = report.explanation_check;
  const chips: { key: string; tone: string; text: string; title?: string }[] = [];
  if (tp?.transplanted) {
    const labels = tp.mentioned.map((m) => m.label.replace("USDT", "")).join(", ");
    chips.push({
      key: "tp",
      tone: "warn",
      text: `transplant · rules mention ${labels} · trialled on ${tp.trialled_on.replace("USDT", "")}`,
      title: "The verdict is about these rules on this market and timeframe, not about the original market's numbers.",
    });
  }
  if (ec?.used === "claude" && ec.numbers_checked) {
    chips.push({ key: "ec", tone: "good", text: "summary numbers traced to the evidence" });
  } else if (ec?.used === "fallback" && report.stats) {
    chips.push({
      key: "ec",
      tone: "dim",
      text: `deterministic summary${ec.reason ? ` · ${ec.reason}` : ""}`,
      title: ec.ungrounded?.length ? `numbers not found in the evidence: ${ec.ungrounded.join(", ")}` : undefined,
    });
  }
  if (!chips.length) return null;
  return (
    <div className="tc-row">
      {chips.map((c) => (
        <span key={c.key} className={`tc-chip ${c.tone}`} title={c.title}>
          {c.text}
        </span>
      ))}
    </div>
  );
}

// ============================================================================ six killers
const STATUS_GLYPH: Record<KillerStatus, string> = { checked: "✓", flagged: "!", partial: "◐", "not covered": "–" };

export function KillersPanel({ killers, onOpenEvidence }: { killers: Killer[]; onOpenEvidence?: (key: string) => void }) {
  const open = (k: Killer) => {
    if (!k.anchor) return;
    if (k.anchor === "safety") onOpenEvidence?.("safety");
    else scrollTo({ flags: "claim-flags", histogram: "lookalikes", gates: "vitals", edge: "edge" }[k.anchor] ?? k.anchor);
  };
  const counts = killers.reduce<Record<string, number>>((a, k) => ({ ...a, [k.status]: (a[k.status] ?? 0) + 1 }), {});
  return (
    <section className="result-sec" id="killers">
      <div className="sec-head">
        <h2 className="micro">six ways a backtest lies</h2>
        <span className="micro">
          {[
            counts.checked ? `${counts.checked} checked` : null,
            counts.flagged ? `${counts.flagged} flagged` : null,
            counts.partial ? `${counts.partial} partly covered` : null,
            counts["not covered"] ? `${counts["not covered"]} not covered` : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </div>
      <ol className="kl-list">
        {killers.map((k) => (
          <li key={k.id} className={`kl-row ${k.status.replace(" ", "-")}`}>
            <span className="kl-glyph" aria-hidden="true">
              {STATUS_GLYPH[k.status]}
            </span>
            <div className="kl-body">
              <h3 className="kl-name">
                {k.name}
                <span className="kl-status micro">{k.status}</span>
              </h3>
              <p>{k.detail}</p>
            </div>
            {k.anchor && (
              <button type="button" className="text-btn kl-go" onClick={() => open(k)} aria-label={`See the evidence for ${k.name}`}>
                evidence →
              </button>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}

// ============================================================================ evidence rows
export function SourceFlagList({ flags }: { flags: SourceFlag[] }) {
  return (
    <ul className="sf-list">
      {flags.map((f, i) => (
        <li key={`${f.rule}-${i}`} className={`sf-row ${f.severity}`}>
          <div className="sf-head">
            <span className="sf-sev micro">{f.severity === "warning" ? "! warning" : "i note"}</span>
            <strong>{f.title}</strong>
            {f.line != null && <span className="micro">line {f.line}</span>}
          </div>
          <code className="sf-token">{f.token}</code>
          <p>{f.consequence}</p>
        </li>
      ))}
    </ul>
  );
}

export function FingerprintBody({ report }: { report: TrialReport }) {
  const fp = report.derived?.fingerprint;
  if (!fp) return <p className="micro">not available for this report</p>;
  return (
    <div className="fp-body">
      <code className="fp-hash">{fp.sha256}</code>
      <p>{fp.note}</p>
      <p className="micro">covers · {fp.covers.join(" · ")}</p>
    </div>
  );
}

// ============================================================================ claim panel
interface FormState {
  metric: ClaimMetric | "";
  value: string;
  note: string;
  tries: string;
}

function toForm(c: ClaimSpec | null | undefined): FormState {
  return {
    metric: c?.metric ?? "",
    value: c?.value != null ? String(c.value) : "",
    note: c?.note ?? "",
    tries: c?.declared_tries != null ? String(c.declared_tries) : "",
  };
}

function toSpec(f: FormState): ClaimSpec | null {
  const value = f.value.trim() === "" ? null : Number(f.value);
  if (value !== null && !Number.isFinite(value)) return null;
  if ((f.metric === "") !== (value === null)) return null;
  const tries = f.tries.trim() === "" ? null : Number(f.tries);
  if (tries !== null && (!Number.isInteger(tries) || tries < 0)) return null;
  return {
    metric: f.metric || null,
    value,
    note: f.note.trim() || null,
    declared_tries: tries,
  };
}

function TransplantBanner({ tp }: { tp: TransplantInfo }) {
  return (
    <div className="cl-transplant" role="note">
      <span className="micro">transplant</span>
      <p>
        The rules mention{" "}
        {tp.mentioned.map((m, i) => (
          <span key={m.label}>
            {i > 0 ? ", " : ""}
            <b>{m.label.replace("USDT", "")}</b> <code>“{m.token}”</code>
            {m.where === "claim" ? " (in the claim)" : m.line ? ` (line ${m.line})` : ""}
          </span>
        ))}
        . PLACEBO ran them on <b>{tp.trialled_on.replace("USDT", "")}</b>: this tests the rules on this market, not the
        original market's numbers.
      </p>
    </div>
  );
}

interface BarRow {
  key: string;
  label: string;
  detail: string;
  value: number | null;
  context?: boolean;
  m?: ClaimStepMetrics;
  extra?: string;
}

function Waterfall({ rows, highlight }: { rows: BarRow[]; highlight: ClaimMetric | null }) {
  const vals = rows.map((r) => r.value).filter((v): v is number => v !== null && Number.isFinite(v));
  const lo = Math.min(0, ...vals);
  const hi = Math.max(0, ...vals);
  const span = hi - lo || 1;
  const zero = ((0 - lo) / span) * 100;
  const col = (id: ClaimMetric) => (highlight === id ? " hl" : "");
  return (
    <div className="tbl-wrap" ref={scrollReachable} role="region" aria-label="What the headline is made of">
      <table className="tbl compact cl-tbl">
        <thead>
          <tr>
            <th scope="col">step</th>
            <th scope="col" className="cl-barcol">
              total return
            </th>
            <th scope="col" className={`num${col("total_return_pct")}`}>total</th>
            <th scope="col" className={`num${col("monthly_return_pct")}`}>a month</th>
            <th scope="col" className="num">max dd</th>
            <th scope="col" className="num">trades</th>
            <th scope="col" className={`num${col("win_rate_pct")}`}>win rate</th>
            <th scope="col" className={`num${col("profit_factor")}`}>profit f.</th>
            <th scope="col" className={`num${col("sharpe")}`}>sharpe</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => {
            const v = r.value;
            const pos = v === null ? zero : ((v - lo) / span) * 100;
            const left = Math.min(zero, pos);
            const width = Math.abs(pos - zero);
            const first = r.context && !rows[i - 1]?.context;
            return (
              <tr key={r.key} className={`${r.context ? "cl-ctx" : ""} ${first ? "cl-ctx-first" : ""}`}>
                <th scope="row">
                  <span className="cl-step">{r.label}</span>
                  <span className="cl-detail">{r.detail}</span>
                </th>
                <td className="cl-barcol">
                  <div className="cl-track" title={`${r.label}: ${pp(v)}${r.extra ? ` · ${r.extra}` : ""}`}>
                    <i className="cl-zero" style={{ left: `${zero}%` }} />
                    {v !== null && (
                      <i
                        className={`cl-bar ${v < 0 ? "neg" : "pos"}`}
                        style={{ left: `${left}%`, width: `max(2px, ${width}%)` }}
                      />
                    )}
                  </div>
                </td>
                <td className={`num${col("total_return_pct")}`}>{pp(v)}</td>
                <td className={`num${col("monthly_return_pct")}`}>{r.m ? pp(r.m.monthly_return_pct) : "—"}</td>
                <td className="num">{r.m ? pp(r.m.max_drawdown_pct) : "—"}</td>
                <td className="num">{r.m && r.m.trades ? fmtInt(r.m.trades) : "—"}</td>
                <td className={`num${col("win_rate_pct")}`}>{r.m ? pp(r.m.win_rate_pct, false) : "—"}</td>
                <td className={`num${col("profit_factor")}`}>{r.m ? num(r.m.profit_factor) : "—"}</td>
                <td className={`num${col("sharpe")}`}>{r.m ? num(r.m.sharpe) : "—"}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function HonestNBlock({ hn, onTries, busy, tries }: { hn: HonestN; onTries: (n: number | null) => void; busy: boolean; tries: string }) {
  const [draft, setDraft] = useState(tries);
  useEffect(() => setDraft(tries), [tries]);
  const be = hn.breakeven_n;
  let headline: string;
  if (!hn.reliable) {
    headline = `Not judged: ${hn.note}.`;
  } else if (be === null) {
    headline = `It already fails at N = ${fmtInt(hn.n_in_dsr)}: deflated Sharpe ${num(hn.dsr, 3)}, needs ${hn.threshold}.`;
  } else if (be !== "unbounded" && !hn.passes_now) {
    headline = `It fails at N = ${fmtInt(hn.n_in_dsr)} (deflated Sharpe ${num(hn.dsr, 3)}, needs ${hn.threshold}); it would only have passed had at most ${bigN(be)} variants been tried.`;
  } else if (be === "unbounded") {
    headline = "More variants tried would not lower its deflated Sharpe: its look-alikes' Sharpes barely spread.";
  } else {
    headline = `It would still pass with up to ${bigN(be)} variants tried; now N = ${fmtInt(hn.n_in_dsr)} (${fmtInt(
      hn.n_lookalikes ?? 0,
    )} look-alikes${hn.lineage_tries ? ` + ${fmtInt(hn.lineage_tries)} earlier tries` : ""}). A post that kept the best of more variants than that would not.`;
  }
  const wi = hn.what_if;
  return (
    <div className="cl-block">
      <h3 className="cl-h3">How many hidden tries can it absorb?</h3>
      <p className="cl-lead">{headline}</p>
      <form
        className="cl-whatif"
        onSubmit={(e) => {
          e.preventDefault();
          const n = draft.trim() === "" ? null : Number(draft);
          if (n === null || (Number.isInteger(n) && n >= 0)) onTries(n);
        }}
      >
        <label>
          <span className="micro">variants the author tried before posting</span>
          <input
            type="number"
            min={0}
            step={1}
            inputMode="numeric"
            value={draft}
            placeholder="e.g. 4"
            onChange={(e) => setDraft(e.target.value)}
          />
        </label>
        <button type="submit" className="text-btn" disabled={busy}>
          {busy ? "checking…" : "what if →"}
        </button>
      </form>
      {wi && (
        <p className={`cl-whatif-out ${wi.e2_would_pass ? "good" : "bad"}`} aria-live="polite">
          With {fmtInt(wi.declared_tries)} more: N = {fmtInt(wi.n)}, deflated Sharpe {num(wi.dsr, 3)} — gate E2 would{" "}
          {wi.e2_would_pass ? "still pass" : "fail"}. A what-if only: the verdict above does not change.
        </p>
      )}
    </div>
  );
}

export function ClaimPanel({
  report,
  trialId,
  demo,
}: {
  report: TrialReport;
  trialId: string;
  demo?: boolean;
}) {
  const derived = report.derived;
  const flags = derived?.source_flags ?? [];
  const stored = report.input?.claim ?? null;
  const hasStrategy = !!report.translation?.strategy;
  const [form, setForm] = useState<FormState>(() => toForm(stored));
  const [applied, setApplied] = useState<ClaimSpec>(() => stored ?? {});
  const [res, setRes] = useState<ClaimCheck | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);

  useEffect(() => {
    if (demo || !hasStrategy) return;
    const my = ++seq.current;
    setBusy(true);
    setErr(null);
    claimCheck(trialId, applied)
      .then((r) => my === seq.current && setRes(r))
      .catch((e) => my === seq.current && setErr(e instanceof ApiError ? e.message : "claim check failed"))
      .finally(() => my === seq.current && setBusy(false));
  }, [trialId, applied, demo, hasStrategy]);

  const tp = res?.transplant ?? derived?.transplant;
  const hn = res?.honest_n ?? derived?.honest_n ?? null;
  const spec = toSpec(form);
  const metric = (res?.claim?.metric ?? null) as ClaimMetric | null;

  const rows = useMemo<BarRow[]>(() => {
    if (!res?.available || !res.steps || !res.benchmarks) return [];
    const out: BarRow[] = res.steps.map((s) => ({
      key: s.id, label: s.label, detail: s.detail, value: s.total_return_pct, m: s,
    }));
    const bh = res.benchmarks.buy_hold;
    // a benchmark has no trades to count: win rate and profit factor would be meaningless
    const bhM: ClaimStepMetrics = { ...bh, trades: 0, win_rate_pct: null, profit_factor: null };
    out.push({ key: "bh", label: bh.label, detail: "for comparison: always in the market, no costs", value: bh.total_return_pct, m: bhM, context: true });
    const rt = res.benchmarks.random_timing;
    if (rt.n > 0) {
      out.push({
        key: "rt",
        label: "Random timing, same exposure",
        detail: `median of ${rt.n} seeded paths with ${fmtInt(rt.trade_count_matched)} trades, same costs; 95th percentile ${pp(rt.p95_total_return_pct)}`,
        value: rt.median_total_return_pct ?? null,
        context: true,
        m: {
          total_return_pct: rt.median_total_return_pct ?? null, cagr_pct: null, monthly_return_pct: null,
          max_drawdown_pct: null, trades: 0, win_rate_pct: null, profit_factor: null, sharpe: rt.median_sharpe ?? null,
        },
      });
    }
    return out;
  }, [res]);

  if (!hasStrategy && !flags.length && !tp?.transplanted) return null;
  const w = res?.window;
  const c = res?.claim;
  const rt = res?.benchmarks?.random_timing;

  return (
    <section className="result-sec" id="claim">
      <div className="sec-head">
        <h2 className="micro">claim on trial</h2>
        <span className="micro">what a posted backtest is made of · descriptive, the verdict does not move</span>
      </div>

      {tp?.transplanted && <TransplantBanner tp={tp} />}

      {c && w && (
        <p className="cl-lead cl-claimline">
          The post claimed <b>{claimedValue(c.metric, c.claimed)}</b> {c.label}
          {c.note ? ` (${c.note})` : ""}. The same rules on {w.asset.replace("USDT", "")} {w.timeframe},{" "}
          {day(w.start)} → {day(w.end)}: <b>{metricValue(c.metric, c.measured.post_style)}</b> as a post would
          show it, <b>{metricValue(c.metric, c.measured.net)}</b> after costs
          {c.measured.intrabar != null ? (
            <>
              , <b>{metricValue(c.metric, c.measured.intrabar)}</b> with live stops
            </>
          ) : null}
          .
        </p>
      )}

      {busy && !res && <p className="micro cl-wait">re-running the strategy on the trial's own bars…</p>}
      {err && <p className="cl-error">{err}</p>}
      {res && !res.available && (
        <p className="cl-unavail">
          {res.reason === "data_changed"
            ? "The market data on this server no longer matches the bars this trial saw, so its decomposition can't be reproduced. The stored verdict stands."
            : res.detail || res.reason}
        </p>
      )}

      {rows.length > 0 && w && (
        <>
          <p className="micro cl-window">
            same rules · {fmtInt(w.bars)} bars · {day(w.start)} → {day(w.end)} ({w.years} years) · the costed row
            reproduces the trial exactly
          </p>
          <Waterfall rows={rows} highlight={metric} />
          {rt?.strategy_beats_share != null && (
            <p className="cl-note">
              Over the whole window the strategy's net return beats {sharePct(rt.strategy_beats_share)} of random
              timing with the same exposure and turnover. The verdict's timing test (gate E1) uses the in-sample period
              only.
            </p>
          )}
          {res?.fill_timing_note && <p className="cl-note">{res.fill_timing_note}</p>}
        </>
      )}

      {res?.exit_semantics && hasStrategy && (
        <div className="cl-block">
          <h3 className="cl-h3">Stops on closes vs stops inside the bar</h3>
          {res.exit_semantics.applicable ? (
            <>
              <p className="cl-lead">
                Checked on closes (this trial): {pp(res.exit_semantics.total_return_close_pct)}, Sharpe{" "}
                {num(res.exit_semantics.sharpe_close)}. As live resting orders: {pp(res.exit_semantics.total_return_intrabar_pct)},
                Sharpe {num(res.exit_semantics.sharpe_intrabar)}; {fmtInt(res.exit_semantics.intrabar_exits)} of{" "}
                {fmtInt(res.exit_semantics.trades_intrabar)} exits trigger inside a bar.
              </p>
              {res.exit_semantics.first_difference && (
                <p className="cl-note">
                  First difference: the trade entered {day(res.exit_semantics.first_difference.entry_time)} exits at{" "}
                  {stamp(res.exit_semantics.first_difference.intrabar_exit_time)} inside the bar instead of{" "}
                  {stamp(res.exit_semantics.first_difference.close_exit_time)}. Rules:{" "}
                  {res.exit_semantics.rules}.
                </p>
              )}
            </>
          ) : (
            <p className="cl-note">Not re-simulated: {res.exit_semantics.reason}.</p>
          )}
        </div>
      )}

      {hn && (
        <HonestNBlock
          hn={hn}
          busy={busy}
          tries={form.tries}
          onTries={(n) => {
            setForm((f) => ({ ...f, tries: n === null ? "" : String(n) }));
            setApplied((a) => ({ ...a, declared_tries: n }));
          }}
        />
      )}

      {flags.length > 0 && (
        <div className="cl-block" id="claim-flags">
          <h3 className="cl-h3">What the original backtest assumed</h3>
          <p className="cl-note">
            Read from the Pine source. These never decide the verdict: the trial tests a causal translation with
            next-open fills and costs.
          </p>
          <SourceFlagList flags={flags} />
        </div>
      )}

      {hasStrategy && !demo && (
        <form
          className="cl-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (spec) setApplied(spec);
          }}
        >
          <h3 className="cl-h3">Test a post's claim against this trial</h3>
          <div className="cl-fields">
            <label>
              <span className="micro">claimed</span>
              <select value={form.metric} onChange={(e) => setForm((f) => ({ ...f, metric: e.target.value as FormState["metric"] }))}>
                <option value="">metric…</option>
                {CLAIM_METRICS.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span className="micro">value{form.metric && CLAIM_METRICS.find((m) => m.id === form.metric)?.unit ? " (%)" : ""}</span>
              <input
                type="number"
                step="any"
                inputMode="decimal"
                value={form.value}
                placeholder="e.g. 44.54"
                onChange={(e) => setForm((f) => ({ ...f, value: e.target.value }))}
              />
            </label>
            <label className="cl-wide">
              <span className="micro">where it was claimed (market, timeframe, period)</span>
              <input
                type="text"
                maxLength={280}
                value={form.note}
                placeholder="e.g. NIFTY 15m, 392 trades"
                onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))}
              />
            </label>
            <button type="submit" className="cl-go" disabled={!spec || busy}>
              {busy ? "checking…" : "compare"}
            </button>
          </div>
          {!spec && <p className="micro cl-warn">a claimed value needs a metric, and a metric needs a value</p>}
        </form>
      )}
    </section>
  );
}

// ============================================================================ launch-rail input
/** A claim worth sending: null when empty; "invalid" when half filled. */
export function claimToSend(c: ClaimSpec | null): ClaimSpec | null | "invalid" {
  if (!c) return null;
  const hasMetric = !!c.metric;
  const hasValue = c.value !== null && c.value !== undefined && Number.isFinite(c.value);
  if (hasMetric !== hasValue) return "invalid";
  if (c.declared_tries != null && (!Number.isInteger(c.declared_tries) || c.declared_tries < 0)) return "invalid";
  const out: ClaimSpec = {
    metric: hasMetric ? c.metric : null,
    value: hasValue ? c.value : null,
    note: c.note?.trim() || null,
    declared_tries: c.declared_tries ?? null,
  };
  return out.metric || out.note || out.declared_tries ? out : null;
}

export function ClaimInput({ value, onChange }: { value: ClaimSpec | null; onChange: (c: ClaimSpec | null) => void }) {
  const [open, setOpen] = useState(!!value);
  useEffect(() => {
    if (value) setOpen(true);
  }, [value]);
  const c = value ?? {};
  const set = (patch: Partial<ClaimSpec>) => onChange({ ...c, ...patch });
  const state = claimToSend(value);
  return (
    <div className="ci">
      <button type="button" className="text-btn ci-toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {open ? "− " : "+ "}testing a claim from a post?
      </button>
      {open && (
        <div className="ci-fields">
          <label>
            <span className="micro">it claimed</span>
            <select
              value={c.metric ?? ""}
              onChange={(e) => set({ metric: (e.target.value || null) as ClaimMetric | null })}
            >
              <option value="">metric…</option>
              {CLAIM_METRICS.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span className="micro">value</span>
            <input
              type="number"
              step="any"
              inputMode="decimal"
              value={c.value ?? ""}
              placeholder="44.54"
              onChange={(e) => set({ value: e.target.value === "" ? null : Number(e.target.value) })}
            />
          </label>
          <label className="ci-wide">
            <span className="micro">where (market, timeframe, period)</span>
            <input
              type="text"
              maxLength={280}
              value={c.note ?? ""}
              placeholder="NIFTY 15m, 392 trades"
              onChange={(e) => set({ note: e.target.value })}
            />
          </label>
          <label>
            <span className="micro">variants tried</span>
            <input
              type="number"
              min={0}
              step={1}
              inputMode="numeric"
              value={c.declared_tries ?? ""}
              placeholder="if known"
              onChange={(e) => set({ declared_tries: e.target.value === "" ? null : Number(e.target.value) })}
            />
          </label>
          {value && (
            <button type="button" className="text-btn" onClick={() => onChange(null)}>
              clear
            </button>
          )}
          <p className="micro ci-help">
            {state === "invalid"
              ? "a claimed value needs a metric, and a metric needs a value"
              : "compared on the report, next to the same rules with real fills and costs · never changes the verdict"}
          </p>
        </div>
      )}
    </div>
  );
}
