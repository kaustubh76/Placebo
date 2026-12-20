import { useEffect, useMemo, useState } from "react";
import { flushSync } from "react-dom";
import { motion, useReducedMotion } from "motion/react";
import { VERDICT_META, copyText, fmtDay, fmtInt, fmtMs, verdictColor, verdictShort } from "../format";
import { toast, useTypewriter } from "../hooks";
import { assumptionsOf } from "../flow";
import { ClaimStrip, TrustChips, type ClaimCheckState } from "./ClaimPanels";
import { cardBlob, postCaption, shareModel } from "./ShareCard";
import { ShareMenu } from "./dossier/ShareMenu";
import type { ShareAction } from "./dossier/ShareMenu";
import { EASE_OUT } from "../motion";
import { tidyProse, tokenizeProse } from "../prose";
import type { TrialReport } from "../types";

function renderProse(tokens: ReturnType<typeof tokenizeProse>) {
  return tokens.map((t, i) =>
    t.kind === "text" ? (
      <span key={i}>{t.text}</span>
    ) : (
      <b key={i} className={t.kind === "num" ? "xn" : "xv"}>
        {t.text}
      </b>
    ),
  );
}

const day = (s?: string | null) => (s ? s.slice(0, 10) : "");

/** What exactly was put on trial, from the report itself — rows with missing data are left out. */
function caseFile(report: TrialReport, v2: boolean): [string, string][] {
  const rows: [string, string][] = [];
  const d = report.data;
  const inp = report.input;
  if (d?.asset || inp?.asset) {
    const asset = d?.asset ?? inp?.asset;
    const tf = d?.timeframe ?? inp?.timeframe;
    rows.push(["market", `${asset}${tf ? ` · ${tf}` : ""}${d?.bars ? ` · ${fmtInt(d.bars)} bars` : ""}`]);
  }
  const sp = report.split;
  // The in-sample / holdout split only matters once the trial reached the statistics.
  if (sp && report.stats) {
    rows.push(["in-sample", `${day(sp.is_start)} → ${day(sp.is_end)}`]);
    rows.push(["holdout", `${day(sp.holdout_start)} → ${day(sp.holdout_end)} · unseen`]);
  } else if (d?.range_start && d.range_end) {
    rows.push(["data", `${day(d.range_start)} → ${day(d.range_end)}`]);
  }
  if (inp && (inp.fee_bps != null || inp.slippage_bps != null)) {
    const fee = inp.fee_bps ?? 0;
    const slip = inp.slippage_bps ?? 0;
    rows.push(["costs", `${fee + slip} bps per side · ${fee} fee + ${slip} slippage`]);
  }
  const controls = [
    report.placebo?.n_distinct ? `${fmtInt(report.placebo.n_distinct)} ${v2 ? "AI look-alikes" : "placebo siblings"}` : null,
    report.random_null?.n ? `${fmtInt(report.random_null.n)} random-timing` : null,
  ].filter(Boolean);
  if (controls.length) rows.push(["controls", controls.join(" · ")]);
  const fp = report.derived?.fingerprint;
  if (fp) rows.push(["evidence", `sha256 ${fp.short}`]);
  return rows;
}

export function VerdictHero({
  report,
  trialId,
  handoff = false,
  onReplay,
  source,
  onOpenEvidence,
  claimCheck,
}: {
  report: TrialReport;
  trialId: string;
  /** The stamp arrives from the session stage (shared layout) instead of slamming again. */
  handoff?: boolean;
  onReplay?: () => void;
  /** The strategy source, when this page has it (a run started in this tab). */
  source?: string;
  onOpenEvidence?: (key: string) => void;
  /** the report view's shared claim check (hero strip, share card and caption) */
  claimCheck?: ClaimCheckState;
}) {
  const [skip, setSkip] = useState(false);
  const reduce = useReducedMotion();
  const v = report.verdict;
  const code = v?.code ?? "UNTRIALABLE";
  const meta = VERDICT_META[code];
  const color = verdictColor(code);
  const prose = useMemo(() => tidyProse(report.explanation ?? ""), [report.explanation]);
  // the explanation types itself only when the verdict has just arrived on this page; a permalink or
  // a restored dossier is a document, and shows it whole
  const typed = useTypewriter(prose, 15, handoff && !reduce && !skip);
  // once skipped (a click, or printing) the full text shows in the same render, not one effect later
  const shown = skip ? prose : typed;
  const tokens = useMemo(() => tokenizeProse(shown), [shown]);
  // the finished text, laid out invisibly under the typed one: the hero takes its final height at once,
  // so the vital signs and everything below never slide down while the sentence types itself
  const fullTokens = useMemo(() => tokenizeProse(prose), [prose]);
  // printing mid-typewriter would put half a sentence on paper: finish it first
  useEffect(() => {
    const finish = () => flushSync(() => setSkip(true));
    window.addEventListener("beforeprint", finish);
    return () => window.removeEventListener("beforeprint", finish);
  }, []);
  const st = report.stats;
  const fd = report.safety?.first_diff;
  const protocol = v?.protocol ?? report.protocol?.version ?? null;
  const marketLine = [report.data?.asset ?? report.input?.asset, report.data?.timeframe ?? report.input?.timeframe]
    .filter(Boolean)
    .join(" ");
  const short = meta?.short ?? verdictShort(code);
  const assumptions = assumptionsOf(report);
  const excerpt = useMemo(() => {
    const line = fd?.line;
    if (!source || !line) return null;
    const all = source.split("\n");
    if (line > all.length) return null;
    const start = Math.max(1, line - 1);
    return all.slice(start - 1, Math.min(all.length, line + 1)).map((text, i) => ({ n: start + i, text }));
  }, [source, fd?.line]);

  const diag = report.diagnosis ?? v?.diagnosis ?? null;
  const v2 = !!v?.gates;
  const caseRows = useMemo(() => caseFile(report, v2), [report, v2]);

  async function shareLink() {
    const ok = await copyText(`${window.location.origin}/trial/${trialId}`);
    toast(ok ? "permalink copied" : "copy failed");
  }
  const model = () => shareModel(report, trialId, claimCheck?.res ?? null);
  async function copyPost() {
    const ok = await copyText(postCaption(model()));
    toast(ok ? "post copied: claim, verdict, link and disclaimer" : "copy failed");
  }
  async function downloadCard() {
    try {
      const blob = await cardBlob(model());
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `placebo-${trialId}.png`;
      a.click();
      URL.revokeObjectURL(url);
      toast("card downloaded · 1080×1350, ready for a post or story");
    } catch {
      toast("could not draw the card");
    }
  }
  const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function";
  async function nativeShare() {
    const m = model();
    const text = postCaption(m);
    try {
      const blob = await cardBlob(m).catch(() => null);
      const file = blob ? new File([blob], `placebo-${trialId}.png`, { type: "image/png" }) : null;
      if (file && navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file], text });
      else await navigator.share({ text, url: m.url });
    } catch (e) {
      if ((e as Error)?.name !== "AbortError") {
        const ok = await copyText(text);
        toast(ok ? "sharing unavailable here: post copied instead" : "share failed");
      }
    }
  }
  function downloadJson() {
    const blob = new Blob([JSON.stringify(report, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `placebo-${trialId}.json`;
    a.click();
    URL.revokeObjectURL(url);
    toast("report json downloaded");
  }

  const shareActions: ShareAction[] = [
    ...(canShare ? [{ key: "native", label: "Share…", hint: "card and post text", run: nativeShare }] : []),
    { key: "link", label: "Copy link", hint: "permalink", run: shareLink },
    { key: "post", label: "Copy post text", hint: "claim, verdict, link, disclaimer", run: copyPost },
    { key: "card", label: "Download card", hint: "1080×1350 png", run: downloadCard },
    { key: "json", label: "Download report", hint: "json", run: downloadJson },
  ];

  return (
    <section
      id="verdict"
      className="hero"
      style={{ ["--vcolor" as string]: color, ["--vtint" as string]: meta?.tint }}
      aria-label="Verdict"
    >
      <div className="hero-top">
        <span className="dz-mast">
          <span className="dz-mast-brand">placebo · trial dossier</span>
          <span className="mono">{trialId}</span>
          {report.created_at && <span>{fmtDay(report.created_at)}</span>}
          {marketLine && <span>{marketLine}</span>}
          {protocol != null && <span>protocol {protocol}</span>}
          {report.duration_ms ? <span>{fmtMs(report.duration_ms)}</span> : null}
        </span>
        <div className="hero-share dz-actions">
          {onReplay && (
            <button type="button" className="dz-btn" onClick={onReplay}>
              <span aria-hidden="true">▶</span> Replay
            </button>
          )}
          <ShareMenu actions={shareActions} />
          <button type="button" className="dz-btn" onClick={() => window.print()} title="Print the dossier, or save it as a PDF">
            Save PDF
          </button>
        </div>
      </div>

      <div className="hero-main">
        <div className="hero-left">
        <motion.div
          className="stamp"
          layoutId={handoff ? "stamp" : undefined}
          initial={reduce || handoff ? false : { scale: 1.9, rotate: -9, opacity: 0, filter: "blur(3px)" }}
          animate={{ scale: 1, rotate: -3.5, opacity: 1, filter: "blur(0px)" }}
          transition={{
            type: "spring",
            stiffness: 170,
            damping: 18,
            layout: { duration: reduce ? 0 : 0.85, ease: EASE_OUT },
          }}
        >
          <div className="stamp-inner">
            <div className="stamp-kicker">placebo · verdict</div>
            <div className="stamp-label">
              {v?.emoji && <span className="stamp-emoji">{v.emoji}</span>}
              {short}
            </div>
            <div className="stamp-rule" />
            <div className="stamp-sub">
              pre-registered thresholds{report.seed != null ? ` · seed ${report.seed}` : ""}
            </div>
          </div>
        </motion.div>
        {caseRows.length > 0 && (
          <motion.dl
            className="hero-case"
            aria-label="What was tested"
            initial={reduce ? false : { opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.5, ease: EASE_OUT, delay: handoff ? 1.0 : 0.45 }}
          >
            {caseRows.map(([k, val]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{val}</dd>
              </div>
            ))}
          </motion.dl>
        )}
        </div>

        <div className="hero-copy" onClick={() => setSkip(true)}>
          {/* the page's main heading: the diagnosis when there is one, otherwise the verdict itself */}
          {!(diag && v2) && <h1 className="sr-only">{`Verdict: ${short.toLowerCase()} · trial ${trialId}`}</h1>}
          {diag && v2 && (
            <motion.div
              className="hero-diag"
              initial={reduce ? false : { opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.45, ease: EASE_OUT, delay: handoff ? 0.9 : 0.25 }}
            >
              <span className="micro">diagnosis</span>
              <h1 className="hero-diag-title">{diag.title}</h1>
              <p className="hero-diag-line">{diag.headline}</p>
            </motion.div>
          )}
          {claimCheck && <ClaimStrip report={report} res={claimCheck.res} busy={claimCheck.busy} />}
          <p className="hero-expl" aria-label={prose}>
            {shown !== prose && (
              <span className="hero-expl-ghost" aria-hidden="true">
                {renderProse(fullTokens)}
              </span>
            )}
            <span className="hero-expl-typed">{renderProse(tokens)}</span>
          </p>
          <TrustChips report={report} />
          {st ? (
            <>
            {assumptions.length > 0 && (
              <motion.div
                className="hero-read"
                initial={reduce ? false : { opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.5, ease: EASE_OUT, delay: handoff ? 1.1 : 0.5 }}
              >
                <div className="hero-read-head">
                  <span className="micro">read as · claude formalised your plain-english description</span>
                  {onOpenEvidence && (
                    <button type="button" className="text-btn" onClick={() => onOpenEvidence("translation")}>
                      see the translation →
                    </button>
                  )}
                </div>
                <ol>
                  {assumptions.map((a, i) => (
                    <li key={i}>{a}</li>
                  ))}
                </ol>
              </motion.div>
            )}
            </>
          ) : (
            <div className="hero-stop">
              <span className="micro hero-stop-label">stopped before statistics</span>
              <p>
                {report.untrialable_reason ||
                  (fd
                    ? `${fd.rule ?? "look-ahead"}${fd.line ? ` · line ${fd.line}` : ""}${fd.reason ? ` — ${fd.reason}` : ""}`
                    : v?.reasons?.join("; ") || "no verdict was given")}
              </p>
              {excerpt && (
                <motion.pre
                  className="hero-code"
                  initial={reduce ? false : { opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.5, ease: EASE_OUT, delay: handoff ? 1 : 0.4 }}
                  aria-label={`source around line ${fd?.line}`}
                >
                  {excerpt.map((l) => (
                    <div key={l.n} className={l.n === fd?.line ? "bad" : ""}>
                      <span>{l.n}</span>
                      <code>{l.text || " "}</code>
                    </div>
                  ))}
                </motion.pre>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
