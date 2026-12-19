import { useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { PHASE_META, PHASE_ORDER, VERDICT_META } from "../format";
import type { PhaseName } from "../format";
import { outcomesFor, runOrder, type GateOutcome } from "../flow";
import type { TrialRun } from "../trialState";

const N = PHASE_ORDER.length;
const pct = (i: number) => (i / (N - 1)) * 100;

/** Rail-only short names, so all nine labels fit one line; scenes and the dossier keep the full name. */
const RAIL_LABEL: Partial<Record<PhaseName, string>> = { backtest: "Random timing" };

function Glyph({ name }: { name: PhaseName }) {
  const p = { fill: "none", stroke: "currentColor", strokeWidth: 1.5, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  switch (name) {
    case "intake":
      return (
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path d="M2 10V6M5 12V4M8 10V5M11 13V3M14 9V7" {...p} />
        </svg>
      );
    case "translate":
      return (
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path d="M5.5 2.5C3.5 3 3.5 13 5.5 13.5M10.5 2.5c2 .5 2 10.5 0 11M6.5 6l-1.5 2 1.5 2M9.5 6l1.5 2-1.5 2" {...p} />
        </svg>
      );
    case "fidelity":
      return (
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path d="M1.5 10c1.6 0 1.6-4 3.2-4s1.6 5 3.2 5 1.6-6 3.2-6 1.6 3 3.4 3" {...p} />
          <path d="M1.5 12.5h13" {...p} opacity="0.4" />
        </svg>
      );
    case "safety":
      return (
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <circle cx="8" cy="8" r="5.5" {...p} />
          <path d="M8 5v3.2l2 1.4" {...p} />
        </svg>
      );
    case "diagnose":
      return (
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <circle cx="7" cy="7" r="4.2" {...p} />
          <path d="M10.2 10.2L14 14M5 7h4M7 5v4" {...p} />
        </svg>
      );
    case "placebo":
      return (
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path d="M2 13V9M4.5 13V5M7 13V7M9.5 13V3M12 13V6M14 13V8" {...p} />
        </svg>
      );
    case "backtest":
      return (
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <circle cx="3" cy="10" r="1" fill="currentColor" />
          <circle cx="6" cy="6" r="1" fill="currentColor" />
          <circle cx="8" cy="9" r="1" fill="currentColor" />
          <circle cx="10.5" cy="4.5" r="1" fill="currentColor" />
          <circle cx="13" cy="8" r="1" fill="currentColor" />
        </svg>
      );
    case "stats":
      return (
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path d="M2 12h12" {...p} />
          <path d="M4 12V8M8 12V4M12 12V6" {...p} />
        </svg>
      );
    case "verdict":
      return (
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <rect x="2.5" y="4" width="11" height="8" rx="1.5" {...p} />
          <path d="M5 8l2 2 4-4" {...p} />
        </svg>
      );
  }
}

function StateGlyph({ name, state }: { name: PhaseName; state: GateOutcome }) {
  if (state === "passed") {
    return (
      <svg viewBox="0 0 16 16" className="g-state" aria-hidden="true">
        <path d="M3.2 8.4l3.1 3.1 6.5-6.8" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (state === "failed") {
    return (
      <svg viewBox="0 0 16 16" className="g-state" aria-hidden="true">
        <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
      </svg>
    );
  }
  if (state === "stopped") {
    return (
      <svg viewBox="0 0 16 16" className="g-state" aria-hidden="true">
        <path d="M4.5 8h7" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
      </svg>
    );
  }
  if (state === "decided") {
    return <span className="g-seal" aria-hidden="true" />;
  }
  if (state === "unverified") {
    return (
      <svg viewBox="0 0 16 16" className="g-state" aria-hidden="true">
        <circle cx="8" cy="8" r="3.6" fill="none" stroke="currentColor" strokeWidth="1.8" />
      </svg>
    );
  }
  return <Glyph name={name} />;
}

type RailMode = "idle" | "session" | "result";

/* ---------------------------------------------------------------- the home trace */

/** One monitor beat, centred on cx and standing on the baseline: a small P wave, the QRS spike and
 *  a T wave. `hw` is half the beat's width, so phones get a narrower beat. */
function beatPath(cx: number, amp: number, hw: number, base: number): string {
  const k = hw / 17;
  const pts: [number, number][] = [
    [-17, 0], [-12.5, 0], [-11, -2.2], [-9.5, 0], [-7.5, 0], [-5.5, 3], [-3.4, -amp], [-1.6, amp * 0.52], [0.4, 0],
    [4.5, 0], [8, -3.2], [12, 0], [17, 0],
  ];
  return pts.map(([dx, dy], i) => `${i ? "L" : "M"}${(cx + dx * k).toFixed(1)} ${(base + dy).toFixed(1)}`).join(" ");
}

const TRACE_BASE = 19; // the rail line's y inside the track (rail-base sits at top: 19px)

/** The idle rail: a flat monitor line with one beat at each gate. It draws itself once on arrival
 *  (left to right, one beat after another), a soft scan crosses it, and when a trial starts it
 *  flattens into the line the live rail runs on. */
function TraceLine({ order, hovered, reduce }: { order: PhaseName[]; hovered: PhaseName | null; reduce: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setW(Math.round(el.getBoundingClientRect().width));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const hw = w > 0 && w < 420 ? 12 : 17;
  const beats = w
    ? order.map((name, i) => {
        const cx = (i / (order.length - 1)) * w;
        return {
          name,
          d: beatPath(cx, i === order.length - 1 ? 16 : 11, hw, TRACE_BASE),
          delay: (cx / w) * 1.1 + 0.2,
        };
      })
    : [];
  return (
    <motion.div
      ref={ref}
      className="trace"
      aria-hidden="true"
      initial={false}
      exit={reduce ? { opacity: 0 } : { scaleY: 0, opacity: 0, transition: { duration: 0.45, ease: [0.16, 1, 0.3, 1] } }}
      style={{ transformOrigin: `50% ${TRACE_BASE}px` }}
    >
      {!reduce && <span className="trace-sweep" />}
      {w > 0 && (
        <svg className="trace-svg" width={w} height={44} viewBox={`0 0 ${w} 44`} aria-hidden="true">
          <motion.path
            className="trace-base"
            d={`M0 ${TRACE_BASE} H${w}`}
            initial={reduce ? false : { pathLength: 0 }}
            animate={{ pathLength: 1 }}
            transition={{ duration: reduce ? 0 : 1.25, ease: [0.22, 1, 0.36, 1] }}
          />
          {beats.map((b) => (
            <motion.path
              key={b.name}
              className={`trace-beat ${hovered === b.name ? "hot" : ""}`}
              d={b.d}
              initial={reduce ? false : { pathLength: 0, opacity: 0 }}
              animate={{ pathLength: 1, opacity: 1 }}
              transition={
                reduce
                  ? { duration: 0 }
                  : { pathLength: { duration: 0.34, ease: "easeOut", delay: b.delay }, opacity: { duration: 0.01, delay: b.delay } }
              }
            />
          ))}
        </svg>
      )}
    </motion.div>
  );
}

interface Props {
  mode: RailMode;
  run?: TrialRun;
  /** The phase the director is presenting (session mode). */
  shown?: PhaseName | null;
  /** A completed gate the viewer pinned for a second look (session mode). */
  peek?: PhaseName | null;
  /** The gate under the pointer on the home rail (lights up its beat). */
  hovered?: PhaseName | null;
  onGate?: (name: PhaseName) => void;
  onHover?: (name: PhaseName | null) => void;
}

const STATE_WORD: Record<GateOutcome, string> = {
  pending: "pending",
  running: "running",
  passed: "passed",
  unverified: "not verifiable",
  failed: "failed",
  stopped: "stopped here",
  skipped: "not reached",
  decided: "decided",
};

export function FlowRail({ mode, run, shown = null, peek = null, hovered = null, onGate, onHover }: Props) {
  const reduce = useReducedMotion();
  const live = mode !== "idle" && run;
  const order: PhaseName[] = live ? runOrder(run.phases) : [...PHASE_ORDER];
  const outcomes = live ? outcomesFor(run) : null;
  const verdictCode = run?.verdictEvent?.verdict ?? run?.report?.verdict?.code ?? null;
  const vcolor = verdictCode ? VERDICT_META[verdictCode]?.color : undefined;

  const activeIdx = mode === "session" && shown ? order.indexOf(shown) : -1;

  // What each node displays. In a session the director leads: gates ahead of the stage stay
  // pending even if the backend already finished them, so the rail never runs ahead or backwards.
  const display = (name: PhaseName, i: number): GateOutcome => {
    if (!outcomes) return "pending";
    const o = outcomes[name];
    if (mode === "result") return o;
    if (i < activeIdx) return o === "pending" || o === "running" ? "passed" : o;
    if (i === activeIdx) {
      if (o === "failed" || o === "stopped" || o === "decided") return o;
      return "running";
    }
    return o === "skipped" ? "skipped" : "pending";
  };

  const states = order.map((n, i) => display(n, i));
  const activeState = activeIdx >= 0 ? states[activeIdx] : null;
  const decided = mode === "result" || activeState === "decided";
  // The fill runs through the gates that actually ran. When a gate stopped the trial early, the
  // line breaks there and a dashed jump carries it to the verdict.
  let fillIdx = mode === "session" ? activeIdx : -1;
  let jumpFrom = -1;
  if (decided) {
    let lastReached = -1;
    states.forEach((s, i) => {
      if (i < N - 1 && s !== "skipped" && s !== "pending") lastReached = i;
    });
    const early = states.slice(0, N - 1).some((s) => s === "skipped");
    fillIdx = early ? lastReached : N - 1;
    if (early && lastReached >= 0) jumpFrom = lastReached;
  }
  const fillTone = decided
    ? "verdict"
    : activeState === "failed"
      ? "failed"
      : activeState === "stopped"
        ? "stopped"
        : "";

  return (
    <div
      className={`rail ${mode}`}
      role="group"
      aria-label="Trial pipeline"
      style={vcolor ? ({ ["--vcolor" as string]: vcolor } as CSSProperties) : undefined}
      onMouseLeave={() => onHover?.(null)}
      onKeyDown={(e) => {
        // The gates are one roving group: ← / → move between them, Enter opens.
        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
        const btns = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("button.rail-node")];
        const i = btns.indexOf(document.activeElement as HTMLButtonElement);
        if (i < 0 || btns.length < 2) return;
        e.preventDefault();
        btns[(i + (e.key === "ArrowRight" ? 1 : -1) + btns.length) % btns.length].focus();
      }}
    >
      <div className="rail-track">
        <div className="rail-base" />
        {mode !== "idle" && (
          <motion.div
            className={`rail-fill ${fillTone}`}
            initial={false}
            animate={{ width: `${Math.max(0, fillIdx >= 0 ? pct(fillIdx) : 0)}%` }}
            transition={reduce ? { duration: 0 } : { duration: 0.8, ease: [0.16, 1, 0.3, 1] }}
          />
        )}
        {jumpFrom >= 0 && (
          <motion.div
            className="rail-jump"
            style={{ left: `${pct(jumpFrom)}%` }}
            initial={reduce ? false : { width: 0, opacity: 0 }}
            animate={{ width: `${100 - pct(jumpFrom)}%`, opacity: 1 }}
            transition={{ duration: reduce ? 0 : 0.7, ease: [0.16, 1, 0.3, 1], delay: reduce ? 0 : 0.15 }}
            aria-hidden="true"
          />
        )}
        <AnimatePresence>
          {mode === "idle" && <TraceLine key="trace" order={order} hovered={hovered} reduce={!!reduce} />}
        </AnimatePresence>
        {mode === "session" && activeIdx >= 0 && !reduce && (
          <motion.div
            className={`rail-runner ${activeState ?? ""}`}
            initial={false}
            animate={{ left: `${pct(activeIdx)}%` }}
            transition={{ type: "spring", stiffness: 150, damping: 24 }}
            aria-hidden="true"
          >
            <span className="rail-runner-core" />
          </motion.div>
        )}
        {order.map((name, i) => {
          const st = states[i];
          const isActive = i === activeIdx;
          const clickable =
            !!onGate &&
            ((mode === "result" && st !== "skipped") || (mode === "session" && i < activeIdx && st !== "skipped"));
          const cls = `rail-node ${st} ${isActive ? "active" : ""} ${clickable ? "clickable" : ""} ${peek === name ? "peek" : ""}`;
          const inner = (
            <>
              <span className="rail-glyph">
                <StateGlyph name={name} state={st} />
              </span>
              {mode === "idle" && <span className="rail-num">{String(i + 1).padStart(2, "0")}</span>}
              <span className="rail-label">{RAIL_LABEL[name] ?? PHASE_META[name].label}</span>
            </>
          );
          return clickable ? (
            <button
              key={name}
              type="button"
              className={cls}
              style={{ left: `${pct(i)}%` }}
              onClick={() => onGate?.(name)}
              onMouseEnter={() => onHover?.(name)}
              onFocus={() => onHover?.(name)}
              onBlur={() => onHover?.(null)}
              aria-label={`${PHASE_META[name].label}: ${STATE_WORD[st]}`}
            >
              {inner}
            </button>
          ) : (
            <div
              key={name}
              role="img"
              className={cls}
              style={{ left: `${pct(i)}%` }}
              onMouseEnter={() => onHover?.(name)}
              aria-label={`${PHASE_META[name].label}: ${STATE_WORD[st]}`}
            >
              {inner}
            </div>
          );
        })}
      </div>
    </div>
  );
}
