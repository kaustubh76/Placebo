// The page head every page shares: a compact title with live figures as clickable chips, the page's
// actions as buttons, and a "?" for the explanation that used to be a paragraph. An optional toolbar row
// (filters, search, sort) sticks under the app bar while the list scrolls.
import type { CSSProperties, ReactNode, Ref } from "react";
import { navigate } from "../router";
import { cx, Kbd } from "./Button";
import { IconSearch, IconClose } from "./icons";
import { InfoButton } from "./Popover";

export interface StatChip {
  key: string;
  label: string;
  value: ReactNode;
  /** a tone colour for the dot (verdict colours) */
  tone?: string;
  /** clicking filters or navigates */
  onClick?: () => void;
  to?: string;
  active?: boolean;
  tip?: string;
}

export function Stat({ s }: { s: StatChip }) {
  const inner = (
    <>
      <span className="stat-v">{s.value}</span>
      <span className="stat-k">
        {s.tone && <i className="stat-dot" style={{ background: s.tone }} aria-hidden="true" />}
        {s.label}
      </span>
    </>
  );
  if (s.onClick || s.to) {
    return (
      <button
        type="button"
        className={cx("stat", "stat-btn", s.active && "on")}
        aria-pressed={s.onClick ? !!s.active : undefined}
        data-tip={s.tip}
        data-glow=""
        style={s.tone ? ({ "--tone": s.tone } as CSSProperties) : undefined}
        onClick={() => (s.onClick ? s.onClick() : s.to && navigate(s.to))}
      >
        {inner}
      </button>
    );
  }
  return (
    <div className="stat" data-tip={s.tip}>
      {inner}
    </div>
  );
}

export function PageBar({
  title,
  kicker,
  stats,
  actions,
  info,
  toolbar,
  className,
}: {
  title: ReactNode;
  kicker?: ReactNode;
  stats?: StatChip[];
  actions?: ReactNode;
  info?: { title: string; body: ReactNode };
  toolbar?: ReactNode;
  className?: string;
}) {
  return (
    <>
      <header className={cx("pbar", className)}>
        <div className="pbar-id">
          {kicker && <span className="pbar-kicker">{kicker}</span>}
          <h1 className="pbar-title">{title}</h1>
        </div>
        {stats && stats.length > 0 && (
          <div className="pbar-stats" role="group" aria-label="Figures">
            {stats.map((s) => (
              <Stat key={s.key} s={s} />
            ))}
          </div>
        )}
        <div className="pbar-actions">
          {actions}
          {info && (
            <InfoButton title={info.title} label={`About this page: ${info.title}`}>
              {info.body}
            </InfoButton>
          )}
        </div>
      </header>
      {toolbar && (
        <div className="tbar" role="toolbar" aria-label="Filters and view">
          {toolbar}
        </div>
      )}
    </>
  );
}

/** A search box for a toolbar; "/" focuses it (data-slash-focus) instead of opening the palette. */
export function SearchField({
  value,
  onChange,
  placeholder,
  label,
  inputRef,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  label: string;
  inputRef?: Ref<HTMLInputElement>;
}) {
  return (
    <label className={cx("srch", value && "set")}>
      <IconSearch className="srch-ic" />
      <input
        ref={inputRef}
        type="search"
        value={value}
        placeholder={placeholder}
        aria-label={label}
        data-slash-focus
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape" && value) {
            e.stopPropagation();
            onChange("");
          }
        }}
      />
      {value ? (
        <button type="button" className="srch-clear" aria-label="Clear the search" onClick={() => onChange("")}>
          <IconClose size={14} />
        </button>
      ) : (
        <Kbd className="srch-kbd">/</Kbd>
      )}
    </label>
  );
}
