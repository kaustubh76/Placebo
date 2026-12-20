import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, createTrial, getRecordedEvents, getTrial, listTrials } from "./api";
import { phasesFromReport } from "./flow";
import { compressRecording, type ScriptEvent } from "./replay";
import { applyEvent, initialRun, verdictFromReport, type TrialRun } from "./trialState";
import type { TrialReport, TrialSpec } from "./types";

const ACTIVE_KEY = "placebo.activeTrial";

/** Shown when the server no longer runs a trial the page was watching (e.g. it restarted mid-run). */
const LOST_RUN =
  "The run stopped on the server before it finished — the server may have restarted — so no verdict was recorded. Put the strategy on trial again.";

function forgetActive() {
  try {
    localStorage.removeItem(ACTIVE_KEY);
  } catch {
    /* storage may be unavailable */
  }
}

/** applyEvent is pure, but a malformed payload must never take the stage down with it. */
function safeApply(r: TrialRun, type: string, payload: unknown, ts?: number): TrialRun {
  try {
    return applyEvent(r, type, payload ?? {}, ts);
  } catch {
    return r;
  }
}

function sleep(ms: number) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

export interface TrialRunner {
  run: TrialRun;
  startLive: (spec: TrialSpec) => Promise<void>;
  attach: (trialId: string, opts?: { onlyIfRunning?: boolean }) => Promise<void>;
  /** Watch a finished trial again: its recorded events, compressed, through the same stage. */
  replay: (trialId: string) => Promise<void>;
  /** Replay only: jump straight to the dossier. */
  skip: () => void;
  reset: () => void;
  /** Replay only: the transport (null when no replay is playing). */
  transport: { paused: boolean; speed: number } | null;
  pause: () => void;
  resume: () => void;
  setSpeed: (speed: number) => void;
}

interface Script {
  events: ScriptEvent[];
  report: TrialReport;
  token: number;
  /** index of the next event to fire */
  next: number;
  /** script position (ms) at `origin` (performance.now) */
  pos: number;
  origin: number;
  speed: number;
  paused: boolean;
}

/** A finished run straight from its stored report: no events to play, dossier immediately. */
function restoredRun(base: TrialRun, report: TrialReport, status: "done" | "failed" = "done"): TrialRun {
  return {
    ...base,
    restored: true,
    opening: false,
    status,
    phases: phasesFromReport(report),
    report,
    reportLoading: false,
    verdictEvent: verdictFromReport(report),
    finishedAt: base.finishedAt ?? Date.now(),
    connection: "closed",
  };
}

export function useTrialRunner(): TrialRunner {
  const [run, setRun] = useState<TrialRun>(initialRun);
  const esRef = useRef<EventSource | null>(null);
  const timersRef = useRef<number[]>([]);
  // the replay being played (its events, where it is, at what speed) and what the transport shows
  const scriptRef = useRef<Script | null>(null);
  const [transport, setTransport] = useState<{ paused: boolean; speed: number } | null>(null);
  const tokenRef = useRef(0);
  const closedByUs = useRef(false);
  const pendingReport = useRef<TrialReport | null>(null);
  // stream watchdog: the last event seen, a pending status check, and the reopen backoff
  const lastSeqRef = useRef(0);
  const watchRef = useRef<number | null>(null);
  const retryRef = useRef(0);

  const clearTimers = useCallback(() => {
    for (const t of timersRef.current) window.clearTimeout(t);
    timersRef.current = [];
    // a cleared replay has no transport
    if (scriptRef.current) {
      scriptRef.current = null;
      setTransport(null);
    }
  }, []);

  const closeStream = useCallback(() => {
    closedByUs.current = true;
    if (watchRef.current !== null) {
      window.clearTimeout(watchRef.current);
      watchRef.current = null;
    }
    if (esRef.current) {
      esRef.current.close();
      esRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      clearTimers();
      closeStream();
    };
  }, [clearTimers, closeStream]);

  const waitForReport = useCallback(async (trialId: string, token: number) => {
    for (let i = 0; i < 48; i++) {
      if (token !== tokenRef.current) return;
      try {
        const detail = await getTrial(trialId);
        if (token !== tokenRef.current) return;
        if (detail.report) {
          setRun((r) =>
            token === tokenRef.current ? { ...r, report: detail.report, reportLoading: false } : r,
          );
          return;
        }
        if (detail.status === "failed") {
          setRun((r) =>
            token === tokenRef.current
              ? { ...r, status: "failed", reportLoading: false, error: "The trial failed while saving its report." }
              : r,
          );
          return;
        }
      } catch {
        // transient: keep polling briefly
      }
      await sleep(250);
    }
    setRun((r) => (token === tokenRef.current ? { ...r, reportLoading: false } : r));
  }, []);

  const openStream = useCallback(
    (trialId: string, token: number) => {
      lastSeqRef.current = 0;
      retryRef.current = 0;
      start(0);

      function start(after: number): void {
        closedByUs.current = false;
        const url = `/api/trials/${encodeURIComponent(trialId)}/events${after > 0 ? `?after=${after}` : ""}`;
        const es = new EventSource(url);
        esRef.current = es;
        const current = () => token === tokenRef.current && esRef.current === es;

        /** The stream is down: ask the trial itself whether there is anything left to wait for. */
        const check = async () => {
          watchRef.current = null;
          if (!current() || es.readyState === EventSource.OPEN) return;
          let detail: Awaited<ReturnType<typeof getTrial>>;
          try {
            detail = await getTrial(trialId);
          } catch {
            // the API itself is unreachable: "reconnecting…" stays true; keep looking, gently
            if (current()) schedule(true);
            return;
          }
          if (!current() || es.readyState === EventSource.OPEN) return;
          const finished = detail.status !== "queued" && detail.status !== "running";
          if (finished && detail.report) {
            // it finished while the page was away: open the dossier
            const report = detail.report;
            closeStream();
            forgetActive();
            setRun((r) =>
              r.verdictEvent
                ? { ...r, report, reportLoading: false, connection: "closed", opening: false }
                : restoredRun(r, report, detail.status === "done" ? "done" : "failed"),
            );
            return;
          }
          if (detail.status === "done") {
            closeStream();
            void waitForReport(trialId, token);
            return;
          }
          if (finished) {
            closeStream();
            forgetActive();
            setRun((r) => ({ ...r, status: "failed", error: LOST_RUN, connection: "closed", finishedAt: Date.now() }));
            return;
          }
          // still running: a closed EventSource never retries by itself, so reopen after the last event
          if (es.readyState === EventSource.CLOSED) {
            retryRef.current += 1;
            closeStream();
            start(lastSeqRef.current);
          } else {
            schedule(false);
          }
        };
        const schedule = (backoff: boolean) => {
          if (watchRef.current !== null) return;
          const delay = backoff || es.readyState === EventSource.CLOSED ? Math.min(15000, 1000 * 2 ** retryRef.current) : 4000;
          if (backoff) retryRef.current += 1;
          watchRef.current = window.setTimeout(() => void check(), delay);
        };

        es.onopen = () => {
          if (!current()) return;
          retryRef.current = 0;
          setRun((r) => ({ ...r, connection: "open" }));
        };
        es.onmessage = (msg) => {
          if (!current()) return;
          let ev: { type?: string; payload?: unknown; ts?: number; seq?: number };
          try {
            ev = JSON.parse(msg.data);
          } catch {
            return;
          }
          if (!ev || typeof ev.type !== "string") return;
          if (typeof ev.seq === "number") {
            if (ev.seq <= lastSeqRef.current) return; // already applied before a reopen
            lastSeqRef.current = ev.seq;
          }
          const type = ev.type;
          setRun((r) => safeApply(r, type, ev.payload, ev.ts));
          if (type === "verdict") {
            closeStream();
            forgetActive();
            void waitForReport(trialId, token);
          } else if (type === "error") {
            closeStream();
            forgetActive();
          }
        };
        es.onerror = () => {
          if (!current() || closedByUs.current) return;
          setRun((r) =>
            r.status === "done" || r.status === "failed"
              ? r
              : { ...r, connection: "reconnecting" },
          );
          schedule(false);
        };
      }
    },
    [closeStream, waitForReport],
  );

  const startLive = useCallback(
    async (spec: TrialSpec) => {
      clearTimers();
      closeStream();
      const token = ++tokenRef.current;
      setRun({ ...initialRun(), mode: "live", status: "submitting", startedAt: Date.now() });
      try {
        const { trial_id } = await createTrial(spec);
        if (token !== tokenRef.current) return;
        try {
          localStorage.setItem(ACTIVE_KEY, trial_id);
        } catch {
          /* storage may be unavailable */
        }
        setRun((r) => ({ ...r, trialId: trial_id, status: "queued", connection: "connecting" }));
        openStream(trial_id, token);
      } catch (err) {
        if (token !== tokenRef.current) return;
        const message = err instanceof ApiError ? err.message : String(err);
        // back to the launcher (its source is saved), with the reason in plain words
        setRun({ ...initialRun(), error: message });
      }
    },
    [clearTimers, closeStream, openStream],
  );

  // ---- the replay transport: the remaining events are rescheduled on pause, resume and speed changes

  const schedule = useCallback(() => {
    const s = scriptRef.current;
    if (!s) return;
    for (const t of timersRef.current) window.clearTimeout(t);
    timersRef.current = [];
    s.origin = performance.now();
    for (let k = s.next; k < s.events.length; k++) {
      const ev = s.events[k];
      const delay = Math.max(0, (ev.at - s.pos) / s.speed);
      const t = window.setTimeout(() => {
        if (s.token !== tokenRef.current || scriptRef.current !== s) return;
        s.next = k + 1;
        setRun((r) => {
          const next = applyEvent(r, ev.type, ev.payload);
          if (ev.type === "verdict") {
            pendingReport.current = null;
            return { ...next, report: s.report, reportLoading: false, connection: "closed" };
          }
          return next;
        });
        // the last event keeps the script: the stage still plays its final scenes after it, and Pause and
        // speed must keep working until the dossier opens (a reset, skip or new run clears it)
      }, delay);
      timersRef.current.push(t);
    }
  }, []);

  /** Play timed events through the reducer; the stored report is attached at the verdict. */
  const playScript = useCallback(
    (events: ScriptEvent[], report: TrialReport, token: number) => {
      pendingReport.current = report;
      scriptRef.current = { events, report, token, next: 0, pos: 0, origin: performance.now(), speed: 1, paused: false };
      setTransport({ paused: false, speed: 1 });
      schedule();
    },
    [schedule],
  );

  const position = (s: Script) => (s.paused ? s.pos : s.pos + (performance.now() - s.origin) * s.speed);
  const pause = useCallback(() => {
    const s = scriptRef.current;
    if (!s || s.paused) return;
    s.pos = position(s);
    s.paused = true;
    for (const t of timersRef.current) window.clearTimeout(t);
    timersRef.current = [];
    setTransport({ paused: true, speed: s.speed });
  }, []);
  const resume = useCallback(() => {
    const s = scriptRef.current;
    if (!s || !s.paused) return;
    s.paused = false;
    schedule();
    setTransport({ paused: false, speed: s.speed });
  }, [schedule]);
  const setSpeed = useCallback(
    (speed: number) => {
      const s = scriptRef.current;
      if (!s || speed <= 0) return;
      if (!s.paused) {
        s.pos = position(s);
        s.speed = speed;
        schedule();
      } else s.speed = speed;
      setTransport({ paused: s.paused, speed });
    },
    [schedule],
  );

  const replay = useCallback(
    async (trialId: string) => {
      clearTimers();
      closeStream();
      const token = ++tokenRef.current;
      setRun({
        ...initialRun(),
        mode: "replay",
        trialId,
        status: "queued",
        startedAt: Date.now(),
        connection: "connecting",
      });
      try {
        const [detail, recorded, listed] = await Promise.all([
          getTrial(trialId),
          getRecordedEvents(trialId),
          listTrials(200).catch(() => []),
        ]);
        if (token !== tokenRef.current) return;
        const report = detail.report;
        if (!report) {
          setRun({ ...initialRun(), error: "This trial has no stored report to replay yet." });
          return;
        }
        const script = compressRecording(recorded, report);
        if (!script.events.length) {
          setRun((r) => restoredRun({ ...r, mode: "live" }, report));
          return;
        }
        const preview = listed.find((t) => t.id === trialId)?.preview ?? null;
        setRun((r) => ({
          ...r,
          status: "running",
          startedAt: Date.now(),
          recordedMs: report.duration_ms ?? script.recordedMs,
          connection: "open",
          preview: report,
          sourceHint: {
            line: preview ? preview.replace(/^[\s"'#*`-]+/, "").trim() || null : null,
            chars: report.input?.source_chars ?? null,
            format: report.input?.format_detected ?? detail.format ?? null,
          },
        }));
        playScript(script.events, report, token);
      } catch (err) {
        if (token !== tokenRef.current) return;
        const message = err instanceof ApiError ? err.message : String(err);
        setRun({ ...initialRun(), error: message });
      }
    },
    [clearTimers, closeStream, playScript],
  );

  const skip = useCallback(() => {
    const report = pendingReport.current;
    if (!report) return;
    clearTimers();
    pendingReport.current = null;
    setRun((r) => (r.mode === "replay" ? restoredRun(r, report) : r));
  }, [clearTimers]);

  const attach = useCallback(
    async (trialId: string, opts?: { onlyIfRunning?: boolean }) => {
      clearTimers();
      closeStream();
      const token = ++tokenRef.current;
      if (!opts?.onlyIfRunning) {
        setRun({
          ...initialRun(),
          mode: "live",
          trialId,
          status: "queued",
          connection: "connecting",
          startedAt: Date.now(),
          opening: true,
        });
      }
      try {
        const detail = await getTrial(trialId);
        if (token !== tokenRef.current) return;
        if (opts?.onlyIfRunning && (detail.report || (detail.status !== "queued" && detail.status !== "running"))) {
          // A finished trial from a previous visit: leave the chamber idle instead of
          // re-opening its dossier. Its permalink still works.
          try {
            localStorage.removeItem(ACTIVE_KEY);
          } catch {
            /* ignore */
          }
          return;
        }
        if (opts?.onlyIfRunning) {
          setRun({
            ...initialRun(),
            mode: "live",
            trialId,
            status: detail.status === "queued" ? "queued" : "running",
            connection: "connecting",
            startedAt: Date.now(),
          });
        }
        if (detail.report && detail.status !== "queued" && detail.status !== "running") {
          const report = detail.report;
          setRun((r) => restoredRun(r, report, detail.status === "done" ? "done" : "failed"));
          return;
        }
        if (detail.status === "failed") {
          setRun((r) => ({
            ...r,
            opening: false,
            status: "failed",
            error: "The trial failed before producing a report.",
            connection: "closed",
          }));
          return;
        }
        setRun((r) => ({
          ...r,
          opening: false,
          status: detail.status === "queued" ? "queued" : "running",
        }));
        openStream(trialId, token);
      } catch (err) {
        if (token !== tokenRef.current) return;
        const message = err instanceof ApiError ? err.message : String(err);
        try {
          localStorage.removeItem(ACTIVE_KEY);
        } catch {
          /* ignore */
        }
        setRun({ ...initialRun(), error: message });
      }
    },
    [clearTimers, closeStream, openStream],
  );

  const reset = useCallback(() => {
    clearTimers();
    closeStream();
    tokenRef.current += 1;
    pendingReport.current = null;
    try {
      localStorage.removeItem(ACTIVE_KEY);
    } catch {
      /* ignore */
    }
    setRun(initialRun());
  }, [clearTimers, closeStream]);

  return { run, startLive, attach, replay, skip, reset, transport, pause, resume, setSpeed };
}

export { ACTIVE_KEY };
