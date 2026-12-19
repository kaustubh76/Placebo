import { useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { useHashLanding } from "../hooks";
import { Link } from "../router";
import type { TrialReport } from "../types";
import { DoctorPanel } from "./DoctorPanel";
import { DosagePanel } from "./DosagePanel";
import { Evidence } from "./Evidence";
import { ForwardPanel } from "./ForwardPanel";
import { PlaceboHistogram } from "./PlaceboHistogram";
import { SpeedPanel } from "./ReportPanels";
import { SpeedRace } from "./SpeedRace";
import { Disclosure } from "./Disclosure";
import { Guard } from "./ErrorBoundary";
import { BlindTest, EdgeProfile, EquityChart, FindingsPanel } from "./V2Panels";
import { ClaimPanel, KillersPanel, filedClaim, useClaimCheck } from "./ClaimPanels";
import { VerdictHero } from "./VerdictHero";
import { VitalStrip } from "./VitalStrip";

export function ResultView({
  report,
  trialId,
  demo,
  onNew,
  handoff,
  onReplay,
  focus,
  source,
  onOpenEvidence,
}: {
  report: TrialReport;
  trialId: string;
  demo?: boolean;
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
  const isDemo = !!demo || trialId.startsWith("demo-");
  const v2 = !!report.verdict?.gates?.length;
  const hasStrategy = !!report.translation?.strategy && !!report.stats;
  const canDoctor = !isDemo && v2 && hasStrategy;
  const canLive = !isDemo && hasStrategy;
  const nulls = v2 ? report.random_null?.sharpes ?? null : null;
  const ledger = report.ledger;
  // one claim check per report view: the hero strip and the claim panel share it
  const cc = useClaimCheck(report, trialId, isDemo);
  // filed with a post's claim: answer it first; otherwise a compact panel lower down
  const claimLeads = !!filedClaim(report);
  const claimPanel = (
    <Guard label="claim on trial">
      <ClaimPanel report={report} demo={isDemo} cc={cc} variant={claimLeads ? "lead" : "compact"} />
    </Guard>
  );
  // the print header's timestamp is taken at the moment of printing, not when the page opened
  const [printedAt, setPrintedAt] = useState(() => new Date());
  useEffect(() => {
    const stamp = () => flushSync(() => setPrintedAt(new Date()));
    window.addEventListener("beforeprint", stamp);
    return () => window.removeEventListener("beforeprint", stamp);
  }, []);
  return (
    <div className={`result ${handoff ? "handoff" : ""}`}>
      <div className="print-head" aria-hidden="true">
        <span className="micro">placebo · trial dossier · {trialId}</span>
        <span className="micro">
          {isDemo ? "preview state · no model calls" : `${window.location.origin}/trial/${trialId}`}
        </span>
        <span className="micro">
          printed {printedAt.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
        </span>
      </div>
      <Guard label="verdict">
        <VerdictHero
          report={report}
          trialId={trialId}
          demo={demo}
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

      {claimLeads && claimPanel}

      {v2 && (report.findings?.length ?? 0) > 0 && (
        <section className="result-sec" id="findings">
          <div className="sec-head">
            <h2 className="micro">what the evidence says</h2>
            <span className="micro">{report.findings!.length} findings · rules over measured numbers, no model prose</span>
          </div>
          <Guard label="findings">
            <FindingsPanel findings={report.findings!} onTreat={canDoctor ? () => setDoctorKick(Date.now()) : undefined} />
          </Guard>
        </section>
      )}

      {(report.derived?.killers?.length ?? 0) > 0 && (
        <Guard label="six ways a backtest lies">
          <KillersPanel killers={report.derived!.killers!} onOpenEvidence={onOpenEvidence} />
        </Guard>
      )}

      {hasHist && report.placebo && (
        <section className="result-sec" id="lookalikes">
          <div className="sec-head">
            <h2 className="micro">{v2 ? "two control arms" : "placebo group"}</h2>
            <span className="micro">
              {v2 && nulls
                ? `${report.placebo.n_distinct} AI look-alikes (active) · ${nulls.length} random-timing strategies (inert)`
                : `${report.placebo.n_distinct} distinct siblings`}
            </span>
          </div>
          <Guard label="control arms">
            <PlaceboHistogram
              sharpes={report.placebo.sharpes}
              candidate={report.stats?.candidate_is_sharpe ?? report.candidate?.is_sharpe ?? null}
              showHead={false}
              height={250}
              nulls={nulls}
            />
          </Guard>
        </section>
      )}

      {report.curves?.equity && (
        <section className="result-sec">
          <div className="sec-head">
            <h2 className="micro">equity</h2>
            <span className="micro">full history · the unseen holdout is shaded</span>
          </div>
          <Guard label="equity">
            <EquityChart report={report} />
          </Guard>
        </section>
      )}

      {report.curves?.blind && !isDemo && (
        <section className="result-sec" id="blind">
          <div className="sec-head">
            <h2 className="micro">double-blind test</h2>
            <span className="micro">can you spot your strategy among its placebos?</span>
          </div>
          <Guard label="double-blind test">
            <BlindTest report={report} trialId={trialId} />
          </Guard>
        </section>
      )}

      {report.edge && (
        <section className="result-sec" id="edge">
          <div className="sec-head">
            <h2 className="micro">edge profile</h2>
            <span className="micro">what the returns are made of</span>
          </div>
          <Guard label="edge profile">
            <EdgeProfile report={report} />
          </Guard>
        </section>
      )}

      {!claimLeads && claimPanel}

      {canDoctor && (
        <section className="result-sec" id="doctor">
          <div className="sec-head">
            <h2 className="micro">strategy doctor · nexus ultra-fast</h2>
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
            <h2 className="micro">phase iv · paper forward trial</h2>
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
            <h2 className="micro">if I invest $x</h2>
            <span className="micro">range of outcomes · sizing · not a recommendation</span>
          </div>
          <Guard label="if I invest $x">
            <DosagePanel trialId={trialId} report={report} />
          </Guard>
        </section>
      )}

      {report.speed && (report.speed.nexus?.calls ?? 0) > 0 && (
        <section className="result-sec">
          <div className="sec-head">
            <h2 className="micro">model speed · nexus ultra-fast vs claude</h2>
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

      <section className="result-sec">
        <div className="sec-head">
          <h2 className="micro">evidence</h2>
          <span className="micro">every number, on the record</span>
        </div>
        <Guard label="evidence">
          <Evidence report={report} focus={focus} />
        </Guard>
      </section>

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
  );
}
