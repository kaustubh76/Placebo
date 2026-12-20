// The whole list at a glance, before the table: one tile per trial (or library cell), coloured by its verdict.
// Hovering names a tile, a click opens it, and the legend's buttons filter the list below (the same filter the
// toolbar holds). Tiles the filter leaves out dim and move to the end, with a layout animation.
import { LayoutGroup, motion, useReducedMotion } from "motion/react";
import type { CSSProperties, ReactNode } from "react";
import { cx } from "../ui/Button";

export interface WallTile {
  key: string;
  /** a CSS colour (verdict tokens are fine) */
  tone: string;
  /** one or two characters printed on the tile (the coin's initial) */
  mark?: string;
  /** accessible name */
  label: string;
  /** tooltip text (data-tip) */
  tip: string;
  /** inside the current filter */
  on: boolean;
}

export interface WallLegend {
  key: string;
  label: string;
  tone?: string;
  count: number;
  active: boolean;
  onClick: () => void;
}

export function VerdictWall({
  title,
  tiles,
  legend,
  onOpen,
  note,
}: {
  title: string;
  tiles: WallTile[];
  legend: WallLegend[];
  onOpen: (key: string) => void;
  note?: ReactNode;
}) {
  const reduce = useReducedMotion();
  const ordered = [...tiles.filter((t) => t.on), ...tiles.filter((t) => !t.on)];
  return (
    <section className="vw" aria-label={title}>
      <div className="vw-head">
        <span className="vw-k">{title}</span>
        <div className="vw-legend" role="group" aria-label={`Filter: ${title}`}>
          {legend.map((l) => (
            <button
              key={l.key}
              type="button"
              className={cx("vw-leg", l.active && "on")}
              aria-pressed={l.active}
              onClick={l.onClick}
              style={l.tone ? ({ "--tone": l.tone } as CSSProperties) : undefined}
            >
              {l.tone && <i aria-hidden="true" />}
              {l.label}
              <b className="mono">{l.count}</b>
            </button>
          ))}
        </div>
      </div>
      <LayoutGroup>
        <ul className="vw-tiles">
          {ordered.map((t) => (
            <motion.li key={t.key} layout={reduce ? false : "position"} transition={{ type: "spring", stiffness: 520, damping: 40 }}>
              <button
                type="button"
                className={cx("vw-tile", !t.on && "dim")}
                style={{ "--tone": t.tone } as CSSProperties}
                data-tip={t.tip}
                aria-label={t.label}
                onClick={() => onOpen(t.key)}
              >
                {t.mark && <span aria-hidden="true">{t.mark}</span>}
              </button>
            </motion.li>
          ))}
        </ul>
      </LayoutGroup>
      {note && <p className="vw-note">{note}</p>}
    </section>
  );
}
