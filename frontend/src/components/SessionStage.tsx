import { AnimatePresence, motion, useReducedMotion, type Variants } from "motion/react";
import { fmtMs, PHASE_META, PHASE_ORDER } from "../format";
import type { PhaseName } from "../format";
import { known, runOrder } from "../flow";
import { useNow } from "../hooks";
import { EASE_OUT } from "../motion";
import type { TrialRun } from "../trialState";
import { sceneFor } from "./scenes/Scenes";

/** One line per act; the home rail shows these on hover too. */
export const CAPTIONS: Record<PhaseName, string> = {
  intake: "Reading the market tape and fixing the 80/20 split.",
  safety: "Hiding and shuffling the future — the past must not move.",
  translate: "Rewriting the strategy in a language that can only see the past.",
  fidelity: "Checking the translation reproduces the original.",
  placebo: "Siblings are generated and backtested. This is your noise floor.",
  backtest: "Random-timing strategies with your exposure and turnover — the inert placebo.",
  stats: "Timing skill, deflated Sharpe with an honest N, out-of-sample persistence.",
  diagnose: "What the returns are made of: costs, market, years, regimes, replication, look-alikes.",
  verdict: "The pre-registered gates decide. Claude only explains.",
};

const GATE_COUNT: Record<number, string> = { 4: "Four", 5: "Five", 6: "Six", 7: "Seven" };

export function SessionStage({
  run,
  shown,
  source,
  peek = null,
  onReturn,
}: {
  run: TrialRun;
  /** The phase the director is presenting. */
  shown: PhaseName | null;
  source: string;
  /** A finished gate pinned for a second look while the run continues. */
  peek?: PhaseName | null;
  onReturn?: () => void;
}) {
  const waiting = !peek && !shown;
  const active: PhaseName = peek ?? shown ?? "intake";
  const order = runOrder(run.phases);
  const idx = order.indexOf(active);
  const p = run.phases[active];
  const Scene = sceneFor(active);
  const liveLabel = shown ? run.phases[shown].label || PHASE_META[shown].label : null;
  const earlyExit = active === "verdict" && !!run.verdictEvent && run.phases.stats.startSeq === undefined;
  const nGates = (run.diagnosisEvent?.gates ?? run.verdictEvent?.gates ?? known(run)?.verdict?.gates ?? []).length;
  const caption = earlyExit
    ? "A gate stopped the trial. No statistics were computed."
    : active === "verdict"
      ? `${GATE_COUNT[nGates] ?? "The"} pre-registered gates decide. Claude only explains.`
      : CAPTIONS[active];
  const running = !waiting && !peek && p.status === "running";
  const now = useNow(running, 100);
  const elapsed = running && p.seenAt ? now - p.seenAt : null;
  const sceneKey = waiting ? "waiting" : active + (peek ? ":peek" : "");
  const wait =
    run.mode === "replay"
      ? { title: "Loading the recording", caption: "Fetching the trial's recorded events — every one of them is real." }
      : run.status === "queued"
        ? { title: "Filed", caption: "The trial is queued. A worker picks it up in a moment." }
        : { title: "Opening the trial", caption: "Connecting to its event stream." };

  const reduce = useReducedMotion();
  const title = waiting ? wait.title : p.label || PHASE_META[active].label;
  const captionText = waiting ? wait.caption : caption;
  const indexText = waiting ? "00" : String(idx + 1).padStart(2, "0");
  // The frame stays; only its contents hand over. Title and index roll, the caption cross-fades,
  // and the graphic is the only part that leaves and re-enters per act.
  const roll = reduce
    ? { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 } }
    : {
        initial: { opacity: 0, y: 18, filter: "blur(4px)" },
        animate: { opacity: 1, y: 0, filter: "blur(0px)" },
        exit: { opacity: 0, y: -18, filter: "blur(4px)" },
      };
  const tRoll = { duration: reduce ? 0.2 : 0.45, ease: EASE_OUT };
  const digit = reduce
    ? { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 } }
    : { initial: { y: "100%", opacity: 0 }, animate: { y: "0%", opacity: 1 }, exit: { y: "-100%", opacity: 0 } };
  const graphic: Variants = reduce
    ? {
        hidden: { opacity: 0 },
        show: { opacity: 1, transition: { duration: 0.3 } },
        exit: { opacity: 0, transition: { duration: 0.16 } },
      }
    : {
        hidden: { opacity: 0, y: 14 },
        show: { opacity: 1, y: 0, transition: { duration: 0.5, ease: EASE_OUT } },
        exit: { opacity: 0, y: -8, transition: { duration: 0.16, ease: EASE_OUT } },
      };

  return (
    <div className={`theatre ${peek ? "peeking" : ""}`}>
      <AnimatePresence>
        {peek && liveLabel && (
          <motion.button
            type="button"
            className="peek-chip"
            onClick={onReturn}
            initial={{ opacity: 0, y: -6, x: "-50%" }}
            animate={{ opacity: 1, y: 0, x: "-50%" }}
            exit={{ opacity: 0, y: -6, x: "-50%" }}
            transition={{ duration: 0.25 }}
          >
            <span className="peek-dot" aria-hidden="true" />
            live · {liveLabel}
            <i>return ↩</i>
          </motion.button>
        )}
      </AnimatePresence>
      <section className="scene">
        <header className="scene-head">
          <span className="scene-index mono">
            {peek ? "second look · " : ""}
            <span className="scene-roll">
              <AnimatePresence mode="popLayout" initial={false}>
                <motion.span key={indexText} className="scene-roll-item" {...digit} transition={tRoll}>
                  {indexText}
                </motion.span>
              </AnimatePresence>
            </span>
            <i> / </i>
            {String(PHASE_ORDER.length).padStart(2, "0")}
            {elapsed !== null && elapsed > 1200 && <b className="scene-clock">{fmtMs(elapsed)}</b>}
          </span>
          <div className="scene-title-slot" aria-live="polite">
            <AnimatePresence mode="popLayout" initial={false}>
              <motion.h2 key={title} className="scene-title" {...roll} transition={tRoll}>
                {title}
              </motion.h2>
            </AnimatePresence>
          </div>
          <div className="scene-caption-slot">
            <AnimatePresence mode="popLayout" initial={false}>
              <motion.p
                key={captionText}
                className="scene-caption"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.25 }}
              >
                {captionText}
              </motion.p>
            </AnimatePresence>
          </div>
        </header>
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={sceneKey}
            className="scene-graphic"
            variants={graphic}
            initial="hidden"
            animate="show"
            exit="exit"
          >
            {waiting ? (
              <div className="sc-wait" aria-hidden="true">
                <span />
                <span />
                <span />
              </div>
            ) : (
              <Scene p={p} run={run} source={source} />
            )}
          </motion.div>
        </AnimatePresence>
      </section>
    </div>
  );
}
