import { useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { fmtInt, fmtPct, fmtTokens } from "../format";
import { assumptionsOf } from "../flow";
import { usePrinting } from "../hooks";
import { EASE_OUT } from "../motion";
import type { TrialReport } from "../types";
import {
  DataSplitPanel,
  FidelityPanel,
  JsonBlock,
  PlaceboPanel,
  RunLogTable,
  SafetyPanel,
  TranslationPanel,
} from "./ReportPanels";
import { FingerprintBody, SourceFlagList } from "./ClaimPanels";

type Tone = "good" | "bad" | "warn" | "dim";

interface EvRow {
  key: string;
  title: string;
  summary: string;
  tone: Tone;
  body: ReactNode;
}

export function Evidence({
  report,
  focus,
}: {
  report: TrialReport;
  /** Open this row and bring it into view (n bumps on every request). */
  focus?: { key: string; n: number } | null;
}) {
  const reduce = useReducedMotion();
  const code = report.verdict?.code;

  const rows = useMemo<EvRow[]>(() => {
    const out: EvRow[] = [];
    const s = report.safety;
    if (s) {
      out.push({
        key: "safety",
        title: "Safety",
        tone: s.pass ? "good" : s.error && !s.first_diff ? "warn" : "bad",
        summary: s.pass
          ? s.by_construction
            ? "passed — strategy language, causal by construction"
            : s.dynamic?.checkpoints?.length
              ? `passed — ${s.dynamic.checkpoints.length}/${s.dynamic.checkpoints.length} checkpoints identical`
              : "no executable original — the causal translation is what was tested"
          : s.error && !s.first_diff
            ? `could not run — ${s.error}`
            : `failed${s.first_diff?.rule ? ` — ${s.first_diff.rule}` : ""}`,
        body: <SafetyPanel report={report} />,
      });
    }
    const flags = report.derived?.source_flags ?? [];
    if (flags.length) {
      const warn = flags.filter((x) => x.severity === "warning").length;
      out.push({
        key: "flags",
        title: "What the original assumed",
        tone: warn ? "warn" : "dim",
        summary: `${flags.length} pine setting${flags.length === 1 ? "" : "s"} read from the source${warn ? ` · ${warn} that flatter its tradingview backtest` : ""} · advisory, never the verdict`,
        body: <SourceFlagList flags={flags} />,
      });
    }
    const f = report.fidelity;
    if (f) {
      out.push({
        key: "fidelity",
        title: "Fidelity gate",
        tone: !f.verifiable ? "dim" : f.pass ? "good" : "bad",
        summary: !f.verifiable
          ? "not verifiable — no executable original"
          : f.pass
            ? `passed — ${fmtPct(f.daily_signal_match, 1)} daily signal match`
            : "failed — translation drifted",
        body: <FidelityPanel report={report} />,
      });
    }
    const t = report.translation;
    if (t) {
      const choices = t.manifest?.choices?.length ?? 0;
      out.push({
        key: "translation",
        title: "Translation",
        tone: code === "UNTRIALABLE" ? "warn" : "good",
        summary: `${assumptionsOf(report).length ? `interpreted from plain english · ${assumptionsOf(report).length} assumptions · ` : ""}${t.family || t.manifest?.family || "strategy"}${choices ? ` · ${choices} free choices` : ""}`,
        body: <TranslationPanel report={report} />,
      });
    }
    const p = report.placebo;
    if (p || report.random_null) {
      out.push({
        key: "placebo",
        title: "Placebo group",
        tone: "dim",
        summary: p
          ? `${fmtInt(p.n_distinct)} distinct siblings · ${p.source === "llm" ? "ultra-fast llm" : p.source}`
          : "random-entry null only",
        body: <PlaceboPanel report={report} />,
      });
    }
    if (report.data || report.split) {
      out.push({
        key: "data",
        title: "Market data & split",
        tone: "dim",
        summary: report.data
          ? `${fmtInt(report.data.bars)} bars · ${report.data.asset} ${report.data.timeframe}`
          : "split details",
        body: <DataSplitPanel report={report} />,
      });
    }
    const log = report.run_log ?? [];
    if (log.length) {
      out.push({
        key: "runlog",
        title: "Run log",
        tone: "dim",
        summary: `${log.length} calls · ${fmtTokens(log.reduce((a, r) => a + (r.output_tokens ?? 0), 0))} output tokens`,
        body: <RunLogTable report={report} />,
      });
    }
    out.push({
      key: "fingerprint",
      title: "Evidence fingerprint",
      tone: "dim",
      summary: report.derived?.fingerprint ? `sha256 ${report.derived.fingerprint.short}… · what this verdict was computed from` : "not available",
      body: <FingerprintBody report={report} />,
    });
    out.push({
      key: "raw",
      title: "Raw report",
      tone: "dim",
      summary: "the complete json",
      body: <JsonBlock value={report} />,
    });
    return out;
  }, [report, code]);

  const initialOpen = useMemo(() => {
    const set = new Set<string>();
    if (code === "FAILED_SAFETY" && report.safety) set.add("safety");
    if (code === "UNTRIALABLE") {
      if (report.fidelity?.verifiable) set.add("fidelity");
      else if (report.translation) set.add("translation");
    }
    return set;
  }, [code, report]);

  const [open, setOpen] = useState<Set<string>>(initialOpen);
  // Save PDF prints every row open: a closed row's body is not in the page at all
  const printing = usePrinting();

  useEffect(() => {
    if (!focus) return;
    setOpen((prev) => (prev.has(focus.key) ? prev : new Set(prev).add(focus.key)));
    const go = () =>
      document.getElementById(`ev-${focus.key}`)?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
    let y0 = 0;
    const t = window.setTimeout(() => {
      y0 = window.scrollY;
      go();
    }, 60);
    // Opening a row makes motion measure its height, and motion puts the scroll position back
    // after measuring — which cancels a smooth scroll in flight (the first open also loads the
    // layout code, so it lands late). If the page has not moved, go again.
    const t2 = window.setTimeout(() => {
      if (Math.abs(window.scrollY - y0) < 2) go();
    }, 450);
    return () => {
      window.clearTimeout(t);
      window.clearTimeout(t2);
    };
  }, [focus, reduce]);

  function toggle(key: string) {
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  return (
    <div className="ev-list">
      {rows.map((r) => {
        const isOpen = printing || open.has(r.key);
        return (
          <div key={r.key} id={`ev-${r.key}`} className={`ev ${isOpen ? "open" : ""} ${focus?.key === r.key ? "focused" : ""}`}>
            <button
              type="button"
              className="ev-head"
              onClick={() => toggle(r.key)}
              aria-expanded={isOpen}
            >
              <span className={`ev-dot ${r.tone}`} />
              <span className="ev-title">{r.title}</span>
              <span className={`ev-sum ${r.tone}`}>{r.summary}</span>
              <motion.span
                className="ev-chev"
                animate={{ rotate: isOpen ? 45 : 0 }}
                transition={{ duration: reduce ? 0 : 0.25, ease: EASE_OUT }}
                aria-hidden="true"
              >
                <svg viewBox="0 0 12 12" width="11" height="11">
                  <path d="M6 1v10M1 6h10" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                </svg>
              </motion.span>
            </button>
            <AnimatePresence initial={false}>
              {isOpen && (
                <motion.div
                  className="ev-body"
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: "auto", opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={{ duration: reduce ? 0 : 0.36, ease: EASE_OUT }}
                >
                  <div className="ev-body-inner">{r.body}</div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        );
      })}
    </div>
  );
}
