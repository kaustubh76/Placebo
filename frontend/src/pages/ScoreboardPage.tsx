import { useDocumentTitle, BASE_TITLE, usePoll } from "../hooks";
import { useEffect, useMemo, useRef, useState } from "react";
import { getScoreboard } from "../api";
import { NumberTicker } from "../components/motion/Motion";
import { fmtDate, fmtMs, fmtNum, verdictColor, verdictShort } from "../format";
import { Link, navigate, rowLinkProps, useRoute } from "../router";
import type { ScoreboardData, ScoreboardItem, VerdictCode } from "../types";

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

function ledgerUrl(filter: Filter, q: string, sort: Sort = DEFAULT_SORT): string {
  const p = new URLSearchParams();
  if (FILTER_SLUG[filter]) p.set("v", FILTER_SLUG[filter]);
  if (q.trim()) p.set("q", q);
  const sp = sortParam(sort);
  if (sp) p.set("s", sp);
  const qs = p.toString();
  return "/scoreboard" + (qs ? `?${qs}` : "");
}

export function ScoreboardPage() {
  useDocumentTitle(`Ledger — ${BASE_TITLE}`);
  const [data, setData] = useState<ScoreboardData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { query } = useRoute();
  const vParam = query.get("v");
  const qParam = query.get("q") ?? "";
  const sParam = query.get("s");
  const [filter, setFilterState] = useState<Filter>(() => filterFromSlug(vParam));
  const [q, setQState] = useState(qParam);
  const [sort, setSortState] = useState<Sort>(() => sortFromParam(sParam));
  const written = useRef(ledgerUrl(filterFromSlug(vParam), qParam, sortFromParam(sParam)));
  const writeTimer = useRef<number | undefined>(undefined);
  const searchRef = useRef<HTMLInputElement>(null);

  // a URL change from outside (the Ledger nav link, a pasted link) wins over the local view
  useEffect(() => {
    const url = ledgerUrl(filterFromSlug(vParam), qParam, sortFromParam(sParam));
    if (url === written.current) return;
    written.current = url;
    window.clearTimeout(writeTimer.current);
    setFilterState(filterFromSlug(vParam));
    setQState(qParam);
    setSortState(sortFromParam(sParam));
  }, [vParam, qParam, sParam]);
  useEffect(() => () => window.clearTimeout(writeTimer.current), []);

  // "/" jumps to the search, unless something else is being typed into
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      e.preventDefault();
      searchRef.current?.focus();
      searchRef.current?.select();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  function writeUrl(f: Filter, text: string, delay: number, so: Sort = sort) {
    window.clearTimeout(writeTimer.current);
    const go = () => {
      const url = ledgerUrl(f, text, so);
      if (url === written.current) return;
      written.current = url;
      navigate(url, { replace: true, keepScroll: true });
    };
    // typing is debounced: one history write per pause, well under browsers' replaceState limits
    if (delay > 0) writeTimer.current = window.setTimeout(go, delay);
    else go();
  }
  const setFilter = (f: Filter) => {
    setFilterState(f);
    writeUrl(f, q, 0);
  };
  const setQ = (text: string) => {
    setQState(text);
    writeUrl(filter, text, 250);
  };
  const setSort = (so: Sort) => {
    setSortState(so);
    writeUrl(filter, q, 0, so);
  };
  /** A column header: first press sorts the natural way, the next reverses. */
  const toggleSort = (key: SortKey) =>
    setSort(sort.key === key ? { key, rev: !sort.rev } : { key, rev: false });
  const clearView = () => {
    const hadSearch = q.trim() !== "";
    setFilterState("ALL");
    setQState("");
    writeUrl("ALL", "", 0);
    // the button that was pressed is gone: hand focus to where the view is set
    if (hadSearch) searchRef.current?.focus();
  };
  /** Before leaving for a trial, make sure the URL holds the view being left. */
  const flushView = () => writeUrl(filter, q, 0);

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

  const filtered = useMemo(() => {
    const rows = Array.isArray(data?.trials) ? data.trials : [];
    const needle = q.trim().toLowerCase();
    const kept = rows.filter((r) => {
      if (filter !== "ALL" && r.verdict !== filter) return false;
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
  }, [data, filter, q, sort]);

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

  return (
    <div className="ledger">
      <header className="ledger-head">
        <div>
          <span className="micro">public trials · no exclusions after running</span>
          <h1 className="page-title">Ledger</h1>
        </div>
        <Link to="/" className="text-btn big">
          put a strategy on trial →
        </Link>
      </header>

      {error && (
        <div className="alert" role="alert">
          <div className="alert-kicker">
            {data ? "could not refresh the ledger · showing the last copy" : "could not load the ledger"}
          </div>
          <p className="alert-reason">{error}</p>
        </div>
      )}

      <div className="ledger-totals">
        <Total label="trials run" value={totals?.trials} color="var(--blue)" active={filter === "ALL"} onClick={() => setFilter("ALL")} />
        <Total label="approved" value={totals?.approved} color="var(--green)" active={filter === "APPROVED"} onClick={() => setFilter("APPROVED")} />
        <Total label="no better than placebo" value={totals?.no_better_than_placebo} color="var(--amber)" active={filter === "NO_BETTER_THAN_PLACEBO"} onClick={() => setFilter("NO_BETTER_THAN_PLACEBO")} />
        <Total label="failed safety" value={totals?.failed_safety} color="var(--red)" active={filter === "FAILED_SAFETY"} onClick={() => setFilter("FAILED_SAFETY")} />
        <Total label="untrialable" value={totals?.untrialable} color="var(--slate)" active={filter === "UNTRIALABLE"} onClick={() => setFilter("UNTRIALABLE")} />
      </div>

      <div className="ledger-bar">
        <div className="ltabs" role="tablist" aria-label="Filter by verdict">
          {FILTERS.map((f) => (
            <button
              key={f.key}
              type="button"
              role="tab"
              aria-selected={filter === f.key}
              className={`ltab ${filter === f.key ? "on" : ""}`}
              onClick={() => setFilter(f.key)}
            >
              {f.label}
              <span>{data ? countOf(f.key) : "–"}</span>
            </button>
          ))}
        </div>
        <div className="ledger-tools">
          <label className="lsort-pick">
            <span className="micro">sort</span>
            <select
              value={`${sort.rev ? "-" : ""}${sort.key}`}
              onChange={(e) => setSort(sortFromParam(e.target.value))}
              aria-label="Sort trials"
            >
              {SORT_KEYS.flatMap((k) => [
                <option key={k} value={k}>
                  {SORTS[k].label} · {SORTS[k].natural}
                </option>,
                <option key={`-${k}`} value={`-${k}`}>
                  {SORTS[k].label} · {SORTS[k].reversed}
                </option>,
              ])}
            </select>
          </label>
          <span className="lsearch-wrap">
            <input
              ref={searchRef}
              type="search"
              className="lsearch"
              placeholder="search coin, family, diagnosis…"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                // on a phone the search key only closes the keyboard; the list already follows the text
                if (e.key === "Enter" && window.matchMedia("(hover: none)").matches) e.currentTarget.blur();
              }}
              aria-label="Search trials"
              aria-keyshortcuts="/"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="search"
            />
            <kbd className="lsearch-key" aria-hidden="true">
              /
            </kbd>
          </span>
        </div>
      </div>

      {!data && !error && (
        <div className="ltable" aria-hidden="true">
          <div className="lsk" />
          <div className="lsk" />
          <div className="lsk" />
        </div>
      )}

      {data && totals && totals.trials === 0 && (
        <div className="ledger-empty">
          <span className="micro">empty ledger</span>
          <h2>The scoreboard is waiting for its first trial.</h2>
          <p className="micro">
            Tick “public scoreboard” in the launch settings and its verdict, rank and duration land here.
          </p>
          <Link to="/" className="text-btn big">
            run the first public trial →
          </Link>
        </div>
      )}

      {data && totals && totals.trials > 0 && (
        <div className="ltable">
          <div className="lrow lhead">
            <span aria-hidden="true">verdict</span>
            <span aria-hidden="true">strategy</span>
            <span aria-hidden="true">market</span>
            <SortHead k="rank" text="rank" sort={sort} onSort={toggleSort} num />
            <SortHead k="sharpe" text="is sharpe" sort={sort} onSort={toggleSort} num />
            <SortHead k="time" text="time" sort={sort} onSort={toggleSort} num />
            <SortHead k="date" text="date" sort={sort} onSort={toggleSort} />
          </div>
          {filtered.map((r) => (
            <div
              key={r.id}
              role="link"
              tabIndex={0}
              className="lrow link"
              {...rowLinkProps(`/trial/${r.id}`, flushView)}
              onKeyDown={(e) => {
                if (e.target !== e.currentTarget) return;
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                    window.open(`/trial/${r.id}`, "_blank", "noopener");
                    return;
                  }
                  flushView();
                  navigate(`/trial/${r.id}`);
                }
              }}
              style={{ ["--c" as string]: verdictColor(r.verdict) }}
            >
              <span className="lrow-verdict" style={{ color: verdictColor(r.verdict) }}>
                <i />
                <span className="lrow-verdict-txt">
                  {verdictShort(r.verdict)}
                  {r.diagnosis && <em className="lrow-diag">{r.diagnosis}</em>}
                </span>
              </span>
              <span className="lrow-name">
                <b title={r.family || `${r.format} strategy`}>{r.family || `${r.format} strategy`}</b>
                <em className="mono">{r.id}</em>
              </span>
              <span className="mono">
                {r.asset} · {r.timeframe}
              </span>
              <span className="mono num lrank">
                {r.rank && r.of ? (
                  <>
                    <span className="lrank-track" aria-hidden="true">
                      <b />
                      <i style={{ left: `${((r.of - r.rank) / r.of) * 100}%` }} />
                    </span>
                    {r.rank}/{r.of}
                  </>
                ) : (
                  "—"
                )}
              </span>
              <span className="mono num">{fmtNum(r.is_sharpe, 2)}</span>
              <span className="mono num">{fmtMs(r.duration_ms)}</span>
              <span className="mono dim lrow-date">
                <span className="lrow-date-txt">{fmtDate(r.created_at)}</span>
                <button
                  type="button"
                  className="lrow-replay"
                  {...rowLinkProps(`/trial/${r.id}?replay=1`, flushView)}
                  aria-label={`Replay trial ${r.id}`}
                >
                  ▶ replay
                </button>
              </span>
            </div>
          ))}
          {filtered.length === 0 && (
            <div className="lrow-empty micro">
              no trials match this filter{q ? ` and search “${q}”` : ""}.{" "}
              {(q.trim() || filter !== "ALL") && (
                <button type="button" className="text-btn" onClick={clearView}>
                  {q.trim() && filter !== "ALL" ? "clear filter and search" : q.trim() ? "clear search" : "show all trials"}
                </button>
              )}
            </div>
          )}
          <div className="ledger-foot micro" role="status">
            {filtered.length} of {totals.trials} public trials shown
            {filtered.length > 1 ? ` · sorted by ${sortText(sort)}` : ""}
          </div>
        </div>
      )}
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
    <span className={num ? "num" : undefined}>
      <button type="button" className={`lsort ${on ? "on" : ""}`} onClick={() => onSort(k)} aria-label={label} aria-pressed={on}>
        {text}
        <i aria-hidden="true">{up ? "↑" : "↓"}</i>
      </button>
    </span>
  );
}

function Total({
  label,
  value,
  color,
  active,
  onClick,
}: {
  label: string;
  value: number | undefined;
  color: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={`lt ${active ? "on" : ""}`}
      onClick={onClick}
      style={{ ["--c" as string]: color }}
      aria-pressed={active}
    >
      <span className="lt-val">
        <NumberTicker value={value ?? null} />
      </span>
      <span className="micro lt-label">
        <i />
        {label}
      </span>
    </button>
  );
}
