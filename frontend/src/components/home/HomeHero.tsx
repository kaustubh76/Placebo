import { BOOT_LEDGER } from "../../api";
import { fmtInt } from "../../format";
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

export function HomeHero() {
  const h = ledgerHeadline();
  return (
    <div className="idle-hero hm-hero">
      <Reveal>
        <span className="hm-eyebrow">A control group for trading strategies</span>
      </Reveal>
      <Reveal delay={0.08}>
        <h1 className="idle-title hm-title">
          {h.lead}
          <br />
          <span>{h.tail}</span>
        </h1>
      </Reveal>
      <Reveal delay={0.16}>
        <p className="hm-sub">
          {h.live ? "Paste yours. It faces" : "Each one faces"} AI-written look-alikes and random timing with the
          same exposure, six pre-registered gates, and a stamped verdict in about a minute.
        </p>
      </Reveal>
    </div>
  );
}
