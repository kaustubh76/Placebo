import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { AnimatePresence, LayoutGroup, motion, useReducedMotion } from "motion/react";
import { fmtDay, fmtMs, PHASE_META, PHASE_ORDER, VERDICT_META } from "../format";
import type { PhaseName } from "../format";
import { GATE_TARGET, gateFinding, outcomesFor, runOrder } from "../flow";
import { BASE_TITLE, useArrivedWhileHidden, useDocumentTitle, useNow } from "../hooks";
import { EASE_OUT } from "../motion";
import { useDirector } from "../useDirector";
import { ChamberField } from "./ChamberField";
import type { TrialRunner } from "../useTrialRunner";
import { ErrorBoundary } from "./ErrorBoundary";
import { FlowRail } from "./FlowRail";
import { claimLine } from "./ClaimPanels";
import type { ClaimSpec } from "../types";
import { ResultView } from "./ResultView";
import { CAPTIONS, SessionStage } from "./SessionStage";
import { Button } from "../ui/Button";
import { IconPause, IconPlay, IconSkip } from "../ui/icons";
import { isTyping, modalOpen } from "../ui/overlay";
import { Segmented } from "../ui/Segmented";

export type ChamberMode = "idle" | "session" | "result";

interface IdleSlots {
  above: ReactNode;
  caption?: ReactNode;
  below: ReactNode;
}

const RAIL_GLIDE = { type: "spring", stiffness: 95, damping: 19, mass: 1 } as const;

function Telemetry({ runner, behind }: { runner: TrialRunner; behind: number }) {
  const { run } = runner;
  const active = run.status === "submitting" || run.status === "queued" || run.status === "running";
  const now = useNow(active);
  const elapsed = run.startedAt ? (run.finishedAt ?? now) - run.startedAt : 0;
  const parts: ReactNode[] = [];
  if (run.mode === "replay") {
    parts.push(<span key="r">replay of {run.trialId}</span>);
    if (run.recordedMs) parts.push(<span key="rec">recorded {fmtMs(run.recordedMs)}</span>);
  } else {
    parts.push(<span key="id">trial {run.trialId ?? "…"}</span>);
    parts.push(<span key="el">{fmtMs(elapsed)}</span>);
  }
  if (run.siblings.length > 0) parts.push(<span key="sib">{run.siblings.length} siblings scored</span>);
  if (run.mode === "live" && behind >= 3) parts.push(<span key="cu">catching up</span>);
  if (run.connection === "reconnecting") parts.push(<span key="rc" className="warn-txt">reconnecting…</span>);
  return (
    <div className="telemetry micro">
      {parts.map((p, i) => (
        <span key={i} className="tel-part">
          {i > 0 && <i />}
          {p}
        </span>
      ))}
    </div>
  );
}

function ModeLine({
  runner,
  mode,
  onExit,
}: {
  runner: TrialRunner;
  mode: ChamberMode;
  onExit?: () => void;
}) {
  const { run, skip, transport, pause, resume, setSpeed } = runner;
  const playing = run.mode === "replay" && mode === "session";
  // replay keys: space pauses or plays, 1/2/4 set the speed, s skips to the verdict
  useEffect(() => {
    if (!playing) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target) || modalOpen()) return;
      const onControl = (e.target as Element | null)?.closest?.("button, a, [role=radio], [role=tab]");
      if (e.key === " " && !onControl && transport) {
        e.preventDefault();
        if (transport.paused) resume();
        else pause();
      } else if ((e.key === "1" || e.key === "2" || e.key === "4") && transport) {
        e.preventDefault();
        setSpeed(Number(e.key));
      } else if (e.key === "s") {
        e.preventDefault();
        skip();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [playing, transport, pause, resume, setSpeed, skip]);
  if (run.mode !== "replay" || mode === "result") return null;
  // which real run this is, and when it ran: a replay never stands in for a run that did not happen
  const recordedAt = run.preview?.created_at ? fmtDay(run.preview.created_at) : null;
  return (
    <div className="demo-line replay transport">
      <span className="demo-pill">replay</span>
      <span className="micro tr-desc">
        {`trial ${run.trialId ?? "—"}${recordedAt ? ` · ${recordedAt}` : ""} · recorded events, long waits shortened`}
      </span>
      <span className="demo-line-actions">
        {mode === "session" && transport && (
          <>
            <Button
              size="sm"
              variant="secondary"
              icon={transport.paused ? <IconPlay /> : <IconPause />}
              kbd="space"
              onClick={() => (transport.paused ? resume() : pause())}
            >
              {transport.paused ? "Play" : "Pause"}
            </Button>
            <Segmented
              size="sm"
              label="Replay speed"
              value={String(transport.speed)}
              onChange={(v) => setSpeed(Number(v))}
              options={[
                { value: "1", label: "1×", tip: "Real pace (long waits shortened) · key 1" },
                { value: "2", label: "2×", tip: "Twice as fast · key 2" },
                { value: "4", label: "4×", tip: "Four times as fast · key 4" },
              ]}
            />
          </>
        )}
        {mode === "session" && (
          <Button size="sm" variant="ghost" icon={<IconSkip />} kbd="s" onClick={skip}>
            Skip to verdict
          </Button>
        )}
        {onExit && (
          <Button size="sm" variant="ghost" onClick={onExit}>
            Back
          </Button>
        )}
      </span>
    </div>
  );
}

function GateLine({ runner, hovered }: { runner: TrialRunner; hovered: PhaseName | null }) {
  const { run } = runner;
  const outcomes = outcomesFor(run);
  const text = hovered ? gateFinding(hovered, outcomes[hovered], run.report) : null;
  return (
    <div className="gate-line" aria-live="polite">
      <AnimatePresence initial={false}>
        <motion.span
          key={text ?? "hint"}
          className={text ? "" : "hint"}
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -6 }}
          transition={{ duration: 0.22, ease: EASE_OUT }}
        >
          {text ?? "the trial record · select a gate"}
        </motion.span>
      </AnimatePresence>
    </div>
  );
}

export function Chamber({
  runner,
  source = "",
  claim = null,
  idle,
  onNew,
  onExitReplay,
  onReplay,
  fallback,
}: {
  runner: TrialRunner;
  source?: string;
  /** The post's claim this live run is testing (shown under the rail while it runs). */
  claim?: ClaimSpec | null;
  /** The idle composition (TrialPage only). */
  idle?: IdleSlots;
  onNew: () => void;
  /** Leave a replay that is still playing and return to the idle page. */
  onExitReplay?: () => void;
  onReplay?: (trialId: string) => void;
  /** Rendered in the stage when the run failed before producing a report. */
  fallback?: (message: string) => ReactNode;
}) {
  const { run } = runner;
  const reduce = useReducedMotion();
  const director = useDirector(run, runner.transport);
  const [peek, setPeek] = useState<PhaseName | null>(null);
  const [hovered, setHovered] = useState<PhaseName | null>(null);
  const [focus, setFocus] = useState<{ key: string; n: number } | null>(null);

  const showResult = Boolean(run.report && run.verdictEvent && director.ready);
  const mode: ChamberMode = showResult ? "result" : run.mode !== "idle" || !idle ? "session" : "idle";

  // A pinned second look ends when the verdict takes the stage or the run changes.
  useEffect(() => {
    if (mode !== "session" || director.shown === "verdict") setPeek(null);
  }, [mode, director.shown]);
  useEffect(() => {
    setPeek(null);
    setHovered(null);
    setFocus(null);
  }, [run.trialId, run.mode]);

  const onGate = (name: PhaseName) => {
    if (mode === "session") {
      setPeek((cur) => (cur === name || name === director.shown ? null : name));
      return;
    }
    if (mode === "result") {
      const target = GATE_TARGET[name];
      // the section a gate leads to is recorded in the URL, so a reload or a copied link returns to it
      // (replaceState: no history entry, Back still leaves the dossier)
      const mark = (anchor: string) => {
        try {
          window.history.replaceState(window.history.state, "", `#${anchor}`);
        } catch {
          // history unavailable: the jump itself still works
        }
      };
      if (target.evidence) {
        setFocus({ key: target.evidence, n: Date.now() });
        mark("findings");
      } else if (target.anchor) {
        document.getElementById(target.anchor)?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
        mark(target.anchor);
      }
    }
  };

  const failedNoReport = run.status === "failed" && !run.report;
  const trialId = run.trialId ?? run.report?.trial_id ?? "trial";

  // The tab follows the chamber, so a trial left running in a background tab still reads.
  let title = `${BASE_TITLE} — put a strategy on trial`;
  if (mode === "session") {
    const pre = run.mode === "replay" ? "▶ replay · " : "";
    if (failedNoReport) title = `✕ trial failed — ${BASE_TITLE}`;
    else if (director.shown) {
      const idx = runOrder(run.phases).indexOf(director.shown) + 1;
      title = `● ${pre}${PHASE_META[director.shown].label} · ${idx}/${PHASE_ORDER.length} — ${BASE_TITLE}`;
    } else title = `● ${pre}starting — ${BASE_TITLE}`;
  } else if (mode === "result" && run.report) {
    const code = run.report.verdict?.code;
    const meta = code ? VERDICT_META[code] : null;
    const short = meta ? meta.short.charAt(0) + meta.short.slice(1).toLowerCase() : "Verdict";
    const st = run.report.stats;
    title = `${meta?.emoji ?? ""} ${short}${st ? ` · ${st.placebo_rank}/${st.of}` : ""} — ${BASE_TITLE}`.trim();
  }
  const arrivedHidden = useArrivedWhileHidden(mode === "result" && !run.restored);
  useDocumentTitle(arrivedHidden ? `✓ verdict ready · ${title}` : title);

  useEffect(() => {
    if (!peek) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPeek(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [peek]);

  return (
    <LayoutGroup>
      {mode === "session" && <ChamberField run={run} shown={director.shown} />}
      <div className={`chamber mode-${mode}`}>
        <AnimatePresence mode="popLayout" initial={false}>
          {mode === "idle" && idle && (
            <motion.div
              key="idle-above"
              className="idle-above"
              exit={reduce ? { opacity: 0 } : { opacity: 0, y: -28, filter: "blur(8px)", transition: { duration: 0.35, ease: EASE_OUT } }}
            >
              {idle.above}
            </motion.div>
          )}
        </AnimatePresence>

        <motion.div
          layout="position"
          className={`rail-slot ${mode}`}
          initial={{ opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.6, ease: EASE_OUT, delay: mode === "idle" ? 0.28 : 0, layout: reduce ? { duration: 0 } : RAIL_GLIDE }}
        >
          <FlowRail
            mode={mode}
            run={mode === "idle" ? undefined : run}
            shown={director.shown}
            peek={peek}
            hovered={mode === "idle" ? hovered : null}
            onGate={mode === "idle" ? undefined : onGate}
            onHover={mode === "result" || mode === "idle" ? setHovered : undefined}
          />
          {mode === "idle" && (
            // the home rail explains each gate on hover; the default caption returns on leave
            <div className="rail-caption-slot">
              <AnimatePresence mode="popLayout" initial={false}>
                {hovered ? (
                  <motion.p
                    key={hovered}
                    className="rail-gate-hint"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    transition={{ duration: 0.2 }}
                  >
                    <b>{PHASE_META[hovered].label}</b>
                    {CAPTIONS[hovered]}
                  </motion.p>
                ) : (
                  <motion.div
                    key="default"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    transition={{ duration: 0.2 }}
                  >
                    {idle?.caption}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          )}
          {mode === "session" && (
            <div className="rail-sub">
              <Telemetry runner={runner} behind={director.behind} />
              {run.mode === "live" && claimLine(claim) && <p className="claim-line micro">{claimLine(claim)}</p>}
            </div>
          )}
          {mode === "result" && <GateLine runner={runner} hovered={hovered} />}
        </motion.div>

        {mode !== "idle" && (
          <motion.div
            key={`mode-line-${mode}`}
            initial={reduce ? false : { opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.4, ease: EASE_OUT, delay: mode === "session" ? 0.5 : 0.2 }}
          >
            <ModeLine runner={runner} mode={mode} onExit={onExitReplay} />
          </motion.div>
        )}

        <AnimatePresence mode="popLayout" initial={false}>
          {mode === "idle" && idle && (
            <motion.div
              key="idle-below"
              className="idle-below"
              exit={reduce ? { opacity: 0 } : { opacity: 0, y: 40, filter: "blur(6px)", transition: { duration: 0.32, ease: EASE_OUT } }}
            >
              {idle.below}
            </motion.div>
          )}
        </AnimatePresence>

        {mode === "session" &&
          (run.status === "submitting" ? (
            <div className="filing">
              <span className="spinner big" aria-hidden="true" />
              <span className="micro">filing trial…</span>
            </div>
          ) : failedNoReport ? (
            fallback ? (
              fallback(run.error || "the run stopped before a report was produced")
            ) : null
          ) : (
            <motion.div
              className="stage-wrap"
              initial={reduce ? false : { opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ duration: 0.5, ease: EASE_OUT, delay: 0.3 }}
            >
              <ErrorBoundary
                label="stage"
                resetKey={`${director.shown}|${peek}`}
                fallback={() => (
                  <div className="guard-fail stage-fail" role="note">
                    <span className="micro">{director.shown ? PHASE_META[director.shown].label : "stage"}</span>
                    <p>This act could not be drawn. The trial itself is unaffected — the next act and the dossier follow.</p>
                  </div>
                )}
              >
                <SessionStage run={run} shown={director.shown} source={source} peek={peek} onReturn={() => setPeek(null)} />
              </ErrorBoundary>
            </motion.div>
          ))}

        {mode === "result" && run.report && (
          <ResultView
            report={run.report}
            trialId={trialId}
            onNew={onNew}
            handoff={!run.restored}
            focus={focus}
            source={source || undefined}
            onOpenEvidence={(key) => setFocus({ key, n: Date.now() })}
            onReplay={onReplay ? () => onReplay(trialId) : undefined}
          />
        )}
      </div>
    </LayoutGroup>
  );
}
