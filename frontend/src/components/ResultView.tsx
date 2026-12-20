import { useEffect, useMemo, useState } from "react";
import { flushSync } from "react-dom";
import { fmtInt, fmtNum, fmtSignedPct, verdictColor } from "../format";
import { useHashLanding } from "../hooks";
import { Link } from "../router";
import type { Finding, TrialReport } from "../types";
import { ClaimPanel, KillersPanel, filedClaim, useClaimCheck } from "./ClaimPanels";
import { Chapter, Contents, Exhibit, ROMAN } from "./dossier/Chapters";
import type { ChapterItem } from "./dossier/Chapters";
import { DoctorPanel } from "./DoctorPanel";
import { DossierDock } from "./dossier/Dock";
import { DosagePanel } from "./DosagePanel";
import { Disclosure } from "./Disclosure";
import { Guard } from "./ErrorBoundary";
import { Evidence } from "./Evidence";
import { ForwardPanel } from "./ForwardPanel";
import { PlaceboHistogram } from "./PlaceboHistogram";
import { SpeedPanel } from "./ReportPanels";
import { SpeedRace } from "./SpeedRace";
import { BlindTest, EdgeProfile, EquityChart, FindingsPanel, edgeCards } from "./V2Panels";
import type { EdgeCard } from "./V2Panels";
import { VerdictHero } from "./VerdictHero";
import { VitalStrip } from "./VitalStrip";

function ordinal(n: number): string {
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

const pct0 = (x: number | null | undefined) => (x === null || x === undefined ? "—" : `${Math.round(x * 100)}%`);

/** Findings shown up front: the critical and the warnings (and, for an approval, its strengths); at
 *  least three when there are three. The rest fold away under "N more findings". */
function splitFindings(findings: Finding[], approved: boolean): [Finding[], Finding[]] {
  const lead = (f: Finding) => f.severity === "critical" || f.severity === "warning" || (approved && f.severity === "positive");
  const shown = findings.filter(lead);
  const rest = findings.filter((f) => !lead(f));
  while (shown.length < 3 && rest.length) shown.push(rest.shift()!);
  return [shown, rest];
}

/** The edge profile's cards up front; the rest of the profile folds away. */
const EDGE_UP_FRONT: EdgeCard[] = ["costs", "market", "years", "drawdowns"];

export function ResultView({
  report,
  trialId,
  onNew,
  handoff,
  onReplay,
  focus,
  source,
  onOpenEvidence,
}: {
  report: TrialReport;
  trialId: string;
  onNew?: () => void;
  /** The result follows a session on this page: the stamp travels in from the stage. */
  handoff?: boolean;
  onReplay?: () => void;
  /** Open an evidence row (from the trial-record rail). */
  focus?: { key: string; n: number } | null;
  source?: string;
  onOpenEvidence?: (key: string) => void;
}) {
  // /trial/<id>#forward (or #doctor, #dosage, ...) lands on that section once it has rendered
  useHashLanding(true);
  const [doctorKick, setDoctorKick] = useState(0);
  const hasHist = (report.placebo?.sharpes?.length ?? 0) > 0;
  const v2 = !!report.verdict?.gates?.length;
  const hasStrategy = !!report.translation?.strategy && !!report.stats;
  const canDoctor = v2 && hasStrategy;
  const canLive = hasStrategy;
  const nulls = v2 ? report.random_null?.sharpes ?? null : null;
  const ledger = report.ledger;
  const approved = report.verdict?.code === "APPROVED";
  // one claim check per report view: the hero strip and the claim panel share it
  const cc = useClaimCheck(report, trialId);
  // filed with a post's claim: answer it first; otherwise a compact panel lower down
  const claimLeads = !!filedClaim(report);
  const claimPanel = (
    <Guard label="claim on trial">
      <ClaimPanel report={report} cc={cc} variant={claimLeads ? "lead" : "compact"} />
    </Guard>
  );
  // the print header's timestamp is taken at the moment of printing, not when the page opened
  const [printedAt, setPrintedAt] = useState(() => new Date());
  useEffect(() => {
    const stamp = () => flushSync(() => setPrintedAt(new Date()));
    window.addEventListener("beforeprint", stamp);
    return () => window.removeEventListener("beforeprint", stamp);
  }, []);

  const findings = report.findings ?? [];
  const [shownFindings, moreFindings] = useMemo(() => splitFindings(findings, approved), [findings, approved]);
  const hasFindings = v2 && findings.length > 0;
  const hasKillers = (report.derived?.killers?.length ?? 0) > 0;
  const cards = useMemo(() => edgeCards(report), [report]);
  const edgeFolded = cards.filter((c) => !EDGE_UP_FRONT.includes(c));
  const eq = report.curves?.equity;
  const hasExhibits = (hasHist && !!report.placebo) || !!eq || !!report.curves?.blind || !!report.edge;
  const hasNext = canDoctor || canLive || !claimLeads;
  const hasSpeed = !!report.speed && (report.speed.nexus?.calls ?? 0) > 0;

  // ---- what each exhibit says, from this report's own numbers
  const st = report.stats;
  const e1 = report.verdict?.gates?.find((g) => g.id === "E1");
  const placeboTake =
    st && v2
      ? `Ranked ${ordinal(st.placebo_rank)} of ${st.of} against its AI look-alikes, and beat ${pct0(st.random_percentile)} of random timing${e1 ? ` (the bar is ${pct0(e1.threshold)})` : ""}.`
      : st
        ? `Ranked ${ordinal(st.placebo_rank)} of ${st.of} against its placebo siblings.`
        : undefined;
  // read the series defensively: a malformed curve must not take down the whole dossier (the panel
  // itself is guarded; this takeaway is computed outside that guard)
  const eqSeries = eq && Array.isArray(eq.strategy) ? eq.strategy : null;
  const eqBuy = eq && Array.isArray(eq.buy_hold) ? eq.buy_hold : null;
  const eqLast = eqSeries && eqSeries.length ? eqSeries.length - 1 : -1;
  const equityTake =
    eqSeries && eqBuy && eqLast >= 0 && eqBuy.length > eqLast
      ? `Over the whole history, net of costs: the strategy ${fmtSignedPct(eqSeries[eqLast] - 1, 0)}, buy & hold ${fmtSignedPct(eqBuy[eqLast] - 1, 0)}.`
      : undefined;
  const costs = report.edge?.costs;
  const edgeTake = costs
    ? `Gross Sharpe ${fmtNum(costs.gross_is_sharpe, 2)} becomes ${fmtNum(costs.net_is_sharpe, 2)} after ${fmtNum(costs.assumed_bps_per_side, 0)} bps per side${
        costs.breakeven_status === "above 100 bps"
          ? "; it would survive costs above 100 bps."
          : costs.breakeven_bps_per_side != null
            ? `; it breaks even at ${fmtNum(costs.breakeven_bps_per_side, 1)} bps.`
            : "."
      }`
    : undefined;

  // ---- chapters (only those with something in them), in reading order
  // "Verdict" covers the whole block at the top (stamp, diagnosis, gate scorecard); #verdict itself stays
  // the hero's own anchor for the gate rail and old links
  const chapters: ChapterItem[] = [{ id: "at-a-glance", label: "Verdict" }];
  // the claim panel keeps id="claim" (deep links, the killers' "see the evidence"); its chapter wraps it
  if (claimLeads) chapters.push({ id: "the-claim", label: "The claim" });
  if (hasFindings || hasKillers) chapters.push({ id: "case", label: "The case" });
  if (hasExhibits) chapters.push({ id: "exhibits", label: "Exhibits" });
  if (hasNext) chapters.push({ id: "next", label: "What next" });
  chapters.push({ id: "record", label: "The record" });
  const num = (id: string) => ROMAN[chapters.findIndex((c) => c.id === id)] ?? "";
  let exhibitN = 0;

  return (
    <div
      className={`result paper sheet ${handoff ? "handoff" : ""}`}
      style={{ ["--vcolor" as string]: verdictColor(report.verdict?.code) }}
    >
      <DossierDock trialId={trialId} report={report} onReplay={onReplay} canDoctor={canDoctor} canLive={canLive} chapters={chapters} />
      <div className="print-head" aria-hidden="true">
        <span className="micro">placebo · trial dossier · {trialId}</span>
        <span className="micro">{`${window.location.origin}/trial/${trialId}`}</span>
        <span className="micro">
          printed {printedAt.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
        </span>
      </div>

      <div className="sheet-top" id="at-a-glance">
        <Guard label="verdict">
          <VerdictHero
            report={report}
            trialId={trialId}
            handoff={handoff}
            onReplay={onReplay}
            source={source}
            onOpenEvidence={onOpenEvidence}
            claimCheck={cc}
          />
        </Guard>

        {report.stats && (
          <div id="vitals">
            <Guard label="vital signs">
              <VitalStrip report={report} settled={handoff} />
            </Guard>
          </div>
        )}

        {report.verdict_v2 && report.verdict && report.verdict_v2.code !== report.verdict.code && (
          <p className="lineage-note micro rejudged">
            re-judged under protocol v2.1 (gate E6: at least 30 distinct look-alikes) · under v2 this was{" "}
            {report.verdict_v2.label}
            {report.verdict_v2.diagnosis_title ? ` · ${report.verdict_v2.diagnosis_title}` : ""} · only{" "}
            {report.placebo?.n_distinct ?? "?"} distinct look-alikes survived de-duplication
          </p>
        )}

        {ledger?.parent_trial_id && (
          <p className="lineage-note micro">
            treatment of{" "}
            <Link to={`/trial/${ledger.parent_trial_id}`} className="text-btn">
              trial {ledger.parent_trial_id}
            </Link>{" "}
            · this lineage had already tried {ledger.tries_before} variants and opened the holdout{" "}
            {ledger.holdout_looks_before} time{ledger.holdout_looks_before === 1 ? "" : "s"} — the deflated Sharpe counts
            them (N = {report.stats?.n_trials ?? "?"})
          </p>
        )}
      </div>

      <div className="sheet-body">
        <Contents items={chapters} />

        <div className="chapters">
          {claimLeads && (
            <section className="chapter chapter-claim" id="the-claim" aria-labelledby="the-claim-title">
              <header className="chapter-head">
                <span className="chapter-n" aria-hidden="true">
                  {num("the-claim")}
                </span>
                <h2 id="the-claim-title" className="chapter-title">
                  The claim
                </h2>
                <p className="chapter-lede">
                  The post's own number, against the same rules re-run on this trial's bars. Descriptive: the verdict
                  does not move.
                </p>
              </header>
              {claimPanel}
            </section>
          )}

          {(hasFindings || hasKillers) && (
            <Chapter
              id="case"
              n={num("case")}
              title="The case"
              lede="What the evidence says, as rules over measured numbers, then the six ways a backtest flatters itself."
            >
              {hasFindings && (
                <section className="result-sec" id="findings">
                  <div className="sec-head">
                    <h3 className="micro">what the evidence says</h3>
                    <span className="micro">
                      {findings.length} finding{findings.length === 1 ? "" : "s"} · rules over measured numbers, no model prose
                    </span>
                  </div>
                  <Guard label="findings">
                    <FindingsPanel
                      findings={shownFindings}
                      rxFrom={findings}
                      onTreat={canDoctor ? () => setDoctorKick(Date.now()) : undefined}
                    />
                    {moreFindings.length > 0 && (
                      <Disclosure
                        label={`${moreFindings.length} more finding${moreFindings.length === 1 ? "" : "s"}`}
                        hint={[...new Set(moreFindings.map((f) => (f.severity === "positive" ? "strengths" : "context")))].join(" and ")}
                      >
                        <FindingsPanel findings={moreFindings} />
                      </Disclosure>
                    )}
                  </Guard>
                </section>
              )}

              {hasKillers && (
                <Guard label="six ways a backtest lies">
                  <KillersPanel killers={report.derived!.killers!} onOpenEvidence={onOpenEvidence} />
                </Guard>
              )}
            </Chapter>
          )}

          {hasExhibits && (
            <Chapter
              id="exhibits"
              n={num("exhibits")}
              title="Exhibits"
              lede="The figures the verdict rests on, each with what it shows and how it was measured."
            >
              {hasHist && report.placebo && (
                <Exhibit
                  id="lookalikes"
                  n={++exhibitN}
                  title={v2 ? "The two control arms" : "The placebo group"}
                  takeaway={placeboTake}
                  note={
                    v2 && nulls
                      ? `Active arm: ${fmtInt(report.placebo.n_distinct)} AI-written look-alikes of the same idea. Inert arm: ${fmtInt(nulls.length)} random-timing strategies with the same trade count, holding time and costs. In-sample Sharpe, annualised, after costs.`
                      : `${fmtInt(report.placebo.n_distinct)} distinct placebo siblings. In-sample Sharpe, annualised, after costs.`
                  }
                >
                  <Guard label="control arms">
                    <PlaceboHistogram
                      sharpes={report.placebo.sharpes}
                      candidate={report.stats?.candidate_is_sharpe ?? report.candidate?.is_sharpe ?? null}
                      showHead={false}
                      height={250}
                      nulls={nulls}
                      scores={report.placebo.scores ?? null}
                    />
                  </Guard>
                </Exhibit>
              )}

              {eq && (
                <Exhibit
                  n={++exhibitN}
                  title="Equity against buy & hold"
                  takeaway={equityTake}
                  note="Log scale, net of fees and slippage. The shaded span is the holdout, unseen while the strategy was chosen."
                >
                  <Guard label="equity">
                    <EquityChart report={report} />
                  </Guard>
                </Exhibit>
              )}

              {report.edge && (
                <Exhibit
                  id="edge"
                  n={++exhibitN}
                  title="Edge profile"
                  takeaway={edgeTake}
                  note="What the returns are made of. Calendar-year bars are log-scaled."
                >
                  <Guard label="edge profile">
                    <EdgeProfile report={report} only={EDGE_UP_FRONT} />
                    {edgeFolded.length > 0 && (
                      <Disclosure label="the full edge profile" hint={edgeFolded.join(" · ")}>
                        <EdgeProfile report={report} only={edgeFolded} />
                      </Disclosure>
                    )}
                  </Guard>
                </Exhibit>
              )}

              {report.curves?.blind && (
                <Exhibit
                  id="blind"
                  n={++exhibitN}
                  title="Double-blind test"
                  takeaway="Pick the strategy out of its placebos, drawn over the same in-sample period."
                >
                  <Guard label="double-blind test">
                    <BlindTest report={report} trialId={trialId} />
                  </Guard>
                </Exhibit>
              )}
            </Chapter>
          )}

          {hasNext && (
            <Chapter
              id="next"
              n={num("next")}
              title="What next"
              lede="Treat what the diagnosis found, watch the rules on bars that did not exist yet, or size a position. Nothing here moves the verdict."
            >
              {!claimLeads && claimPanel}

              {canDoctor && (
                <section className="result-sec" id="doctor">
                  <div className="sec-head">
                    <h3 className="micro">strategy doctor · nexus ultra-fast</h3>
                    <span className="micro">targeted treatments, tested honestly</span>
                  </div>
                  <Guard label="strategy doctor">
                    <DoctorPanel trialId={trialId} report={report} autoStart={doctorKick} />
                  </Guard>
                </section>
              )}

              {canLive && (
                <section className="result-sec" id="forward">
                  <div className="sec-head">
                    <h3 className="micro">phase iv · paper forward trial</h3>
                    <span className="micro">the same rules on bars that did not exist yet</span>
                  </div>
                  <Guard label="paper forward trial">
                    <ForwardPanel trialId={trialId} report={report} />
                  </Guard>
                </section>
              )}

              {canLive && (
                <section className="result-sec" id="dosage">
                  <div className="sec-head">
                    <h3 className="micro">if I invest $x</h3>
                    <span className="micro">range of outcomes · sizing · not a recommendation</span>
                  </div>
                  <Guard label="if I invest $x">
                    <DosagePanel trialId={trialId} report={report} />
                  </Guard>
                </section>
              )}
            </Chapter>
          )}

          <Chapter
            id="record"
            n={num("record")}
            title="The record"
            lede="Every number on file: who produced each output and how fast, then the evidence row by row."
          >
            {hasSpeed && (
              <section className="result-sec">
                <div className="sec-head">
                  <h3 className="micro">model speed · fireworks ultra-fast vs standard serving</h3>
                  <span className="micro">who produced the output, and how fast</span>
                </div>
                <Guard label="model speed">
                  <SpeedRace report={report} />
                  <Disclosure label="per-call numbers" hint="claude calls · nexus decode, latency, cache">
                    <SpeedPanel report={report} />
                  </Disclosure>
                </Guard>
              </section>
            )}

            <section className="result-sec" id="evidence">
              <div className="sec-head">
                <h3 className="micro">evidence</h3>
                <span className="micro">every number, on the record</span>
              </div>
              <Guard label="evidence">
                <Evidence report={report} focus={focus} />
              </Guard>
            </section>
          </Chapter>

          <div className="result-foot">
            {onNew ? (
              <button type="button" className="text-btn big" onClick={onNew}>
                ← put another strategy on trial
              </button>
            ) : (
              <Link to="/" className="text-btn big">
                ← put your own strategy on trial
              </Link>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
