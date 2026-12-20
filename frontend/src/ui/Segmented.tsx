// Segmented controls (one of n, e.g. a verdict filter) and tabs (one of n panels). Both slide an indicator
// to the chosen item and move with the arrow keys (roving tabindex), as the ARIA patterns ask.
import { useId, useRef } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import { motion, useReducedMotion } from "motion/react";
import { cx } from "./Button";

export interface SegOption<V extends string> {
  value: V;
  label: ReactNode;
  count?: number | null;
  disabled?: boolean;
  tip?: string;
  /** a tone dot before the label (verdict colours) */
  tone?: string;
}

function useArrows<V extends string>(options: SegOption<V>[], value: V, pick: (v: V) => void) {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const n = options.length;
    let j = -1;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") j = i + 1;
    else if (e.key === "ArrowLeft" || e.key === "ArrowUp") j = i - 1;
    else if (e.key === "Home") j = 0;
    else if (e.key === "End") j = n - 1;
    else return;
    e.preventDefault();
    // skip disabled options, wrapping around
    for (let step = 0; step < n; step++) {
      const k = (((j + (e.key === "ArrowLeft" || e.key === "ArrowUp" || e.key === "End" ? -step : step)) % n) + n) % n;
      if (!options[k].disabled) {
        pick(options[k].value);
        refs.current[k]?.focus();
        return;
      }
    }
  };
  const tabIndexOf = (i: number) => {
    const sel = options.findIndex((o) => o.value === value);
    return (sel === -1 ? i === 0 : sel === i) ? 0 : -1;
  };
  return { refs, onKeyDown, tabIndexOf };
}

export function Segmented<V extends string>({
  options,
  value,
  onChange,
  label,
  size = "md",
  className,
}: {
  options: SegOption<V>[];
  value: V;
  onChange: (v: V) => void;
  label: string;
  size?: "sm" | "md";
  className?: string;
}) {
  const id = useId();
  const reduce = useReducedMotion();
  const { refs, onKeyDown, tabIndexOf } = useArrows(options, value, onChange);
  return (
    <div className={cx("useg", `useg-${size}`, className)} role="radiogroup" aria-label={label}>
      {options.map((o, i) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={tabIndexOf(i)}
            disabled={o.disabled}
            className={cx("useg-opt", on && "on")}
            data-tip={o.tip}
            onClick={() => onChange(o.value)}
            onKeyDown={(e) => onKeyDown(e, i)}
          >
            {on && (
              <motion.span
                layoutId={`seg-${id}`}
                className="useg-ind"
                transition={reduce ? { duration: 0 } : { type: "spring", stiffness: 520, damping: 40 }}
              />
            )}
            {o.tone && <i className="useg-dot" style={{ background: o.tone }} aria-hidden="true" />}
            <span className="useg-lb">{o.label}</span>
            {o.count != null && <span className="useg-n">{o.count}</span>}
          </button>
        );
      })}
    </div>
  );
}

export interface TabItem<V extends string> {
  value: V;
  label: ReactNode;
  count?: number | null;
  disabled?: boolean;
  tip?: string;
}

/** Tabs: pair with <div {...tabPanelProps(tabsId, value)}> for the shown panel. */
export function Tabs<V extends string>({
  tabs,
  value,
  onChange,
  label,
  id,
  className,
}: {
  tabs: TabItem<V>[];
  value: V;
  onChange: (v: V) => void;
  label: string;
  /** a stable id prefix; panels use tabPanelProps(id, value) */
  id: string;
  className?: string;
}) {
  const reduce = useReducedMotion();
  const { refs, onKeyDown, tabIndexOf } = useArrows(tabs, value, onChange);
  return (
    <div className={cx("tabs", className)} role="tablist" aria-label={label}>
      {tabs.map((t, i) => {
        const on = t.value === value;
        return (
          <button
            key={t.value}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="tab"
            id={`${id}-tab-${t.value}`}
            aria-selected={on}
            aria-controls={`${id}-panel-${t.value}`}
            tabIndex={tabIndexOf(i)}
            disabled={t.disabled}
            className={cx("tab", on && "on")}
            data-tip={t.tip}
            onClick={() => onChange(t.value)}
            onKeyDown={(e) => onKeyDown(e, i)}
          >
            <span className="tab-lb">{t.label}</span>
            {t.count != null && <span className="tab-n">{t.count}</span>}
            {on && (
              <motion.span
                layoutId={`tab-${id}`}
                className="tab-ind"
                transition={reduce ? { duration: 0 } : { type: "spring", stiffness: 520, damping: 42 }}
              />
            )}
          </button>
        );
      })}
    </div>
  );
}

export function tabPanelProps(id: string, value: string) {
  return { role: "tabpanel" as const, id: `${id}-panel-${value}`, "aria-labelledby": `${id}-tab-${value}`, tabIndex: 0 };
}
