// A gentle pull toward the pointer (at most `strength` px), for the hero's primary actions only. It writes the
// CSS `translate` property, so it never fights a component's own `transform` (hover lift, press scale).
import { useEffect, useRef } from "react";
import { motionPref, onUi } from "./bus";

export function useMagnet<T extends HTMLElement>(strength = 4) {
  const ref = useRef<T>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const os = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (!window.matchMedia("(hover: hover)").matches) return;
    let still = os.matches || motionPref() === "reduce";
    let raf = 0;
    let tx = 0;
    let ty = 0;
    const apply = () => {
      raf = 0;
      el.style.translate = tx || ty ? `${tx.toFixed(2)}px ${ty.toFixed(2)}px` : "";
    };
    const onMove = (e: PointerEvent) => {
      if (still || e.pointerType === "touch") return;
      const r = el.getBoundingClientRect();
      const dx = e.clientX - (r.left + r.width / 2);
      const dy = e.clientY - (r.top + r.height / 2);
      const reach = Math.max(r.width, r.height) * 0.8;
      const d = Math.hypot(dx, dy);
      if (d > reach) {
        if (!tx && !ty) return;
        tx = 0;
        ty = 0;
      } else {
        const k = 0.35 + 0.65 * (1 - d / reach);
        tx = (dx / reach) * strength * k;
        ty = (dy / reach) * strength * k;
      }
      if (!raf) raf = requestAnimationFrame(apply);
    };
    const off = onUi("motion", (v) => {
      still = v === "reduce" || os.matches;
      if (still) {
        tx = 0;
        ty = 0;
        apply();
      }
    });
    window.addEventListener("pointermove", onMove, { passive: true });
    return () => {
      window.removeEventListener("pointermove", onMove);
      off();
      if (raf) cancelAnimationFrame(raf);
      el.style.translate = "";
    };
  }, [strength]);
  return ref;
}
