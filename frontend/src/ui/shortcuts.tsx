// Keyboard: the global shortcuts (⌘K, /, ?, g + letter), the shortcut sheet, and list navigation
// (j/k, Enter, Space, p, c) for the ledger, the library and the forward board.
import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion, useIsPresent, useReducedMotion } from "motion/react";
import { navigate } from "../router";
import { Button, Kbd } from "./Button";
import { emitUi, onUi, openPalette, openShortcuts } from "./bus";
import { IconClose } from "./icons";
import { isTyping, modalOpen, trapTab, useOverlay } from "./overlay";

const GO: Record<string, string> = { h: "/", l: "/library", d: "/scoreboard", f: "/forward", s: "/speed", i: "/system" };

export function useGlobalShortcuts() {
  useEffect(() => {
    let gAt = 0;
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (!modalOpen()) openPalette();
        return;
      }
      if (e.defaultPrevented || mod || e.altKey) return;
      if (isTyping(e.target) || modalOpen()) return;
      if (e.key === "/") {
        e.preventDefault();
        const field = document.querySelector<HTMLElement>("[data-slash-focus]");
        if (field && field.offsetParent !== null) field.focus();
        else openPalette();
        return;
      }
      if (e.key === "?") {
        e.preventDefault();
        openShortcuts();
        return;
      }
      if (e.key === "n" && window.location.pathname === "/") {
        e.preventDefault();
        emitUi("focus-launcher");
        return;
      }
      if (e.key === "g") {
        gAt = Date.now();
        return;
      }
      if (gAt && Date.now() - gAt < 1200) {
        gAt = 0;
        const to = GO[e.key];
        if (to) {
          e.preventDefault();
          navigate(to);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

const SHEET: Array<{ title: string; rows: Array<[string[], string]> }> = [
  {
    title: "Anywhere",
    rows: [
      [["⌘", "K"], "search or jump (Ctrl K on Windows and Linux)"],
      [["/"], "search this list, or open search"],
      [["?"], "this sheet"],
      [["esc"], "close the top layer"],
    ],
  },
  {
    title: "Go to",
    rows: [
      [["g", "h"], "trial chamber"],
      [["g", "l"], "strategy library"],
      [["g", "d"], "ledger"],
      [["g", "f"], "forward trials"],
      [["g", "s"], "speed"],
      [["g", "i"], "instruments"],
    ],
  },
  {
    title: "Lists (ledger, library, forward)",
    rows: [
      [["j"], "next row"],
      [["k"], "previous row"],
      [["space"], "peek: open the drawer"],
      [["enter"], "open the dossier"],
      [["p"], "replay the trial"],
      [["c"], "copy its link"],
    ],
  },
  {
    title: "Replays",
    rows: [
      [["space"], "pause or play"],
      [["1", "2", "4"], "speed"],
      [["s"], "skip to the verdict"],
    ],
  },
];

export function ShortcutSheet() {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const reduce = useReducedMotion();
  useOverlay(open, () => setOpen(false), true);
  useEffect(() => onUi("shortcuts", () => setOpen(true)), []);
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    window.requestAnimationFrame(() => box.current?.focus());
    return () => {
      if (prev && prev.isConnected) prev.focus({ preventScroll: true });
    };
  }, [open]);
  return createPortal(
    <AnimatePresence>
      {open && (
        <LeavingRoot key="layer">
          <motion.div
            className="pal-scrim"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: reduce ? 0 : 0.14 }}
            onClick={() => setOpen(false)}
            aria-hidden="true"
          />
          <motion.div
            ref={box}
            className="kbsheet"
            role="dialog"
            aria-modal="true"
            aria-label="Keyboard shortcuts"
            tabIndex={-1}
            onKeyDown={(e) => trapTab(e, box.current)}
            initial={reduce ? { opacity: 0 } : { opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: reduce ? 0 : 0.2, ease: [0.16, 1, 0.3, 1] }}
          >
            <header className="kbsheet-head">
              <h2>Keyboard shortcuts</h2>
              <Button variant="ghost" size="sm" iconOnly icon={<IconClose />} label="Close (Esc)" onClick={() => setOpen(false)} />
            </header>
            <div className="kbsheet-grid">
              {SHEET.map((s) => (
                <section key={s.title} className="kbsheet-sec">
                  <h3>{s.title}</h3>
                  <dl>
                    {s.rows.map(([keys, what]) => (
                      <div key={what} className="kbsheet-row">
                        <dt>
                          {keys.map((k, i) => (
                            <Kbd key={i}>{k}</Kbd>
                          ))}
                        </dt>
                        <dd>{what}</dd>
                      </div>
                    ))}
                  </dl>
                </section>
              ))}
            </div>
          </motion.div>
        </LeavingRoot>
      )}
    </AnimatePresence>,
    document.body,
  );
}

/**
 * j/k through a list, Enter to open, Space to peek, p to replay, c to copy. Rows carry
 * data-row-key so the selection scrolls into view. Quiet while typing or while a modal layer is open
 * (the drawer has its own j/k, wired through `step`).
 */
export function useListNav<T>(
  items: T[],
  keyOf: (t: T) => string,
  handlers: { open?: (t: T) => void; peek?: (t: T) => void; replay?: (t: T) => void; copy?: (t: T) => void },
) {
  const [sel, setSel] = useState<string | null>(null);
  const h = useRef(handlers);
  h.current = handlers;
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const selRef = useRef(sel);
  selRef.current = sel;

  const step = useCallback(
    (delta: number): T | null => {
      const list = itemsRef.current;
      if (!list.length) return null;
      const idx = selRef.current ? list.findIndex((t) => keyOf(t) === selRef.current) : -1;
      const next = idx === -1 ? (delta > 0 ? 0 : list.length - 1) : Math.max(0, Math.min(list.length - 1, idx + delta));
      const item = list[next];
      setSel(keyOf(item));
      return item;
    },
    [keyOf],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      if (isTyping(e.target) || modalOpen()) return;
      const list = itemsRef.current;
      const cur = selRef.current ? list.find((t) => keyOf(t) === selRef.current) : undefined;
      const onControl = (e.target as Element | null)?.closest?.("button, a, [role=radio], [role=tab]");
      if (e.key === "j") {
        e.preventDefault();
        step(1);
      } else if (e.key === "k") {
        e.preventDefault();
        step(-1);
      } else if (cur && e.key === "Enter" && !onControl) {
        e.preventDefault();
        h.current.open?.(cur);
      } else if (cur && e.key === " " && !onControl) {
        e.preventDefault();
        h.current.peek?.(cur);
      } else if (cur && e.key === "p") {
        e.preventDefault();
        h.current.replay?.(cur);
      } else if (cur && e.key === "c") {
        e.preventDefault();
        h.current.copy?.(cur);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [keyOf, step]);

  useEffect(() => {
    if (!sel) return;
    const el = document.querySelector(`[data-row-key="${CSS.escape(sel)}"]`);
    el?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [sel]);

  // a filtered-out selection is dropped
  useEffect(() => {
    if (sel && !items.some((t) => keyOf(t) === sel)) setSel(null);
  }, [items, keyOf, sel]);

  return { sel, setSel, step };
}

function LeavingRoot({ children }: { children: ReactNode }) {
  const present = useIsPresent();
  return (
    <div className="pal-root" style={present ? undefined : { pointerEvents: "none" }} aria-hidden={present ? undefined : true}>
      {children}
    </div>
  );
}
