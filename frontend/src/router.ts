import { useSyncExternalStore } from "react";
import type { MouseEvent, ReactNode } from "react";
import { createElement } from "react";

const listeners = new Set<() => void>();

function emit() {
  for (const cb of listeners) cb();
}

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
    window.history.replaceState(null, "", path);
  } else {
    window.history.pushState(null, "", path);
  }
  emit();
  if (!opts.keepScroll) window.scrollTo({ top: 0 });
}

export function useRoute(): { path: string; query: URLSearchParams } {
  const loc = useLocation();
  const [path, search = ""] = loc.split("?");
  return { path, query: new URLSearchParams(search) };
}

export function Link(props: {
  to: string;
  className?: string;
  children?: ReactNode;
  title?: string;
  onClick?: () => void;
}) {
  const { to, className, children, title, onClick } = props;
  function handle(e: MouseEvent<HTMLAnchorElement>) {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    onClick?.();
    navigate(to);
  }
  return createElement("a", { href: to, className, title, onClick: handle }, children);
}
