import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError } from "../api";
import {
  BenchCalls,
  BenchFigs,
  BenchNote,
  BenchRuns,
  BenchTimeline,
  METHOD_URL,
  RAW_URL,
  benchFacts,
} from "../components/speed/BenchExhibit";
import type { BenchView } from "../components/speed/BenchExhibit";
import { RaceResult, RaceView } from "../components/speed/RaceView";
import { timeAgo } from "../format";
import { BASE_TITLE, useDocumentTitle } from "../hooks";
import { Button, LinkButton } from "../ui/Button";
import { IconArrowRight, IconArrowUpRight, IconBolt, IconLayers, IconPlay } from "../ui/icons";
import { PageBar } from "../ui/PageBar";
import { InfoButton, Select } from "../ui/Popover";
import { Segmented, Tabs, tabPanelProps } from "../ui/Segmented";
import type { RaceEvent, RaceRecord, RaceState, SpeedInfo } from "../speedApi";
import {
  applyRaceEvent,
  emptyRace,
  fmtSec,
  fmtTokS,
  fmtX,
  getRace,
  getRaces,
  getSpeed,
  runRace,
  sameModelRows,
  shortModel,
} from "../speedApi";

type Mode = "idle" | "live" | "replay" | "shown";

// the race's three library strategies, shown while /api/speed loads so the bar keeps its size
const RACE_PLACEHOLDER = [
  { id: "ema20_100", name: "EMA 20/100 crossover (4h)" },
  { id: "tsmom28", name: "Time-series momentum (28 days)" },
  { id: "boll20", name: "Bollinger breakout 20/2σ" },
];

/** A clock in ms that advances on animation frames while `active`. */
function useClock(active: boolean, origin: number): number {
  const [t, setT] = useState(0);
  useEffect(() => {
    if (!active) return;
    setT(0); // a new run starts at zero, never at the last run's end
    let id = 0;
    const tick = () => {
      setT(performance.now() - origin);
      id = requestAnimationFrame(tick);
    };
    id = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(id);
  }, [active, origin]);
  return t;
}

function finalState(rec: RaceRecord): RaceState {
  const cells = rec.summary.lanes.ultra.calls || 4;
  let s: RaceState = { ...emptyRace(cells), raceId: rec.id, strategyId: rec.strategy_id };
  for (const ev of rec.events ?? []) s = applyRaceEvent(s, ev);
  return { ...s, summary: rec.summary };
}

function lastT(rec: RaceRecord): number {
  let m = 0;
  for (const ev of rec.events ?? []) if ("t" in ev && typeof ev.t === "number") m = Math.max(m, ev.t);
  return m;
}

export function SpeedPage() {
  useDocumentTitle(`Speed: Ultra-fast vs standard serving — ${BASE_TITLE}`);
  const [info, setInfo] = useState<SpeedInfo | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [strategy, setStrategy] = useState<string>("ema20_100");
  const [race, setRace] = useState<RaceState>(() => emptyRace(4));
  const [mode, setMode] = useState<Mode>("idle");
  const [record, setRecord] = useState<RaceRecord | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [history, setHistory] = useState<RaceRecord[]>([]);
  const [benchTab, setBenchTab] = useState<BenchView>("calls");
  const [byFinish, setByFinish] = useState(false);
  const refreshHistory = useCallback(() => {
    getRaces(20)
      .then(setHistory)
      .catch(() => undefined);
  }, []);
  useEffect(() => refreshHistory(), [refreshHistory]);
  const pickRace = (id: string) => {
    if (mode === "live") return;
    getRace(id)
      .then((rec) => {
        setRecord(rec);
        setRace(finalState(rec));
        setNotice(null);
        setMode("shown");
      })
      .catch(() => setNotice("That race could not be loaded."));
  };
  const [origin, setOrigin] = useState(0);
  const abort = useRef<AbortController | null>(null);
  const clock = useClock(mode === "live" || mode === "replay", origin);

  const load = useCallback((fresh = false) => {
    return getSpeed(fresh)
      .then((d) => {
        setInfo(d);
        setLoadErr(null);
        return d;
      })
      .catch((e) => {
        setLoadErr(e instanceof Error ? e.message : String(e));
        return null;
      });
  }, []);

  // first visit: the latest real race, shown at its finish (replayable)
  useEffect(() => {
    let gone = false;
    void load().then((d) => {
      const last = d?.races.last;
      if (!d || gone) return;
      setRace(emptyRace(d.race.cells));
      if (last) {
        getRace(last.id)
          .then((rec) => {
            if (gone) return;
            setRecord(rec);
            setRace(finalState(rec));
            setMode((m) => (m === "idle" ? "shown" : m));
          })
          .catch(() => {});
      }
    });
    return () => {
      gone = true;
      abort.current?.abort();
    };
  }, [load]);

  // a replay plays the stored events at the times they arrived
  useEffect(() => {
    if (mode !== "replay" || !record) return;
    const evs = (record.events ?? []).filter((e) => "t" in e) as Array<RaceEvent & { t: number }>;
    let s: RaceState = { ...emptyRace(record.summary.lanes.ultra.calls || 4), raceId: record.id, strategyId: record.strategy_id };
    for (const ev of evs) if (ev.t <= clock) s = applyRaceEvent(s, ev);
    if (clock > lastT(record) + 150) {
      setRace({ ...s, summary: record.summary });
      setMode("shown");
    } else {
      setRace(s);
    }
  }, [mode, record, clock]);

  const start = useCallback(async () => {
    if (!info || mode === "live") return;
    setNotice(null);
    abort.current?.abort();
    const ac = new AbortController();
    abort.current = ac;
    setRace(emptyRace(info.race.cells));
    setRecord(null);
    setOrigin(performance.now());
    setMode("live");
    try {
      await runRace(
        strategy,
        (ev) => {
          if (ev.type === "start") setOrigin(performance.now());
          setRace((s) => applyRaceEvent(s, ev));
          if (ev.type === "error") setNotice(ev.message);
        },
        ac.signal,
      );
      setMode("shown");
      refreshHistory();
      const d = await load(true);
      const last = d?.races.last;
      if (last) getRace(last.id).then(setRecord).catch(() => {});
    } catch (e) {
      if ((e as Error)?.name === "AbortError") return;
      setNotice(e instanceof Error ? e.message : String(e));
      // limited or busy: show the latest real race instead, ready to replay
      const d = await load(true);
      const last = d?.races.last;
      if (last) {
        try {
          const rec = await getRace(last.id);
          setRecord(rec);
          setRace(finalState(rec));
          setMode("shown");
          return;
        } catch {
          /* fall through */
        }
      }
      setMode("idle");
      if (e instanceof ApiError && e.status === 0) setLoadErr(e.message);
    }
  }, [info, mode, strategy, load, refreshHistory]);

  const replay = useCallback(() => {
    if (!record) return;
    setNotice(null);
    setOrigin(performance.now());
    setMode("replay");
  }, [record]);

  const b = info?.benchmark ?? null;
  const bf = b ? benchFacts(b) : null;
  const prod = info ? sameModelRows(info.production) : [];
  const pu = prod.find((r) => r.ultra);
  const ps = prod.find((r) => !r.ultra);
  const otherModels = info ? info.production.filter((r) => !prod.includes(r)) : [];
  const budget = info?.race.budget;
  const live = mode === "live";
  const showing = mode === "shown" && record && !live;
  const now = live || mode === "replay" ? clock : race.t;
  const stratName = (id: string | null) => info?.race.strategies.find((x) => x.id === id)?.name ?? id ?? "";
  const ledger = info?.races;
  const canRace = !!info && !live && (budget?.left ?? 1) > 0;
  const prodX = pu && ps && pu.decode_median_tok_s && ps.decode_median_tok_s ? pu.decode_median_tok_s / ps.decode_median_tok_s : null;
  const raceNow = () => {
    document.getElementById("race")?.scrollIntoView({ behavior: "smooth", block: "start" });
    void start();
  };

  return (
    <div className="sp page">
      <PageBar
        kicker="Fireworks Ultra-fast · one model, two servings"
        title="Speed"
        stats={[
          {
            key: "dec",
            value: fmtX(b?.headline?.decode_x),
            label: "faster writing · benchmark",
            tone: "var(--signal)",
            tip: bf?.u && bf?.s ? `${fmtTokS(bf.u.decode_median_tok_s)} vs ${fmtTokS(bf.s.decode_median_tok_s)} tok/s per request` : undefined,
          },
          {
            key: "prod",
            value: fmtX(prodX),
            label: "in real trials",
            tone: "var(--signal)",
            tip: pu && ps ? `${fmtTokS(pu.decode_median_tok_s)} vs ${fmtTokS(ps.decode_median_tok_s)} tok/s over ${(pu.calls + ps.calls).toLocaleString("en-US")} calls` : undefined,
          },
          {
            key: "wall",
            value: bf?.u?.timeline.complete ? `${fmtSec(bf.u.timeline.wall_ms, 1)} s` : "—",
            label: "128 look-alikes on Ultra-fast",
            tip: "first request to last answer, one complete benchmark run",
          },
        ]}
        actions={
          <>
            <LinkButton to={METHOD_URL} external variant="ghost" icon={<IconArrowUpRight />}>
              Method
            </LinkButton>
            <Button variant="primary" cost="model" icon={<IconBolt />} onClick={raceNow} disabled={!canRace}>
              Race now
            </Button>
          </>
        }
        info={{
          title: "Same model, same prompt, two servings",
          body: (
            <>
              <p>
                Every trial needs up to 128 look-alike strategies before PLACEBO can judge anything, and an AI writes them:{" "}
                {info?.model ?? "DeepSeek V4.1 Flash"} on <b>Fireworks Ultra-fast</b>.
              </p>
              <p>
                This page puts the same model on Fireworks <b>standard serving</b> beside it, with the same prompts and
                settings, so the only difference is the serving. The benchmark was pre-registered; the race runs live.
              </p>
              <p>Writing speed is a request&rsquo;s output tokens over the time after its first token.</p>
            </>
          ),
        }}
      />
      {loadErr && (
        <p className="sp-err" role="alert">
          {loadErr}
        </p>
      )}

      <section id="race" className="mod sp-console" aria-labelledby="sp-race-title">
        <div className="mod-head">
          <h2 id="sp-race-title" className="mod-k">
            Live race · {info?.race.cells ?? 4} look-alikes per serving
          </h2>
          <div className="mod-head-r">
            {history.length > 0 ? (
              <Select
                label="History"
                size="sm"
                value={record?.id ?? history[0].id}
                onChange={pickRace}
                options={history.map((r) => ({
                  value: r.id,
                  label: `${stratName(r.strategy_id)} · ${timeAgo(r.created_at)}`,
                  hint: r.summary.wall_x ? `${fmtX(r.summary.wall_x)} sooner` : r.summary.first ? "" : "unfinished",
                }))}
              />
            ) : (
              <span className="sel sel-sm sel-ph" aria-hidden="true">
                <span className="sel-k">History</span>
                <span className="sel-v">{info ? "no races yet" : "…"}</span>
              </span>
            )}
            <Button size="sm" variant="secondary" icon={<IconPlay />} onClick={replay} disabled={!record || live || mode === "replay"}>
              {mode === "replay" ? "Replaying…" : "Replay"}
            </Button>
            <InfoButton title="How the race works" size="sm">
              <p>
                Press <b>Race</b> and the same {info?.race.cells ?? 4} look-alike requests leave for Ultra-fast and for
                standard serving at the same moment. Each bar is one request: hatched while the model reads the prompt,
                solid while it writes; the text is what it wrote, streamed as it arrived.
              </p>
              <p>
                Every race is stored and can be replayed at real speed.
                {budget ? ` This copy runs at most ${budget.per_window} races every ${budget.window_h} hours` : ""}
                {info?.race.per_hour ? `, ${info.race.per_hour} per visitor an hour` : ""}
                {budget ? ", so trials keep their share of the Fireworks plan." : ""}
              </p>
            </InfoButton>
          </div>
        </div>
        <div className="sp-console-bar">
          <Segmented
            label="Strategy to write look-alikes for"
            value={strategy}
            onChange={setStrategy}
            options={(info?.race.strategies ?? RACE_PLACEHOLDER).map((x) => ({ value: x.id, label: x.name, disabled: live || !info }))}
          />
          <span className="tbar-grow" />
          <span className="sp-budget-chip" data-tip="Races are limited so trials keep their share of the Fireworks plan">
            {budget ? `${budget.left}/${budget.per_window} races left · ${budget.window_h} h window` : "races left · 5 h window"}
          </span>
          <Button variant="primary" size="lg" cost="model" icon={live ? undefined : <IconBolt />} loading={live} onClick={() => void start()} disabled={!canRace}>
            {live ? "Racing…" : "Race"}
          </Button>
        </div>
        <div className="sp-console-body">
          <p className="sp-status" aria-live="polite">
            {live
              ? `Racing: ${stratName(strategy)}`
              : mode === "replay"
                ? `Replaying the race from ${timeAgo(record?.created_at)} at real speed`
                : showing
                  ? `Race · ${stratName(record?.strategy_id ?? null)} · ${timeAgo(record?.created_at)}`
                  : info
                    ? "No race yet: press Race"
                    : "Loading…"}
          </p>
          {notice && (
            <p className="sp-notice" role="alert">
              {notice}
            </p>
          )}
          {info ? <RaceView state={race} now={now} live={live} info={info.lanes} /> : <div className="sk sp-race-sk" aria-hidden="true" />}
          <RaceResult state={race} cells={race.cells} />
          {ledger && ledger.count > 0 && (
            <p className="sp-ledger">
              <b>{ledger.count}</b> race{ledger.count === 1 ? "" : "s"} on record here: Ultra-fast finished first in{" "}
              <b>{ledger.ultra_first}</b>, a median <b>{fmtX(ledger.wall_x_median)}</b> sooner.
              {ledger.unfinished ? ` ${ledger.unfinished} more did not finish (a request got no answer).` : ""}
            </p>
          )}
        </div>
      </section>

      {b && bf?.u && bf?.s && (
        <section className="mod sp-bench" aria-labelledby="sp-bench-title">
          <div className="mod-head">
            <h2 id="sp-bench-title" className="mod-k">
              Pre-registered benchmark · 128 at once{bf.date ? ` · ${bf.date}` : ""}
            </h2>
            <div className="mod-head-r">
              <LinkButton to={RAW_URL} external size="sm" variant="ghost" icon={<IconArrowUpRight />}>
                Raw data
              </LinkButton>
              <LinkButton to={METHOD_URL} external size="sm" variant="ghost" icon={<IconArrowUpRight />}>
                Method
              </LinkButton>
            </div>
          </div>
          <div className="sp-bench-in">
            <div className="paper sx">
              <p className="sx-sub">
                The production look-alike request for the EMA 20/100 crossover, 64 in flight, the same prompts in both lanes:{" "}
                <span className="mono">{shortModel(bf.u.model)}</span> against <span className="mono">{shortModel(bf.s.model)}</span>.
              </p>
              <BenchNote b={b} />
              <BenchFigs b={b} />
              <div className="sx-tabs">
                <Tabs
                  id="bench"
                  label="Benchmark views"
                  value={benchTab}
                  onChange={setBenchTab}
                  tabs={[
                    { value: "calls", label: "Per call" },
                    { value: "timeline", label: "Timeline" },
                    { value: "runs", label: "Every run" },
                  ]}
                />
                {benchTab === "timeline" && (
                  <Button size="sm" variant="secondary" pressed={byFinish} onClick={() => setByFinish((v) => !v)}>
                    Sort by finish
                  </Button>
                )}
              </div>
              <div className="sx-panel" {...tabPanelProps("bench", benchTab)}>
                {benchTab === "calls" && <BenchCalls b={b} />}
                {benchTab === "timeline" && <BenchTimeline b={b} byFinish={byFinish} />}
                {benchTab === "runs" && <BenchRuns b={b} />}
              </div>
              <p className="sx-foot">
                <span>{b.meta.client ? `Run from ${b.meta.client}.` : ""} Errors were counted, never retried.</span>
              </p>
            </div>
          </div>
        </section>
      )}

      {pu && ps && (
        <section className="mod sp-prodmod" aria-labelledby="sp-prod-title">
          <div className="mod-head">
            <h2 id="sp-prod-title" className="mod-k">
              In real trials · {(pu.calls + ps.calls).toLocaleString("en-US")} look-alike calls by serving
            </h2>
            <div className="mod-head-r">
              <InfoButton title="A control nobody planned" size="sm">
                <p>
                  PLACEBO asks Fireworks&rsquo; router for Ultra-fast. When Ultra-fast was busy, the router answered {ps.calls}{" "}
                  of them on standard serving: same model, same prompts, same trials.
                </p>
                <p>
                  {pu.calls.toLocaleString("en-US")} calls in {pu.trials} trials were answered by{" "}
                  <span className="mono">{shortModel(pu.served_model)}</span>; {ps.calls} in {ps.trials} trials by{" "}
                  <span className="mono">{shortModel(ps.served_model)}</span>, under a trial&rsquo;s 64-at-once load.
                  {otherModels.length ? ` ${otherModels.reduce((n, r) => n + r.calls, 0)} other call(s) were answered by a different model and are left out.` : ""}
                </p>
                <p>From now on a reply from any serving but Ultra-fast is sent again, so new trials are written on Ultra-fast only.</p>
              </InfoButton>
            </div>
          </div>
          <div className="sp-prod mod-body">
            {[
              { k: "Writing speed", u: pu.decode_median_tok_s, s: ps.decode_median_tok_s, fmt: (v: number | null) => `${fmtTokS(v)} tok/s`, more: true },
              { k: "First token", u: pu.ttft_median_ms, s: ps.ttft_median_ms, fmt: (v: number | null) => `${fmtSec(v)} s`, more: false },
              { k: "Whole request", u: pu.total_median_ms, s: ps.total_median_ms, fmt: (v: number | null) => `${fmtSec(v)} s`, more: false },
            ].map((row) => {
              const max = Math.max(row.u ?? 0, row.s ?? 0, 1);
              return (
                <div key={row.k} className="sp-prod-row">
                  <span className="sp-prod-k">
                    {row.k}
                    <i>{row.more ? "longer is faster" : "shorter is sooner"} · median</i>
                  </span>
                  <div className="sp-prod-bars">
                    <div className="ultra" data-tip={`Ultra-fast · ${row.k.toLowerCase()}\n${row.fmt(row.u)} (median of ${pu.calls.toLocaleString("en-US")} calls)`}>
                      <i style={{ width: `${((row.u ?? 0) / max) * 100}%` }} />
                      <span>
                        Ultra-fast <b>{row.fmt(row.u)}</b>
                      </span>
                    </div>
                    <div className="standard" data-tip={`Standard serving · ${row.k.toLowerCase()}\n${row.fmt(row.s)} (median of ${ps.calls} calls)`}>
                      <i style={{ width: `${((row.s ?? 0) / max) * 100}%` }} />
                      <span>
                        Standard <b>{row.fmt(row.s)}</b>
                      </span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {info && (
      <section className="sp-why mod">
        <div className="sp-why-text">
          <h2 className="mod-k">Why it matters here</h2>
          <p>
            A strategy is judged against look-alikes written for it, on the spot. That writing is the one step that waits on a
            model, so its speed decides whether you watch the verdict arrive. The Strategy Doctor writes its 48 treatments the
            same way.
          </p>
        </div>
        <div className="sp-ctas">
          <LinkButton to="/" variant="primary" icon={<IconPlay />}>
            Put a strategy on trial
          </LinkButton>
          <LinkButton to="/library" variant="secondary" icon={<IconLayers />} iconRight={<IconArrowRight />}>
            Start from a classic
          </LinkButton>
        </div>
      </section>
      )}
    </div>
  );
}
