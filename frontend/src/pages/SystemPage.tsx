import { useEffect, useMemo, useRef, useState } from "react";
import { ApiError, getHealth, getScoreboard } from "../api";
import { copyText, fmtInt, fmtPct, fmtTokens, timeAgo } from "../format";
import { BASE_TITLE, toast, useDocumentTitle } from "../hooks";
import type { HealthData, ScoreboardData } from "../types";
import { Button, LinkButton } from "../ui/Button";
import { IconArrowRight, IconBolt, IconCopy, IconRefresh, IconTrend } from "../ui/icons";
import { PageBar } from "../ui/PageBar";
import { Popover } from "../ui/Popover";

const ASSETS = ["BTCUSDT", "ETHUSDT", "SOLUSDT"];
const TIMEFRAMES = ["1h", "4h", "1d"];
const COIN = (a: string) => a.replace(/USDT$/, "");

/** A half-circle gauge: how much of today's model budget is spent. */
function Gauge({ share, label }: { share: number; label: string }) {
  const s = Math.max(0, Math.min(1, share));
  const r = 52;
  const len = Math.PI * r;
  return (
    <svg viewBox="0 0 120 70" className="gauge" role="img" aria-label={label}>
      <path d="M8 62 A52 52 0 0 1 112 62" className="gauge-track" />
      <path d="M8 62 A52 52 0 0 1 112 62" className="gauge-fill" style={{ strokeDasharray: `${len * s} ${len}` }} />
    </svg>
  );
}

/** A ring: the router's answers split by who served them. */
function Ring({ parts, label }: { parts: Array<{ v: number; cls: string }>; label: string }) {
  const total = parts.reduce((n, p) => n + p.v, 0);
  const r = 34;
  const c = 2 * Math.PI * r;
  let off = 0;
  return (
    <svg viewBox="0 0 90 90" className="ring" role="img" aria-label={label}>
      <circle cx="45" cy="45" r={r} className="ring-track" />
      {total > 0 &&
        parts.map((p, i) => {
          const len = (p.v / total) * c;
          const el = <circle key={i} cx="45" cy="45" r={r} className={`ring-seg ${p.cls}`} style={{ strokeDasharray: `${len} ${c - len}`, strokeDashoffset: -off }} />;
          off += len;
          return el;
        })}
    </svg>
  );
}

function DataCell({ asset, tf, ok, trials }: { asset: string; tf: string; ok: boolean | undefined; trials: number }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={ref}
        type="button"
        className={`im2-cell ${ok ? "ok" : "miss"}`}
        aria-expanded={open}
        aria-label={`${COIN(asset)} ${tf}: ${ok ? "available" : "missing"}, ${trials} public trials`}
        onClick={() => setOpen((o) => !o)}
      >
        <i aria-hidden="true" />
        <span className="im2-state">{ok ? "available" : "missing"}</span>
        <span className="im2-n">{trials} trials</span>
      </button>
      <Popover open={open} onClose={() => setOpen(false)} anchor={ref} label={`${COIN(asset)} ${tf} market data`} className="pop-info">
        <div className="pop-info-head">
          <span className="pop-kicker">Market data</span>
          <h3>
            {asset} · {tf}
          </h3>
        </div>
        <div className="pop-info-body">
          <p>
            {ok
              ? "Cached as local parquet: trials read it without any API key, and the live feed appends fresh closed bars."
              : "Not cached on this server: trials on this market cannot run until it is fetched."}
          </p>
          <p>
            <b>{trials}</b> public trial{trials === 1 ? "" : "s"} ran on it.
          </p>
          {trials > 0 && (
            <LinkButton to={`/scoreboard?c=${asset}&tf=${tf}`} size="sm" variant="secondary" iconRight={<IconArrowRight />}>
              Show them in the ledger
            </LinkButton>
          )}
        </div>
      </Popover>
    </>
  );
}

export function SystemPage() {
  useDocumentTitle(`Instruments — ${BASE_TITLE}`);
  const [health, setHealth] = useState<HealthData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [errStatus, setErrStatus] = useState(0);
  const [loading, setLoading] = useState(true);
  const [auto, setAuto] = useState(true);
  const [checkedAt, setCheckedAt] = useState<string | null>(null);
  const [board, setBoard] = useState<ScoreboardData | null>(null);

  function load(signal?: AbortSignal) {
    setLoading(true);
    return getHealth()
      .then((h) => {
        if (signal?.aborted) return;
        setHealth(h);
        setError(null);
        setCheckedAt(new Date().toISOString());
      })
      .catch((e) => {
        if (signal?.aborted) return;
        setError(e instanceof Error ? e.message : String(e));
        setErrStatus(e instanceof ApiError ? e.status : 0);
      })
      .finally(() => !signal?.aborted && setLoading(false));
  }

  useEffect(() => {
    const ac = new AbortController();
    void load(ac.signal);
    getScoreboard()
      .then(setBoard)
      .catch(() => undefined);
    return () => ac.abort();
  }, []);
  useEffect(() => {
    if (!auto) return;
    const id = window.setInterval(() => void load(), 15_000);
    return () => window.clearInterval(id);
  }, [auto]);

  const router = health?.router;
  const ultraShare = router && router.requests > 0 ? router.served_ultra / router.requests : null;
  const budgetShare = health ? Math.min(1, Math.max(0, (health.daily_output_tokens ?? 0) / Math.max(1, health.daily_cap ?? 0))) : 0;
  const dataAvailable = health?.data_available ?? {};
  const series = Object.values(dataAvailable);
  const trialsOn = useMemo(() => {
    const m: Record<string, number> = {};
    for (const t of board?.trials ?? []) m[`${t.asset}_${t.timeframe}`] = (m[`${t.asset}_${t.timeframe}`] ?? 0) + 1;
    return m;
  }, [board]);
  const feed = health?.live_feed?.feed;
  const fwd = health?.live_feed?.forward;

  return (
    <div className="inst2 page">
      <PageBar
        kicker="Diagnostics · this server"
        title="Instruments"
        stats={[
          { key: "data", label: "market series", value: health ? `${series.filter(Boolean).length}/${series.length}` : "–", tone: series.every(Boolean) ? "var(--green)" : "var(--amber)" },
          { key: "ultra", label: "served by Ultra-fast", value: ultraShare === null ? "—" : fmtPct(ultraShare, 0), tone: "var(--signal)", tip: "Share of look-alike calls since this server started" },
          { key: "budget", label: "budget used today", value: health ? fmtPct(budgetShare, 0) : "–", tone: budgetShare > 0.8 ? "var(--red)" : "var(--blue)" },
          {
            key: "sandbox",
            label: "python sandbox",
            value: health ? (health.sandbox_available === false ? "off" : health.sandbox_mode) : "–",
            tone: health?.sandbox_available === false ? "var(--amber)" : "var(--green)",
          },
        ]}
        actions={
          <>
            <Button variant="ghost" pressed={auto} onClick={() => setAuto((a) => !a)} tip="Re-check every 15 seconds">
              Auto-refresh {auto ? "on" : "off"}
            </Button>
            <Button
              variant="ghost"
              iconOnly
              icon={<IconCopy />}
              label="Copy the health report as JSON"
              onClick={async () => toast((await copyText(JSON.stringify(health, null, 2))) ? "health JSON copied" : "copy failed")}
              disabled={!health}
            />
            <Button variant="secondary" icon={<IconRefresh />} loading={loading} onClick={() => void load()}>
              Re-check
            </Button>
          </>
        }
        info={{
          title: "What these instruments read",
          body: (
            <>
              <p>
                <b>Translation</b> turns Python, Pine or English into the strategy language; the hosted copy runs the strategy
                language only. <b>The sandbox</b> runs only the pasted Python, never AI output, with the network denied and
                time and memory capped.
              </p>
              <p>
                <b>Ultra-fast</b> writes the look-alikes; a reply served elsewhere is sent again. <b>The budget guard</b>{" "}
                refuses new trials once the day&rsquo;s output-token cap is reached.
              </p>
            </>
          ),
        }}
      />
      {checkedAt && (
        <p className="inst2-checked">
          Checked {timeAgo(checkedAt)}
          {health?.protocol_version ? ` · protocol ${health.protocol_version}` : ""}
        </p>
      )}

      {error && (
        <div className="alert" role="alert">
          <div className="alert-kicker">{errStatus === 0 ? "api unreachable" : "api error"}</div>
          <p className="alert-reason">{error}</p>
        </div>
      )}

      {!health && !error && (
        <div className="inst2-grid" aria-hidden="true">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="sk inst2-sk" />
          ))}
        </div>
      )}

      {health && (
        <>
          <div className="inst2-grid">
            <section className="mod inst2-mod">
              <div className="mod-head">
                <h2 className="mod-k">Budget guard</h2>
                <span className="inst2-pill">{fmtTokens(health.trial_cap)} per trial</span>
              </div>
              <div className="mod-body inst2-gauge">
                <Gauge share={budgetShare} label={`${fmtPct(budgetShare, 0)} of today's model budget used`} />
                <div className="inst2-gauge-read">
                  <b>{fmtTokens(health.daily_output_tokens)}</b>
                  <span>of {fmtTokens(health.daily_cap)} output tokens today</span>
                </div>
              </div>
            </section>

            <section className="mod inst2-mod">
              <div className="mod-head">
                <h2 className="mod-k">Look-alike router</h2>
                <LinkButton to="/speed" size="sm" variant="ghost" icon={<IconBolt />}>
                  Speed
                </LinkButton>
              </div>
              <div className="mod-body inst2-ring">
                <Ring
                  label={`${fmtInt(router?.served_ultra)} served by Ultra-fast, ${fmtInt(router?.served_other)} elsewhere, ${fmtInt(router?.errors)} errors`}
                  parts={[
                    { v: router?.served_ultra ?? 0, cls: "u" },
                    { v: router?.served_other ?? 0, cls: "o" },
                    { v: router?.errors ?? 0, cls: "e" },
                  ]}
                />
                <dl className="inst2-kv">
                  <div>
                    <dt>
                      <i className="u" /> Ultra-fast
                    </dt>
                    <dd>{fmtInt(router?.served_ultra)}</dd>
                  </div>
                  <div>
                    <dt>
                      <i className="o" /> elsewhere, re-sent
                    </dt>
                    <dd>{fmtInt(router?.served_other)}</dd>
                  </div>
                  <div>
                    <dt>
                      <i className="e" /> errors
                    </dt>
                    <dd>{fmtInt(router?.errors)}</dd>
                  </div>
                  <div>
                    <dt>since this server started</dt>
                    <dd>{fmtInt(router?.requests)} calls</dd>
                  </div>
                </dl>
              </div>
            </section>

            <section className="mod inst2-mod">
              <div className="mod-head">
                <h2 className="mod-k">Translation</h2>
                <span className={`inst2-pill ${health.translation === false ? "warn" : "ok"}`}>{health.translation === false ? "off" : "on"}</span>
              </div>
              <div className="mod-body">
                <p className="inst2-big">{health.translation === false ? "strategy language only" : health.claude_backend}</p>
                <p className="inst2-note">
                  {health.translation === false
                    ? "No Claude key on this server: Python, Pine and English are refused up front, before any model call."
                    : "Claude translates the strategy, writes its choice manifest and explains the verdict."}
                </p>
              </div>
            </section>

            <section className="mod inst2-mod">
              <div className="mod-head">
                <h2 className="mod-k">User code isolation</h2>
                <span className={`inst2-pill ${health.sandbox_available === false ? "warn" : "ok"}`}>{health.sandbox_mode || "—"}</span>
              </div>
              <div className="mod-body">
                <p className="inst2-big">{health.sandbox_available === false ? "no sandbox" : `${health.sandbox_mode} sandbox`}</p>
                <p className="inst2-note">
                  {health.sandbox_available === false
                    ? health.sandbox_reason ?? "Python trials cannot run here; strategy-language trials do not need the sandbox."
                    : "Only the pasted Python runs here, never AI output; network denied, time and memory capped."}
                </p>
              </div>
            </section>
          </div>

          <section className="mod inst2-data">
            <div className="mod-head">
              <h2 className="mod-k">Market data · click a cell</h2>
              <div className="mod-head-r">
                {feed && (
                  <span
                    className={`feed-chip ${feed.errors && !feed.last_ok ? "bad" : "good"}`}
                    data-tip={`Binance public feed\n${fmtInt(feed.fetches)} fetches · ${fmtInt(feed.bars_added)} bars added · ${fmtInt(feed.errors)} errors${fwd ? `\n${fmtInt(fwd.updates)} forward updates` : ""}`}
                  >
                    <i aria-hidden="true" />
                    Live feed {feed.last_ok ? timeAgo(feed.last_ok) : "waiting"}
                  </span>
                )}
                <LinkButton to="/forward" size="sm" variant="ghost" icon={<IconTrend />}>
                  Forward trials
                </LinkButton>
              </div>
            </div>
            <div className="im2">
              <span />
              {TIMEFRAMES.map((tf) => (
                <span key={tf} className="im2-head">
                  {tf}
                </span>
              ))}
              {ASSETS.map((a) => [
                <span key={`${a}-k`} className="im2-asset">
                  {COIN(a)}
                </span>,
                ...TIMEFRAMES.map((tf) => (
                  <DataCell key={`${a}-${tf}`} asset={a} tf={tf} ok={dataAvailable[`${a}_${tf}`]} trials={trialsOn[`${a}_${tf}`] ?? 0} />
                )),
              ])}
            </div>
          </section>
        </>
      )}
    </div>
  );
}
