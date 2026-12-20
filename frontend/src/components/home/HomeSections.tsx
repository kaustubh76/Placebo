import { useState } from "react";
import type { ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { BOOT_LEDGER } from "../../api";
import { fmtInt, verdictColor, verdictSentence } from "../../format";
import { Link } from "../../router";
import { Button, LinkButton } from "../../ui/Button";
import { IconArrowRight, IconChevronDown, IconLayers, IconPlay } from "../../ui/icons";
import { Stat } from "../../ui/PageBar";
import { Tabs, tabPanelProps } from "../../ui/Segmented";
import type { LedgerTotals, ShowcaseClaim, ShowcaseRun } from "../../types";
import { claimedValue, metricLabel, pp } from "../ClaimPanels";
import { DocketTicker } from "../DocketTicker";
import { GatesPlate, PlaceboPlate, SafetyPlate, marketOf } from "./PaperExhibit";

// ============================================================================ three real trials
interface Step {
  key: string;
  kicker: string;
  title: string;
  body: ReactNode;
  plate: ReactNode;
  run: ShowcaseRun;
}

function claimSentence(run: ShowcaseRun): string | null {
  const c = run.claim;
  if (!c?.metric || c.value == null) return null;
  const claimed = `${claimedValue(c.metric, c.value)} ${metricLabel(c.metric)}`;
  const net = c.metric === "total_return_pct" ? run.figures?.net_total_return_pct : null;
  return net != null
    ? `This one came from a post that claimed ${claimed}. On ${marketOf(run.asset, run.timeframe)}, with next-bar fills and real costs, the same rules returned ${pp(net)}.`
    : `This one came from a post that claimed ${claimed}.`;
}

function stepsFrom(runs: ShowcaseRun[]): Step[] {
  const steps: Step[] = [];
  const placebo =
    runs.find((r) => r.verdict === "NO_BETTER_THAN_PLACEBO" && r.exhibit) ??
    runs.find((r) => r.exhibit && r.verdict !== "APPROVED");
  const approved = runs.find((r) => r.verdict === "APPROVED" && (r.figures?.gates?.length ?? 0) > 0);
  const safety = runs.find((r) => r.verdict === "FAILED_SAFETY" && r.figures?.safety);
  if (placebo) {
    const claim = claimSentence(placebo);
    steps.push({
      key: "placebo",
      kicker: "Two placebo groups",
      title: "A strategy has to beat its own placebos.",
      body: (
        <>
          <p>
            An AI writes up to 128 look-alike strategies from the same idea, and PLACEBO draws 256 random-timing
            strategies with the same trade count, holding time and costs. Your rules are ranked against both.
          </p>
          {claim && <p className="hm-step-claim">{claim}</p>}
        </>
      ),
      plate: null,
      run: placebo,
    });
  }
  if (approved) {
    steps.push({
      key: "gates",
      kicker: "Six pre-registered gates",
      title: "Approval takes all six.",
      body: (
        <p>
          Timing skill, surviving selection, the unseen holdout, enough trades, a robust idea, enough look-alikes. The
          bars are fixed before a trial starts; miss any one and the verdict is No better than placebo.
        </p>
      ),
      plate: null,
      run: approved,
    });
  }
  if (safety) {
    steps.push({
      key: "safety",
      kicker: "Safety first",
      title: "Some never reach the placebo.",
      body: (
        <p>
          Before anything is scored, the code is run again with future bars hidden and shuffled, and read for fills on
          the bar that produced the signal. A strategy that reads the future stops here.
        </p>
      ),
      plate: null,
      run: safety,
    });
  }
  const exhibits = ["Exhibit A", "Exhibit B", "Exhibit C"];
  return steps.map((s, i) => ({
    ...s,
    plate:
      s.key === "placebo" ? (
        <PlaceboPlate run={s.run} kicker={exhibits[i]} />
      ) : s.key === "gates" ? (
        <GatesPlate run={s.run} kicker={exhibits[i]} />
      ) : (
        <SafetyPlate run={s.run} kicker={exhibits[i]} />
      ),
  }));
}

/** "How a trial works", told with three stored trials — never an illustration. One exhibit at a time,
 *  switched with tabs (or ← →), each with its own Replay and Open. */
export function TrialSteps({ runs, onReplay }: { runs: ShowcaseRun[] | null; onReplay: (trialId: string) => void }) {
  const [tab, setTab] = useState<string>("");
  const reduce = useReducedMotion();
  if (runs === null) {
    return (
      <section className="hm-sec hm-deck" aria-busy="true" aria-label="Three trials from the ledger">
        <SecHead n="01" eyebrow="How a trial works" title="Three trials from the ledger" />
        <div className="deck mod deck-skel" aria-hidden="true">
          <div className="sk deck-skel-tabs" />
          <div className="deck-body">
            <div className="deck-text">
              <span className="hm-skel-line w40" />
              <span className="hm-skel-line w80 tall" />
              <span className="hm-skel-line w90" />
            </div>
            <div className="plate-skel" />
          </div>
        </div>
      </section>
    );
  }
  const steps = stepsFrom(runs);
  if (!steps.length) return null;
  const i = Math.max(0, steps.findIndex((x) => x.key === tab));
  const cur = steps[i];
  const go = (d: number) => setTab(steps[(i + d + steps.length) % steps.length].key);
  return (
    <section className="hm-sec hm-deck" aria-labelledby="hm-steps-title">
      <SecHead
        id="hm-steps-title"
        n="01"
        eyebrow="How a trial works"
        title="Three trials from the ledger"
        lede="Real runs, stored with every number they were judged on."
      />
      <div className="deck mod">
        <div className="deck-top">
          <Tabs
            id="deck"
            label="Exhibits"
            value={cur.key}
            onChange={setTab}
            tabs={steps.map((x, k) => ({ value: x.key, label: `${String(k + 1).padStart(2, "0")} · ${x.kicker}` }))}
          />
          <div className="deck-nav">
            <Button variant="ghost" size="sm" iconOnly icon={<IconChevronDown style={{ transform: "rotate(90deg)" }} />} label="Previous exhibit" onClick={() => go(-1)} />
            <Button variant="ghost" size="sm" iconOnly icon={<IconChevronDown style={{ transform: "rotate(-90deg)" }} />} label="Next exhibit" onClick={() => go(1)} />
          </div>
        </div>
        <div className="deck-body" {...tabPanelProps("deck", cur.key)}>
          <div className="deck-text">
            <h3 className="hm-step-title">{cur.title}</h3>
            <div className="hm-step-body">{cur.body}</div>
            <div className="hm-step-actions">
              <Button variant="primary" icon={<IconPlay />} onClick={() => onReplay(cur.run.trial_id)} tip="A replay of the stored run, sped up: no model calls">
                Replay this trial
              </Button>
              <LinkButton to={`/trial/${cur.run.trial_id}`} variant="secondary" iconRight={<IconArrowRight />}>
                Open the dossier
              </LinkButton>
            </div>
          </div>
          <div className="deck-plate">
            <AnimatePresence mode="wait" initial={false}>
              <motion.div
                key={cur.key}
                initial={reduce ? { opacity: 0 } : { opacity: 0, y: 10, rotate: -0.4 }}
                animate={{ opacity: 1, y: 0, rotate: 0 }}
                exit={reduce ? { opacity: 0 } : { opacity: 0, y: -6 }}
                transition={{ duration: reduce ? 0 : 0.28, ease: [0.16, 1, 0.3, 1] }}
              >
                {cur.plate}
              </motion.div>
            </AnimatePresence>
          </div>
        </div>
      </div>
    </section>
  );
}

/** A home section's head: a lit index and its label on a rule, then the title with its one-line summary beside it
 *  (stacked on narrow screens). Shared with the speed band (SpeedBand.tsx) through SecMark. */
export function SecMark({ n, eyebrow }: { n: string; eyebrow: string }) {
  return (
    <span className="hm-sec-mark">
      <span className="hm-sec-n" aria-hidden="true">
        {n}
      </span>
      <span className="hm-eyebrow">{eyebrow}</span>
      <i className="hm-sec-rule" aria-hidden="true" />
    </span>
  );
}

function SecHead({ id, n, eyebrow, title, lede }: { id?: string; n: string; eyebrow: string; title: string; lede?: ReactNode }) {
  return (
    <header className="hm-sec-head">
      <SecMark n={n} eyebrow={eyebrow} />
      <h2 id={id} className="hm-sec-title">
        {title}
      </h2>
      {lede && <p className="hm-sec-lede">{lede}</p>}
    </header>
  );
}

// ============================================================================ claims from posts
const noteOf = (n?: string | null) => (n ? n.replace(/^a reel:\s*/i, "").trim() : "");

export function ClaimsTable({
  claims,
  cta,
  onReplay,
}: {
  claims: ShowcaseClaim[] | null;
  /** "Paste its rules…" (translation on) or "See one put on trial" (hosted) */
  cta: ReactNode;
  onReplay: (trialId: string) => void;
}) {
  if (claims !== null && claims.length === 0) return null;
  return (
    <section className="hm-sec hm-claims" aria-labelledby="hm-claims-title" aria-busy={claims === null}>
      <SecHead
        id="hm-claims-title"
        n="03"
        eyebrow="Claim on trial"
        title="Saw a backtest in a post?"
        lede="Paste its rules and the number it claimed. PLACEBO runs the same rules with next-bar fills and real costs, then puts them on trial."
      />
      <div className="paper register">
        <table className="claims-tbl">
          <caption className="sr-only">Claims from strategy posts, and what their trials found</caption>
          <thead>
            <tr>
              <th scope="col">The post claimed</th>
              <th scope="col">Tested on</th>
              <th scope="col">What the trial found</th>
              <th scope="col">Verdict</th>
              <th scope="col">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {claims === null
              ? [0, 1, 2].map((i) => (
                  <tr key={i} className="claims-skel" aria-hidden="true">
                    <td colSpan={5}>
                      <span className="hm-skel-line w70 ink" />
                    </td>
                  </tr>
                ))
              : claims.map((c) => (
                  <tr key={c.trial_id}>
                    <td>
                      <Link to={`/trial/${c.trial_id}`} className="ct-claim">
                        <b>{c.claim.value != null ? claimedValue(c.claim.metric, c.claim.value) : "—"}</b>{" "}
                        {metricLabel(c.claim.metric)}
                      </Link>
                      <span className="ct-name">{c.name}</span>
                      {noteOf(c.claim.note) && <span className="ct-sub">{noteOf(c.claim.note)}</span>}
                    </td>
                    <td className="ct-mkt">{marketOf(c.asset, c.timeframe)}</td>
                    <td>
                      {c.net_total_return_pct != null && (
                        <b className={`ct-net ${c.net_total_return_pct < 0 ? "bad" : ""}`}>
                          {pp(c.net_total_return_pct)} after costs
                        </b>
                      )}
                      <span className="ct-sub">{c.diagnosis ?? "—"}</span>
                    </td>
                    <td>
                      <span className="ct-verdict" style={{ ["--vcolor" as string]: verdictColor(c.verdict) }}>
                        {verdictSentence(c.verdict)}
                      </span>
                    </td>
                    <td className="ct-act">
                      <Button size="sm" variant="ghost" iconOnly icon={<IconPlay />} label={`Replay the trial of ${c.name}`} onClick={() => onReplay(c.trial_id)} />
                      <LinkButton to={`/trial/${c.trial_id}`} size="sm" variant="ghost" iconOnly icon={<IconArrowRight />} label={`Open the dossier of ${c.name}`} />
                    </td>
                  </tr>
                ))}
          </tbody>
        </table>
      </div>
      <div className="hm-sec-cta">{cta}</div>
    </section>
  );
}

// ============================================================================ the ledger
function totalsFromBoot(): LedgerTotals | null {
  const b = BOOT_LEDGER;
  if (!b) return null;
  const known = b.no_better + b.approved + b.failed_safety;
  return {
    trials: b.trials,
    approved: b.approved,
    no_better_than_placebo: b.no_better,
    failed_safety: b.failed_safety,
    untrialable: Math.max(0, b.trials - known),
  };
}

export function LedgerSection({ totals, refreshKey }: { totals: LedgerTotals | null; refreshKey: number }) {
  const t = totals ?? totalsFromBoot();
  const cells: [string, number, string][] = t
    ? [
        ["all", t.trials, t.trials === 1 ? "public trial" : "public trials"],
        ["APPROVED", t.approved, "approved"],
        ["NO_BETTER_THAN_PLACEBO", t.no_better_than_placebo, "no better than placebo"],
        ["FAILED_SAFETY", t.failed_safety, "failed safety"],
        ...(t.untrialable > 0 ? ([["UNTRIALABLE", t.untrialable, "untrialable"]] as [string, number, string][]) : []),
      ]
    : [];
  return (
    <section className="hm-sec hm-ledger" aria-labelledby="hm-ledger-title">
      <SecHead
        id="hm-ledger-title"
        n="04"
        eyebrow="The ledger"
        title="Every public trial stays on the record."
        lede="Each public trial keeps its full report, an evidence fingerprint, and a recording you can replay."
      />
      {t && t.trials > 0 ? (
        <div className="hm-ledger-stats" role="group" aria-label="The ledger, by verdict">
          {cells.map(([code, n, label]) => (
            <Stat
              key={code}
              s={{
                key: code,
                label,
                value: fmtInt(n),
                tone: code === "all" ? undefined : verdictColor(code),
                to:
                  code === "all"
                    ? "/scoreboard"
                    : `/scoreboard?v=${code === "APPROVED" ? "approved" : code === "FAILED_SAFETY" ? "failed-safety" : code === "UNTRIALABLE" ? "untrialable" : "no-better"}`,
                tip: "Open these trials in the ledger",
              }}
            />
          ))}
        </div>
      ) : (
        <p className="hm-empty">No public trials yet. The first one you file publicly opens the ledger.</p>
      )}
      <div className="hm-docket">
        <DocketTicker refreshKey={refreshKey} />
      </div>
      <div className="hm-ledger-actions">
        <LinkButton to="/scoreboard" variant="primary" iconRight={<IconArrowRight />}>
          Open the full ledger
        </LinkButton>
        <LinkButton to="/library" variant="secondary" icon={<IconLayers />}>
          Pre-registered classics
        </LinkButton>
      </div>
    </section>
  );
}
