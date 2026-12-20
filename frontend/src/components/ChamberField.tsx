// The control group behind the live chamber. It follows what is on stage (the director's phase), not the event
// stream: a dim drift through intake, safety, translation and fidelity; from the placebo group on, a violet dot is
// born for each look-alike score as it streams in and pours into a histogram along the chamber's floor; with
// random timing the 256 twins join (a live run gets their scores only with its report, so until then they drift
// unplaced); the strategy's marker lights in the verdict's colour. Rendered through a portal into the app root,
// behind the page, so the route's slide-in never moves it; hidden in print by living.css.
import { useMemo } from "react";
import { createPortal } from "react-dom";
import { known } from "../flow";
import { PHASE_ORDER, type PhaseName } from "../format";
import type { TrialRun } from "../trialState";
import { ControlField, verdictHex, type FieldData } from "../ui/ControlField";

const at = (shown: PhaseName | null, phase: PhaseName) =>
  shown !== null && PHASE_ORDER.indexOf(shown) >= PHASE_ORDER.indexOf(phase);

export function ChamberField({ run, shown }: { run: TrialRun; shown: PhaseName | null }) {
  const placebo = at(shown, "placebo");
  const timing = at(shown, "backtest");
  const rep = known(run);
  const ai = useMemo(() => {
    if (!placebo) return [];
    const streamed = run.siblings.map((s) => s.sharpe).filter((v) => Number.isFinite(v));
    return streamed.length ? streamed : (run.report?.placebo?.sharpes ?? []).filter((v) => Number.isFinite(v));
  }, [placebo, run.siblings, run.report]);
  const nulls = useMemo(() => (timing ? (rep?.random_null?.sharpes ?? []).filter((v) => Number.isFinite(v)) : []), [timing, rep]);
  const candidate = placebo ? (run.candidateSharpe ?? rep?.stats?.candidate_is_sharpe ?? null) : null;
  const data = useMemo<FieldData>(
    () => ({ ai, nulls, pendingNulls: timing && !nulls.length ? 256 : 0, candidate }),
    [ai, nulls, timing, candidate],
  );
  const tone = shown === "verdict" && run.verdictEvent ? verdictHex(run.verdictEvent.verdict) : "#f3f1fb";
  const host = typeof document !== "undefined" ? document.querySelector(".app") : null;
  if (!host) return null;
  return createPortal(
    <div className="lf-stage" aria-hidden="true">
      <ControlField
        data={data}
        mode={placebo ? "histogram" : "drift"}
        tone={tone}
        plotFrac={{ left: 0.05, right: 0.95, top: 0.8, bottom: 0.965 }}
        bandBias={0.55}
        intensity={placebo ? 0.58 : 0.3}
      />
    </div>,
    host,
  );
}
