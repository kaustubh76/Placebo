// The stage director: a presentation timeline decoupled from the event timeline.
//
// Real phases are lopsided — fidelity finishes in ~30 ms, statistics in ~70 ms, while safety and
// the placebo group take seconds. Played straight, the fast gates flash and the stamp is cut off
// by the result view. The director walks the phases in the order they started and gives each one
// a minimum beat on stage, holds a phase's finished state briefly before moving on, holds failing
// gates long enough to read, and only declares the run `ready` once the stamp has landed.
import { useEffect, useMemo, useRef, useState } from "react";
import { useReducedMotion } from "motion/react";
import type { PhaseName } from "./format";
import { assumptionsOf, outcomesFor, playOrder } from "./flow";
import type { TrialRun } from "./trialState";
import type { TrialReport } from "./types";

/** Minimum time a gate is on stage (ms). Shared with replay compression. */
export const DWELL: Record<PhaseName, number> = {
  intake: 1300,
  safety: 1100,
  translate: 1100,
  fidelity: 1600,
  placebo: 1400,
  backtest: 1200,
  stats: 1800,
  diagnose: 2200,
  verdict: 0,
};
/** A gate's beat, lengthened when the scene has real content to read (a replay knows the
 *  translation, the assumptions and the nulls up front; live runs show them in the dossier). */
export function dwellFor(phase: PhaseName, preview: TrialReport | null): number {
  let d = DWELL[phase];
  if (!preview) return d;
  if (phase === "translate" && preview.translation?.strategy) {
    d = Math.max(d, 3000 + (assumptionsOf(preview).length ? 3200 : 0));
  }
  if (phase === "backtest" && preview.random_null?.sharpes?.length) d = Math.max(d, 2200);
  return d;
}

/** How long a finished gate holds its conclusion before the next one enters. */
export const POST_ROLL = 650;
/** Acts whose conclusion arrives with the phase's end and needs reading time: the diagnosis
 *  resolves seven checks one by one, then the diagnosis, the gates and the top findings land. */
export function postRollFor(phase: PhaseName): number {
  return phase === "diagnose" ? 3200 : POST_ROLL;
}
/** How long a failing / stopping gate holds before the verdict. */
export const FAIL_HOLD = 2300;
/** From the verdict reaching the stage to handing off to the dossier. */
export const VERDICT_HOLD_FULL = 2500; // criteria resolve, stamp slams, a beat to read it
export const VERDICT_HOLD_EARLY = 1900; // early exits: the stamp slams immediately

export interface Director {
  /** The phase on stage, or null when there is nothing to present. */
  shown: PhaseName | null;
  /** True when the dossier may replace the stage. */
  ready: boolean;
  /** Phases still waiting to be presented (0 = in sync with the backend). */
  behind: number;
}

export function useDirector(run: TrialRun, transport?: { paused: boolean; speed: number } | null): Director {
  const reduce = useReducedMotion();
  const queue = useMemo(() => playOrder(run), [run]);
  const outcomes = useMemo(() => outcomesFor(run), [run]);
  const identity = `${run.mode}:${run.trialId ?? ""}:${run.startedAt ?? ""}`;

  // The stage keeps time on a clock the replay's transport drives: it stops while paused and runs at the
  // replay's speed, so Pause freezes the scenes (and the hand-off to the dossier) and 2x/4x speed them up with
  // the recording. A live run has no transport and keeps real time.
  const paused = !!transport?.paused;
  const speed = transport && transport.speed > 0 ? transport.speed : 1;
  const clock = useRef({ base: performance.now(), at: performance.now(), speed: 1, paused: false });
  const vnow = () => {
    const c = clock.current;
    return c.paused ? c.base : c.base + (performance.now() - c.at) * c.speed;
  };
  if (clock.current.paused !== paused || clock.current.speed !== speed) {
    clock.current = { base: vnow(), at: performance.now(), speed, paused };
  }

  const [k, setK] = useState(0);
  const [ready, setReady] = useState(false);
  const enteredAt = useRef(vnow());
  const doneSeenAt = useRef<number | null>(null);
  const verdictAt = useRef<number | null>(null);
  const lastIdentity = useRef(identity);

  // New run → rewind.
  if (lastIdentity.current !== identity) {
    lastIdentity.current = identity;
    enteredAt.current = vnow();
    doneSeenAt.current = null;
    verdictAt.current = null;
    if (k !== 0) setK(0);
    if (ready) setReady(false);
  }

  const passive = run.mode === "idle" || run.restored;
  const idx = Math.min(k, Math.max(0, queue.length - 1));
  const cur: PhaseName | null = queue.length ? queue[idx] : null;
  const curOutcome = cur ? outcomes[cur] : null;
  const curFinished = curOutcome !== null && curOutcome !== "running" && curOutcome !== "pending";
  const hasNext = idx + 1 < queue.length;
  const verdictOnStage = cur === "verdict" && !!run.verdictEvent;

  // Note when the gate on stage reached its conclusion.
  useEffect(() => {
    if (passive) return;
    if (curFinished && doneSeenAt.current === null) doneSeenAt.current = vnow();
  }, [passive, curFinished, idx]);

  // Advance through the queue.
  useEffect(() => {
    if (passive || !cur || !hasNext || paused) return;
    const now = vnow();
    const behind = queue.length - 1 - idx;
    const failing = curOutcome === "failed" || curOutcome === "stopped";
    // Re-attaching mid-run replays history in one burst: rewind quickly to "now". A normal run
    // can be 2 behind after a long gate (fast translate + fidelity), which must not be rushed.
    const catchUp = run.mode === "live" && !failing ? (behind >= 4 ? 0.3 : behind === 3 ? 0.6 : 1) : 1;
    const scale = (reduce ? 0.6 : 1) * catchUp;
    const dwell = dwellFor(cur, run.preview) * scale;
    const hold = (failing ? FAIL_HOLD : postRollFor(cur)) * scale;
    const sinceEnter = now - enteredAt.current;
    const sinceDone = now - (doneSeenAt.current ?? now);
    const wait = Math.max(0, dwell - sinceEnter, hold - sinceDone);
    const t = window.setTimeout(() => {
      enteredAt.current = vnow();
      doneSeenAt.current = null;
      setK(idx + 1);
    }, wait / speed);
    return () => window.clearTimeout(t);
    // vnow reads the clock ref; paused and speed re-run this when the transport changes
  }, [passive, cur, hasNext, idx, queue.length, curOutcome, run.mode, run.preview, reduce, paused, speed]);

  // Hand off to the dossier once the stamp has had its moment.
  useEffect(() => {
    if (!verdictOnStage) verdictAt.current = null;
    if (passive || !verdictOnStage || ready) return;
    if (verdictAt.current === null) verdictAt.current = vnow();
    if (paused) return;
    const early = run.phases.stats.startSeq === undefined;
    const hold = (early ? VERDICT_HOLD_EARLY : VERDICT_HOLD_FULL) * (reduce ? 0.5 : 1);
    const left = Math.max(0, hold - (vnow() - verdictAt.current));
    const t = window.setTimeout(() => setReady(true), left / speed);
    return () => window.clearTimeout(t);
  }, [passive, verdictOnStage, ready, run.phases.stats, reduce, paused, speed]);

  if (passive) return { shown: null, ready: run.restored, behind: 0 };
  return { shown: cur, ready, behind: Math.max(0, queue.length - 1 - idx) };
}
