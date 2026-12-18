import { useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { gateDigits, gateLabel } from "../flow";
import { fmtNum } from "../format";
import { EASE_OUT } from "../motion";
import type { TrialReport } from "../types";
import { NumberTicker } from "./motion/Motion";

interface Vital {
  key: string;
  label: string;
  value: number | null;
  display?: string;
  digits: number;
  threshold: number | null;
  thresholdText: string;
  pass: boolean | null;
  signed?: boolean;
  rail: boolean;
  /** Rail full-scale for values that are not 0..1 (trade counts). */
  scale?: number;
}

function gateVitals(report: TrialReport): { vitals: Vital[]; defs: Record<string, string> } {
  const st = report.stats!;
  const gates = report.verdict?.gates ?? [];
  const vitals: Vital[] = gates.map((g) => {
    const trades = gateDigits(g) === 0;
    const thText =
      g.id === "E5"
        ? `≥ ${g.threshold.toFixed(2)} · or rank ≥ ${(g.alt_threshold ?? 0.95).toFixed(2)}`
        : g.id === "E3"
          ? `≥ ${g.threshold.toFixed(2)}${g.note ? ` · ${g.note}` : ""}`
          : `≥ ${trades ? g.threshold : g.threshold.toFixed(2)}`;
    return {
      key: g.id,
      label: gateLabel(g.id, g.name),
      value: g.value,
      display: g.value === null ? "n/a" : undefined,
      digits: trades ? 0 : 2,
      threshold: g.threshold,
      thresholdText: thText,
      pass: g.pass,
      rail: g.value !== null,
      scale: trades ? g.threshold * 2 : 1,
    };
  });
  vitals.push({
    key: "rank",
    label: "look-alike rank",
    value: null,
    display: `${st.placebo_rank} / ${st.of}`,
    digits: 0,
    threshold: null,
    thresholdText: "1 = best of the AI look-alikes",
    pass: null,
    rail: false,
  });
  const n = st.dsr_detail?.N ?? st.of;
  const defs: Record<string, string> = {
    E1: "The share of 256 random-timing strategies — same trade count, same holding time, same costs — that your strategy beat in-sample. Only the timing differs, so this isolates timing skill.",
    E2: `The probability the Sharpe is real after accounting for ${n} variants tried on the same data (AI look-alikes plus earlier tries in this lineage), skew and fat tails.`,
    E3: "On the final 20% of the data, which played no part in any ranking: the share of random-timing strategies with the same exposure that it beat. Market direction cancels out.",
    E4: "In-sample trades. Below 30, a handful of lucky trades can make any backtest look good.",
    E6: "Distinct AI look-alikes left after de-duplication. The deflated Sharpe (E2) and the family-skill check (E5) are computed from them, so below 30 they cannot be trusted. Added in protocol v2.1.",
    E5: "The share of AI look-alikes that also beat random timing (each against nulls matched to its own trading). The idea is robust if most do — or your exact settings must beat 95% of them.",
    rank: "Where your strategy landed among its AI look-alikes by in-sample Sharpe. 1 is the best. Descriptive — the gates decide.",
  };
  return { vitals, defs };
}

/** `settled`: the stage just showed these values, so the dossier shows them without recounting. */
export function VitalStrip({ report, settled = false }: { report: TrialReport; settled?: boolean }) {
  if (report.verdict?.gates && report.verdict.gates.length) return <GateStrip report={report} settled={settled} />;
  return <LegacyVitalStrip report={report} />;
}

const COUNT_WORD: Record<number, string> = { 3: "three", 4: "four", 5: "five", 6: "six", 7: "seven", 8: "eight" };

function GateStrip({ report, settled }: { report: TrialReport; settled: boolean }) {
  const { vitals, defs } = gateVitals(report);
  const nGates = report.verdict?.gates?.length ?? 0;
  const gatesWord = `${COUNT_WORD[nGates] ?? nGates} pre-registered gates`;
  const [active, setActive] = useState<string | null>(null);
  const cur = vitals.find((v) => v.key === active) ?? null;
  const tone = cur?.pass === true ? "good" : cur?.pass === false ? "bad" : "dim";
  const verdictOn = (v: Vital) =>
    v.key === "rank"
      ? `this trial: ${v.display}`
      : `this trial: ${v.value === null ? "n/a" : fmtNum(v.value, v.digits)} — ${v.pass ? "passes" : "fails"}`;
  return (
    <div className="vitals-wrap" onMouseLeave={() => setActive(null)}>
      <section className="vitals v2" aria-label={`The ${gatesWord}`}>
        {vitals.map((v, i) => (
          <VitalCell
            key={v.key}
            v={v}
            index={i}
            active={active === v.key}
            settled={settled}
            onActivate={() => setActive(v.key)}
          />
        ))}
      </section>
      <div className="vit-def" aria-live="polite">
        <AnimatePresence initial={false}>
          <motion.p
            key={cur?.key ?? "hint"}
            className={cur ? "" : "hint"}
            initial={{ opacity: 0, y: 5 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -5 }}
            transition={{ duration: 0.22, ease: EASE_OUT }}
          >
            {cur ? (
              <>
                <b>{cur.label}</b> {defs[cur.key]} <span className={`vit-def-verdict ${tone}`}>{verdictOn(cur)}</span>
              </>
            ) : (
              `${gatesWord} — all must pass for APPROVED · point at one to see what it measures`
            )}
          </motion.p>
        </AnimatePresence>
      </div>
    </div>
  );
}

function LegacyVitalStrip({ report }: { report: TrialReport }) {
  const st = report.stats!;
  const th = {
    placebo_pct: 0.95, dsr: 0.95, holdout_sharpe: 0, random_pct: 0.95,
    ...(report.thresholds ?? {}),
  } as { placebo_pct: number; dsr: number; holdout_sharpe: number; random_pct: number };
  const approved = report.verdict?.code === "APPROVED";
  const check = (v: number, t: number) => (approved ? true : v >= t);

  const vitals: Vital[] = [
    {
      key: "rank",
      label: "placebo rank",
      value: null,
      display: `${st.placebo_rank} / ${st.of}`,
      digits: 0,
      threshold: null,
      thresholdText: "1 = best of the group",
      pass: null,
      rail: false,
    },
    {
      key: "pct",
      label: "placebo percentile",
      value: st.placebo_percentile,
      digits: 3,
      threshold: th.placebo_pct,
      thresholdText: `≥ ${th.placebo_pct}`,
      pass: check(st.placebo_percentile, th.placebo_pct),
      rail: true,
    },
    {
      key: "dsr",
      label: "deflated sharpe",
      value: st.dsr,
      digits: 3,
      threshold: th.dsr,
      thresholdText: `≥ ${th.dsr}`,
      pass: check(st.dsr, th.dsr),
      rail: true,
    },
    {
      key: "holdout",
      label: "holdout sharpe",
      value: st.holdout_sharpe,
      digits: 2,
      threshold: th.holdout_sharpe,
      thresholdText: `> ${th.holdout_sharpe}`,
      pass: approved ? true : st.holdout_sharpe > th.holdout_sharpe,
      rail: true,
      signed: true,
    },
    {
      key: "random",
      label: "random-placebo pct",
      value: st.random_percentile,
      digits: 3,
      threshold: th.random_pct,
      thresholdText: `≥ ${th.random_pct}`,
      pass: check(st.random_percentile, th.random_pct),
      rail: true,
    },
    {
      key: "pbo",
      label: "pbo · cscv",
      value: st.pbo,
      digits: 3,
      threshold: null,
      thresholdText: "family-level · descriptive",
      pass: null,
      rail: false,
    },
  ];

  const n = st.dsr_detail?.N ?? st.of;
  const verdictOn = (v: Vital) => {
    if (v.key === "rank") return `this trial: ${st.placebo_rank} of ${st.of}`;
    if (v.key === "pbo") return `this trial: ${fmtNum(st.pbo, 3)}`;
    const val = fmtNum(v.value, v.digits);
    const bar = v.thresholdText.replace(/^[≥>] /, "");
    return `this trial: ${val} — ${v.pass ? "clears" : "misses"} the ${bar} bar`;
  };
  const DEFS: Record<string, string> = {
    rank: "Where your strategy landed among its placebo siblings by in-sample Sharpe. 1 is the best.",
    pct: "The share of the placebo group your strategy beat — siblings built from the same idea with different free choices.",
    dsr: `The probability the Sharpe is real once you account for ${n} attempts on the same data, skew and fat tails.`,
    holdout: "Sharpe on the final 20% of the data, which played no part in the ranking. It must stay positive.",
    random: "The share of 256 random-entry strategies — same trade count, same holding time — that your strategy beat.",
    pbo: "Probability of backtest overfitting across the strategy family (CSCV). Context only — not a gate.",
  };
  const [active, setActive] = useState<string | null>(null);
  const cur = vitals.find((v) => v.key === active) ?? null;
  const tone = cur?.pass === true ? "good" : cur?.pass === false ? "bad" : "dim";

  return (
    <div className="vitals-wrap" onMouseLeave={() => setActive(null)}>
      <section className="vitals" aria-label="Key statistics">
        {vitals.map((v, i) => (
          <VitalCell key={v.key} v={v} index={i} active={active === v.key} onActivate={() => setActive(v.key)} />
        ))}
      </section>
      <div className="vit-def" aria-live="polite">
        <AnimatePresence initial={false}>
          <motion.p
            key={cur?.key ?? "hint"}
            className={cur ? "" : "hint"}
            initial={{ opacity: 0, y: 5 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -5 }}
            transition={{ duration: 0.22, ease: EASE_OUT }}
          >
            {cur ? (
              <>
                <b>{cur.label}</b> {DEFS[cur.key]} <span className={`vit-def-verdict ${tone}`}>{verdictOn(cur)}</span>
              </>
            ) : (
              "point at a number to see what it measures"
            )}
          </motion.p>
        </AnimatePresence>
      </div>
    </div>
  );
}

function VitalCell({
  v,
  index,
  active,
  settled = false,
  onActivate,
}: {
  v: Vital;
  index: number;
  active: boolean;
  settled?: boolean;
  onActivate: () => void;
}) {
  const reduce = useReducedMotion();
  const tone = v.pass === true ? "good" : v.pass === false ? "bad" : "dim";
  const scale = v.scale ?? 1;
  const clamped = v.value === null ? 0 : Math.max(0, Math.min(1, v.value / scale));
  const signedW = v.value === null ? 0 : Math.min(Math.abs(v.value) / 2, 1) * 70;
  return (
    <div
      className={`vit ${tone} ${active ? "active" : ""}`}
      tabIndex={0}
      onMouseEnter={onActivate}
      onFocus={onActivate}
    >
      <span className="micro vit-label">{v.label}</span>
      <span className="vit-val">
        {v.display ? (
          v.display
        ) : (
          <NumberTicker
            value={v.value}
            digits={v.digits}
            delay={0.1 + index * 0.06}
            from={settled && v.value !== null ? v.value : undefined}
          />
        )}
      </span>
      {v.rail ? (
        <div className="vit-rail">
          {v.signed ? (
            <>
              <motion.div
                className={`vit-fill ${tone}`}
                initial={reduce ? false : { width: 0 }}
                animate={{ width: `${signedW}%` }}
                transition={{ duration: 0.9, ease: EASE_OUT, delay: 0.15 + index * 0.06 }}
                style={{
                  left: v.value !== null && v.value < 0 ? undefined : "30%",
                  right: v.value !== null && v.value < 0 ? "70%" : undefined,
                }}
              />
              <span className="vit-tick" style={{ left: "30%" }} />
            </>
          ) : (
            <>
              <motion.div
                className={`vit-fill ${tone}`}
                initial={reduce ? false : { width: 0 }}
                animate={{ width: `${clamped * 100}%` }}
                transition={{ duration: 0.9, ease: EASE_OUT, delay: 0.15 + index * 0.06 }}
              />
              {v.threshold !== null && <span className="vit-tick" style={{ left: `${(v.threshold / scale) * 100}%` }} />}
            </>
          )}
        </div>
      ) : (
        <div className="vit-rail ghost" />
      )}
      <span className="vit-sub micro">
        {v.thresholdText}
        {v.pass !== null && <i className={`vit-dot ${tone}`} />}
      </span>
    </div>
  );
}
