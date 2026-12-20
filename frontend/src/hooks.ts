import { flushSync } from "react-dom";
import { useEffect, useRef, useState } from "react";
import type { DependencyList } from "react";
import { prefersReducedMotion } from "./format";

/**
 * Keep a view fresh without working in the background. `load` runs at once, then `ms` after each run
 * finishes, so runs never overlap. While the tab is hidden nothing is fetched; when it is shown again, a run
 * that has come due happens at once. `load` receives a signal that aborts when the component unmounts or
 * `deps` change: check it before setting state, so a late answer is dropped.
 */
export function usePoll(
  load: (signal: AbortSignal) => unknown,
  ms: number,
  deps: DependencyList = [],
): void {
  const loadRef = useRef(load);
  useEffect(() => {
    loadRef.current = load;
  });
  useEffect(() => {
    const ctrl = new AbortController();
    let timer = 0;
    let running = false;
    let last = 0;
    const hidden = () => typeof document !== "undefined" && document.visibilityState === "hidden";
    const schedule = (wait: number) => {
      window.clearTimeout(timer);
      if (ctrl.signal.aborted || hidden()) return;
      timer = window.setTimeout(() => void run(), Math.max(0, wait));
    };
    const run = async () => {
      if (running || ctrl.signal.aborted) return;
      running = true;
      last = Date.now();
      try {
        await loadRef.current(ctrl.signal);
      } catch {
        // each caller reports its own errors
      } finally {
        running = false;
      }
      schedule(ms);
    };
    const onVisibility = () => {
      if (hidden()) window.clearTimeout(timer);
      else if (!running) schedule(ms - (Date.now() - last));
    };
    void run();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      ctrl.abort();
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [ms, ...deps]);
}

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

/**
 * Browsers scroll a focused control into view only when it is wholly hidden; inside a sideways-scrolling row
 * (the phone chips, a wide table) a half-visible control stays half under the edge. Bring it fully into view,
 * honouring the row's scroll-padding.
 */
export function useFocusIntoView() {
  useEffect(() => {
    const onFocusIn = (e: FocusEvent) => {
      const el = e.target;
      if (!(el instanceof HTMLElement) || el === document.body) return;
      let box = el.parentElement;
      for (let i = 0; box && i < 4; i++, box = box.parentElement) {
        const ox = getComputedStyle(box).overflowX;
        if ((ox === "auto" || ox === "scroll") && box.scrollWidth > box.clientWidth + 1) {
          const b = box.getBoundingClientRect();
          const r = el.getBoundingClientRect();
          if (r.left < b.left || r.right > b.right) el.scrollIntoView({ block: "nearest", inline: "nearest" });
          return;
        }
      }
    };
    document.addEventListener("focusin", onFocusIn);
    return () => document.removeEventListener("focusin", onFocusIn);
  }, []);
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

// ----------------------------------------------------------------- scroll boxes
/**
 * Ref callback for a box that may scroll (a wide table, a JSON block). While its content overflows it
 * becomes a Tab stop, so keyboard users can reach it and scroll it with the arrow keys; when nothing
 * overflows it adds no stop. Stable identity, so it can be passed straight to `ref`.
 */
export function scrollReachable(el: HTMLElement | null): (() => void) | undefined {
  if (!el || typeof ResizeObserver === "undefined") return undefined;
  const check = () => {
    const over = el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1;
    if (over) el.setAttribute("tabindex", "0");
    else el.removeAttribute("tabindex");
  };
  check();
  const ro = new ResizeObserver(check);
  ro.observe(el);
  for (const child of Array.from(el.children)) ro.observe(child);
  return () => ro.disconnect();
}

/**
 * Land on the section a URL's `#hash` names, once the sections exist (`ready`). Used by the dossier, whose
 * sections render after its report arrives. Arriving (a pasted link, a reload) jumps straight there; a hash
 * typed into the address bar of the open page scrolls smoothly. The section takes focus so the keyboard and
 * screen reader continue from there. An unknown id is ignored.
 */
export function useHashLanding(ready: boolean): void {
  const landed = useRef<string | null>(null);
  useEffect(() => {
    if (!ready) return;
    const go = (smooth: boolean) => {
      const id = decodeURIComponent(window.location.hash.replace(/^#/, ""));
      const key = window.location.pathname + "#" + id;
      if (!id || landed.current === key) return;
      const el = document.getElementById(id);
      if (!el) return;
      landed.current = key;
      el.scrollIntoView({ behavior: smooth && !prefersReducedMotion() ? "smooth" : "auto", block: "start" });
      if (!el.hasAttribute("tabindex")) el.setAttribute("tabindex", "-1");
      el.focus({ preventScroll: true });
    };
    // the sections are laid out in this commit; one frame later their heights are settled
    let raf = requestAnimationFrame(() => {
      raf = requestAnimationFrame(() => go(false));
    });
    const onHash = () => go(true);
    window.addEventListener("hashchange", onHash);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("hashchange", onHash);
    };
  }, [ready]);
}

/** True while the page is printed or saved as a PDF: folded detail opens so the paper copy has all
 *  of it. `beforeprint` is answered synchronously (flushSync) so the print snapshot already includes
 *  the opened content; the print media query covers engines that skip the event. */
export function usePrinting(): boolean {
  const [printing, setPrinting] = useState(
    () => typeof window !== "undefined" && !!window.matchMedia?.("print").matches,
  );
  useEffect(() => {
    const on = () => flushSync(() => setPrinting(true));
    const off = () => setPrinting(false);
    const mq = window.matchMedia?.("print");
    const onMq = (e: MediaQueryListEvent) => (e.matches ? on() : off());
    window.addEventListener("beforeprint", on);
    window.addEventListener("afterprint", off);
    mq?.addEventListener?.("change", onMq);
    return () => {
      window.removeEventListener("beforeprint", on);
      window.removeEventListener("afterprint", off);
      mq?.removeEventListener?.("change", onMq);
    };
  }, []);
  return printing;
}
