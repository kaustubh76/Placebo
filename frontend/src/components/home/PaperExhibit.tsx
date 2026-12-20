import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { gateDigits } from "../../flow";
import { fmtDay, fmtNum, safetyRuleWords, verdictColor } from "../../format";
import type { ShowcaseGate, ShowcaseRun } from "../../types";
import { claimedValue, metricLabel, pp } from "../ClaimPanels";
import { InkStamp } from "../dossier/InkStamp";
import { PlaceboHistogram } from "../PlaceboHistogram";

/** "BTC 1h" from "BTCUSDT", "1h". */
export const marketOf = (asset: string, tf: string) => `${asset.replace(/USDT$/, "")} ${tf}`.trim();

export function ordinal(n: number): string {
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

const pct0 = (x: number | null | undefined) => (x === null || x === undefined ? "—" : `${Math.round(x * 100)}%`);

/** The claim's metric in two words, for a fact label ("Claimed PF"). */
const CLAIM_SHORT: Record<string, string> = {
  total_return_pct: "return",
  monthly_return_pct: "monthly return",
  win_rate_pct: "win rate",
  profit_factor: "PF",
  sharpe: "Sharpe",
};

/** A gate's value as the dossier prints it: counts whole, the rest to two places. */
function gateValue(g: ShowcaseGate): string {
  return g.value === null ? "n/a" : fmtNum(g.value, gateDigits(g));
}

function gateBar(g: ShowcaseGate): string {
  if (g.threshold === null) return "";
  const digits = gateDigits(g);
  const main = `≥ ${fmtNum(g.threshold, digits)}`;
  return g.alt_threshold != null ? `${main} or rank ≥ ${fmtNum(g.alt_threshold, 2)}` : main;
}

/** A sheet of paper with one stored trial on it: kicker, name, market, the stamp, then the figure. */
function Plate({ run, kicker, children, foot }: { run: ShowcaseRun; kicker: string; children: ReactNode; foot?: ReactNode }) {
  return (
    <article className="plate paper" style={{ ["--vcolor" as string]: verdictColor(run.verdict) }} aria-label={`${kicker}: ${run.name}`}>
      <header className="plate-head">
        <span className="plate-kicker">
          {kicker} · trial <span className="mono">{run.trial_id}</span>
        </span>
        <h3 className="plate-title">{run.name}</h3>
        <span className="plate-meta">
          {marketOf(run.asset, run.timeframe)} · {fmtDay(run.created_at)}
        </span>
      </header>
      <div className="plate-stamp">
        <InkStamp code={run.verdict} size="sm" sub={run.diagnosis ?? undefined} />
      </div>
      <div className="plate-body">{children}</div>
      {foot && <footer className="plate-foot">{foot}</footer>}
    </article>
  );
}

/** Exhibit: the run's real placebo group — AI look-alikes, random timing, and where the strategy landed. */
export function PlaceboPlate({ run, kicker }: { run: ShowcaseRun; kicker: string }) {
  const f = run.figures ?? {};
  const ex = run.exhibit;
  const e1 = f.gates?.find((g) => g.id === "E1");
  const claim = run.claim?.metric && run.claim.value != null ? run.claim : null;
  const net = claim?.metric === "total_return_pct" ? f.net_total_return_pct : null;
  return (
    <Plate
      run={run}
      kicker={kicker}
      foot={
        <dl className="plate-facts">
          {f.rank != null && f.of != null && (
            <div>
              <dt>Look-alike rank</dt>
              <dd>
                {ordinal(f.rank)} <i>of {f.of}</i>
              </dd>
            </div>
          )}
          {f.random_pct != null && (
            <div>
              <dt>Beats random timing</dt>
              <dd>
                {pct0(f.random_pct)} {e1?.threshold != null && <i>needs {pct0(e1.threshold)}</i>}
              </dd>
            </div>
          )}
          {claim && (
            <div>
              <dt>Claimed {CLAIM_SHORT[claim.metric] ?? metricLabel(claim.metric)}</dt>
              <dd>{claimedValue(claim.metric, claim.value as number)}</dd>
            </div>
          )}
          {net != null && (
            <div>
              <dt>After real costs</dt>
              <dd className={net < 0 ? "bad" : ""}>{pp(net)}</dd>
            </div>
          )}
        </dl>
      }
    >
      {ex && (
        <div className="plate-figure">
          <PlaceboHistogram
            sharpes={ex.sharpes}
            candidate={ex.candidate}
            nulls={ex.nulls.length ? ex.nulls : null}
            showHead={false}
            height={168}
          />
        </div>
      )}
    </Plate>
  );
}

/** Exhibit: the six pre-registered gates of a run, value against bar. */
export function GatesPlate({ run, kicker }: { run: ShowcaseRun; kicker: string }) {
  const f = run.figures ?? {};
  const gates = f.gates ?? [];
  const passed = gates.filter((g) => g.pass).length;
  return (
    <Plate
      run={run}
      kicker={kicker}
      foot={
        <p className="plate-note">
          {passed} of {gates.length} gates passed
          {f.rank != null && f.of != null ? ` · ${ordinal(f.rank)} of ${f.of} among its AI look-alikes` : ""}
          {f.holdout_pct != null ? ` · beat ${pct0(f.holdout_pct)} of random timing on the unseen holdout` : ""}
        </p>
      }
    >
      <ol className="gate-card" aria-label="Pre-registered gates">
        {gates.map((g) => (
          <li key={g.id} className={g.pass ? "pass" : "fail"}>
            <span className="gc-id">{g.id}</span>
            <span className="gc-name">{g.name}</span>
            <span className="gc-val">{gateValue(g)}</span>
            <span className="gc-bar">{gateBar(g)}</span>
            <span className="gc-mark" aria-label={g.pass ? "passed" : "failed"}>
              {g.pass ? "✓" : "✕"}
            </span>
          </li>
        ))}
      </ol>
    </Plate>
  );
}

/** Exhibit: the line of source a strategy was caught on, with the rule it broke. */
export function SafetyPlate({ run, kicker }: { run: ShowcaseRun; kicker: string }) {
  const s = run.figures?.safety;
  const rule = safetyRuleWords(s?.rule);
  // a long source line scrolls sideways: the <pre> is focusable so a keyboard can scroll it, and the
  // right-edge fade shows only while there is still code past the right edge
  const preRef = useRef<HTMLPreElement>(null);
  const [more, setMore] = useState(false);
  useEffect(() => {
    const el = preRef.current;
    if (!el) return;
    const check = () => setMore(el.scrollWidth - el.clientWidth - el.scrollLeft > 1);
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    el.addEventListener("scroll", check, { passive: true });
    return () => {
      ro.disconnect();
      el.removeEventListener("scroll", check);
    };
  }, [s?.code]);
  return (
    <Plate run={run} kicker={kicker}>
      {s?.code ? (
        <figure className={`plate-code${more ? " has-more" : ""}`}>
          <pre ref={preRef} tabIndex={0} role="region" aria-label="strategy source, scrolls sideways">
            <span className="pc-ln" aria-label={`line ${s.line}`}>
              {s.line}
            </span>
            <code>{s.code.trim()}</code>
          </pre>
          <figcaption>
            {rule && <b>{rule}</b>}
            {s.reason ? ` — ${s.reason}` : ""}
          </figcaption>
        </figure>
      ) : (
        s?.reason && <p className="plate-note">{s.reason}</p>
      )}
    </Plate>
  );
}
