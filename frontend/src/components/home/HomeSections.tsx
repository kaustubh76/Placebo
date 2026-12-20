import type { ReactNode } from "react";
import { BOOT_LEDGER } from "../../api";
import { fmtInt, verdictColor, verdictSentence } from "../../format";
import { Link } from "../../router";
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

/** "How a trial works", told with three stored trials — never an illustration. */
export function TrialSteps({ runs, onReplay }: { runs: ShowcaseRun[] | null; onReplay: (trialId: string) => void }) {
  if (runs === null) {
    return (
      <section className="hm-sec hm-steps" aria-busy="true" aria-label="Three trials from the ledger">
        <SecHead eyebrow="How a trial works" title="Three trials from the ledger" />
        {[0, 1, 2].map((i) => (
          <div key={i} className={`hm-step ${i % 2 ? "flip" : ""}`} aria-hidden="true">
            <div className="hm-step-text">
              <span className="hm-skel-line w40" />
              <span className="hm-skel-line w80 tall" />
              <span className="hm-skel-line w90" />
              <span className="hm-skel-line w70" />
            </div>
            <div className="plate-skel" />
          </div>
        ))}
      </section>
    );
  }
  const steps = stepsFrom(runs);
  if (!steps.length) return null;
  return (
    <section className="hm-sec hm-steps" aria-labelledby="hm-steps-title">
      <SecHead
        id="hm-steps-title"
        eyebrow="How a trial works"
        title="Three trials from the ledger"
        lede="Real runs, stored with every number they were judged on. Replay any of them, sped up, or open its dossier."
      />
      {steps.map((s, i) => (
        <div key={s.key} className={`hm-step ${i % 2 ? "flip" : ""}`}>
          <div className="hm-step-text">
            <span className="hm-step-kicker">
              <b>{String(i + 1).padStart(2, "0")}</b> {s.kicker}
            </span>
            <h3 className="hm-step-title">{s.title}</h3>
            <div className="hm-step-body">{s.body}</div>
            <div className="hm-step-actions">
              <button type="button" className="hm-btn" onClick={() => onReplay(s.run.trial_id)}>
                <span aria-hidden="true">▶</span> Replay the trial
              </button>
              <Link to={`/trial/${s.run.trial_id}`} className="hm-link">
                Open the dossier <span aria-hidden="true">→</span>
              </Link>
            </div>
          </div>
          <div className="hm-step-plate">{s.plate}</div>
        </div>
      ))}
    </section>
  );
}

function SecHead({ id, eyebrow, title, lede }: { id?: string; eyebrow: string; title: string; lede?: ReactNode }) {
  return (
    <header className="hm-sec-head">
      <span className="hm-eyebrow">{eyebrow}</span>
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
}: {
  claims: ShowcaseClaim[] | null;
  /** "Paste its rules…" (translation on) or "See one put on trial" (hosted) */
  cta: ReactNode;
}) {
  if (claims !== null && claims.length === 0) return null;
  return (
    <section className="hm-sec hm-claims" aria-labelledby="hm-claims-title" aria-busy={claims === null}>
      <SecHead
        id="hm-claims-title"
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
            </tr>
          </thead>
          <tbody>
            {claims === null
              ? [0, 1, 2].map((i) => (
                  <tr key={i} className="claims-skel" aria-hidden="true">
                    <td colSpan={4}>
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
        eyebrow="The ledger"
        title="Every public trial stays on the record."
        lede="Each public trial keeps its full report, an evidence fingerprint, and a recording you can replay."
      />
      {t && t.trials > 0 ? (
        <dl className="ledger-totals">
          {cells.map(([code, n, label]) => (
            <div key={code} style={code === "all" ? undefined : { ["--vcolor" as string]: verdictColor(code) }}>
              <dd>{fmtInt(n)}</dd>
              <dt>
                {code !== "all" && <i aria-hidden="true" />}
                {label}
              </dt>
            </div>
          ))}
        </dl>
      ) : (
        <p className="hm-empty">No public trials yet. The first one you file publicly opens the ledger.</p>
      )}
      <div className="hm-docket">
        <DocketTicker refreshKey={refreshKey} />
      </div>
      <p className="hm-links">
        <Link to="/scoreboard" className="hm-link">
          Open the full ledger <span aria-hidden="true">→</span>
        </Link>
        <Link to="/library" className="hm-link">
          Start from a pre-registered classic <span aria-hidden="true">→</span>
        </Link>
      </p>
    </section>
  );
}
