import { useEffect, useState } from "react";
import { getForwardBoard } from "../api";
import { fmtDate, fmtInt, fmtNum, fmtSignedPct, timeAgo, verdictColor, verdictShort } from "../format";
import { BASE_TITLE, useDocumentTitle } from "../hooks";
import { Link, navigate } from "../router";
import type { ForwardBoard } from "../types";

const TONE: Record<string, string> = {
  "WITHIN EXPECTATIONS": "good",
  "AHEAD OF BACKTEST": "good",
  "DRIFT ALERT": "bad",
};

export function ForwardPage() {
  useDocumentTitle(`Forward trials — ${BASE_TITLE}`);
  const [data, setData] = useState<ForwardBoard | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const load = () =>
      getForwardBoard()
        .then((d) => {
          if (!alive) return;
          setData(d);
          setError(null);
        })
        .catch((e) => alive && setError(e instanceof Error ? e.message : String(e)));
    load();
    const id = window.setInterval(load, 30_000);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, []);

  const runs = Array.isArray(data?.runs) ? data.runs : [];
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
      {runs.length > 0 && (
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
              {runs.map((r) => (
                <tr key={r.id} className="fwp-row" onClick={() => navigate(`/trial/${r.trial_id}`)}>
                  <td>
                    <Link to={`/trial/${r.trial_id}`} className="text-btn">
                      {r.trial_id}
                    </Link>
                    <span className="micro"> · {r.asset} {r.timeframe}</span>
                  </td>
                  <td>
                    <span className="fwp-v" style={{ color: verdictColor(r.verdict) }}>
                      {verdictShort(r.verdict)}
                    </span>
                    {r.title ? <span className="micro"> · {r.title}</span> : null}
                  </td>
                  <td className="num" data-label="days live">
                    {fmtNum(r.days, 1)}
                  </td>
                  <td className={`num ${(r.forward_return ?? 0) >= 0 ? "good" : "bad"}`} data-label="forward">
                    {fmtSignedPct(r.forward_return, 1)}
                  </td>
                  <td className="num" data-label="buy & hold">
                    {fmtSignedPct(r.bh_return, 1)}
                  </td>
                  <td data-label="position">
                    {r.position ?? "—"}
                    {r.since ? <span className="micro"> since {fmtDate(r.since)}</span> : null}
                  </td>
                  <td className={TONE[r.status ?? ""] ?? ""} data-label="vs its backtest">
                    {r.status ?? "—"}
                  </td>
                  <td className="micro">{r.last_update ? timeAgo(r.last_update) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data?.feed && (
        <p className="dr-foot micro">
          live feed: {fmtInt(data.feed.fetches)} fetches · {fmtInt(data.feed.bars_added)} bars added ·{" "}
          {fmtInt(data.feed.errors)} errors
          {data.feed.last_ok ? ` · last ok ${timeAgo(data.feed.last_ok)}` : ""}
          {data.loop?.last_error ? ` · last error: ${data.loop.last_error}` : ""}
        </p>
      )}
    </div>
  );
}
