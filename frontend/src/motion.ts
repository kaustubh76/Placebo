// Motion tokens shared by the whole chamber. One curve family, one spring family.
import type { Transition, Variants } from "motion/react";

export const EASE_OUT: [number, number, number, number] = [0.16, 1, 0.3, 1];
export const EASE_IN_OUT: [number, number, number, number] = [0.65, 0, 0.35, 1];
export const EASE_SOFT: [number, number, number, number] = [0.33, 1, 0.68, 1];

export const SPRING = { type: "spring", stiffness: 170, damping: 24, mass: 0.9 } as const;
export const SPRING_SOFT = { type: "spring", stiffness: 90, damping: 20 } as const;

export const tEnter = (delay = 0, duration = 0.6): Transition => ({
  duration,
  ease: EASE_OUT,
  delay,
});

export const tMicro: Transition = { duration: 0.18, ease: EASE_OUT };

export const fadeUp: Variants = {
  hidden: { opacity: 0, y: 14 },
  show: { opacity: 1, y: 0, transition: tEnter(0, 0.55) },
};

export const fade: Variants = {
  hidden: { opacity: 0 },
  show: { opacity: 1, transition: { duration: 0.5, ease: EASE_OUT } },
};

export const staggerParent = (stagger = 0.06, delay = 0): Variants => ({
  hidden: {},
  show: { transition: { staggerChildren: stagger, delayChildren: delay } },
});

export const sceneEnter: Variants = {
  hidden: { opacity: 0, y: 22, filter: "blur(6px)" },
  show: {
    opacity: 1,
    y: 0,
    filter: "blur(0px)",
    transition: { duration: 0.62, ease: EASE_OUT },
  },
  exit: { opacity: 0, y: -14, filter: "blur(4px)", transition: { duration: 0.2, ease: EASE_OUT } },
};
