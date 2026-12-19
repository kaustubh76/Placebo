import { useRef } from "react";
import { motion, useInView, useReducedMotion } from "motion/react";
import { fmtInt } from "../format";
import type { TrialReport } from "../types";
import { NumberTicker } from "./motion/Motion";

const RACE_S = 1.8;

/** The speed story in one motion: both models start writing the placebo group at once. When
 *  Nexus Ultra-fast finishes, Claude's lane has covered only its share of the same output. */
export function SpeedRace({ report }: { report: TrialReport }) {
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref, { once: true, margin: "-80px" });
  const reduce = useReducedMotion();
  const sp = report.speed;
  if (!sp) return null;
  const n = sp.nexus;
  const c = sp.claude;
  const cmp = sp.comparison;
  const ratio = cmp.speedup_vs_claude ?? cmp.nexus_to_claude_tok_s_ratio;
  const nexusS = n.wall_s;
  const claudeS = cmp.claude_equivalent_s;
  if (!ratio || !nexusS || !claudeS || !Number.isFinite(ratio)) return null;
  const frac = Math.min(1, Math.max(0.004, nexusS / claudeS));
  const go = inView || reduce;
  const t = reduce ? { duration: 0 } : { duration: RACE_S, ease: "linear" as const, delay: 0.2 };

  return (
    <div className="race" ref={ref}>
      <div className="race-head">
        <span className="race-x">
          <span className="race-x-live">
            {go ? <NumberTicker value={ratio} digits={1} duration={RACE_S} delay={0.2} /> : "0.0"}
          </span>
          {/* on paper the race never runs: print shows where it ends */}
          <span className="race-x-print" aria-hidden="true">
            {ratio.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}
          </span>
          <i>×</i>
        </span>
        <p className="race-copy">
          Nexus Ultra-fast wrote the placebo group — <b>{fmtInt(n.output_tokens)}</b> tokens over{" "}
          <b>{fmtInt(n.calls)}</b> calls — in <b>{nexusS.toFixed(1)} s</b>. At Claude's{" "}
          <b>{(c.tok_s ?? 0).toFixed(1)} tok/s</b> the same output takes about <b>{fmtInt(claudeS)} s</b>.
        </p>
      </div>

      <div className="race-lanes">
        <div className="race-lane nexus">
          <span className="race-name micro">nexus ultra-fast</span>
          <div className="race-track">
            <motion.div
              className="race-fill"
              style={{ ["--race-end" as string]: "100%" }}
              initial={{ width: 0 }}
              animate={go ? { width: "100%" } : {}}
              transition={t}
            />
          </div>
          <span className="race-val micro">{nexusS.toFixed(1)} s · done</span>
        </div>
        <div className="race-lane claude">
          <span className="race-name micro">claude · same output</span>
          <div className="race-track">
            <motion.div
              className="race-fill"
              style={{ ["--race-end" as string]: `${frac * 100}%` }}
              initial={{ width: 0 }}
              animate={go ? { width: `${frac * 100}%` } : {}}
              transition={t}
            />
          </div>
          <span className="race-val micro">
            ~{fmtInt(claudeS)} s · {(frac * 100).toFixed(1)}% when nexus finished
          </span>
        </div>
      </div>
      <p className="race-foot micro">
        claude keeps the correctness-critical calls — the translation and the explanation · nexus carries the
        volume
      </p>
    </div>
  );
}
