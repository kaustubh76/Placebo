import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { animate, motion, useReducedMotion } from "motion/react";
import { EASE_OUT, tEnter } from "../../motion";

/** Fade + rise on mount. Reduced motion: plain fade. */
export function Reveal({
  children,
  delay = 0,
  y = 14,
  className,
  as = "div",
}: {
  children: ReactNode;
  delay?: number;
  y?: number;
  className?: string;
  as?: "div" | "span" | "p" | "li";
}) {
  const reduce = useReducedMotion();
  const Comp = motion[as];
  return (
    <Comp
      className={className}
      initial={{ opacity: 0, y: reduce ? 0 : y }}
      animate={{ opacity: 1, y: 0 }}
      transition={tEnter(delay, 0.6)}
    >
      {children}
    </Comp>
  );
}

/** An SVG path that draws itself in. */
export function PathDraw({
  d,
  delay = 0,
  duration = 1.2,
  className,
  stroke = "currentColor",
  strokeWidth = 1.5,
  dashed = false,
}: {
  d: string;
  delay?: number;
  duration?: number;
  className?: string;
  stroke?: string;
  strokeWidth?: number;
  dashed?: boolean;
}) {
  const reduce = useReducedMotion();
  if (dashed) {
    // Dashed strokes cannot animate pathLength cleanly; fade them in instead.
    return (
      <motion.path
        d={d}
        className={className}
        fill="none"
        stroke={stroke}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeDasharray="3 6"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: reduce ? 0.01 : duration, ease: EASE_OUT, delay }}
      />
    );
  }
  return (
    <motion.path
      d={d}
      className={className}
      fill="none"
      stroke={stroke}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      initial={{ pathLength: reduce ? 1 : 0, opacity: reduce ? 1 : 0 }}
      animate={{ pathLength: 1, opacity: 1 }}
      transition={{ duration: reduce ? 0.01 : duration, ease: EASE_OUT, delay }}
    />
  );
}

/** Number that eases from its previous value to the target. */
export function NumberTicker({
  value,
  digits = 0,
  duration = 1.1,
  delay = 0,
  className,
  prefix = "",
  suffix = "",
  format,
  from,
}: {
  value: number | null | undefined;
  digits?: number;
  duration?: number;
  delay?: number;
  className?: string;
  prefix?: string;
  suffix?: string;
  format?: (v: number) => string;
  /** Where the count starts. Pass the value itself to show it settled (no count-up). */
  from?: number;
}) {
  const reduce = useReducedMotion();
  // Start where the count starts, so the first frames don't flash the final value before the
  // count-up begins (or show the value at once when motion is reduced).
  const [display, setDisplay] = useState<number>(() => {
    if (value === null || value === undefined || !Number.isFinite(value)) return 0;
    if (from !== undefined) return from;
    const rm = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    return rm ? value : 0;
  });
  const prev = useRef<number>(from ?? 0);
  useEffect(() => {
    if (value === null || value === undefined || !Number.isFinite(value)) return;
    if (reduce) {
      prev.current = value;
      setDisplay(value);
      return;
    }
    const controls = animate(prev.current, value, {
      duration,
      delay,
      ease: EASE_OUT,
      onUpdate: (v) => setDisplay(v),
      onComplete: () => {
        prev.current = value;
      },
    });
    return () => controls.stop();
  }, [value, duration, delay, reduce]);

  if (value === null || value === undefined || !Number.isFinite(value)) {
    return <span className={className}>—</span>;
  }
  const text = format
    ? format(display)
    : display.toLocaleString("en-US", {
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
      });
  return (
    <span className={className}>
      {prefix}
      {text}
      {suffix}
    </span>
  );
}

/** Deterministic pseudo-random in [0, 1) — scenes must look the same every run. */
export function seeded(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
