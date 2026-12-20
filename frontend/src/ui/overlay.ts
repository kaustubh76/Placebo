// Overlays (palette, sheet, drawer, popovers, menus) form one stack: Esc closes the top one only, and
// list shortcuts (j/k, Space…) stay quiet while any overlay is open.
import { useEffect, useRef } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";

interface Entry {
  id: number;
  close: () => void;
  /** a modal overlay (palette, drawer, sheet) blocks page shortcuts; a popover does not */
  modal: boolean;
}

const stack: Entry[] = [];
let nextId = 1;

function onKey(e: KeyboardEvent) {
  if (e.key !== "Escape" || !stack.length) return;
  const top = stack[stack.length - 1];
  e.preventDefault();
  e.stopPropagation();
  top.close();
}

if (typeof window !== "undefined") window.addEventListener("keydown", onKey, true);

/** Register an open overlay for as long as `open` is true. */
export function useOverlay(open: boolean, close: () => void, modal = true) {
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!open) return;
    const entry: Entry = { id: nextId++, close: () => closeRef.current(), modal };
    stack.push(entry);
    return () => {
      const i = stack.findIndex((s) => s.id === entry.id);
      if (i >= 0) stack.splice(i, 1);
    };
  }, [open, modal]);
}

export function modalOpen(): boolean {
  return stack.some((s) => s.modal);
}

export function anyOverlayOpen(): boolean {
  return stack.length > 0;
}

/** True when a key press belongs to a text field (shortcuts must not fire while typing). */
export function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || !el.tagName) return false;
  const tag = el.tagName;
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag === "INPUT") {
    const type = (el as HTMLInputElement).type;
    return !["button", "checkbox", "radio", "range", "submit", "reset"].includes(type);
  }
  return el.isContentEditable;
}

/** Everything focusable inside `root`, in tab order. */
export function focusables(root: HTMLElement): HTMLElement[] {
  const sel =
    'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
  return [...root.querySelectorAll<HTMLElement>(sel)].filter((el) => el.offsetParent !== null || el === document.activeElement);
}

/** Keep Tab inside `root` (modal dialogs). */
export function trapTab(e: KeyboardEvent | ReactKeyboardEvent, root: HTMLElement | null) {
  if (e.key !== "Tab" || !root) return;
  const items = focusables(root);
  if (!items.length) {
    e.preventDefault();
    return;
  }
  const first = items[0];
  const last = items[items.length - 1];
  const active = document.activeElement as HTMLElement | null;
  if (e.shiftKey && (active === first || !root.contains(active))) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && active === last) {
    e.preventDefault();
    first.focus();
  }
}

/** Where an anchored layer goes: below (or above when there is no room), clamped to the viewport. */
export function placeLayer(
  anchor: DOMRect,
  layer: { width: number; height: number },
  opts: { side?: "bottom" | "top"; align?: "start" | "center" | "end"; gap?: number } = {},
): { left: number; top: number; side: "bottom" | "top" } {
  const gap = opts.gap ?? 8;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  let side = opts.side ?? "bottom";
  const below = vh - anchor.bottom - gap;
  const above = anchor.top - gap;
  if (side === "bottom" && below < layer.height && above > below) side = "top";
  if (side === "top" && above < layer.height && below > above) side = "bottom";
  const top = side === "bottom" ? anchor.bottom + gap : anchor.top - gap - layer.height;
  const align = opts.align ?? "start";
  let left =
    align === "start" ? anchor.left : align === "end" ? anchor.right - layer.width : anchor.left + anchor.width / 2 - layer.width / 2;
  left = Math.max(8, Math.min(left, vw - layer.width - 8));
  return { left: Math.round(left), top: Math.round(Math.max(8, Math.min(top, vh - layer.height - 8))), side };
}
