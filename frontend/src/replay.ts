// Compress a recorded run into a watchable script (~15 s) that keeps its real shape: the same
// events in the same order, long waits shortened, the placebo stream spread evenly, and every
// gate given at least the beat the stage director will hold it for — so the director never lags
// the script and the histogram still builds on stage.
import type { RecordedEvent } from "./api";
import type { PhaseName } from "./format";
import type { TrialReport } from "./types";
import { dwellFor, POST_ROLL } from "./useDirector";

const GAP_SCALE = 0.45;
const GAP_MIN = 40;
const GAP_MAX = 1200;
const SIBLING_SPAN = 4600;
const FIRST_SIBLING_MAX = 900;

/** One event of a recorded run, re-timed: `at` ms after the replay starts. */
export interface ScriptEvent {
  at: number;
  type: string;
  payload: Record<string, unknown>;
}

export interface CompressedRun {
  events: ScriptEvent[];
  recordedMs: number;
  scriptMs: number;
}

export function compressRecording(recorded: RecordedEvent[], report: TrialReport | null = null): CompressedRun {
  if (!recorded.length) return { events: [], recordedMs: 0, scriptMs: 0 };
  const siblings = recorded.filter((e) => e.type === "sibling_scored").length;
  const sibStep = siblings ? Math.max(18, Math.min(90, SIBLING_SPAN / siblings)) : 0;
  const startedAt = new Map<string, number>();
  const events: ScriptEvent[] = [];
  let at = 120;
  let prevTs = recorded[0].ts;
  let lastDoneAt = -Infinity;
  let sawSibling = false;

  for (const ev of recorded) {
    const gap = Math.max(0, (ev.ts - prevTs) * 1000);
    prevTs = ev.ts;
    const phase = typeof ev.payload?.phase === "string" ? (ev.payload.phase as PhaseName) : null;

    if (ev.type === "sibling_scored") {
      at += sawSibling ? sibStep : Math.min(FIRST_SIBLING_MAX, Math.max(200, gap * GAP_SCALE));
      sawSibling = true;
    } else {
      at += Math.min(GAP_MAX, Math.max(GAP_MIN, gap * GAP_SCALE));
    }

    if (ev.type === "phase_started" && phase) {
      at = Math.max(at, lastDoneAt + POST_ROLL);
      startedAt.set(phase, at);
    } else if (ev.type === "phase_done" && phase && phase !== "verdict") {
      const s = startedAt.get(phase);
      if (s !== undefined) at = Math.max(at, s + dwellFor(phase, report) + 150);
      lastDoneAt = at;
    } else if (ev.type === "verdict" && !startedAt.has("verdict")) {
      // early exit: let the stopping gate's conclusion land first
      at = Math.max(at, lastDoneAt + POST_ROLL);
    }
    events.push({ at: Math.round(at), type: ev.type, payload: ev.payload });
  }

  const recordedMs = Math.round((recorded[recorded.length - 1].ts - recorded[0].ts) * 1000);
  return { events, recordedMs, scriptMs: Math.round(at) };
}
