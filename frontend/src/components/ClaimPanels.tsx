import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, claimCheck } from "../api";
import { fmtInt } from "../format";
import { scrollReachable } from "../hooks";
import { Link } from "../router";
import type {
  ClaimCheck,
  ClaimMetric,
  ClaimSpec,
  ClaimStepMetrics,
  ExampleStrategy,
  HonestN,
  Killer,
  KillerStatus,
  SourceFlag,
  TransplantInfo,
  TrialReport,
} from "../types";
import { Disclosure } from "./Disclosure";

/* Claim on trial: what a posted backtest is made of, next to this trial's evidence.
   Everything here is descriptive; the verdict above it never changes. Lists reuse the findings
   idiom (.fd rows) and the system's tone classes, so nothing here looks like a second product. */

export const CLAIM_METRICS: { id: ClaimMetric; label: string; unit: string }[] = [
  { id: "total_return_pct", label: "total return", unit: "%" },
  { id: "monthly_return_pct", label: "monthly return", unit: "%" },
  { id: "win_rate_pct", label: "win rate", unit: "%" },
  { id: "profit_factor", label: "profit factor", unit: "" },
  { id: "sharpe", label: "Sharpe ratio", unit: "" },
];

// ============================================================================ formatting
/** A percent value that is already ×100 ("+5,288%", "−36.2%"). */
export function pp(v: number | null | undefined, signed = true): string {
  if (v === null || v === undefined || Number.isNaN(v)) return "—";
  const digits = Math.abs(v) >= 100 ? 0 : 1;
  const s = Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
  if (!signed) return `${v < 0 ? "−" : ""}${s}%`;
  return `${v > 0 ? "+" : v < 0 ? "−" : ""}${s}%`;
}

function num(v: number | null | undefined, digits = 2): string {
  if (v === null || v === undefined || Number.isNaN(v)) return "—";
  return `${v < 0 ? "−" : ""}${Math.abs(v).toFixed(digits)}`;
}

export function metricValue(metric: ClaimMetric, v: number | null | undefined): string {
  if (metric === "profit_factor" || metric === "sharpe") return num(v, 2);
  if (metric === "win_rate_pct") return pp(v, false);
  return pp(v);
}

/** The post's own number, quoted as entered (never rounded). */
export function claimedValue(metric: ClaimMetric, v: number): string {
  const t = Math.abs(v).toLocaleString("en-US", { maximumFractionDigits: 6 });
  if (metric === "profit_factor" || metric === "sharpe") return `${v < 0 ? "−" : ""}${t}`;
  if (metric === "win_rate_pct") return `${t}%`;
  return `${v > 0 ? "+" : v < 0 ? "−" : ""}${t}%`;
}

export function metricLabel(metric: ClaimMetric): string {
  return CLAIM_METRICS.find((m) => m.id === metric)?.label ?? metric;
}

/** A share as a percent that never rounds onto 0% or 100% when it is not exactly that. */
function sharePct(x: number): string {
  const v = x * 100;
  if (v > 99 && v < 100) return `${Math.floor(v * 10) / 10}%`;
  if (v > 0 && v < 1) return `${Math.ceil(v * 10) / 10}%`;
  return `${Math.round(v)}%`;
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

function stamp(ts: string): string {
  return `${ts.replace("T", " ").slice(0, 16)} UTC`;
}

function scrollTo(id: string) {
  const el = document.getElementById(id);
  if (!el) return;
  const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  el.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
  // same as the rail's gate jumps: the section is recorded in the URL and takes focus
  try {
    window.history.replaceState(window.history.state, "", `#${id}`);
  } catch {
    /* history unavailable: the jump itself still works */
  }
  if (!el.hasAttribute("tabindex")) el.setAttribute("tabindex", "-1");
  el.focus({ preventScroll: true });
}

const market = (asset?: string, tf?: string) => `${(asset ?? "").replace("USDT", "")} ${tf ?? ""}`.trim();

// ============================================================================ the shared fetch
export interface ClaimCheckState {
  res: ClaimCheck | null;
  busy: boolean;
  err: string | null;
  applied: ClaimSpec;
  apply: (c: ClaimSpec) => void;
}

/** One claim-check request per report view, shared by the hero strip and the panel. */
export function useClaimCheck(report: TrialReport, trialId: string, demo: boolean): ClaimCheckState {
  const stored = report.input?.claim ?? null;
  const hasStrategy = !!report.translation?.strategy;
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
      .catch((e) => my === seq.current && setErr(e instanceof ApiError ? e.message : "the claim check failed"))
      .finally(() => my === seq.current && setBusy(false));
  }, [trialId, applied, demo, hasStrategy]);
  const apply = useCallback((c: ClaimSpec) => setApplied(c), []);
  return { res, busy, err, applied, apply };
}

/** The claim this report was filed with, if it names a metric and a value. */
export function filedClaim(report: TrialReport): (ClaimSpec & { metric: ClaimMetric; value: number }) | null {
  const c = report.input?.claim;
  if (!c?.metric || c.value === null || c.value === undefined) return null;
  return c as ClaimSpec & { metric: ClaimMetric; value: number };
}

/** The same metric measured with real fills and costs: from the claim check, or (total return
 *  only) the stored candidate, which the check reproduces exactly. */
export function measuredNet(report: TrialReport, res: ClaimCheck | null, metric: ClaimMetric): number | null {
  const fromCheck = res?.claim?.metric === metric ? res.claim.measured.net : undefined;
  if (fromCheck !== undefined && fromCheck !== null) return fromCheck;
  const net = res?.steps?.find((s) => s.id === "net");
  if (net && net[metric] !== undefined) return net[metric] as number | null;
  if (metric === "total_return_pct" && report.candidate?.total_return != null) return report.candidate.total_return * 100;
  return null;
}

// ============================================================================ hero strip
export function ClaimStrip({ report, res, busy }: { report: TrialReport; res: ClaimCheck | null; busy: boolean }) {
  const c = filedClaim(report);
  if (!c) return null;
  const net = measuredNet(report, res, c.metric);
  const bh = res?.benchmarks?.buy_hold;
  const bhVal = c.metric === "total_return_pct" ? bh?.total_return_pct : c.metric === "monthly_return_pct" ? bh?.monthly_return_pct : null;
  const where = market(report.input?.asset, report.input?.timeframe);
  const foot = [
    c.note ? `claimed on ${c.note.replace(/^a reel:\s*/i, "")}` : null,
    bhVal !== null && bhVal !== undefined ? `buy & hold over the same window ${pp(bhVal)}` : null,
  ].filter(Boolean);
  return (
    <div className="cs-strip" role="group" aria-label="The post's claim against this trial">
      <div className="cs-cell">
        <span className="micro">the post claimed</span>
        <b>{claimedValue(c.metric, c.value)}</b>
        <span className="cs-sub">{metricLabel(c.metric)}</span>
      </div>
      <span className="cs-arrow" aria-hidden="true">
        →
      </span>
      <div className="cs-cell cs-measured">
        <span className="micro">same rules · real fills + costs</span>
        <b>{net === null ? (busy ? "…" : "—") : metricValue(c.metric, net)}</b>
        <span className="cs-sub">{where}</span>
      </div>
      {foot.length > 0 && <p className="cs-foot">{foot.join(" · ")}</p>}
    </div>
  );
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

// ============================================================================ six killers (findings idiom)
const KILLER_TONE: Record<KillerStatus, { sev: string; label: string }> = {
  checked: { sev: "positive", label: "checked" },
  flagged: { sev: "warning", label: "flagged" },
  partial: { sev: "info", label: "partly" },
  "not covered": { sev: "info", label: "not covered" },
};

export function KillersPanel({ killers, onOpenEvidence }: { killers: Killer[]; onOpenEvidence?: (key: string) => void }) {
  const open = (k: Killer) => {
    if (!k.anchor) return;
    if (k.anchor === "safety") onOpenEvidence?.("safety");
    else scrollTo({ flags: "claim", histogram: "lookalikes", gates: "vitals", edge: "edge" }[k.anchor] ?? k.anchor);
  };
  const flagged = killers.filter((k) => k.status === "flagged").length;
  return (
    <section className="result-sec" id="killers">
      <div className="sec-head">
        <h2 className="micro">six ways a backtest lies</h2>
        <span className="micro">
          the same evidence, in backtest-video terms · {flagged ? `${flagged} flagged` : "none flagged"}
        </span>
      </div>
      <div className="fd-list kl-grid">
        {killers.map((k) => {
          const t = KILLER_TONE[k.status];
          return (
            <div key={k.id} className={`fd ${t.sev}`}>
              <span className={`fd-sev ${t.sev}`}>{t.label}</span>
              <div className="fd-body">
                <h3>{k.name}</h3>
                <p>{k.detail}</p>
                {k.anchor && (
                  <button type="button" className="text-btn kl-go" onClick={() => open(k)}>
                    see the evidence →
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

// ============================================================================ evidence rows
export function SourceFlagList({ flags }: { flags: SourceFlag[] }) {
  return (
    <div className="fd-list sf-list">
      {flags.map((f, i) => (
        <div key={`${f.rule}-${i}`} className={`fd ${f.severity === "warning" ? "warning" : "info"}`}>
          <span className={`fd-sev ${f.severity === "warning" ? "warning" : "info"}`}>
            {f.severity === "warning" ? "flatters it" : "note"}
          </span>
          <div className="fd-body">
            <h3>{f.title}</h3>
            <code className="sf-token">
              {f.line != null ? `line ${f.line} · ` : ""}
              {f.token}
            </code>
            <p>{f.consequence}</p>
          </div>
        </div>
      ))}
    </div>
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

// ============================================================================ claim panel parts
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
  return { metric: f.metric || null, value, note: f.note.trim() || null, declared_tries: tries };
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
                  <div className="cl-track" title={`${r.label}: ${pp(v)}`}>
                    <i className="cl-zero" style={{ left: `${zero}%` }} />
                    {v !== null && v !== 0 && (
                      <i className={`cl-bar ${v < 0 ? "neg" : "pos"}`} style={{ left: `${left}%`, width: `max(2px, ${width}%)` }} />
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

function honestHeadline(hn: HonestN): string {
  const be = hn.breakeven_n;
  if (!hn.reliable) return `Not judged: ${hn.note}.`;
  if (be === null) return `It already fails at N = ${fmtInt(hn.n_in_dsr)}: deflated Sharpe ${num(hn.dsr, 3)}, needs ${hn.threshold}.`;
  if (be !== "unbounded" && !hn.passes_now)
    return `It fails at N = ${fmtInt(hn.n_in_dsr)} (deflated Sharpe ${num(hn.dsr, 3)}, needs ${hn.threshold}); it would only have passed had at most ${bigN(be)} variants been tried.`;
  if (be === "unbounded") return "More variants tried would not lower its deflated Sharpe: its look-alikes' Sharpes barely spread.";
  return `It would still pass with up to ${bigN(be)} variants tried; now N = ${fmtInt(hn.n_in_dsr)} (${fmtInt(
    hn.n_lookalikes ?? 0,
  )} look-alikes${hn.lineage_tries ? ` + ${fmtInt(hn.lineage_tries)} earlier tries` : ""}). A post that kept the best of more variants than that would not.`;
}

function HonestNBlock({ hn, onTries, busy, tries, demo }: { hn: HonestN; onTries: (n: number | null) => void; busy: boolean; tries: string; demo?: boolean }) {
  const [draft, setDraft] = useState(tries);
  useEffect(() => setDraft(tries), [tries]);
  const wi = hn.what_if;
  return (
    <div className="cl-block">
      <h3 className="cl-h3">How many hidden tries can it absorb?</h3>
      <p className="cl-lead">{honestHeadline(hn)}</p>
      {/* the what-if only matters while it passes: more tries cannot rescue a failing result */}
      {!demo && hn.passes_now && (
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
            <input type="number" min={0} step={1} inputMode="numeric" value={draft} placeholder="e.g. 4" onChange={(e) => setDraft(e.target.value)} />
          </label>
          <button type="submit" className="text-btn" disabled={busy}>
            {busy ? "checking…" : "what if →"}
          </button>
        </form>
      )}
      {wi && (
        <p className={`cl-whatif-out ${wi.e2_would_pass ? "good" : "warn-txt"}`} aria-live="polite">
          With {fmtInt(wi.declared_tries)} more: N = {fmtInt(wi.n)}, deflated Sharpe {num(wi.dsr, 3)}: gate E2 would{" "}
          {wi.e2_would_pass ? "still pass" : "fail"}. A what-if only; the verdict above does not change.
        </p>
      )}
    </div>
  );
}

function ClaimForm({ initial, busy, onApply }: { initial: ClaimSpec; busy: boolean; onApply: (c: ClaimSpec) => void }) {
  const [form, setForm] = useState<FormState>(() => toForm(initial));
  const spec = toSpec(form);
  return (
    <form
      className="cl-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (spec) onApply({ ...spec, declared_tries: initial.declared_tries ?? null });
      }}
    >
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
          <input type="number" step="any" inputMode="decimal" value={form.value} placeholder="e.g. 44.54" onChange={(e) => setForm((f) => ({ ...f, value: e.target.value }))} />
        </label>
        <label className="cl-wide">
          <span className="micro">where it was claimed (market, timeframe, period)</span>
          <input type="text" maxLength={280} value={form.note} placeholder="e.g. NIFTY 15m, 392 trades" onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))} />
        </label>
        <button type="submit" className="cl-go" disabled={!spec || busy}>
          {busy ? "checking…" : "compare"}
        </button>
      </div>
      {!spec && <p className="micro warn-txt cl-warn">a claimed value needs a metric, and a metric needs a value</p>}
    </form>
  );
}

// ============================================================================ claim panel
/**
 * variant "lead": the trial was filed with a claim; the panel answers it first (placed right after
 * the vital signs). variant "compact": no claim; a short "what a post would show" lower on the page.
 */
export function ClaimPanel({
  report,
  demo,
  cc,
  variant,
}: {
  report: TrialReport;
  demo?: boolean;
  cc: ClaimCheckState;
  variant: "lead" | "compact";
}) {
  const derived = report.derived;
  const flags = derived?.source_flags ?? [];
  const hasStrategy = !!report.translation?.strategy;
  const { res, busy, err, applied, apply } = cc;
  const tp = res?.transplant ?? derived?.transplant;
  const hn = res?.honest_n ?? derived?.honest_n ?? null;
  const c = res?.claim;
  const w = res?.window;
  const rt = res?.benchmarks?.random_timing;
  const metric = (c?.metric ?? null) as ClaimMetric | null;
  const filed = filedClaim(report);

  const rows = useMemo<BarRow[]>(() => {
    if (!res?.available || !res.steps || !res.benchmarks) return [];
    const out: BarRow[] = res.steps.map((s) => ({ key: s.id, label: s.label, detail: s.detail, value: s.total_return_pct, m: s }));
    const bh = res.benchmarks.buy_hold;
    const bhM: ClaimStepMetrics = { ...bh, trades: 0, win_rate_pct: null, profit_factor: null };
    out.push({ key: "bh", label: bh.label, detail: "for comparison: always in the market, no costs", value: bh.total_return_pct, m: bhM, context: true });
    const r = res.benchmarks.random_timing;
    if (r.n > 0) {
      out.push({
        key: "rt",
        label: "Random timing, same exposure",
        detail: `median of ${r.n} seeded paths with ${fmtInt(r.trade_count_matched)} trades, same costs; 95th percentile ${pp(r.p95_total_return_pct)}`,
        value: r.median_total_return_pct ?? null,
        context: true,
        m: {
          total_return_pct: r.median_total_return_pct ?? null, cagr_pct: null, monthly_return_pct: null,
          max_drawdown_pct: null, trades: 0, win_rate_pct: null, profit_factor: null, sharpe: r.median_sharpe ?? null,
        },
      });
    }
    return out;
  }, [res]);

  if (!hasStrategy && !flags.length && !tp?.transplanted) return null;
  const lead = variant === "lead";
  const steps = res?.steps;
  const post = steps?.find((s) => s.id === "post_style")?.total_return_pct ?? null;
  const net = steps?.find((s) => s.id === "net")?.total_return_pct ?? null;

  const flagsBlock = flags.length > 0 && <SourceFlagList flags={flags} />;
  // only when there are stops to re-check: "nothing to compare" is noise, not evidence
  const exitBlock = res?.exit_semantics?.applicable && hasStrategy && (
    res.exit_semantics.applicable ? (
      <>
        <p className="cl-lead">
          Checked on closes (this trial): {pp(res.exit_semantics.total_return_close_pct)}, Sharpe {num(res.exit_semantics.sharpe_close)}. As
          live resting orders: {pp(res.exit_semantics.total_return_intrabar_pct)}, Sharpe {num(res.exit_semantics.sharpe_intrabar)};{" "}
          {fmtInt(res.exit_semantics.intrabar_exits)} of {fmtInt(res.exit_semantics.trades_intrabar)} exits trigger inside a bar.
        </p>
        {res.exit_semantics.first_difference && (
          <p className="cl-note">
            First difference: the trade entered {day(res.exit_semantics.first_difference.entry_time)} exits at{" "}
            {stamp(res.exit_semantics.first_difference.intrabar_exit_time)} inside the bar instead of{" "}
            {stamp(res.exit_semantics.first_difference.close_exit_time)}. Rules: {res.exit_semantics.rules}.
          </p>
        )}
      </>
    ) : (
      <p className="cl-note">Not re-simulated: {res.exit_semantics.reason}.</p>
    )
  );
  const exitHint = res?.exit_semantics?.applicable
    ? `${pp(res.exit_semantics.total_return_close_pct)} on closes → ${pp(res.exit_semantics.total_return_intrabar_pct)} live`
    : "no stops to re-check";
  const honest = hn && (
    <HonestNBlock
      hn={hn}
      demo={demo}
      busy={busy}
      tries={applied.declared_tries != null ? String(applied.declared_tries) : ""}
      onTries={(n) => apply({ ...applied, declared_tries: n })}
    />
  );
  const form = hasStrategy && !demo && <ClaimForm key={JSON.stringify(applied)} initial={applied} busy={busy} onApply={apply} />;
  const table = rows.length > 0 && w && (
    <>
      <p className="micro cl-window">
        same rules · {fmtInt(w.bars)} bars · {day(w.start)} → {day(w.end)} ({w.years} years) · the costed row reproduces the trial exactly
      </p>
      <Waterfall rows={rows} highlight={metric} />
      {rt?.strategy_beats_share != null && (
        <p className="cl-note">
          Over the whole window its net return beats {sharePct(rt.strategy_beats_share)} of random timing with the same exposure and
          turnover. The verdict's timing test (gate E1) uses the in-sample period only.
        </p>
      )}
      {res?.fill_timing_note && <p className="cl-note">{res.fill_timing_note}</p>}
    </>
  );

  return (
    <section className={`result-sec cl-sec ${lead ? "lead" : "compact"}`} id="claim">
      <div className="sec-head">
        <h2 className="micro">{lead ? "the claim, on trial" : "what a post would show"}</h2>
        <span className="micro">same rules, re-run on this trial's bars · descriptive, the verdict does not move</span>
      </div>

      {tp?.transplanted && <TransplantBanner tp={tp} />}

      {lead && c && w && (
        <p className="cl-lead cl-claimline">
          The post claimed <b>{claimedValue(c.metric, c.claimed)}</b> {c.label}
          {c.note ? ` (${c.note})` : ""}. The same rules on {market(w.asset, w.timeframe)}, {day(w.start)} → {day(w.end)}:{" "}
          <b>{metricValue(c.metric, c.measured.post_style)}</b> as a post would show it, <b>{metricValue(c.metric, c.measured.net)}</b> after
          costs
          {c.measured.intrabar != null ? (
            <>
              , <b>{metricValue(c.metric, c.measured.intrabar)}</b> with live stops
            </>
          ) : null}
          .
        </p>
      )}
      {!lead && post !== null && net !== null && (
        <p className="cl-lead">
          As a post would show it (fills at the signal close, no costs) these rules make <b>{pp(post)}</b>; with real fills and costs,{" "}
          <b>{pp(net)}</b>.
        </p>
      )}

      {demo && (
        <p className="cl-note cl-demo">
          Preview state. In a real trial this section re-runs the same rules on the trial's own bars, step by step: as a post
          would show it, with real fills, with fees and slippage, and with live stops, next to buy &amp; hold and random timing
          with the same exposure. The costed step must reproduce the trial exactly, or the check refuses to answer.
        </p>
      )}
      {busy && !res && !demo && <p className="micro cl-wait">re-running the strategy on the trial's own bars…</p>}
      {err && <p className="cl-error warn-txt">{err}</p>}
      {res && !res.available && (
        <p className="cl-error warn-txt">
          {res.reason === "data_changed"
            ? "The market data on this server no longer matches the bars this trial saw, so its decomposition can't be reproduced. The stored verdict stands."
            : res.detail || res.reason}
        </p>
      )}

      {table}

      {lead ? (
        <>
          {flagsBlock && (
            <div className="cl-block">
              <h3 className="cl-h3">What the original backtest assumed</h3>
              <p className="cl-note">Read from the Pine source. Never the verdict: the trial tests a causal translation with next-open fills and costs.</p>
              {flagsBlock}
            </div>
          )}
          {honest}
          {exitBlock && (
            <div className="cl-disc">
              <Disclosure label="stops on closes vs inside the bar" hint={exitHint}>
                {exitBlock}
              </Disclosure>
            </div>
          )}
          {form && (
            <div className="cl-disc">
              <Disclosure label="compare a different claim" hint={filed ? `now: ${claimedValue(filed.metric, filed.value)} ${metricLabel(filed.metric)}` : undefined}>
                {form}
              </Disclosure>
            </div>
          )}
        </>
      ) : (
        <div className="cl-disc">
          {form && (
            <Disclosure label="add the claim from a post" hint="compare it with these numbers">
              {form}
            </Disclosure>
          )}
          {flagsBlock && (
            <Disclosure label="what the original backtest assumed" hint={`${flags.length} from the pine source`}>
              {flagsBlock}
            </Disclosure>
          )}
          {hn && (
            <Disclosure label="how many hidden tries can it absorb" hint={hn.reliable && typeof hn.breakeven_n === "number" ? `up to ${bigN(hn.breakeven_n)}` : undefined}>
              {honest}
            </Disclosure>
          )}
          {exitBlock && (
            <Disclosure label="stops on closes vs inside the bar" hint={exitHint}>
              {exitBlock}
            </Disclosure>
          )}
        </div>
      )}

      <p className="cl-cta">
        <Link to="/?claim=1" className="text-btn">
          saw a backtest in a post? put its claim on trial →
        </Link>
      </p>
    </section>
  );
}

// ============================================================================ launch rail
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

/** The claimed number as a hook on a feed example: "+44.54%", "PF 1.13", "68% win rate". */
export function exampleHook(ex: ExampleStrategy): string | null {
  const c = ex.claim;
  if (!c?.metric || c.value === null || c.value === undefined) return null;
  switch (c.metric) {
    case "profit_factor":
      return `PF ${c.value}`;
    case "sharpe":
      return `Sharpe ${c.value}`;
    case "win_rate_pct":
      return `${claimedValue(c.metric, c.value)} win rate`;
    case "monthly_return_pct":
      return `${claimedValue(c.metric, c.value)} a month`;
    default:
      return claimedValue(c.metric, c.value);
  }
}

export function ClaimInput({
  value,
  onChange,
  openSignal = 0,
}: {
  value: ClaimSpec | null;
  onChange: (c: ClaimSpec | null) => void;
  /** bump to open the fields and focus them (deep link, "add the claim" prompts) */
  openSignal?: number;
}) {
  const [open, setOpen] = useState(!!value || openSignal > 0);
  const firstRef = useRef<HTMLSelectElement>(null);
  useEffect(() => {
    if (value) setOpen(true);
  }, [value]);
  useEffect(() => {
    if (openSignal > 0) {
      setOpen(true);
      window.requestAnimationFrame(() => firstRef.current?.focus({ preventScroll: false }));
    }
  }, [openSignal]);
  const c = value ?? {};
  const set = (patch: Partial<ClaimSpec>) => onChange({ ...c, ...patch });
  const state = claimToSend(value);
  return (
    <div className="ci" id="claim-input">
      <button type="button" className="text-btn ci-toggle" aria-expanded={open} aria-controls="claim-fields" onClick={() => setOpen((o) => !o)}>
        {open ? "− " : "+ "}testing a claim from a post?
      </button>
      {open && (
        <div className="ci-fields" id="claim-fields">
          <label>
            <span className="micro">it claimed</span>
            <select ref={firstRef} value={c.metric ?? ""} onChange={(e) => set({ metric: (e.target.value || null) as ClaimMetric | null })}>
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
            <input type="text" maxLength={280} value={c.note ?? ""} placeholder="NIFTY 15m, 392 trades" onChange={(e) => set({ note: e.target.value })} />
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
          <p className={`micro ci-help ${state === "invalid" ? "warn-txt" : ""}`}>
            {state === "invalid"
              ? "a claimed value needs a metric, and a metric needs a value"
              : "the report puts it next to the same rules with real fills and costs · never changes the verdict"}
          </p>
        </div>
      )}
    </div>
  );
}

/** "on trial: the claim +44.54% total return (NIFTY 15m)", for the live stage. */
export function claimLine(c: ClaimSpec | null | undefined): string | null {
  if (!c?.metric || c.value === null || c.value === undefined) return null;
  return `on trial · the claim ${claimedValue(c.metric, c.value)} ${metricLabel(c.metric)}${c.note ? ` (${c.note})` : ""}`;
}
