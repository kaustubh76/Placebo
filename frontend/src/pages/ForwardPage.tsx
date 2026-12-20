import { useEffect, useRef, useState } from "react";
import { getForwardBoard, getScoreboard, getTrial } from "../api";
import { fmtDate, fmtInt, fmtNum, fmtSignedPct, signTone, timeAgo, verdictColor, verdictShort } from "../format";
import { BASE_TITLE, useDocumentTitle, usePoll } from "../hooks";
import { Link, rowLinkProps } from "../router";
import type { ForwardBoard, ScoreboardData, VerdictCode } from "../types";

const TONE: Record<string, string> = {
  "WITHIN EXPECTATIONS": "good",
  "AHEAD OF BACKTEST": "good",
  "DRIFT ALERT": "bad",
};

/** A trial's verdict as its dossier states it today (a forward run keeps the copy from its enrolment). */
interface Standing {
  verdict: VerdictCode | null;
  title: string | null;
  protocol: number | null;
}

function standings(sb: ScoreboardData): Record<string, Standing> {
  const out: Record<string, Standing> = {};
  for (const t of Array.isArray(sb?.trials) ? sb.trials : []) {
    out[t.id] = { verdict: t.verdict ?? null, title: t.diagnosis ?? null, protocol: t.protocol ?? null };
  }
  return out;
}

export function ForwardPage() {
  useDocumentTitle(`Forward trials — ${BASE_TITLE}`);
  const [data, setData] = useState<ForwardBoard | null>(null);
  const [error, setError] = useState<string | null>(null);
  // the public ledger, read alongside the board, so each row states the verdict the dossier states
  const [ledger, setLedger] = useState<Record<string, Standing> | null>(null);
  // the table waits for the first ledger read, so a stale enrolment verdict never flashes up
  const [ledgerTried, setLedgerTried] = useState(false);
  // private trials are not on the ledger: each is read once from its own record (null = unreadable)
  const [privateStanding, setPrivateStanding] = useState<Record<string, Standing | null>>({});
  const asked = useRef(new Set<string>());

  usePoll(
    (signal) =>
      Promise.all([
        getForwardBoard()
          .then((d) => {
            if (signal.aborted) return;
            setData(d);
            setError(null);
          })
          .catch((e) => !signal.aborted && setError(e instanceof Error ? e.message : String(e))),
        // if the ledger can't be read, rows keep the copy saved at enrolment
        getScoreboard()
          .then((sb) => !signal.aborted && setLedger(standings(sb)))
          .catch(() => undefined)
          .finally(() => !signal.aborted && setLedgerTried(true)),
      ]),
    30_000,
  );

  const runs = Array.isArray(data?.runs) ? data.runs : [];
  // the table (and the feed line under it) waits for the first ledger read
  const tableReady = runs.length === 0 || ledgerTried;

  useEffect(() => {
    if (!ledger) return;
    for (const r of Array.isArray(data?.runs) ? data.runs : []) {
      const id = r.trial_id;
      if (!id || ledger[id] || asked.current.has(id)) continue;
      asked.current.add(id);
      getTrial(id)
        .then((d) => {
          const rep = d.report;
          const verdict = d.verdict ?? rep?.verdict?.code ?? null;
          const title = rep?.diagnosis?.title ?? rep?.verdict?.diagnosis?.title ?? null;
          const protocol = rep?.verdict?.protocol ?? rep?.protocol?.version ?? null;
          setPrivateStanding((cur) => ({ ...cur, [id]: verdict ? { verdict, title, protocol } : null }));
        })
        .catch(() => setPrivateStanding((cur) => ({ ...cur, [id]: null })));
    }
  }, [ledger, data]);
  return (
    <div className="ledger fwp">
      <header className="ledger-head">
        <div>
          <span className="micro">phase iv · paper forward trials · live closed bars</span>
          <h1 className="page-title">Forward trials</h1>
        </div>
        <Link to="/scoreboard" className="text-btn big">
          ledger →
        </Link>
      </header>
      <p className="fwp-intro">
        A backtest is a claim about the past. Every enrolled strategy runs its exact rules on bars that did not exist when it
        was trialled — fresh closed candles from Binance's public feed, refreshed every minute — and is compared with what its
        own backtest promised. <em>Paper only. No orders are placed. Not a recommendation.</em>
      </p>
      {error && <p className="dr-err">{error}</p>}
      {data && runs.length === 0 && (
        <p className="fwp-empty">
          No forward trials yet. Open any finished trial and press <b>start the paper forward trial</b>.{" "}
          <Link to="/scoreboard" className="text-btn">
            browse the ledger →
          </Link>
        </p>
      )}
      {runs.length > 0 && tableReady && (
        <div className="tbl-wrap">
          <table className="tbl fwp-tbl">
            <thead>
              <tr>
                <th>strategy</th>
                <th>verdict · diagnosis</th>
                <th className="num">days live</th>
                <th className="num">forward</th>
                <th className="num">buy &amp; hold</th>
                <th>position</th>
                <th>vs its backtest</th>
                <th>updated</th>
              </tr>
            </thead>
            <tbody>
              {runs.map((r) => {
                const now = ledger?.[r.trial_id] ?? privateStanding[r.trial_id] ?? null;
                // a private trial whose own record is still being read
                const pending = !!ledger && !ledger[r.trial_id] && !(r.trial_id in privateStanding);
                const verdict = now?.verdict ?? r.verdict;
                const title = now ? now.title : r.title;
                const rejudged = !!(now?.verdict && r.verdict && now.verdict !== r.verdict);
                return (
                <tr key={r.id} className="fwp-row" {...rowLinkProps(`/trial/${r.trial_id}`)}>
                  <td>
                    <Link to={`/trial/${r.trial_id}`} className="text-btn">
                      {r.trial_id}
                    </Link>
                    <span className="micro">
                      {" · "}
                      <span className="nowrap">
                        {r.asset} {r.timeframe}
                      </span>
                    </span>
                  </td>
                  <td>
                    {pending ? (
                      <span className="fwp-v fwp-pending micro">reading the verdict…</span>
                    ) : (
                      <>
                        <span className="fwp-v" style={{ color: verdictColor(verdict) }}>
                          {verdictShort(verdict)}
                        </span>
                        {title ? <span className="fwp-diag">{title}</span> : null}
                      </>
                    )}
                    {!pending && rejudged && (
                      <span className="fwp-rejudged micro">
                        <span className="nowrap">{verdictShort(r.verdict).toLowerCase()} at enrolment</span>
                        {" · "}
                        <span className="nowrap">
                          re-judged{now?.protocol ? ` under protocol ${now.protocol}` : ""}
                        </span>
                      </span>
                    )}
                  </td>
                  <td className="num" data-label="days live">
                    {fmtNum(r.days, 1)}
                  </td>
                  <td className={`num ${signTone(r.forward_return)}`} data-label="forward">
                    {fmtSignedPct(r.forward_return, 1)}
                  </td>
                  <td className="num" data-label="buy & hold">
                    {fmtSignedPct(r.bh_return, 1)}
                  </td>
                  <td
                    data-label="position"
                    className="fwp-pos"
                    title={r.since ? `${(r.position ?? "").toLowerCase()} since ${fmtDate(r.since)}`.trim() : undefined}
                  >
                    {r.position ? r.position.toLowerCase() : "—"}
                    {r.since ? <span className="fwp-since"> since {String(fmtDate(r.since)).split(",")[0]}</span> : null}
                  </td>
                  <td className={TONE[r.status ?? ""] ?? ""} data-label="vs its backtest">
                    {r.status ? (
                      <span className="fwp-status">
                        <i aria-hidden="true" />
                        {r.status.toLowerCase()}
                      </span>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className="micro nowrap">{r.last_update ? timeAgo(r.last_update) : "—"}</td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {data?.feed && tableReady && (
        <p className={`fwp-feed ${data.feed.errors > 0 ? "bad" : "good"}`}>
          <i aria-hidden="true" />
          <span>
            Live feed · {fmtInt(data.feed.fetches)} fetches · {fmtInt(data.feed.bars_added)} bars added ·{" "}
            {fmtInt(data.feed.errors)} errors
            {data.feed.last_ok ? ` · last ok ${timeAgo(data.feed.last_ok)}` : ""}
            {data.loop?.last_error ? ` · last error: ${data.loop.last_error}` : ""}
          </span>
        </p>
      )}
    </div>
  );
}
