import { useEffect, useRef, useState } from "react";
import { prefersReducedMotion } from "./format";

/** Animate a number from 0 to target (ease-out). Returns null while target is null. */
export function useCountUp(target: number | null | undefined, duration = 700): number | null {
  const [value, setValue] = useState<number | null>(target ?? null);
  const prevTarget = useRef<number | null>(null);
  useEffect(() => {
    if (target === null || target === undefined || !Number.isFinite(target)) {
      setValue(null);
      return;
    }
    if (prefersReducedMotion() || prevTarget.current === target) {
      setValue(target);
      prevTarget.current = target;
      return;
    }
    let raf = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      setValue(target * eased);
      if (t < 1) raf = requestAnimationFrame(tick);
      else prevTarget.current = target;
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, duration]);
  return value;
}

/** Reveal text word by word. Skips animation for reduced motion. */
export function useTypewriter(text: string, msPerWord = 22, enabled = true): string {
  const [out, setOut] = useState(enabled ? "" : text);
  useEffect(() => {
    if (!enabled || prefersReducedMotion() || !text) {
      setOut(text);
      return;
    }
    const words = text.split(/(\s+)/);
    let i = 0;
    setOut("");
    const timer = window.setInterval(() => {
      i += 1;
      // advance over whitespace tokens too
      setOut(words.slice(0, i).join(""));
      if (i >= words.length) window.clearInterval(timer);
    }, msPerWord);
    return () => window.clearInterval(timer);
  }, [text, msPerWord, enabled]);
  return out;
}

/** Live elapsed clock (ms). Ticks every 100ms while active. */
export function useNow(active: boolean, intervalMs = 100): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(id);
  }, [active, intervalMs]);
  return now;
}

// ----------------------------------------------------------------- tiny toast bus
const TOAST_EVENT = "placebo-toast";

export function toast(message: string) {
  window.dispatchEvent(new CustomEvent(TOAST_EVENT, { detail: message }));
}

export function onToast(cb: (message: string) => void): () => void {
  const handler = (e: Event) => cb((e as CustomEvent<string>).detail);
  window.addEventListener(TOAST_EVENT, handler);
  return () => window.removeEventListener(TOAST_EVENT, handler);
}

// ----------------------------------------------------------------- document title
export const BASE_TITLE = "PLACEBO";

/** Keep the browser tab in step with the chamber. */
export function useDocumentTitle(title: string | null) {
  useEffect(() => {
    if (title) document.title = title;
  }, [title]);
}

/** True from the moment `trigger` flips on while the tab is hidden, until the tab is seen again. */
export function useArrivedWhileHidden(trigger: boolean): boolean {
  const [flag, setFlag] = useState(false);
  useEffect(() => {
    if (trigger && typeof document !== "undefined" && document.visibilityState === "hidden") setFlag(true);
    if (!trigger) setFlag(false);
  }, [trigger]);
  useEffect(() => {
    if (!flag) return;
    const onVis = () => {
      if (document.visibilityState === "visible") setFlag(false);
    };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, [flag]);
  return flag;
}
