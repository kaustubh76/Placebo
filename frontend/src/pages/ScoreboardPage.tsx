import { useDocumentTitle, BASE_TITLE } from "../hooks";
import { useEffect, useMemo, useRef, useState } from "react";
import { getScoreboard } from "../api";
import { NumberTicker } from "../components/motion/Motion";
import { fmtDate, fmtMs, fmtNum, verdictColor, verdictShort } from "../format";
import { Link, navigate, rowLinkProps, useRoute } from "../router";
import type { ScoreboardData, VerdictCode } from "../types";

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

function ledgerUrl(filter: Filter, q: string): string {
  const p = new URLSearchParams();
  if (FILTER_SLUG[filter]) p.set("v", FILTER_SLUG[filter]);
  if (q.trim()) p.set("q", q);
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
  const [filter, setFilterState] = useState<Filter>(() => filterFromSlug(vParam));
  const [q, setQState] = useState(qParam);
  const written = useRef(ledgerUrl(filterFromSlug(vParam), qParam));
  const writeTimer = useRef<number | undefined>(undefined);

  // a URL change from outside (the Ledger nav link, a pasted link) wins over the local view
  useEffect(() => {
    const url = ledgerUrl(filterFromSlug(vParam), qParam);
    if (url === written.current) return;
    written.current = url;
    window.clearTimeout(writeTimer.current);
    setFilterState(filterFromSlug(vParam));
    setQState(qParam);
  }, [vParam, qParam]);
  useEffect(() => () => window.clearTimeout(writeTimer.current), []);

  function writeUrl(f: Filter, text: string, delay: number) {
    window.clearTimeout(writeTimer.current);
    const go = () => {
      const url = ledgerUrl(f, text);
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
  /** Before leaving for a trial, make sure the URL holds the view being left. */
  const flushView = () => writeUrl(filter, q, 0);

  useEffect(() => {
    let alive = true;
    const load = () => {
      getScoreboard()
        .then((d) => {
          if (!alive) return;
          setData(d);
          setError(null);
        })
        .catch((e) => alive && setError(e instanceof Error ? e.message : String(e)));
    };
    load();
    const id = window.setInterval(load, 10000);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, []);

  const filtered = useMemo(() => {
    const rows = data?.trials ?? [];
    const needle = q.trim().toLowerCase();
    return rows.filter((r) => {
      if (filter !== "ALL" && r.verdict !== filter) return false;
      if (!needle) return true;
      return [r.id, r.asset, r.timeframe, r.format, r.family ?? "", r.verdict_label, r.diagnosis ?? ""]
        .join(" ")
        .toLowerCase()
        .includes(needle);
    });
  }, [data, filter, q]);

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
        <input
          type="search"
          className="lsearch"
          placeholder="search coin, family, diagnosis…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          aria-label="Search trials"
        />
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
          <div className="lrow lhead" aria-hidden="true">
            <span>verdict</span>
            <span>strategy</span>
            <span>market</span>
            <span className="num">rank</span>
            <span className="num">is sharpe</span>
            <span className="num">time</span>
            <span>date</span>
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
                <b>{r.family || `${r.format} strategy`}</b>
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
            <div className="lrow-empty micro">no trials match this filter{q ? ` and search “${q}”` : ""}.</div>
          )}
          <div className="ledger-foot micro">
            {filtered.length} of {totals.trials} public trials shown
          </div>
        </div>
      )}
    </div>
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
