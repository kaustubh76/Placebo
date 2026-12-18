import { useState } from "react";
import type { ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { EASE_OUT } from "../motion";

/** A quiet "more detail" row: one line, expands in place. */
export function Disclosure({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const reduce = useReducedMotion();
  return (
    <div className={`disc ${open ? "open" : ""}`}>
      <button type="button" className="disc-head" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <span className="micro">{label}</span>
        {hint && <span className="micro disc-hint">{hint}</span>}
        <motion.span
          className="ev-chev"
          animate={{ rotate: open ? 45 : 0 }}
          transition={{ duration: reduce ? 0 : 0.25, ease: EASE_OUT }}
          aria-hidden="true"
        >
          <svg viewBox="0 0 12 12" width="11" height="11">
            <path d="M6 1v10M1 6h10" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          </svg>
        </motion.span>
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            className="disc-body"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: reduce ? 0 : 0.36, ease: EASE_OUT }}
          >
            <div className="disc-inner">{children}</div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
