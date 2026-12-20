// The peek drawer: a side panel on desktop, a bottom sheet on phones. It is a modal dialog (focus moves in,
// Tab stays inside, Esc or the backdrop closes it, focus returns to the row), and j/k or ↑/↓ step to the
// previous or next item without closing, so a list can be read one peek at a time.
import { useEffect, useId, useRef } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion, useIsPresent, useReducedMotion } from "motion/react";
import { Button, Kbd } from "./Button";
import { IconChevronDown, IconClose } from "./icons";
import { isTyping, trapTab, useOverlay } from "./overlay";

export function Drawer({
  open,
  onClose,
  title,
  kicker,
  children,
  footer,
  onPrev,
  onNext,
  position,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  kicker?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  onPrev?: () => void;
  onNext?: () => void;
  /** "3 of 30": where this item sits in the list */
  position?: string;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const restore = useRef<HTMLElement | null>(null);
  const titleId = useId();
  const reduce = useReducedMotion();
  useOverlay(open, onClose, true);

  useEffect(() => {
    if (!open) return;
    restore.current = document.activeElement as HTMLElement | null;
    window.requestAnimationFrame(() => panel.current?.focus({ preventScroll: true }));
    return () => {
      const back = restore.current;
      if (back && back.isConnected) back.focus({ preventScroll: true });
    };
  }, [open]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    trapTab(e, panel.current);
    if (isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
    if ((e.key === "j" || e.key === "ArrowDown") && onNext) {
      e.preventDefault();
      onNext();
    } else if ((e.key === "k" || e.key === "ArrowUp") && onPrev) {
      e.preventDefault();
      onPrev();
    }
  };

  return createPortal(
    <AnimatePresence>
      {open && (
        <Leaving key="drawer">
          <motion.div
            className="drawer-scrim"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: reduce ? 0 : 0.18 }}
            onClick={onClose}
            aria-hidden="true"
          />
          <motion.div
            ref={panel}
            className="drawer"
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            tabIndex={-1}
            onKeyDown={onKeyDown}
            initial={reduce ? { opacity: 0 } : { opacity: 0, x: 28 }}
            animate={{ opacity: 1, x: 0 }}
            exit={reduce ? { opacity: 0 } : { opacity: 0, x: 22, transition: { duration: 0.14 } }}
            transition={{ duration: reduce ? 0 : 0.26, ease: [0.16, 1, 0.3, 1] }}
          >
            <header className="drawer-head">
              <div className="drawer-titles">
                {kicker && <span className="drawer-kicker">{kicker}</span>}
                <h2 id={titleId} className="drawer-title">
                  {title}
                </h2>
              </div>
              <div className="drawer-nav">
                {(onPrev || onNext) && (
                  <>
                    <Button
                      variant="ghost"
                      size="sm"
                      iconOnly
                      icon={<IconChevronDown style={{ transform: "rotate(180deg)" }} />}
                      label="Previous (k)"
                      onClick={onPrev}
                      disabled={!onPrev}
                    />
                    <Button variant="ghost" size="sm" iconOnly icon={<IconChevronDown />} label="Next (j)" onClick={onNext} disabled={!onNext} />
                    {position && <span className="drawer-pos mono">{position}</span>}
                  </>
                )}
                <Button variant="ghost" size="sm" iconOnly icon={<IconClose />} label="Close (Esc)" onClick={onClose} />
              </div>
            </header>
            <div className="drawer-body">{children}</div>
            {footer && <footer className="drawer-foot">{footer}</footer>}
            <p className="drawer-keys" aria-hidden="true">
              <Kbd>j</Kbd>
              <Kbd>k</Kbd> next / previous · <Kbd>esc</Kbd> close
            </p>
          </motion.div>
        </Leaving>
      )}
    </AnimatePresence>,
    document.body,
  );
}

/** While a layer animates out it no longer takes clicks or keys meant for the page beneath. */
function Leaving({ children }: { children: ReactNode }) {
  const present = useIsPresent();
  return (
    <div className="drawer-root" style={present ? undefined : { pointerEvents: "none" }} aria-hidden={present ? undefined : true}>
      {children}
    </div>
  );
}
