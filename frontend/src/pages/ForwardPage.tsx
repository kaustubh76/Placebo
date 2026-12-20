import { useEffect, useMemo, useRef, useState } from "react";
import { getForwardBoard, getScoreboard, getTrial } from "../api";
import { ForwardPeekBody } from "../components/peek/ForwardPeek";
import { ForwardScatter } from "../components/ForwardScatter";
import { copyText, fmtDate, fmtInt, fmtNum, fmtSignedPct, signTone, timeAgo, verdictColor, verdictShort } from "../format";
import { BASE_TITLE, toast, useDocumentTitle, usePoll } from "../hooks";
import { navigate, rowLinkProps, useRoute } from "../router";
import type { ForwardBoard, ForwardBoardRow, ScoreboardData, VerdictCode } from "../types";
import { Button, LinkButton } from "../ui/Button";
import { Drawer } from "../ui/Drawer";
import { IconArrowRight, IconCopy, IconPeek, IconPlay, IconRefresh, IconSort } from "../ui/icons";
import { PageBar } from "../ui/PageBar";
import { Select } from "../ui/Popover";
import { Segmented } from "../ui/Segmented";
import { useListNav } from "../ui/shortcuts";

const TONE: Record<string, string> = {
  "WITHIN EXPECTATIONS": "good",
  "AHEAD OF BACKTEST": "good",
  "DRIFT ALERT": "bad",
};

type StatusFilter = "ALL" | "WITHIN" | "AHEAD" | "DRIFT" | "EARLY";
const STATUS_OF: Record<Exclude<StatusFilter, "ALL">, (s: string | null | undefined) => boolean> = {
  WITHIN: (s) => s === "WITHIN EXPECTATIONS",
  AHEAD: (s) => s === "AHEAD OF BACKTEST",
  DRIFT: (s) => s === "DRIFT ALERT",
  EARLY: (s) => !s || s === "TOO EARLY" || s === "WAITING",
};
type SortKey = "updated" | "days" | "forward" | "vs";
const SORT_LABEL: Record<SortKey, string> = {
  updated: "updated · latest first",
  days: "days live · longest first",
  forward: "forward return · best first",
  vs: "vs backtest · strongest first",
};
const keyOfRun = (r: ForwardBoardRow) => r.id;
const COIN = (a: string) => a.replace(/USDT$/, "");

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
  const { query } = useRoute();
  const [data, setData] = useState<ForwardBoard | null>(null);
  const [error, setError] = useState<string | null>(null);
  // the public ledger, read alongside the board, so each row states the verdict the dossier states
  const [ledger, setLedger] = useState<Record<string, Standing> | null>(null);
  // the table waits for the first ledger read, so a stale enrolment verdict never flashes up
  const [ledgerTried, setLedgerTried] = useState(false);
  // private trials are not on the ledger: each is read once from its own record (null = unreadable)
  const [privateStanding, setPrivateStanding] = useState<Record<string, Standing | null>>({});
  const asked = useRef(new Set<string>());
  const [status, setStatus] = useState<StatusFilter>("ALL");
  const [coin, setCoin] = useState("");
  const [sort, setSort] = useState<SortKey>("updated");
  const [refreshing, setRefreshing] = useState(false);
  const peek = (query.get("peek") ?? "").replace(/[^a-z0-9]/gi, "").slice(0, 24);
  const setPeek = (id: string) => navigate(id ? `/forward?peek=${id}` : "/forward", { replace: true, keepScroll: true });

  const load = (signal?: AbortSignal) =>
    Promise.all([
      getForwardBoard()
        .then((d) => {
          if (signal?.aborted) return;
          setData(d);
          setError(null);
        })
        .catch((e) => !signal?.aborted && setError(e instanceof Error ? e.message : String(e))),
      // if the ledger can't be read, rows keep the copy saved at enrolment
      getScoreboard()
        .then((sb) => !signal?.aborted && setLedger(standings(sb)))
        .catch(() => undefined)
        .finally(() => !signal?.aborted && setLedgerTried(true)),
    ]);
  usePoll((signal) => load(signal), 30_000);

  const runs = useMemo(() => (Array.isArray(data?.runs) ? data.runs : []), [data]);
  // the table (and the feed line under it) waits for the first ledger read
  const tableReady = runs.length === 0 || ledgerTried;

  useEffect(() => {
    if (!ledger) return;
    for (const r of runs) {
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
  }, [ledger, runs]);

  const count = (f: StatusFilter) => (f === "ALL" ? runs.length : runs.filter((r) => STATUS_OF[f](r.status)).length);
  const shown = useMemo(() => {
    const kept = runs.filter((r) => (status === "ALL" || STATUS_OF[status](r.status)) && (!coin || r.asset === coin));
    const num = (v: number | null | undefined) => (typeof v === "number" && Number.isFinite(v) ? v : -Infinity);
    const by: Record<SortKey, (r: ForwardBoardRow) => number> = {
      updated: (r) => (r.last_update ? Date.parse(r.last_update) : 0),
      days: (r) => num(r.days),
      forward: (r) => num(r.forward_return),
      vs: (r) => num(r.percentile_vs_backtest),
    };
    return [...kept].sort((a, b) => by[sort](b) - by[sort](a));
  }, [runs, status, coin, sort]);

  const open = (r: ForwardBoardRow) => navigate(`/trial/${r.trial_id}`);
  const copyLink = async (r: ForwardBoardRow) =>
    toast((await copyText(`${window.location.origin}/forward?peek=${r.id}`)) ? "forward trial link copied" : "copy failed");
  const nav = useListNav(shown, keyOfRun, {
    open,
    peek: (r) => setPeek(r.id),
    replay: (r) => navigate(`/trial/${r.trial_id}?replay=1`),
    copy: copyLink,
  });
  const peekRow = peek ? runs.find((r) => r.id === peek) ?? null : null;
  const peekIdx = peekRow ? shown.findIndex((r) => r.id === peekRow.id) : -1;
  useEffect(() => {
    if (peekRow) nav.setSel(peekRow.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [peekRow?.id]);
  const coins = [...new Set(runs.map((r) => r.asset))].sort();
  const feedOk = data?.feed ? data.feed.errors === 0 || !!data.feed.last_ok : null;

  return (
    <div className="fwp page">
      <PageBar
        kicker="Phase IV · paper trading on live closed bars"
        title="Forward trials"
        stats={(
          [
            ["ALL", "enrolled", "var(--blue)"],
            ["WITHIN", "within expectations", "var(--green)"],
            ["AHEAD", "ahead of backtest", "var(--green)"],
            ["DRIFT", "drift alerts", "var(--red)"],
            ["EARLY", "too early", "var(--slate)"],
          ] as Array<[StatusFilter, string, string]>
        ).map(([k, label, tone]) => ({
          key: k,
          label,
          tone,
          value: data ? count(k) : "–",
          active: status === k,
          onClick: () => setStatus(k),
          tip: k === "ALL" ? "Show every forward trial" : `Show only: ${label}`,
        }))}
        actions={
          <>
            <Button
              variant="ghost"
              icon={<IconRefresh />}
              loading={refreshing}
              onClick={async () => {
                setRefreshing(true);
                await load();
                setRefreshing(false);
                toast("forward board refreshed");
              }}
            >
              Refresh
            </Button>
            <LinkButton to="/scoreboard" variant="secondary" iconRight={<IconArrowRight />}>
              Ledger
            </LinkButton>
          </>
        }
        info={{
          title: "Forward trials",
          body: (
            <>
              <p>
                A backtest is a claim about the past. Every enrolled strategy runs its exact rules on bars that did not
                exist when it was trialled: fresh closed candles from Binance&rsquo;s public feed, refreshed every minute.
              </p>
              <p>
                Each one is compared with what its <b>own backtest promised</b> (its 5–95% band). Falling below the
                1-in-20 worst case raises a <b>drift alert</b>.
              </p>
              <p>
                <b>Paper only.</b> No orders are placed and no keys are held. Not a recommendation.
              </p>
            </>
          ),
        }}
        toolbar={
          <>
            <Segmented
              label="Status"
              value={status}
              onChange={setStatus}
              options={[
                { value: "ALL", label: "All", count: data ? count("ALL") : null },
                { value: "WITHIN", label: "Within", tone: "var(--green)", count: data ? count("WITHIN") : null },
                { value: "AHEAD", label: "Ahead", tone: "var(--green)", count: data ? count("AHEAD") : null },
                { value: "DRIFT", label: "Drift", tone: "var(--red)", count: data ? count("DRIFT") : null },
                { value: "EARLY", label: "Too early", tone: "var(--slate)", count: data ? count("EARLY") : null },
              ]}
            />
            <Select
              label="Coin"
              value={coin}
              onChange={setCoin}
              options={[{ value: "", label: "All", count: runs.length }, ...coins.map((c) => ({ value: c, label: COIN(c), count: runs.filter((r) => r.asset === c).length }))]}
            />
            <Select
              label="Sort"
              icon={<IconSort />}
              value={sort}
              onChange={setSort}
              options={(Object.keys(SORT_LABEL) as SortKey[]).map((k) => ({ value: k, label: SORT_LABEL[k] }))}
            />
            <span className="tbar-grow" />
            <span className="chip-paper" data-tip="No orders are placed and no keys are held">
              Paper only
            </span>
            {data?.feed && (
              <span
                className={`feedchip ${feedOk ? "good" : "bad"}`}
                data-tip={`Binance public feed\n${fmtInt(data.feed.fetches)} fetches · ${fmtInt(data.feed.bars_added)} bars added · ${fmtInt(data.feed.errors)} errors${data.loop?.last_error ? `\nlast error: ${data.loop.last_error}` : ""}`}
              >
                <i aria-hidden="true" />
                Live feed {data.feed.last_ok ? timeAgo(data.feed.last_ok) : "waiting"}
              </span>
            )}
          </>
        }
      />
      {error && <p className="dr-err">{error}</p>}
      {data && runs.length === 0 && (
        <div className="empty-panel mod">
          <h2>No forward trials yet.</h2>
          <p>Open any finished trial and start its paper forward trial; it appears here with its first fresh bars.</p>
          <LinkButton to="/scoreboard" variant="primary" iconRight={<IconArrowRight />}>
            Browse the ledger
          </LinkButton>
        </div>
      )}
      {!data && !error && (
        <div aria-hidden="true">
          <div className="sk fwp-sk" />
          <div className="sk fwp-sk" />
          <div className="sk fwp-sk" />
        </div>
      )}
      {runs.length > 0 && tableReady && (
        <ForwardScatter
          runs={runs}
          toneOf={(r) =>
            STATUS_OF.DRIFT(r.status) ? "var(--red)" : STATUS_OF.AHEAD(r.status) ? "#3ee0a1" : STATUS_OF.WITHIN(r.status) ? "var(--green)" : "var(--slate)"
          }
          labelOf={(r) => (r.status ? r.status.toLowerCase() : "too early")}
          isOn={(r) => (status === "ALL" || STATUS_OF[status](r.status)) && (!coin || r.asset === coin)}
          onOpen={(r) => setPeek(r.id)}
        />
      )}
      {runs.length > 0 && tableReady && (
        <div className="tbl-wrap">
          <table className="tbl fwp-tbl">
            <thead>
              <tr>
                <th>Strategy</th>
                <th>Verdict · diagnosis</th>
                <th className="num">Days live</th>
                <th className="num">Forward</th>
                <th className="num">Buy &amp; hold</th>
                <th>Position</th>
                <th>Vs its backtest</th>
                <th>Updated</th>
                <th>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => {
                const now = ledger?.[r.trial_id] ?? privateStanding[r.trial_id] ?? null;
                // a private trial whose own record is still being read
                const pending = !!ledger && !ledger[r.trial_id] && !(r.trial_id in privateStanding);
                const verdict = now?.verdict ?? r.verdict;
                const title = now ? now.title : r.title;
                const rejudged = !!(now?.verdict && r.verdict && now.verdict !== r.verdict);
                return (
                  <tr
                    key={r.id}
                    className="fwp-row row"
                    data-row-key={r.id}
                    data-selected={nav.sel === r.id || undefined}
                    {...rowLinkProps(`/trial/${r.trial_id}`)}
                  >
                    <td>
                      <a
                        href={`/trial/${r.trial_id}`}
                        className="fwp-id mono"
                        onClick={(e) => {
                          if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                          e.preventDefault();
                          open(r);
                        }}
                      >
                        {r.trial_id}
                      </a>
                      <span className="fwp-mkt">
                        {COIN(r.asset)} {r.timeframe}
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
                          <span className="nowrap">re-judged{now?.protocol ? ` under protocol ${now.protocol}` : ""}</span>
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
                      data-tip={r.since ? `${(r.position ?? "").toLowerCase()} since ${fmtDate(r.since)}`.trim() : undefined}
                    >
                      {r.position ? r.position.toLowerCase() : "—"}
                      {r.since ? <span className="fwp-since"> since {String(fmtDate(r.since)).split(",")[0]}</span> : null}
                    </td>
                    <td className={TONE[r.status ?? ""] ?? ""} data-label="vs its backtest">
                      {r.status ? (
                        <span className="fwp-status" data-tip={r.status_note ?? undefined}>
                          <i aria-hidden="true" />
                          {r.status.toLowerCase()}
                        </span>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className="nowrap fwp-upd">{r.last_update ? timeAgo(r.last_update) : "—"}</td>
                    <td className="fwp-act">
                      <span className="ract">
                        <Button size="sm" variant="ghost" iconOnly icon={<IconPeek />} label={`Peek at forward trial ${r.trial_id} (space)`} onClick={() => setPeek(r.id)} />
                        <Button size="sm" variant="ghost" iconOnly icon={<IconPlay />} label={`Replay trial ${r.trial_id} (p)`} onClick={() => navigate(`/trial/${r.trial_id}?replay=1`)} />
                        <Button size="sm" variant="ghost" iconOnly icon={<IconArrowRight />} label={`Open the dossier of trial ${r.trial_id} (enter)`} onClick={() => open(r)} />
                      </span>
                    </td>
                  </tr>
                );
              })}
              {shown.length === 0 && (
                <tr>
                  <td colSpan={9} className="fwp-none">
                    No forward trials match this view.{" "}
                    <Button size="sm" variant="secondary" onClick={() => (setStatus("ALL"), setCoin(""))}>
                      Show all
                    </Button>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      <Drawer
        open={!!peekRow}
        onClose={() => setPeek("")}
        kicker={peekRow ? `${COIN(peekRow.asset)} ${peekRow.timeframe} · trial ${peekRow.trial_id}` : ""}
        title={peekRow ? peekRow.title || verdictShort(peekRow.verdict) : ""}
        position={peekIdx >= 0 ? `${peekIdx + 1} of ${shown.length}` : undefined}
        onPrev={peekIdx > 0 ? () => setPeek(shown[peekIdx - 1].id) : undefined}
        onNext={peekIdx >= 0 && peekIdx < shown.length - 1 ? () => setPeek(shown[peekIdx + 1].id) : undefined}
        footer={
          peekRow && (
            <>
              <LinkButton to={`/trial/${peekRow.trial_id}`} variant="primary" iconRight={<IconArrowRight />}>
                Open the dossier
              </LinkButton>
              <LinkButton to={`/trial/${peekRow.trial_id}?replay=1`} variant="secondary" icon={<IconPlay />}>
                Replay
              </LinkButton>
              <Button variant="ghost" iconOnly icon={<IconCopy />} label="Copy a link to this forward trial" onClick={() => void copyLink(peekRow)} />
            </>
          )
        }
      >
        {peekRow && <ForwardPeekBody runId={peekRow.id} />}
      </Drawer>
    </div>
  );
}
