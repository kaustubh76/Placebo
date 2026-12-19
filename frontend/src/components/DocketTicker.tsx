import { useRef, useState } from "react";
import { getScoreboard, listTrials } from "../api";
import { timeAgo, verdictColor, verdictShort } from "../format";
import { usePoll } from "../hooks";
import { Link } from "../router";
import type { TrialListItem } from "../types";

function cleanPreview(p: string | null | undefined): string {
  const cleaned = (p || "")
    .replace(/^[\s"'#*`-]+/, "")
    .replace(/["'`]{2,}\s*$/, "")
    .trim();
  return cleaned || "untitled strategy";
}

/** Rule-file trials (the strategy language) have JSON as their first line; name them instead. */
function isRuleFile(t: TrialListItem): boolean {
  return t.format === "dsl" || (t.preview || "").trimStart().startsWith("{");
}

function isRunning(t: TrialListItem): boolean {
  return t.status === "queued" || t.status === "running";
}

/** Five empty rows with the real row metrics, so the verdict row and footer below never move when it fills. */
function DocketPlaceholder() {
  return (
    <div className="docket docket-pending" aria-hidden="true">
      <span className="micro docket-label">docket</span>
      <div className="docket-rows">
        {[0, 1, 2, 3, 4].map((i) => (
          <span key={i} className="docket-row">
            <i className="docket-dot" />
            <span className="docket-preview">&nbsp;</span>
            <span className="docket-verdict">&nbsp;</span>
            <span className="docket-time">&nbsp;</span>
          </span>
        ))}
      </div>
    </div>
  );
}

function market(t: TrialListItem): string {
  return `${(t.asset || "").replace("USDT", "")} ${t.timeframe || ""}`.trim();
}

export function DocketTicker({ refreshKey }: { refreshKey: number }) {
  const [items, setItems] = useState<TrialListItem[] | null>(null);
  // the first answer has come back (or failed): until then the docket keeps its place on the page
  const [settled, setSettled] = useState(false);
  const [families, setFamilies] = useState<Record<string, string>>({});
  // rule files already looked up on the ledger (private ones are not there: ask once, not every tick)
  const looked = useRef(new Set<string>());

  usePoll(
    async (signal) => {
      let rows: TrialListItem[];
      try {
        rows = await listTrials(5);
      } catch {
        if (!signal.aborted) setSettled(true);
        return;
      }
      if (signal.aborted) return;
      setSettled(true);
      if (!Array.isArray(rows)) return;
      setItems(rows);
      // the scoreboard knows each public rule file's family name; fetch it only for rows not yet looked up
      const missing = rows.filter((t) => isRuleFile(t) && !t.name && !isRunning(t) && !looked.current.has(t.id));
      if (missing.length === 0) return;
      for (const t of missing) looked.current.add(t.id);
      try {
        const sb = await getScoreboard();
        if (signal.aborted) return;
        const found: Record<string, string> = {};
        for (const r of Array.isArray(sb?.trials) ? sb.trials : []) if (r.family) found[r.id] = r.family;
        setFamilies((cur) => ({ ...cur, ...found }));
      } catch {
        // the ledger could not be read: try these rows again on the next tick
        for (const t of missing) looked.current.delete(t.id);
      }
    },
    8000,
    [refreshKey],
  );

  if (!items && !settled) return <DocketPlaceholder />;
  if (!items || items.length === 0) return null;

  return (
    <div className="docket">
      <span className="micro docket-label">docket</span>
      <div className="docket-rows">
        {items.map((t) => {
          const running = isRunning(t);
          return (
            <Link key={t.id} to={`/trial/${t.id}`} className="docket-row" title={t.preview || t.id}>
              <i
                className={`docket-dot ${running ? "pulse" : ""}`}
                style={{
                  background: running ? "var(--blue)" : t.status === "failed" ? "var(--red)" : verdictColor(t.verdict),
                }}
              />
              <span className="docket-preview">
                <span className="docket-name">
                  {running
                    ? "trial in progress…"
                    : t.name || (isRuleFile(t) ? (families[t.id] ?? "rule file") : cleanPreview(t.preview))}
                </span>
                {market(t) && <span className="docket-mkt"> · {market(t)}</span>}
              </span>
              <span className="docket-verdict" style={{ color: running ? "var(--blue-2)" : verdictColor(t.verdict) }}>
                {running ? "live" : verdictShort(t.verdict)}
              </span>
              <span className="docket-time">{running ? "" : timeAgo(t.created_at)}</span>
            </Link>
          );
        })}
      </div>
    </div>
  );
}
