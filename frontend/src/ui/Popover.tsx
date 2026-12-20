// Anchored layers: Popover (any content), InfoButton (the "?" that holds a page's explanations) and
// Select (a one-of-n menu for filters). Each closes on Esc, on a click outside and when the page scrolls
// it out of view; keyboard focus moves into the layer and returns to its button.
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode, RefObject } from "react";
import { createPortal } from "react-dom";
import { Button, cx } from "./Button";
import { IconCheck, IconChevronDown, IconHelp } from "./icons";
import { focusables, placeLayer, useOverlay } from "./overlay";

export function Popover({
  open,
  onClose,
  anchor,
  children,
  className,
  label,
  align = "start",
  role = "dialog",
  focusOnOpen = true,
  id,
}: {
  open: boolean;
  onClose: () => void;
  anchor: RefObject<HTMLElement | null>;
  children: ReactNode;
  className?: string;
  label: string;
  align?: "start" | "center" | "end";
  role?: "dialog" | "presentation";
  focusOnOpen?: boolean;
  id?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; side: "top" | "bottom" } | null>(null);
  // callers pass onClose inline: keep it in a ref so placing never depends on a new function each render
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useOverlay(open, onClose, false);

  const place = useCallback(() => {
    const a = anchor.current;
    const el = ref.current;
    if (!a || !el) return;
    const r = a.getBoundingClientRect();
    // the anchor scrolled away: close rather than float over unrelated content
    if (r.bottom < 0 || r.top > window.innerHeight) {
      closeRef.current();
      return;
    }
    const next = placeLayer(r, { width: el.offsetWidth, height: el.offsetHeight }, { align });
    setPos((cur) => (cur && cur.left === next.left && cur.top === next.top && cur.side === next.side ? cur : next));
  }, [anchor, align]);

  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    place();
  }, [open, place]);

  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    if (focusOnOpen) {
      window.requestAnimationFrame(() => {
        const el = ref.current;
        if (!el) return;
        const target = el.querySelector<HTMLElement>("[data-autofocus]") ?? focusables(el)[0] ?? el;
        target.focus({ preventScroll: true });
      });
    }
    const outside = (e: PointerEvent) => {
      const t = e.target as Node;
      if (ref.current?.contains(t) || anchor.current?.contains(t)) return;
      closeRef.current();
    };
    const reflow = () => window.requestAnimationFrame(place);
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("resize", reflow);
    window.addEventListener("scroll", reflow, true);
    return () => {
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("resize", reflow);
      window.removeEventListener("scroll", reflow, true);
      // focus goes back to the button that opened it (unless the user moved it elsewhere)
      if (prev && (document.activeElement === document.body || ref.current?.contains(document.activeElement))) {
        prev.focus({ preventScroll: true });
      }
    };
  }, [open, anchor, place, focusOnOpen]);

  if (!open) return null;
  return createPortal(
    <div
      ref={ref}
      id={id}
      className={cx("uipop", pos && "on", pos?.side, className)}
      role={role}
      aria-label={role === "dialog" ? label : undefined}
      tabIndex={-1}
      style={pos ? { left: pos.left, top: pos.top } : { left: -9999, top: 0 }}
    >
      {children}
    </div>,
    document.body,
  );
}

/** The "?" button: a page's explanations live here instead of in paragraphs. */
export function InfoButton({
  title,
  children,
  label,
  size = "md",
  className,
}: {
  title: string;
  children: ReactNode;
  label?: string;
  size?: "sm" | "md";
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  const id = useId();
  return (
    <>
      <Button
        ref={ref}
        variant="ghost"
        size={size}
        iconOnly
        icon={<IconHelp />}
        label={label ?? `About: ${title}`}
        className={cx("info-btn", className)}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen((o) => !o)}
      />
      <Popover open={open} onClose={() => setOpen(false)} anchor={ref} label={title} className="pop-info" id={id} align="end">
        <div className="pop-info-head">
          <span className="pop-kicker">About</span>
          <h3>{title}</h3>
        </div>
        <div className="pop-info-body">{children}</div>
      </Popover>
    </>
  );
}

export interface SelectOption<V extends string> {
  value: V;
  label: string;
  hint?: string;
  count?: number | null;
}

/** A one-of-n menu button: "Coin · All ▾". */
export function Select<V extends string>({
  value,
  options,
  onChange,
  label,
  icon,
  size = "md",
  className,
}: {
  value: V;
  options: SelectOption<V>[];
  onChange: (v: V) => void;
  /** the visible prefix and the accessible name */
  label: string;
  icon?: ReactNode;
  size?: "sm" | "md";
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const ref = useRef<HTMLButtonElement>(null);
  const listId = useId();
  const current = options.find((o) => o.value === value) ?? options[0];
  useEffect(() => {
    if (open) setActive(Math.max(0, options.findIndex((o) => o.value === value)));
  }, [open, options, value]);
  const choose = (v: V) => {
    onChange(v);
    setOpen(false);
    ref.current?.focus();
  };
  const onListKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowDown") setActive((a) => Math.min(options.length - 1, a + 1));
    else if (e.key === "ArrowUp") setActive((a) => Math.max(0, a - 1));
    else if (e.key === "Home") setActive(0);
    else if (e.key === "End") setActive(options.length - 1);
    else if (e.key === "Enter" || e.key === " ") choose(options[active].value);
    else if (e.key === "Tab") setOpen(false);
    else if (e.key.length === 1) {
      const k = e.key.toLowerCase();
      const j = options.findIndex((o, i) => i > active && o.label.toLowerCase().startsWith(k));
      const f = j >= 0 ? j : options.findIndex((o) => o.label.toLowerCase().startsWith(k));
      if (f >= 0) setActive(f);
      return;
    } else return;
    e.preventDefault();
  };
  useEffect(() => {
    if (!open) return;
    document.getElementById(`${listId}-${active}`)?.scrollIntoView({ block: "nearest" });
  }, [active, open, listId]);
  return (
    <>
      <button
        ref={ref}
        type="button"
        className={cx("sel", `sel-${size}`, value !== options[0]?.value && "set", className)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`${label}: ${current?.label}`}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            setOpen(true);
          }
        }}
      >
        {icon && <span className="btn-ic">{icon}</span>}
        <span className="sel-k">{label}</span>
        <span className="sel-v">{current?.label}</span>
        <IconChevronDown className="sel-chev" />
      </button>
      <Popover open={open} onClose={() => setOpen(false)} anchor={ref} label={label} role="presentation" className="pop-menu" focusOnOpen>
        <div
          className="menu"
          role="listbox"
          aria-label={label}
          tabIndex={0}
          data-autofocus
          aria-activedescendant={`${listId}-${active}`}
          onKeyDown={onListKey}
        >
          {options.map((o, i) => (
            <div
              key={o.value}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={o.value === value}
              className={cx("menu-opt", i === active && "active", o.value === value && "chosen")}
              onPointerEnter={() => setActive(i)}
              onClick={() => choose(o.value)}
            >
              <span className="menu-check">{o.value === value && <IconCheck size={14} />}</span>
              <span className="menu-lb">{o.label}</span>
              {o.hint && <span className="menu-hint">{o.hint}</span>}
              {o.count != null && <span className="menu-n">{o.count}</span>}
            </div>
          ))}
        </div>
      </Popover>
    </>
  );
}
