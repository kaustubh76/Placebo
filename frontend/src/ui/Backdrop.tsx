// The ground every page stands on: slow coloured light that drifts and takes a tint from the route, a faint
// dot field near the top, and a soft light that follows the pointer. Panels and cards marked `data-glow` get a
// spotlight border where the pointer is. Purely decorative: aria-hidden, still under reduced motion (CSS),
// hidden in print. The pointer light moves by transform only, so following the cursor never re-lays out a page.
import { useEffect, useRef } from "react";

export function Backdrop({ route }: { route: string }) {
  const ptr = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!window.matchMedia("(hover: hover)").matches) return;
    let raf = 0;
    let x = -4000;
    let y = -4000;
    let glow: HTMLElement | null = null;
    const apply = () => {
      raf = 0;
      if (ptr.current) ptr.current.style.transform = `translate3d(${x}px, ${y}px, 0)`;
      if (glow && glow.isConnected) {
        const r = glow.getBoundingClientRect();
        glow.style.setProperty("--gx", `${Math.round(x - r.left)}px`);
        glow.style.setProperty("--gy", `${Math.round(y - r.top)}px`);
      }
    };
    const onMove = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      x = e.clientX;
      y = e.clientY;
      const t = e.target;
      glow = t instanceof Element ? (t.closest("[data-glow]") as HTMLElement | null) : null;
      if (!raf) raf = requestAnimationFrame(apply);
    };
    const onLeave = () => {
      x = -4000;
      y = -4000;
      glow = null;
      if (!raf) raf = requestAnimationFrame(apply);
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    document.documentElement.addEventListener("mouseleave", onLeave);
    return () => {
      window.removeEventListener("pointermove", onMove);
      document.documentElement.removeEventListener("mouseleave", onLeave);
      if (raf) cancelAnimationFrame(raf);
    };
  }, []);
  return (
    <div className="amb" data-route={route} aria-hidden="true">
      <div className="amb-l amb-l1" />
      <div className="amb-l amb-l2" />
      <div className="amb-l amb-l3" />
      <div className="amb-dots" />
      <div className="amb-ptr" ref={ptr} />
    </div>
  );
}
