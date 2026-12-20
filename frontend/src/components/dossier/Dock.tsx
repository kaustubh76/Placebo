// The dossier's action dock: once the masthead (with its own Replay / Share / Save PDF) scrolls away, a
// slim bar slides in under the app bar with the verdict and the actions, so they are never a scroll away.
import { useEffect, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { copyText, verdictColor, verdictShort } from "../../format";
import { toast } from "../../hooks";
import type { TrialReport } from "../../types";
import { Button, cx } from "../../ui/Button";
import { ROMAN, goToChapter, useActiveChapter, type ChapterItem } from "./Chapters";
import { IconChevronDown, IconCopy, IconDoctor, IconPlay, IconPrinter, IconTrend } from "../../ui/icons";

export function DossierDock({
  trialId,
  report,
  onReplay,
  canDoctor,
  canLive,
  chapters = [],
}: {
  trialId: string;
  report: TrialReport;
  onReplay?: () => void;
  canDoctor: boolean;
  canLive: boolean;
  /** the dossier's chapters: the dock carries them as a jump bar */
  chapters?: ChapterItem[];
}) {
  const [show, setShow] = useState(false);
  const [chapter, setChapter] = useActiveChapter(chapters);
  const reduce = useReducedMotion();
  useEffect(() => {
    const mast = document.querySelector(".dz-mast");
    if (!mast) return;
    const barH = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--bar-h")) || 58;
    const io = new IntersectionObserver(
      ([e]) => setShow(!e.isIntersecting && e.boundingClientRect.top < barH),
      { rootMargin: `-${barH}px 0px 0px 0px` },
    );
    io.observe(mast);
    return () => io.disconnect();
  }, [trialId]);
  const code = report.verdict?.code ?? null;
  const jump = (id: string) =>
    document.getElementById(id)?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
  return (
    <AnimatePresence>
      {show && (
        <motion.div
          className="dock"
          role="toolbar"
          aria-label="Dossier actions"
          initial={reduce ? { opacity: 0 } : { opacity: 0, y: -10 }}
          animate={{ opacity: 1, y: 0 }}
          exit={reduce ? { opacity: 0 } : { opacity: 0, y: -8, transition: { duration: 0.12 } }}
          transition={{ duration: reduce ? 0 : 0.22, ease: [0.16, 1, 0.3, 1] }}
        >
          <span className="dock-id">
            <i style={{ background: verdictColor(code) }} aria-hidden="true" />
            <b>{verdictShort(code)}</b>
            {report.verdict?.diagnosis?.title && <span className="dock-diag">{report.verdict.diagnosis.title}</span>}
            <span className="mono dock-tid">{trialId}</span>
          </span>
          {chapters.length > 1 && (
            <nav className="dock-ch" aria-label="Chapters">
              {chapters.map((c, k) => (
                <button
                  key={c.id}
                  type="button"
                  className={cx("dock-ch-b", chapter === c.id && "on")}
                  aria-current={chapter === c.id ? "true" : undefined}
                  onClick={() => goToChapter(c.id, setChapter)}
                >
                  <span className="dock-ch-n" aria-hidden="true">
                    {ROMAN[k] ?? k + 1}
                  </span>
                  {c.label}
                </button>
              ))}
            </nav>
          )}
          <span className="dock-grow" />
          {onReplay && (
            <Button size="sm" variant="secondary" icon={<IconPlay />} onClick={onReplay}>
              Replay
            </Button>
          )}
          {canDoctor && (
            <Button size="sm" variant="ghost" icon={<IconDoctor />} onClick={() => jump("doctor")} tip="Jump to the Strategy Doctor">
              Doctor
            </Button>
          )}
          {canLive && (
            <Button size="sm" variant="ghost" icon={<IconTrend />} onClick={() => jump("forward")} tip="Jump to the paper forward trial">
              Forward
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            iconOnly
            icon={<IconCopy />}
            label="Copy the link to this dossier"
            onClick={async () => toast((await copyText(`${window.location.origin}/trial/${trialId}`)) ? "dossier link copied" : "copy failed")}
          />
          <Button size="sm" variant="ghost" iconOnly icon={<IconPrinter />} label="Save as PDF" data-audit="skip" onClick={() => window.print()} />
          <Button
            size="sm"
            variant="ghost"
            iconOnly
            icon={<IconChevronDown style={{ transform: "rotate(180deg)" }} />}
            label="Back to the top"
            onClick={() => window.scrollTo({ top: 0, behavior: reduce ? "auto" : "smooth" })}
          />
        </motion.div>
      )}
    </AnimatePresence>
  );
}
