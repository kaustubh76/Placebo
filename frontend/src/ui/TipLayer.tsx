// One tooltip for the whole app: any element with data-tip="…" shows it on hover (after a short delay) and
// at once on keyboard focus. Lines split on "\n". No wrapper elements, so charts, rows and buttons all
// get tooltips the same way. data-tip-side="bottom" prefers below.
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { placeLayer } from "./overlay";

interface Tip {
  text: string;
  el: Element;
  keyboard: boolean;
}

const HOVER_DELAY = 280;

export function TipLayer() {
  const [tip, setTip] = useState<Tip | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number; side: "top" | "bottom" } | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const current = useRef<Element | null>(null);
  const pending = useRef<Element | null>(null);

  useEffect(() => {
    const find = (t: EventTarget | null) => (t instanceof Element ? t.closest("[data-tip]") : null);
    const show = (el: Element, keyboard: boolean) => {
      const text = el.getAttribute("data-tip");
      if (!text) return;
      current.current = el;
      setTip({ text, el, keyboard });
    };
    const hide = () => {
      window.clearTimeout(timer.current);
      pending.current = null;
      current.current = null;
      setTip(null);
      setPos(null);
    };
    const over = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      const el = find(e.target);
      if (el === current.current || (el && el === pending.current)) return;
      window.clearTimeout(timer.current);
      pending.current = null;
      if (!el) {
        hide();
        return;
      }
      // moving between tipped elements swaps at once; a fresh hover waits a beat
      if (current.current) {
        show(el, false);
        return;
      }
      pending.current = el;
      timer.current = window.setTimeout(() => {
        pending.current = null;
        show(el, false);
      }, HOVER_DELAY);
    };
    const focusIn = (e: FocusEvent) => {
      const el = find(e.target);
      if (!el) return;
      const t = e.target as Element;
      // only keyboard focus (focus-visible) shows a tip; a click's focus would flash one
      if (t.matches?.(":focus-visible")) show(el, true);
    };
    const leaveDoc = (e: PointerEvent) => {
      if (!e.relatedTarget) hide();
    };
    window.addEventListener("pointerover", over, true);
    window.addEventListener("pointerout", leaveDoc, true);
    window.addEventListener("focusin", focusIn, true);
    window.addEventListener("focusout", hide, true);
    window.addEventListener("scroll", hide, true);
    window.addEventListener("pointerdown", hide, true);
    const key = (e: KeyboardEvent) => e.key === "Escape" && hide();
    window.addEventListener("keydown", key, true);
    return () => {
      window.removeEventListener("pointerover", over, true);
      window.removeEventListener("pointerout", leaveDoc, true);
      window.removeEventListener("focusin", focusIn, true);
      window.removeEventListener("focusout", hide, true);
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("pointerdown", hide, true);
      window.removeEventListener("keydown", key, true);
    };
  }, []);

  // place it once it has a size
  useEffect(() => {
    if (!tip || !ref.current) return;
    const r = tip.el.getBoundingClientRect();
    const box = ref.current.getBoundingClientRect();
    const side = tip.el.getAttribute("data-tip-side") === "bottom" ? "bottom" : "top";
    setPos(placeLayer(r, { width: box.width, height: box.height }, { side, align: "center", gap: 8 }));
  }, [tip]);

  if (!tip) return null;
  return createPortal(
    <div
      ref={ref}
      className={`tip ${pos ? "on" : ""} ${pos?.side ?? "top"}`}
      role="tooltip"
      style={pos ? { left: pos.left, top: pos.top } : { left: -9999, top: 0 }}
    >
      {tip.text.split("\n").map((line, i) => (
        <span key={i} className={i === 0 ? "tip-head" : "tip-line"}>
          {line}
        </span>
      ))}
    </div>,
    document.body,
  );
}
