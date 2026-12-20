import type { ReactNode } from "react";
import { BOOT_LEDGER } from "../../api";
import { fmtInt, verdictColor } from "../../format";
import type { LedgerTotals } from "../../types";
import { Button, LinkButton } from "../../ui/Button";
import { emitUi, openPalette } from "../../ui/bus";
import { IconBolt, IconPlay, IconSearch } from "../../ui/icons";
import { Stat } from "../../ui/PageBar";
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

/** The home hero: the ledger's own headline and the actions on the left, the launcher console on the right. */
export function HomeHero({
  console,
  onWatch,
  totals,
}: {
  console: ReactNode;
  /** replay a stored trial (no model calls) */
  onWatch?: () => void;
  totals: LedgerTotals | null;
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
  return (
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
            Each strategy faces 128 AI-written look-alikes and 256 random-timing twins, six pre-registered gates, and gets a
            stamped verdict in about a minute.
          </p>
        </Reveal>
        <Reveal delay={0.18} className="hh-actions">
          <Button variant="primary" size="lg" icon={<IconPlay />} onClick={() => emitUi("focus-launcher")}>
            Put a strategy on trial
          </Button>
          {onWatch && (
            <Button variant="secondary" size="lg" onClick={onWatch} tip="Replays a stored trial at speed: no model calls">
              Watch a real trial
            </Button>
          )}
          <LinkButton to="/speed" variant="ghost" size="lg" icon={<IconBolt />}>
            Ultra-fast race
          </LinkButton>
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
  );
}
