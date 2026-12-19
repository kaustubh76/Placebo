import { useSyncExternalStore } from "react";
import type { MouseEvent, ReactNode } from "react";
import { createElement } from "react";

const listeners = new Set<() => void>();

function emit() {
  for (const cb of listeners) cb();
}

// ----------------------------------------------------------------- scroll memory
// Every history entry carries a key, and the scroll position of each key is remembered, so Back,
// Forward and a reload return to the same row. The browser cannot do this by itself here: list pages
// render after an async fetch, so at popstate time the page is still too short to scroll.
const SCROLL_STORE = "placebo.scroll.v1";
const RESTORE_WINDOW_MS = 2000;
/** The route swap (exit fade) takes ~160 ms; scrolling before it would move the page that is leaving. */
const RESTORE_DELAY_MS = 170;
const positions = new Map<string, number>();
let currentKey = "";
let restoreToken = 0;

function newKey(): string {
  return Math.random().toString(36).slice(2, 10);
}

function keyOf(state: unknown): string | null {
  if (state && typeof state === "object" && typeof (state as { k?: unknown }).k === "string") {
    return (state as { k: string }).k;
  }
  return null;
}

/** Make sure the current history entry has a key; returns it. */
function ensureKey(): string {
  const k = keyOf(window.history.state);
  if (k) return k;
  const fresh = newKey();
  window.history.replaceState({ k: fresh }, "");
  return fresh;
}

/**
 * Scroll to `target` once the page is tall enough. Checked every frame for a short window, so it lands
 * after the route swap and after the list's data renders, and is re-applied if a too-short page
 * clamped it. Once reached, any other move on a page tall enough for the target is deliberate (a gate
 * jump, an anchor), so the restore stops instead of fighting it; user input also ends it at once.
 */
function restoreScroll(target: number) {
  const token = ++restoreToken;
  const started = performance.now();
  let reached = false;
  const INPUTS = ["wheel", "touchstart", "keydown", "pointerdown"] as const;
  const cleanup = () => {
    for (const ev of INPUTS) window.removeEventListener(ev, onInput, true);
  };
  function onInput() {
    if (restoreToken === token) restoreToken++;
    cleanup();
  }
  for (const ev of INPUTS) window.addEventListener(ev, onInput, { capture: true, passive: true });
  const tick = () => {
    if (restoreToken !== token) return cleanup();
    const t = performance.now() - started;
    if (t > RESTORE_WINDOW_MS) return onInput();
    if (t >= RESTORE_DELAY_MS) {
      const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      if (max < target - 1) {
        // too short yet (route mid-swap, data still loading): wait; a clamp here is not a user move
        reached = false;
      } else if (Math.abs(window.scrollY - target) <= 1) {
        reached = true;
      } else if (reached) {
        return onInput(); // moved away on purpose by something else
      } else {
        window.scrollTo(0, target);
      }
    }
    window.requestAnimationFrame(tick);
  };
  window.requestAnimationFrame(tick);
}

if (typeof window !== "undefined") {
  try {
    window.history.scrollRestoration = "manual";
  } catch {
    // older browsers: the default behaviour is still usable
  }
  try {
    const saved = JSON.parse(window.sessionStorage.getItem(SCROLL_STORE) || "[]");
    if (Array.isArray(saved)) {
      for (const pair of saved) {
        if (Array.isArray(pair) && typeof pair[0] === "string" && Number.isFinite(pair[1])) positions.set(pair[0], pair[1]);
      }
    }
  } catch {
    // storage unavailable or corrupt: start with no memory
  }
  currentKey = ensureKey();
  // a reload lands where the page was left; a #section link lands on its section instead
  const onLoad = positions.get(currentKey);
  if (onLoad && onLoad > 0 && !window.location.hash) restoreScroll(onLoad);

  // registered before any React subscriber, so the position is saved before the route re-renders
  window.addEventListener("popstate", () => {
    positions.set(currentKey, window.scrollY);
    currentKey = ensureKey();
    if (!window.location.hash) restoreScroll(positions.get(currentKey) ?? 0);
  });
  window.addEventListener("pagehide", () => {
    positions.set(currentKey, window.scrollY);
    try {
      window.sessionStorage.setItem(SCROLL_STORE, JSON.stringify([...positions].slice(-60)));
    } catch {
      // private mode or full storage: memory just does not survive the reload
    }
  });
}

// ----------------------------------------------------------------- location
function subscribe(cb: () => void) {
  listeners.add(cb);
  window.addEventListener("popstate", cb);
  return () => {
    listeners.delete(cb);
    window.removeEventListener("popstate", cb);
  };
}

function getLocation() {
  return window.location.pathname + window.location.search;
}

export function useLocation(): string {
  return useSyncExternalStore(subscribe, getLocation, () => "/");
}

export function navigate(path: string, opts: { replace?: boolean; keepScroll?: boolean } = {}) {
  if (opts.replace) {
    window.history.replaceState({ k: currentKey }, "", path);
  } else {
    positions.set(currentKey, window.scrollY);
    restoreToken++; // a new page never inherits a pending restore
    currentKey = newKey();
    window.history.pushState({ k: currentKey }, "", path);
  }
  emit();
  if (!opts.keepScroll) window.scrollTo({ top: 0 });
}

export function useRoute(): { path: string; query: URLSearchParams } {
  const loc = useLocation();
  const [path, search = ""] = loc.split("?");
  return { path, query: new URLSearchParams(search) };
}

// ----------------------------------------------------------------- rows that act as links
/** A modified or middle click opens `to` in a new tab, exactly as it would on a real link. */
export function followRow(e: MouseEvent<Element>, to: string) {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.button === 1) {
    window.open(to, "_blank", "noopener");
    return;
  }
  navigate(to);
}

/**
 * Props for a table row (or row-like element) that opens `to`. Clicks that start on a link or button
 * inside the row are left to that control, so they never navigate twice or open two tabs.
 */
export function rowLinkProps(to: string, before?: () => void) {
  const fromInner = (e: MouseEvent<Element>) => {
    const inner = (e.target as Element | null)?.closest?.("a, button, input, select, textarea");
    return !!inner && inner !== e.currentTarget && e.currentTarget.contains(inner);
  };
  const go = (e: MouseEvent<Element>) => {
    if (fromInner(e)) return;
    before?.();
    followRow(e, to);
  };
  return {
    onClick: go,
    onAuxClick: (e: MouseEvent<Element>) => {
      if (e.button === 1) go(e);
    },
    // a middle press would otherwise start the browser's autoscroll
    onMouseDown: (e: MouseEvent<Element>) => {
      if (e.button === 1 && !fromInner(e)) e.preventDefault();
    },
  };
}

export function Link(props: {
  to: string;
  className?: string;
  children?: ReactNode;
  title?: string;
  onClick?: () => void;
  /** Marks the link for the page being shown (aria-current="page"). */
  current?: boolean;
}) {
  const { to, className, children, title, onClick, current } = props;
  function handle(e: MouseEvent<HTMLAnchorElement>) {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    onClick?.();
    navigate(to);
  }
  return createElement(
    "a",
    { href: to, className, title, onClick: handle, "aria-current": current ? "page" : undefined },
    children,
  );
}
