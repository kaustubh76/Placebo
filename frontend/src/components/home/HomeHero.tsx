import { useMemo, useRef, useState, type ReactNode } from "react";
import { BOOT_LEDGER } from "../../api";
import { fmtInt, verdictColor, verdictShort } from "../../format";
import type { LedgerTotals, ShowcaseRun } from "../../types";
import { ActionCard } from "../../ui/ActionCard";
import { Button, LinkButton } from "../../ui/Button";
import { emitUi, openPalette } from "../../ui/bus";
import { ControlField, fieldFacts, verdictHex, type FieldData, type FieldMode } from "../../ui/ControlField";
import { IconArrowRight, IconBars, IconBolt, IconDrift, IconPlay, IconSearch, IconSliders } from "../../ui/icons";
import { useMagnet } from "../../ui/magnet";
import { Stat } from "../../ui/PageBar";
import { Segmented } from "../../ui/Segmented";
import { Reveal } from "../motion/Motion";

/** Below this many public trials the ledger is too thin to headline; the fixed line shows instead. */
const MIN_TRIALS = 10;

/** The headline's two lines: the public ledger's own count when the page was served with it. */
export function ledgerHeadline(l = BOOT_LEDGER): { lead: string; tail: string; live: boolean } {
  if (l && l.trials >= MIN_TRIALS && l.no_better >= 0 && l.no_better <= l.trials) {
    return {
      lead: `${fmtInt(l.no_better)} of ${fmtInt(l.trials)} public trials`,
      tail: "ended no better than a placebo.",
      live: true,
    };
  }
  return { lead: "Paste a strategy.", tail: "Watch it face a placebo group.", live: false };
}

/** Stored runs whose placebo group can be drawn: every score real, read from the run's report. */
function drawable(runs: ShowcaseRun[] | null): ShowcaseRun[] {
  return (runs ?? []).filter(
    (r) => !!r.exhibit && r.exhibit.sharpes.length > 0 && r.exhibit.nulls.length > 0 && r.exhibit.candidate != null,
  );
}

/**
 * The home hero: the ledger's own headline and the actions on the left, the launcher console on the right, and
 * behind both the control group of a real stored trial, drawn as dots that drift and swerve around the pointer.
 * One click pours them into that trial's histogram, with the strategy's own score marked.
 */
export function HomeHero({
  console,
  onWatch,
  totals,
  runs,
}: {
  console: ReactNode;
  /** replay a stored trial (no model calls) */
  onWatch?: () => void;
  totals: LedgerTotals | null;
  /** GET /api/showcase runs: their stored placebo scores feed the field */
  runs: ShowcaseRun[] | null;
}) {
  const h = ledgerHeadline();
  const t =
    totals ??
    (BOOT_LEDGER
      ? {
          trials: BOOT_LEDGER.trials,
          approved: BOOT_LEDGER.approved,
          no_better_than_placebo: BOOT_LEDGER.no_better,
          failed_safety: BOOT_LEDGER.failed_safety,
          untrialable: 0,
        }
      : null);

  const fieldRuns = useMemo(() => drawable(runs), [runs]);
  const [pick, setPick] = useState<string | null>(null);
  // the headline's own story first: a strategy that ended no better than its placebos
  const run =
    fieldRuns.find((r) => r.trial_id === pick) ??
    fieldRuns.find((r) => r.verdict === "NO_BETTER_THAN_PLACEBO") ??
    fieldRuns[0] ??
    null;
  const data = useMemo<FieldData | null>(
    () => (run?.exhibit ? { ai: run.exhibit.sharpes, nulls: run.exhibit.nulls, candidate: run.exhibit.candidate } : null),
    [run],
  );
  const facts = data ? fieldFacts(data) : null;
  const [mode, setMode] = useState<FieldMode>("drift");
  const toggle = () => setMode((m) => (m === "drift" ? "histogram" : "drift"));
  const band = useRef<HTMLDivElement>(null);
  const m1 = useMagnet<HTMLButtonElement & HTMLAnchorElement>(4);
  const m2 = useMagnet<HTMLButtonElement & HTMLAnchorElement>(4);
  const m3 = useMagnet<HTMLButtonElement & HTMLAnchorElement>(4);

  return (
    <div className="hh-stage">
      <ControlField
        className="hh-field"
        data={data}
        mode={mode}
        tone={verdictHex(run?.verdict)}
        plotRef={band}
        plotInset={{ top: 30, right: 22, bottom: 30, left: 22 }}
        bandBias={0.55}
      />
      <div className="hh">
        <div className="hh-l">
          <Reveal>
            <span className="pbar-kicker">A control group for trading strategies</span>
          </Reveal>
          <Reveal delay={0.06}>
            <h1 className="hh-title">
              {h.lead} <span>{h.tail}</span>
            </h1>
          </Reveal>
          <Reveal delay={0.12}>
            <p className="hh-sub">
              Each strategy faces 128 AI-written look-alikes and 256 random-timing twins, six pre-registered gates, and
              gets a stamped verdict in about a minute.
            </p>
          </Reveal>
          <Reveal delay={0.18} className="hh-acts">
            <ActionCard
              ref={m1}
              tone="accent"
              icon={<IconSliders />}
              title="Put a strategy on trial"
              sub="Strategy-language rules, or a classic"
              onClick={() => emitUi("focus-launcher")}
            />
            {onWatch && (
              <ActionCard
                ref={m2}
                icon={<IconPlay />}
                title="Watch a real trial"
                sub="A stored run, replayed at speed"
                tip="Replays a stored trial: no model calls"
                onClick={onWatch}
              />
            )}
            <ActionCard ref={m3} icon={<IconBolt />} title="Race Ultra-fast" sub="Same model, two servings" to="/speed" />
          </Reveal>
          {t && t.trials > 0 && (
            <Reveal delay={0.24} className="hh-stats">
              <Stat s={{ key: "a", label: "approved", value: fmtInt(t.approved), tone: verdictColor("APPROVED"), to: "/scoreboard?v=approved", tip: "Open the approved trials in the ledger" }} />
              <Stat
                s={{
                  key: "n",
                  label: "no better than placebo",
                  value: fmtInt(t.no_better_than_placebo),
                  tone: verdictColor("NO_BETTER_THAN_PLACEBO"),
                  to: "/scoreboard?v=no-better",
                  tip: "Open them in the ledger",
                }}
              />
              <Stat
                s={{
                  key: "s",
                  label: "failed safety",
                  value: fmtInt(t.failed_safety),
                  tone: verdictColor("FAILED_SAFETY"),
                  to: "/scoreboard?v=failed-safety",
                  tip: "Strategies caught reading the future",
                }}
              />
              <button type="button" className="hh-search" onClick={openPalette}>
                <IconSearch />
                <span>Search the ledger</span>
                <kbd className="kbd">⌘K</kbd>
              </button>
            </Reveal>
          )}
        </div>
        <Reveal delay={0.1} className="hh-r">
          {console}
        </Reveal>
      </div>
      <div className={`lf-band ${mode === "histogram" ? "is-hist" : ""}`}>
        {run && data ? (
          <div className="lf-cap">
            <span className="lf-k">The control group, drawn</span>
            {fieldRuns.length > 1 && (
              <Segmented
                size="sm"
                label="Whose placebo group"
                value={run.trial_id}
                onChange={(v) => setPick(v)}
                options={fieldRuns.map((r) => ({
                  value: r.trial_id,
                  label: r.name,
                  tone: verdictColor(r.verdict),
                  tip: `${verdictShort(r.verdict)} · trial ${r.trial_id}`,
                }))}
              />
            )}
            <Button
              size="sm"
              variant={mode === "histogram" ? "secondary" : "primary"}
              pressed={mode === "histogram"}
              icon={mode === "histogram" ? <IconDrift /> : <IconBars />}
              onClick={toggle}
            >
              {mode === "histogram" ? "Let them drift" : "Show as histogram"}
            </Button>
            <LinkButton to={`/trial/${run.trial_id}`} size="sm" variant="ghost" iconRight={<IconArrowRight />}>
              Open the trial
            </LinkButton>
            <span className="lf-facts">
              <b style={{ color: verdictColor(run.verdict) }}>{verdictShort(run.verdict)}</b>
              {" · "}
              {data.ai.length} AI look-alikes · {data.nulls.length} random-timing twins
              {facts && (
                <>
                  {" · "}ranks {facts.rank} of {facts.of}
                  {facts.beatsRandomPct != null && <>, beats {facts.beatsRandomPct}% of random timing</>}
                </>
              )}
            </span>
            <p className="sr-only" aria-live="polite">
              {mode === "histogram" ? "Shown as a histogram. " : ""}
              The placebo group of {run.name}, trial {run.trial_id}: {data.ai.length} AI-written look-alikes and{" "}
              {data.nulls.length} random-timing strategies.
              {facts &&
                ` The strategy's Sharpe ratio ranks ${facts.rank} of ${facts.of} against the look-alikes${
                  facts.beatsRandomPct != null ? ` and beats ${facts.beatsRandomPct}% of random timing` : ""
                }.`}
            </p>
          </div>
        ) : (
          <div className="lf-cap lf-cap-wait" aria-hidden="true">
            <span className="lf-k">The control group, drawn</span>
          </div>
        )}
        {/* clicking the field itself flips it too; the button above is the accessible control */}
        <div className="lf-plot" ref={band} onClick={toggle} aria-hidden="true" />
      </div>
    </div>
  );
}
