import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { prefersReducedMotion } from "../../format";

export interface ChapterItem {
  id: string;
  label: string;
}

/** A chapter of the dossier: a numbered heading, an optional one-line lede, then its sections. */
export function Chapter({
  id,
  n,
  title,
  lede,
  children,
}: {
  id: string;
  n: string;
  title: string;
  lede?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="chapter" id={id} aria-labelledby={`${id}-title`}>
      <header className="chapter-head">
        <span className="chapter-n" aria-hidden="true">
          {n}
        </span>
        <h2 id={`${id}-title`} className="chapter-title">
          {title}
        </h2>
        {lede && <p className="chapter-lede">{lede}</p>}
      </header>
      {children}
    </section>
  );
}

/** A numbered figure: what it shows, what it says (computed from this report), the chart, the method. */
export function Exhibit({
  id,
  n,
  title,
  takeaway,
  note,
  children,
}: {
  id?: string;
  n: number;
  title: string;
  takeaway?: ReactNode;
  note?: ReactNode;
  children: ReactNode;
}) {
  return (
    <figure className="exhibit" id={id}>
      <figcaption className="exhibit-cap">
        <span className="exhibit-n">Exhibit {n}</span>
        <h3 className="exhibit-title">{title}</h3>
        {takeaway && <p className="exhibit-take">{takeaway}</p>}
      </figcaption>
      <div className="exhibit-body">{children}</div>
      {note && <p className="exhibit-note">{note}</p>}
    </figure>
  );
}

/** The chapter in view, in reading order: the first one inside a band near the top of the screen. Shared by the
 *  contents column and the dock's chapter pills, so they always agree. */
export function useActiveChapter(items: ChapterItem[]): [string, (id: string) => void] {
  const [active, setActive] = useState<string>(items[0]?.id ?? "");
  const key = items.map((i) => i.id).join("|");
  useEffect(() => {
    const els = items.map((i) => document.getElementById(i.id)).filter((e): e is HTMLElement => !!e);
    if (!els.length || typeof IntersectionObserver === "undefined") return;
    const visible = new Set<string>();
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) visible.add(e.target.id);
          else visible.delete(e.target.id);
        }
        const first = items.find((i) => visible.has(i.id));
        if (first) setActive(first.id);
      },
      { rootMargin: "-18% 0px -62% 0px", threshold: 0 },
    );
    els.forEach((el) => io.observe(el));
    return () => io.disconnect();
    // items are rebuilt each render; their ids are the real dependency
  }, [key]);
  return [active, setActive];
}

/** Scrolls to a chapter and records it in the URL (no history entry). */
export function goToChapter(id: string, mark?: (id: string) => void) {
  const el = document.getElementById(id);
  if (!el) return;
  el.scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "start" });
  mark?.(id);
  try {
    window.history.replaceState(window.history.state, "", `#${id}`);
  } catch {
    // history unavailable: the jump itself still works
  }
}

/** The dossier's contents: a sticky column on wide screens, a sticky chapter bar on narrow ones. The
 *  chapter in view is marked; a click scrolls to it and records it in the URL (no history entry). */
export function Contents({ items }: { items: ChapterItem[] }) {
  const [active, setActive] = useActiveChapter(items);
  const go = (id: string) => goToChapter(id, setActive);

  return (
    <nav className="contents" aria-label="Dossier contents">
      <span className="contents-label">Contents</span>
      <ol>
        {items.map((i, k) => (
          <li key={i.id}>
            <a
              href={`#${i.id}`}
              className={active === i.id ? "on" : ""}
              aria-current={active === i.id ? "true" : undefined}
              onClick={(e) => {
                e.preventDefault();
                go(i.id);
              }}
            >
              <span className="contents-n">{ROMAN[k] ?? k + 1}</span>
              {i.label}
            </a>
          </li>
        ))}
      </ol>
    </nav>
  );
}

export const ROMAN = ["I", "II", "III", "IV", "V", "VI", "VII", "VIII"];
