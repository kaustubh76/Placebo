import { PHASE_META, PHASE_ORDER } from "./format";
import type { PhaseName } from "./format";
import type { Diagnosis, EdgeReport, Finding, Gate, TrialReport, VerdictCode } from "./types";

export interface SiblingPoint {
  i: number;
  sharpe: number;
  total_return: number;
  trade_count: number;
}

export interface PhaseState {
  name: PhaseName;
  label: string;
  status: "pending" | "running" | "done" | "failed";
  summary?: Record<string, unknown> | null;
  error?: string | null;
  startedAt?: number;
  endedAt?: number;
  /** 0-based position in the order phases actually started (the rail's left → right). */
  startSeq?: number;
  /** Client clock when this phase was seen starting (for the on-stage elapsed clock). */
  seenAt?: number;
}

export interface SourceHint {
  /** First line of the source, when the page has it (replays: from the trials list). */
  line: string | null;
  chars: number | null;
  format: string | null;
}

export interface VerdictEvent {
  verdict: VerdictCode;
  label: string;
  emoji: string;
  explanation: string;
  stats?: {
    placebo_percentile?: number;
    dsr?: number;
    holdout_sharpe?: number;
    random_percentile?: number;
    holdout_random_percentile?: number | null;
    rank?: number;
    of?: number;
  };
  /** Protocol v2: the single diagnosis and the five gates. */
  diagnosis?: Diagnosis | null;
  gates?: Gate[] | null;
  protocol?: number;
}

/** Protocol v2: the verdict is final when the diagnosis phase ends; Claude's summary follows. */
export interface DiagnosisEvent {
  verdict: VerdictCode;
  label: string;
  emoji: string;
  diagnosis: Diagnosis | null;
  gates: Gate[] | null;
  findings: Finding[];
  /** The measurements behind the diagnosis (trials run after the edge was added to the event). */
  edge?: EdgeReport | null;
}

/** The look-alike phase's live pace (placebo_progress events; newer trials only). */
export interface PlaceboPace {
  done: number;
  planned: number;
  tokens: number;
  in_flight: number;
  elapsed_ms: number;
  decode_tok_s: number | null;
  ttft_ms: number | null;
  final: boolean;
}

export interface TrialRun {
  mode: "idle" | "live" | "replay";
  /** True when a finished trial was loaded straight from storage (no events to play). */
  restored: boolean;
  /** For replays: the real wall-clock duration of the recorded run. */
  recordedMs: number | null;
  /** Replay only: the report the script ends with. Scenes may read their own phase's
   *  output from it early; it never unseals statistics before the verdict. */
  preview: TrialReport | null;
  /** Replays have no source text: what we can honestly say about it. */
  sourceHint: SourceHint | null;
  trialId: string | null;
  status: "idle" | "submitting" | "queued" | "running" | "done" | "failed";
  phases: Record<PhaseName, PhaseState>;
  siblings: SiblingPoint[];
  pace?: PlaceboPace | null;
  candidateSharpe: number | null;
  liveRank: number | null;
  liveOf: number | null;
  diagnosisEvent?: DiagnosisEvent | null;
  verdictEvent: VerdictEvent | null;
  report: TrialReport | null;
  reportLoading: boolean;
  error: string | null;
  startedAt: number | null;
  finishedAt: number | null;
  connection: "connecting" | "open" | "reconnecting" | "closed";
  /** A permalink is being looked up: nothing is known about the trial yet, so nothing is staged. */
  opening?: boolean;
}

export function freshPhases(): Record<PhaseName, PhaseState> {
  const out = {} as Record<PhaseName, PhaseState>;
  for (const name of PHASE_ORDER) {
    out[name] = {
      name,
      label: PHASE_META[name].label,
      status: "pending",
    };
  }
  return out;
}

export function initialRun(): TrialRun {
  return {
    mode: "idle",
    restored: false,
    recordedMs: null,
    preview: null,
    sourceHint: null,
    trialId: null,
    status: "idle",
    phases: freshPhases(),
    siblings: [],
    pace: null,
    candidateSharpe: null,
    liveRank: null,
    liveOf: null,
    verdictEvent: null,
    report: null,
    reportLoading: false,
    error: null,
    startedAt: null,
    finishedAt: null,
    connection: "closed",
    opening: false,
  };
}

/** Apply one backend SSE event to the run state. Pure. */
export function applyEvent(state: TrialRun, type: string, payload: any, ts?: number): TrialRun {
  const now = ts ? ts * 1000 : Date.now();
  switch (type) {
    case "phase_started": {
      const name = payload.phase as PhaseName;
      if (!(name in state.phases)) return state;
      const nextSeq = Object.values(state.phases).filter((p) => p.startSeq !== undefined).length;
      return {
        ...state,
        status: state.status === "queued" ? "running" : state.status,
        phases: {
          ...state.phases,
          [name]: {
            ...state.phases[name],
            label: payload.label || state.phases[name].label,
            status: "running",
            startedAt: now,
            startSeq: state.phases[name].startSeq ?? nextSeq,
            seenAt: state.phases[name].seenAt ?? Date.now(),
          },
        },
      };
    }
    case "phase_done": {
      const name = payload.phase as PhaseName;
      if (!(name in state.phases)) return state;
      const ok = payload.ok !== false;
      return {
        ...state,
        phases: {
          ...state.phases,
          [name]: {
            ...state.phases[name],
            status: ok ? "done" : "failed",
            summary: payload.summary ?? null,
            error: payload.error ?? null,
            endedAt: now,
          },
        },
      };
    }
    case "placebo_progress": {
      const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
      return {
        ...state,
        pace: {
          done: num(payload.done) ?? 0,
          planned: num(payload.planned) ?? 0,
          tokens: num(payload.tokens) ?? 0,
          in_flight: num(payload.in_flight) ?? 0,
          elapsed_ms: num(payload.elapsed_ms) ?? 0,
          decode_tok_s: num(payload.decode_tok_s),
          ttft_ms: num(payload.ttft_ms),
          final: payload.final === true,
        },
      };
    }
    case "sibling_scored": {
      const point: SiblingPoint = {
        i: Number(payload.i) || state.siblings.length + 1,
        sharpe: Number(payload.sharpe) || 0,
        total_return: Number(payload.total_return) || 0,
        trade_count: Number(payload.trade_count) || 0,
      };
      return {
        ...state,
        siblings: [...state.siblings, point],
        candidateSharpe:
          state.candidateSharpe ?? (typeof payload.candidate_sharpe === "number" ? payload.candidate_sharpe : null),
        liveRank: typeof payload.rank_so_far === "number" ? payload.rank_so_far : state.liveRank,
        liveOf: typeof payload.of === "number" ? payload.of : state.liveOf,
      };
    }
    case "diagnosis": {
      const d: DiagnosisEvent = {
        verdict: payload.verdict,
        label: payload.label || String(payload.verdict || "").replaceAll("_", " "),
        emoji: payload.emoji || "",
        diagnosis: payload.diagnosis ?? null,
        gates: payload.gates ?? null,
        findings: Array.isArray(payload.findings) ? payload.findings : [],
        edge: payload.edge && typeof payload.edge === "object" ? (payload.edge as EdgeReport) : null,
      };
      return { ...state, diagnosisEvent: d };
    }
    case "verdict": {
      const v: VerdictEvent = {
        verdict: payload.verdict,
        label: payload.label || String(payload.verdict || "").replaceAll("_", " "),
        emoji: payload.emoji || "",
        explanation: payload.explanation || "",
        stats: payload.stats,
        diagnosis: payload.diagnosis ?? null,
        gates: payload.gates ?? null,
        protocol: payload.protocol,
      };
      return {
        ...state,
        verdictEvent: v,
        status: "done",
        finishedAt: state.finishedAt ?? now,
        reportLoading: state.mode === "live",
      };
    }
    case "error": {
      return {
        ...state,
        status: "failed",
        error: payload.message || "The trial failed unexpectedly.",
        finishedAt: now,
      };
    }
    default:
      return state;
  }
}

/** Reconstruct a finished run's verdict event from its stored report. */
export function verdictFromReport(report: TrialReport): VerdictEvent | null {
  const v = report.verdict;
  if (!v) return null;
  const st = report.stats;
  return {
    verdict: v.code,
    label: v.label,
    emoji: v.emoji,
    explanation: report.explanation || "",
    stats: st
      ? {
          placebo_percentile: st.placebo_percentile,
          dsr: st.dsr,
          holdout_sharpe: st.holdout_sharpe,
          random_percentile: st.random_percentile,
          holdout_random_percentile: st.holdout_random_percentile ?? null,
          rank: st.placebo_rank,
          of: st.of,
        }
      : undefined,
    diagnosis: report.diagnosis ?? v.diagnosis ?? null,
    gates: v.gates ?? null,
    protocol: v.protocol,
  };
}
