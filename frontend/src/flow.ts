// The truthful flow model: which order the gates actually ran in, and what each one found.
//
// The backend's event payloads are not enough on their own — e.g. a FAILED_SAFETY run emits
// `phase_done safety ok:true summary.pass:false`, and an UNTRIALABLE run stops after a gate that
// reports ok. Everything that draws gate state (rail, scenes, result record) goes through here.
import { fmtInt, fmtNum, fmtPct, PHASE_META, PHASE_ORDER, verdictShort } from "./format";
import type { PhaseName } from "./format";
import { freshPhases, type PhaseState, type TrialRun } from "./trialState";
import type { TrialReport, VerdictCode } from "./types";

export type GateOutcome =
  | "pending"
  | "running"
  | "passed"
  | "unverified"
  | "failed"
  | "stopped"
  | "skipped"
  | "decided";

/** The report this page may draw a phase's own output from: the final report, or — for demo and
 *  replay — the report the script will end with. */
export function known(run: TrialRun): TrialReport | null {
  return run.report ?? run.preview;
}

type Phases = Record<PhaseName, PhaseState>;

/** Started phases in the order they started, then the rest in pipeline order. Verdict is last. */
export function runOrder(phases: Phases): PhaseName[] {
  const started = PHASE_ORDER.filter((n) => n !== "verdict" && phases[n].startSeq !== undefined).sort(
    (a, b) => (phases[a].startSeq ?? 0) - (phases[b].startSeq ?? 0),
  );
  const rest = PHASE_ORDER.filter((n) => n !== "verdict" && phases[n].startSeq === undefined);
  return [...started, ...rest, "verdict"];
}

/** Phases in the order the stage should play them: everything that started, plus an implicit
 *  verdict act when an early exit delivered a verdict without a `phase_started: verdict`. */
export function playOrder(run: TrialRun): PhaseName[] {
  const order = runOrder(run.phases).filter((n) => run.phases[n].startSeq !== undefined);
  if (run.verdictEvent && !order.includes("verdict")) order.push("verdict");
  return order;
}

function lastFinishedGate(phases: Phases): PhaseName | null {
  let best: PhaseName | null = null;
  let seq = -1;
  for (const n of PHASE_ORDER) {
    if (n === "verdict") continue;
    const p = phases[n];
    if ((p.status === "done" || p.status === "failed") && (p.startSeq ?? -1) > seq) {
      seq = p.startSeq ?? -1;
      best = n;
    }
  }
  return best;
}

export function gateOutcome(
  name: PhaseName,
  phases: Phases,
  verdict: VerdictCode | null,
  errored = false,
): GateOutcome {
  const p = phases[name];
  if (name === "verdict") {
    if (verdict) return "decided";
    if (errored) return "failed";
    return p.status === "running" ? "running" : "pending";
  }
  if (p.status === "running") return errored ? "failed" : "running";
  if (p.status === "failed") return "failed";
  if (p.status === "done") {
    const sum = p.summary as { pass?: boolean | null; verifiable?: boolean; error?: string | null } | null | undefined;
    const pass = sum?.pass;
    // "Could not run" (sandbox timeout, crash) is not "caught cheating".
    if ((name === "safety" || name === "fidelity") && pass === false && sum?.error) return "stopped";
    if ((name === "safety" || name === "fidelity") && pass === false) return "failed";
    if (name === "fidelity" && sum?.verifiable === false) return "unverified";
    if (verdict === "FAILED_SAFETY" && name === "safety") return "failed";
    if (verdict === "UNTRIALABLE" && name === lastFinishedGate(phases)) return "stopped";
    return "passed";
  }
  return verdict || errored ? "skipped" : "pending";
}

export function outcomesFor(run: TrialRun): Record<PhaseName, GateOutcome> {
  const out = {} as Record<PhaseName, GateOutcome>;
  const v = run.verdictEvent?.verdict ?? null;
  const errored = run.status === "failed" && !v;
  for (const n of PHASE_ORDER) out[n] = gateOutcome(n, run.phases, v, errored);
  return out;
}

/** Rebuild phase state for a finished trial loaded from storage (no events were played). */
export function phasesFromReport(report: TrialReport): Phases {
  const phases = freshPhases();
  const timings = report.timings ?? {};
  const present: [PhaseName, Record<string, unknown> | null][] = [];
  if (report.data || report.input) {
    present.push([
      "intake",
      {
        format: report.input?.format_detected,
        bars: report.data?.bars,
        range: report.data ? [report.data.range_start, report.data.range_end] : undefined,
      },
    ]);
  }
  if (report.safety) present.push(["safety", { pass: report.safety.pass, error: report.safety.error ?? null }]);
  if (report.translation) present.push(["translate", null]);
  if (report.fidelity) {
    present.push([
      "fidelity",
      {
        pass: report.fidelity.pass,
        match: report.fidelity.daily_signal_match,
        verifiable: report.fidelity.verifiable,
      },
    ]);
  }
  if (report.placebo) present.push(["placebo", { n_distinct: report.placebo.n_distinct, source: report.placebo.source }]);
  if (report.random_null) {
    present.push(["backtest", { n: report.random_null.n, trade_count: report.random_null.trade_count_matched }]);
  }
  if (report.stats) {
    present.push([
      "stats",
      {
        rank: report.stats.placebo_rank,
        of: report.stats.of,
        dsr: report.stats.dsr,
        random_pct: report.stats.random_percentile,
        holdout_random_pct: report.stats.holdout_random_percentile ?? null,
        is_trades: report.stats.is_trades,
      },
    ]);
    if (report.diagnosis && report.edge) {
      present.push(["diagnose", { diagnosis: report.diagnosis.code, verdict: report.verdict?.code }]);
    }
    present.push(["verdict", null]);
  }
  const startMs = (n: PhaseName) => timings[n]?.started_ms;
  const sorted = present
    .map(([n, s], i) => ({ n, s, i }))
    .sort((a, b) => {
      const ta = startMs(a.n);
      const tb = startMs(b.n);
      if (ta !== undefined && tb !== undefined && ta !== tb) return ta - tb;
      return PHASE_ORDER.indexOf(a.n) - PHASE_ORDER.indexOf(b.n);
    });
  sorted.forEach(({ n, s }, seq) => {
    phases[n] = { ...phases[n], status: "done", summary: s, startSeq: seq };
  });
  return phases;
}

/** One line per gate for the result record (rail hover). */
export function gateFinding(name: PhaseName, outcome: GateOutcome, report: TrialReport | null): string {
  const label = PHASE_META[name].label;
  if (outcome === "skipped") return `${label} · not reached — the trial stopped earlier`;
  if (!report) return label;
  switch (name) {
    case "intake": {
      const d = report.data;
      return d
        ? `${label} · ${fmtInt(d.bars)} bars of ${d.asset} ${d.timeframe}${report.split ? ` · ${Math.round(report.split.is_fraction * 100)}/${100 - Math.round(report.split.is_fraction * 100)} split` : ""}`
        : label;
    }
    case "safety": {
      const s = report.safety;
      if (!s) return label;
      if (s.pass) return `${label} · 8/8 checkpoints identical — no look-ahead`;
      if (s.error) return `${label} · could not run the original — ${s.error}`;
      const fd = s.first_diff;
      return `${label} · ${fd?.rule ?? "look-ahead"}${fd?.line ? ` at line ${fd.line}` : ""}`;
    }
    case "translate": {
      if (outcome === "stopped") return `${label} · stopped — ${report.untrialable_reason ? "not a rule set" : "could not translate faithfully"}`;
      const t = report.translation;
      const n = t?.manifest?.choices?.length ?? 0;
      const a = assumptionsOf(report).length;
      if (a) return `${label} · interpreted from plain English · ${a} assumption${a === 1 ? "" : "s"} by Claude`;
      return `${label} · ${t?.family || t?.manifest?.family || "strategy"}${n ? ` · ${n} free choices` : ""}`;
    }
    case "fidelity": {
      const f = report.fidelity;
      if (!f) return label;
      if (!f.verifiable) return `${label} · not verifiable — the source is not executable`;
      return `${label} · ${fmtPct(f.daily_signal_match, 1)} daily signal match${f.pass === false ? " — below threshold" : ""}`;
    }
    case "placebo": {
      const p = report.placebo;
      const st = report.stats;
      return p ? `${label} · ${fmtInt(p.n_distinct)} siblings${st ? ` · ranked ${st.placebo_rank} of ${st.of}` : ""}` : label;
    }
    case "backtest": {
      const r = report.random_null;
      return r
        ? `${label} · ${fmtInt(r.n)} random-timing strategies, same exposure${report.stats ? ` · beat ${fmtPct(report.stats.random_percentile, 0)}` : ""}`
        : label;
    }
    case "stats": {
      const st = report.stats;
      if (!st) return label;
      if (report.verdict?.gates) {
        return `${label} · timing ${fmtPct(st.random_percentile, 0)} · DSR ${fmtNum(st.dsr, 2)} · holdout timing ${st.holdout_random_percentile == null ? "n/a" : fmtPct(st.holdout_random_percentile, 0)}`;
      }
      return `${label} · placebo pct ${fmtNum(st.placebo_percentile, 3)} · DSR ${fmtNum(st.dsr, 3)} · holdout ${fmtNum(st.holdout_sharpe, 2)}`;
    }
    case "diagnose": {
      const d = report.diagnosis;
      return d ? `${label} · ${d.title}` : `${label} · not run (protocol v1 report)`;
    }
    case "verdict":
      return `${label} · ${verdictShort(report.verdict?.code)}`;
  }
}

/** Claude's stated assumptions when it formalised a plain-English strategy. */
export function assumptionsOf(report: TrialReport | null | undefined): string[] {
  const i = report?.interpretation;
  if (!i?.interpreted) return [];
  return (i.assumptions ?? []).filter((a) => typeof a === "string" && a.trim().length > 0);
}

// ------------------------------------------------------------------ protocol v2 gates

export type GateId = "E1" | "E2" | "E3" | "E4" | "E5" | "E6";

/** One name per pre-registered gate, used by every surface (stage, verdict act, vitals). The
 *  questions are the backend's own (backend/verdict.py); they become the tooltips. */
export const GATES: Record<GateId, { name: string; unit: string; question: string }> = {
  E1: {
    name: "Timing skill",
    unit: "percentile",
    question: "Does it beat random entries with the same exposure and turnover?",
  },
  E2: {
    name: "Survives selection",
    unit: "probability",
    question: "Is the Sharpe still significant after all the look-alike variants?",
  },
  E3: {
    name: "Holds out of sample",
    unit: "percentile",
    question: "On the unseen holdout, does it still beat random timing?",
  },
  E4: {
    name: "Enough trades",
    unit: "trades",
    question: "Are there enough in-sample trades to tell skill from luck?",
  },
  E5: {
    name: "Robust idea",
    unit: "share",
    question: "Do most AI look-alikes share the edge, or does yours clearly beat them?",
  },
  E6: {
    name: "Enough look-alikes",
    unit: "look-alikes",
    question: "Are there enough distinct AI look-alikes to trust the deflated Sharpe and robustness checks?",
  },
};

function gateMeta(id: string) {
  return (GATES as Record<string, (typeof GATES)[GateId] | undefined>)[id];
}

/** "E2 · Survives selection" — the short, shared label of a gate. */
export function gateLabel(id: string, fallback?: string): string {
  const g = gateMeta(id);
  return `${id} · ${g?.name ?? fallback ?? ""}`.trim();
}

/** The question a gate asks (tooltips). */
export function gateQuestion(id: string, fallback?: string): string | undefined {
  return fallback ?? gateMeta(id)?.question;
}

/** Decimals for a gate's value: counts are whole numbers (the verdict event drops `unit`). */
export function gateDigits(g: { id: string; unit?: string }): number {
  const unit = g.unit ?? gateMeta(g.id)?.unit;
  return unit === "trades" || unit === "look-alikes" ? 0 : 2;
}

/** True when the known report is a protocol-v1 report. Live runs are v2: the backend only
 *  runs protocol v2 now, so absence of a report means v2. */
export function isV1(run: TrialRun): boolean {
  const r = known(run);
  if (!r?.verdict) return false;
  return !r.verdict.gates && !((r.protocol?.version ?? 0) >= 2) && !((r.verdict.protocol ?? 0) >= 2);
}

/** Where each gate's evidence lives in the result view. */
export const GATE_TARGET: Record<PhaseName, { evidence?: string; anchor?: string }> = {
  intake: { evidence: "data" },
  safety: { evidence: "safety" },
  translate: { evidence: "translation" },
  fidelity: { evidence: "fidelity" },
  placebo: { evidence: "placebo" },
  backtest: { evidence: "placebo" },
  stats: { anchor: "vitals" },
  diagnose: { anchor: "findings" },
  verdict: { anchor: "verdict" },
};
