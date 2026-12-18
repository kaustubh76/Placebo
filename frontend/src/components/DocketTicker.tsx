import { useEffect, useState } from "react";
import { getScoreboard, listTrials } from "../api";
import { timeAgo, verdictColor, verdictShort } from "../format";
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

function market(t: TrialListItem): string {
  return `${(t.asset || "").replace("USDT", "")} ${t.timeframe || ""}`.trim();
}

export function DocketTicker({ refreshKey }: { refreshKey: number }) {
  const [items, setItems] = useState<TrialListItem[] | null>(null);
  const [families, setFamilies] = useState<Record<string, string>>({});

  useEffect(() => {
    let alive = true;
    const load = () =>
      listTrials(5)
        .then((rows) => {
          if (!alive) return;
          setItems(rows);
          // the scoreboard knows each public rule file's family name; fetch it only when needed
          if (rows.some(isRuleFile)) {
            getScoreboard()
              .then((sb) => {
                if (!alive) return;
                const next: Record<string, string> = {};
                for (const r of sb.trials) if (r.family) next[r.id] = r.family;
                setFamilies(next);
              })
              .catch(() => undefined);
          }
        })
        .catch(() => undefined);
    load();
    const id = window.setInterval(load, 8000);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, [refreshKey]);

  if (!items || items.length === 0) return null;

  return (
    <div className="docket">
      <span className="micro docket-label">docket</span>
      <div className="docket-rows">
        {items.map((t) => {
          const running = t.status === "queued" || t.status === "running";
          return (
            <Link key={t.id} to={`/trial/${t.id}`} className="docket-row" title={t.preview || t.id}>
              <i
                className={`docket-dot ${running ? "pulse" : ""}`}
                style={{
                  background: running ? "var(--blue)" : t.status === "failed" ? "var(--red)" : verdictColor(t.verdict),
                }}
              />
              <span className="docket-preview">
                {running
                  ? "trial in progress…"
                  : isRuleFile(t)
                    ? `${families[t.id] ?? "rule file"} · ${market(t)}`
                    : cleanPreview(t.preview)}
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
