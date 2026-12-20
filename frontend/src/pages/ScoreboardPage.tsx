import { toast, useDocumentTitle, BASE_TITLE, usePoll } from "../hooks";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getScoreboard } from "../api";
import { NumberTicker } from "../components/motion/Motion";
import { TrialPeekBody, loadTrial } from "../components/peek/TrialPeek";
import { copyText, fmtDate, fmtMs, fmtNum, verdictColor, verdictShort } from "../format";
import { navigate, rowLinkProps, useRoute } from "../router";
import type { ScoreboardData, ScoreboardItem, VerdictCode } from "../types";
import { Button, LinkButton } from "../ui/Button";
import { Drawer } from "../ui/Drawer";
import { IconArrowRight, IconCopy, IconPeek, IconPlay, IconPlus, IconSort } from "../ui/icons";
import { PageBar, SearchField } from "../ui/PageBar";
import { Select } from "../ui/Popover";
import { Segmented } from "../ui/Segmented";
import { useListNav } from "../ui/shortcuts";
import { VerdictWall } from "../components/VerdictWall";

type Filter = "ALL" | VerdictCode;

const FILTERS: { key: Filter; label: string }[] = [
  { key: "ALL", label: "all" },
  { key: "APPROVED", label: "approved" },
  { key: "NO_BETTER_THAN_PLACEBO", label: "no better than placebo" },
  { key: "FAILED_SAFETY", label: "failed safety" },
  { key: "UNTRIALABLE", label: "untrialable" },
];

/** The filter lives in the URL (?v=…&q=…) so Back, a reload or a shared link shows the same view. */
const FILTER_SLUG: Record<Filter, string> = {
  ALL: "",
  APPROVED: "approved",
  NO_BETTER_THAN_PLACEBO: "no-better",
  FAILED_SAFETY: "failed-safety",
  UNTRIALABLE: "untrialable",
};

function filterFromSlug(slug: string | null): Filter {
  return (Object.keys(FILTER_SLUG) as Filter[]).find((k) => !!slug && FILTER_SLUG[k] === slug) ?? "ALL";
}

/** Sortable columns. The first click sorts the "natural" way (best rank, highest Sharpe, fastest, newest);
 *  the second reverses it. In the URL as ?s=sharpe or ?s=-sharpe; the default (newest first) is omitted. */
type SortKey = "rank" | "sharpe" | "time" | "date";
interface Sort {
  key: SortKey;
  rev: boolean;
}

const SORTS: Record<SortKey, { label: string; natural: string; reversed: string; /** value order of the natural sort */ up: boolean }> = {
  rank: { label: "rank", natural: "best first", reversed: "worst first", up: true },
  sharpe: { label: "IS Sharpe", natural: "highest first", reversed: "lowest first", up: false },
  time: { label: "time", natural: "fastest first", reversed: "slowest first", up: true },
  date: { label: "date", natural: "newest first", reversed: "oldest first", up: false },
};
const SORT_KEYS = Object.keys(SORTS) as SortKey[];
const DEFAULT_SORT: Sort = { key: "date", rev: false };

function sortFromParam(raw: string | null): Sort {
  const rev = !!raw && raw.startsWith("-");
  const key = (raw ?? "").replace(/^-/, "") as SortKey;
  return SORT_KEYS.includes(key) ? { key, rev } : DEFAULT_SORT;
}

function sortParam(s: Sort): string {
  return s.key === DEFAULT_SORT.key && !s.rev ? "" : `${s.rev ? "-" : ""}${s.key}`;
}

function sortText(s: Sort): string {
  return `${SORTS[s.key].label}, ${s.rev ? SORTS[s.key].reversed : SORTS[s.key].natural}`;
}

/** Higher = earlier in the natural order. Rank uses the position its track draws, (of − rank) / of. */
function sortScore(r: ScoreboardItem, key: SortKey): number | null {
  const ok = (v: number | null | undefined) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  if (key === "rank") return r.rank && r.of ? (r.of - r.rank) / r.of : null;
  if (key === "sharpe") return ok(r.is_sharpe);
  if (key === "time") {
    const d = ok(r.duration_ms);
    return d === null ? null : -d;
  }
  const t = Date.parse(r.created_at);
  return Number.isFinite(t) ? t : null;
}

interface View {
  filter: Filter;
  q: string;
  sort: Sort;
  coin: string;
  tf: string;
  peek: string;
}

const COINS = ["", "BTCUSDT", "ETHUSDT", "SOLUSDT"];
const TFS = ["", "1h", "4h", "1d"];

function ledgerUrl(v: View): string {
  const p = new URLSearchParams();
  if (FILTER_SLUG[v.filter]) p.set("v", FILTER_SLUG[v.filter]);
  if (v.q.trim()) p.set("q", v.q);
  const sp = sortParam(v.sort);
  if (sp) p.set("s", sp);
  if (v.coin) p.set("c", v.coin);
  if (v.tf) p.set("tf", v.tf);
  if (v.peek) p.set("peek", v.peek);
  const qs = p.toString();
  return "/scoreboard" + (qs ? `?${qs}` : "");
}

function viewFromQuery(query: URLSearchParams): View {
  const coin = query.get("c") ?? "";
  const tf = query.get("tf") ?? "";
  return {
    filter: filterFromSlug(query.get("v")),
    q: query.get("q") ?? "",
    sort: sortFromParam(query.get("s")),
    coin: COINS.includes(coin) ? coin : "",
    tf: TFS.includes(tf) ? tf : "",
    peek: (query.get("peek") ?? "").replace(/[^a-z0-9]/gi, "").slice(0, 24),
  };
}

const keyOfRow = (r: ScoreboardItem) => r.id;
const COIN = (a: string) => a.replace(/USDT$/, "");

export function ScoreboardPage() {
  useDocumentTitle(`Ledger — ${BASE_TITLE}`);
  const [data, setData] = useState<ScoreboardData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { query } = useRoute();
  const fromUrl = viewFromQuery(query);
  const [view, setViewState] = useState<View>(fromUrl);
  const written = useRef(ledgerUrl(fromUrl));
  const writeTimer = useRef<number | undefined>(undefined);
  const searchRef = useRef<HTMLInputElement>(null);

  // a URL change from outside (the Ledger nav link, a pasted link, the palette) wins over the local view
  const urlNow = ledgerUrl(fromUrl);
  useEffect(() => {
    if (urlNow === written.current) return;
    written.current = urlNow;
    window.clearTimeout(writeTimer.current);
    setViewState(viewFromQuery(new URLSearchParams(urlNow.split("?")[1] ?? "")));
  }, [urlNow]);
  useEffect(() => () => window.clearTimeout(writeTimer.current), []);

  const viewRef = useRef(view);
  viewRef.current = view;
  /** Change the view; the URL follows (typing is debounced: one history write per pause). */
  const setView = useCallback((patch: Partial<View>, delay = 0) => {
    const next = { ...viewRef.current, ...patch };
    viewRef.current = next;
    setViewState(next);
    window.clearTimeout(writeTimer.current);
    const go = () => {
      const url = ledgerUrl(next);
      if (url === written.current) return;
      written.current = url;
      navigate(url, { replace: true, keepScroll: true });
    };
    if (delay > 0) writeTimer.current = window.setTimeout(go, delay);
    else go();
  }, []);
  const { filter, q, sort, coin, tf, peek } = view;

  usePoll(
    (signal) =>
      getScoreboard()
        .then((d) => {
          if (signal.aborted) return;
          setData(d);
          setError(null);
        })
        .catch((e) => !signal.aborted && setError(e instanceof Error ? e.message : String(e))),
    10_000,
  );

  const rows = useMemo(() => (Array.isArray(data?.trials) ? data.trials : []), [data]);
  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const kept = rows.filter((r) => {
      if (filter !== "ALL" && r.verdict !== filter) return false;
      if (coin && r.asset !== coin) return false;
      if (tf && r.timeframe !== tf) return false;
      if (!needle) return true;
      return [r.id, r.asset, r.timeframe, r.format, r.family ?? "", r.verdict_label, r.diagnosis ?? ""]
        .join(" ")
        .toLowerCase()
        .includes(needle);
    });
    if (sort.key === DEFAULT_SORT.key && !sort.rev) return kept; // the API already lists newest first
    // a stable sort: ties keep the ledger's newest-first order; empty values always go last
    return kept
      .map((r) => ({ r, v: sortScore(r, sort.key) }))
      .sort((a, b) => {
        if (a.v === null || b.v === null) return a.v === null ? (b.v === null ? 0 : 1) : -1;
        return sort.rev ? a.v - b.v : b.v - a.v;
      })
      .map((x) => x.r);
  }, [rows, filter, q, sort, coin, tf]);

  const copyLink = async (r: ScoreboardItem) =>
    toast((await copyText(`${window.location.origin}/trial/${r.id}`)) ? "trial link copied" : "copy failed");
  const open = (r: ScoreboardItem) => navigate(`/trial/${r.id}`);
  const replay = (r: ScoreboardItem) => navigate(`/trial/${r.id}?replay=1`);
  const nav = useListNav(filtered, keyOfRow, {
    open,
    peek: (r) => setView({ peek: r.id }),
    replay,
    copy: copyLink,
  });
  const peekRow = peek ? rows.find((r) => r.id === peek) ?? null : null;
  const peekIdx = peekRow ? filtered.findIndex((r) => r.id === peekRow.id) : -1;
  // keep the list selection on the peeked row, and warm the next report
  useEffect(() => {
    if (!peekRow) return;
    nav.setSel(peekRow.id);
    const next = filtered[peekIdx + 1];
    if (next) void loadTrial(next.id).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [peekRow?.id]);
  const stepPeek = (d: number) => {
    const i = peekIdx + d;
    if (i >= 0 && i < filtered.length) setView({ peek: filtered[i].id });
  };

  const totals = data?.totals;
  const countOf = (k: Filter) =>
    k === "ALL"
      ? totals?.trials ?? 0
      : k === "APPROVED"
        ? totals?.approved ?? 0
        : k === "NO_BETTER_THAN_PLACEBO"
          ? totals?.no_better_than_placebo ?? 0
          : k === "FAILED_SAFETY"
            ? totals?.failed_safety ?? 0
            : totals?.untrialable ?? 0;
  const narrowed = filter !== "ALL" || !!q.trim() || !!coin || !!tf;
  const clearView = () => {
    setView({ filter: "ALL", q: "", coin: "", tf: "" });
    searchRef.current?.focus();
  };
  const sortValue = `${sort.rev ? "-" : ""}${sort.key}`;

  return (
    <div className="ledger page">
      <PageBar
        kicker="Public trials · nothing removed after running"
        title="Ledger"
        stats={(
          [
            ["ALL", "trials run", "var(--blue)"],
            ["APPROVED", "approved", "var(--green)"],
            ["NO_BETTER_THAN_PLACEBO", "no better than placebo", "var(--amber)"],
            ["FAILED_SAFETY", "failed safety", "var(--red)"],
            ["UNTRIALABLE", "untrialable", "var(--slate)"],
          ] as Array<[Filter, string, string]>
        ).map(([k, label, tone]) => ({
          key: k,
          label,
          tone,
          value: data ? <NumberTicker value={countOf(k)} /> : "–",
          active: filter === k,
          tip: k === "ALL" ? "Show every public trial" : `Show only: ${label}`,
          onClick: () => setView({ filter: k }),
        }))}
        actions={
          <>
            <Button
              variant="ghost"
              iconOnly
              icon={<IconCopy />}
              label="Copy a link to this view"
              onClick={async () => toast((await copyText(window.location.href)) ? "view link copied" : "copy failed")}
            />
            <LinkButton to="/" variant="primary" icon={<IconPlus />}>
              New trial
            </LinkButton>
          </>
        }
        info={{
          title: "The ledger",
          body: (
            <>
              <p>
                Every public trial, as it ran. Nothing is removed after a result comes in, and a re-run is listed as
                its own row.
              </p>
              <p>
                <b>Rank</b> is the strategy's place among its own AI look-alikes (1 is best). <b>IS Sharpe</b> is the
                in-sample Sharpe after fees and slippage. <b>Time</b> is the whole trial, end to end.
              </p>
              <p>Approved means it passed all six pre-registered gates. It is never a recommendation.</p>
            </>
          ),
        }}
        toolbar={
          <>
            <Segmented
              label="Verdict"
              value={filter}
              onChange={(f) => setView({ filter: f })}
              options={FILTERS.map((f) => ({
                value: f.key,
                label: f.key === "ALL" ? "All" : f.key === "NO_BETTER_THAN_PLACEBO" ? "No better" : f.key === "FAILED_SAFETY" ? "Safety" : f.label[0].toUpperCase() + f.label.slice(1),
                count: data ? countOf(f.key) : null,
                tone: f.key === "ALL" ? undefined : verdictColor(f.key),
                tip: f.key === "ALL" ? "every verdict" : f.label,
              }))}
            />
            <Select
              label="Coin"
              value={coin}
              onChange={(c) => setView({ coin: c })}
              options={COINS.map((c) => ({ value: c, label: c ? COIN(c) : "All", count: c ? rows.filter((r) => r.asset === c).length : rows.length }))}
            />
            <Select
              label="Bars"
              value={tf}
              onChange={(t) => setView({ tf: t })}
              options={TFS.map((t) => ({ value: t, label: t || "All", count: t ? rows.filter((r) => r.timeframe === t).length : rows.length }))}
            />
            <Select
              label="Sort"
              icon={<IconSort />}
              value={sortValue}
              onChange={(v) => setView({ sort: sortFromParam(v) })}
              options={SORT_KEYS.flatMap((k) => [
                { value: k as string, label: `${SORTS[k].label} · ${SORTS[k].natural}` },
                { value: `-${k}`, label: `${SORTS[k].label} · ${SORTS[k].reversed}` },
              ])}
            />
            <span className="tbar-grow" />
            <SearchField
              inputRef={searchRef}
              value={q}
              onChange={(text) => setView({ q: text }, 250)}
              placeholder="Search coin, family, diagnosis, id"
              label="Search trials"
            />
          </>
        }
      />

      {error && (
        <div className="alert" role="alert">
          <div className="alert-kicker">
            {data ? "could not refresh the ledger · showing the last copy" : "could not load the ledger"}
          </div>
          <p className="alert-reason">{error}</p>
        </div>
      )}

      {!data && !error && (
        <div className="ltable" aria-hidden="true">
          <div className="lsk" />
          <div className="lsk" />
          <div className="lsk" />
        </div>
      )}

      {data && totals && totals.trials === 0 && (
        <div className="empty-panel mod">
          <h2>The ledger is waiting for its first public trial.</h2>
          <p>Tick “public scoreboard” in the launcher and its verdict, rank and duration land here.</p>
          <LinkButton to="/" variant="primary" icon={<IconPlay />}>
            Run the first public trial
          </LinkButton>
        </div>
      )}

      {data && totals && rows.length > 0 && (
        <VerdictWall
          title="Every public trial"
          tiles={(() => {
            const kept = new Set(filtered.map((r) => r.id));
            return rows.map((r) => ({
              key: r.id,
              tone: verdictColor(r.verdict),
              mark: COIN(r.asset).slice(0, 1),
              label: `${verdictShort(r.verdict)}: ${r.family || `${r.format} strategy`}, ${COIN(r.asset)} ${r.timeframe}. Peek`,
              tip: `${r.family || `${r.format} strategy`}\n${COIN(r.asset)} ${r.timeframe} · ${verdictShort(r.verdict)}${r.diagnosis ? ` · ${r.diagnosis}` : ""}`,
              on: kept.has(r.id),
            }));
          })()}
          legend={FILTERS.map((f) => ({
            key: f.key,
            label: f.key === "ALL" ? "All" : f.key === "NO_BETTER_THAN_PLACEBO" ? "No better" : f.key === "FAILED_SAFETY" ? "Safety" : f.label[0].toUpperCase() + f.label.slice(1),
            tone: f.key === "ALL" ? undefined : verdictColor(f.key),
            count: countOf(f.key),
            active: filter === f.key,
            onClick: () => setView({ filter: f.key }),
          }))}
          onOpen={(id) => setView({ peek: id })}
        />
      )}
      {data && totals && totals.trials > 0 && (
        <div className="ltable" role="table" aria-label="Public trials" aria-rowcount={filtered.length}>
          <div className="lrow lhead" role="row">
            <span role="columnheader">Verdict</span>
            <span role="columnheader">Strategy</span>
            <span role="columnheader">Market</span>
            <SortHead k="rank" text="Rank" sort={sort} onSort={(k) => setView({ sort: sort.key === k ? { key: k, rev: !sort.rev } : { key: k, rev: false } })} num />
            <SortHead k="sharpe" text="IS Sharpe" sort={sort} onSort={(k) => setView({ sort: sort.key === k ? { key: k, rev: !sort.rev } : { key: k, rev: false } })} num />
            <SortHead k="time" text="Time" sort={sort} onSort={(k) => setView({ sort: sort.key === k ? { key: k, rev: !sort.rev } : { key: k, rev: false } })} num />
            <SortHead k="date" text="Date" sort={sort} onSort={(k) => setView({ sort: sort.key === k ? { key: k, rev: !sort.rev } : { key: k, rev: false } })} />
            <span role="columnheader" className="lhead-act">
              <span className="sr-only">Actions</span>
            </span>
          </div>
          {filtered.map((r) => (
            <div
              key={r.id}
              role="row"
              tabIndex={-1}
              className="lrow link row"
              data-row-key={r.id}
              data-selected={nav.sel === r.id || undefined}
              {...rowLinkProps(`/trial/${r.id}`)}
              onMouseEnter={() => nav.sel && nav.setSel(r.id)}
              style={{ ["--c" as string]: verdictColor(r.verdict) }}
            >
              <span className="lrow-verdict" role="cell" style={{ color: verdictColor(r.verdict) }}>
                <i />
                <span className="lrow-verdict-txt">
                  <b className="lrow-pill">{verdictShort(r.verdict)}</b>
                  {r.diagnosis && <em className="lrow-diag">{r.diagnosis}</em>}
                </span>
              </span>
              <span className="lrow-name" role="cell">
                <a
                  href={`/trial/${r.id}`}
                  className="lrow-title"
                  onClick={(e) => {
                    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                    e.preventDefault();
                    open(r);
                  }}
                >
                  {r.family || `${r.format} strategy`}
                </a>
                <em className="mono">{r.id}</em>
              </span>
              <span className="mono lrow-mkt" role="cell">
                <b>{COIN(r.asset)}</b> {r.timeframe}
              </span>
              <span className="mono num lrank" role="cell">
                {r.rank && r.of ? (
                  <span
                    className="lrank-wrap"
                    data-tip={`Rank ${r.rank} of ${r.of}\n${r.rank - 1} look-alike${r.rank === 2 ? "" : "s"} scored higher in-sample`}
                  >
                    <span className="lrank-track" aria-hidden="true">
                      <b />
                      <i style={{ left: `${((r.of - r.rank) / r.of) * 100}%` }} />
                    </span>
                    {r.rank}/{r.of}
                  </span>
                ) : (
                  "—"
                )}
              </span>
              <span className="mono num" role="cell">
                {fmtNum(r.is_sharpe, 2)}
              </span>
              <span className="mono num" role="cell">
                {fmtMs(r.duration_ms)}
              </span>
              <span className="mono dim lrow-date" role="cell">
                {fmtDate(r.created_at)}
              </span>
              <span className="ract lrow-act" role="cell">
                <Button size="sm" variant="ghost" iconOnly icon={<IconPlay />} label={`Replay trial ${r.id} (p)`} onClick={() => replay(r)} />
                <Button size="sm" variant="ghost" iconOnly icon={<IconPeek />} label={`Peek at trial ${r.id} (space)`} onClick={() => setView({ peek: r.id })} />
                <Button size="sm" variant="ghost" iconOnly icon={<IconCopy />} label={`Copy the link to trial ${r.id} (c)`} onClick={() => void copyLink(r)} />
                <Button
                  size="sm"
                  variant="secondary"
                  className="ract-open"
                  iconRight={<IconArrowRight />}
                  aria-label={`Open the dossier of trial ${r.id} (enter)`}
                  tip="Open the dossier (enter)"
                  onClick={() => open(r)}
                >
                  Open
                </Button>
              </span>
            </div>
          ))}
          {filtered.length === 0 && (
            <div className="lrow-empty">
              <span>
                No trials match this view{q ? ` and the search “${q}”` : ""}.
              </span>
              {narrowed && (
                <Button size="sm" variant="secondary" onClick={clearView}>
                  Show all trials
                </Button>
              )}
            </div>
          )}
          <div className="ledger-foot" role="status">
            <span>
              {filtered.length} of {totals.trials} public trials
              {filtered.length > 1 ? ` · ${sortText(sort)}` : ""}
            </span>
            <span className="ledger-keys" aria-hidden="true">
              <kbd className="kbd">j</kbd>
              <kbd className="kbd">k</kbd> move · <kbd className="kbd">space</kbd> peek · <kbd className="kbd">p</kbd> replay
            </span>
          </div>
        </div>
      )}

      <Drawer
        open={!!peekRow}
        onClose={() => setView({ peek: "" })}
        kicker={peekRow ? `${verdictShort(peekRow.verdict)} · ${COIN(peekRow.asset)} ${peekRow.timeframe}` : ""}
        title={peekRow ? peekRow.family || `${peekRow.format} strategy` : ""}
        position={peekIdx >= 0 ? `${peekIdx + 1} of ${filtered.length}` : undefined}
        onPrev={peekIdx > 0 ? () => stepPeek(-1) : undefined}
        onNext={peekIdx >= 0 && peekIdx < filtered.length - 1 ? () => stepPeek(1) : undefined}
        footer={
          peekRow && (
            <>
              <LinkButton to={`/trial/${peekRow.id}`} variant="primary" iconRight={<IconArrowRight />}>
                Open the dossier
              </LinkButton>
              <LinkButton to={`/trial/${peekRow.id}?replay=1`} variant="secondary" icon={<IconPlay />}>
                Replay
              </LinkButton>
              <Button variant="ghost" icon={<IconCopy />} onClick={() => void copyLink(peekRow)}>
                Copy link
              </Button>
            </>
          )
        }
      >
        {peekRow && <TrialPeekBody id={peekRow.id} />}
      </Drawer>
    </div>
  );
}

function SortHead({
  k,
  text,
  sort,
  onSort,
  num,
}: {
  k: SortKey;
  text: string;
  sort: Sort;
  onSort: (k: SortKey) => void;
  num?: boolean;
}) {
  const on = sort.key === k;
  const meta = SORTS[k];
  // the arrow shows the order of the column's values: ↑ low to high, ↓ high to low
  const up = on ? meta.up !== sort.rev : meta.up;
  const label = on
    ? `${meta.label}: sorted ${sort.rev ? meta.reversed : meta.natural}. Sort ${sort.rev ? meta.natural : meta.reversed}`
    : `Sort by ${meta.label}, ${meta.natural}`;
  return (
    <span className={num ? "num" : undefined} role="columnheader" aria-sort={on ? (up ? "ascending" : "descending") : "none"}>
      <button type="button" className={`lsort ${on ? "on" : ""}`} onClick={() => onSort(k)} aria-label={label}>
        {text}
        <i aria-hidden="true">{on ? (up ? "↑" : "↓") : "↕"}</i>
      </button>
    </span>
  );
}
