import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError } from "../api";
import { BenchExhibit } from "../components/speed/BenchExhibit";
import { RaceResult, RaceView } from "../components/speed/RaceView";
import { timeAgo } from "../format";
import { BASE_TITLE, useDocumentTitle } from "../hooks";
import { Link } from "../router";
import type { RaceEvent, RaceRecord, RaceState, SpeedInfo } from "../speedApi";
import {
  applyRaceEvent,
  emptyRace,
  fmtSec,
  fmtTokS,
  fmtX,
  getRace,
  getSpeed,
  runRace,
  sameModelRows,
  shortModel,
} from "../speedApi";

type Mode = "idle" | "live" | "replay" | "shown";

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
  }, [info, mode, strategy, load]);

  const replay = useCallback(() => {
    if (!record) return;
    setNotice(null);
    setOrigin(performance.now());
    setMode("replay");
  }, [record]);

  const b = info?.benchmark ?? null;
  const bu = b?.lanes.ultra;
  const bs = b?.lanes.standard;
  const prod = info ? sameModelRows(info.production) : [];
  const pu = prod.find((r) => r.ultra);
  const ps = prod.find((r) => !r.ultra);
  const otherModels = info ? info.production.filter((r) => !prod.includes(r)) : [];
  const budget = info?.race.budget;
  const live = mode === "live";
  const showing = mode === "shown" && record && !live;
  const now = live || mode === "replay" ? clock : race.t;
  const stratName = (id: string | null) => info?.race.strategies.find((s) => s.id === id)?.name ?? id ?? "";
  const ledger = info?.races;

  return (
    <div className="sp">
      <header className="sp-hero">
        <span className="hm-eyebrow">Fireworks Ultra-fast · the same model on two servings</span>
        <h1 className="sp-title">
          Same model. Same prompt.
          <em>Only the serving differs.</em>
        </h1>
        <p className="sp-lede">
          Every trial needs up to 128 look-alike strategies before PLACEBO can judge anything, and an AI writes them:{" "}
          {info?.model ?? "DeepSeek V4.1 Flash"} on Fireworks Ultra-fast. Here it is against the same model on Fireworks
          standard serving: measured, then raced live.
        </p>
        <dl className="sp-figs" aria-busy={!info}>
          <div>
            <dt>writing speed, per request</dt>
            <dd>
              <b>{fmtX(b?.headline?.decode_x)}</b>
              <span>
                {fmtTokS(bu?.decode_median_tok_s)} vs {fmtTokS(bs?.decode_median_tok_s)} tok/s · benchmark
              </span>
            </dd>
          </div>
          <div>
            <dt>in real trials</dt>
            <dd>
              <b>{pu && ps && pu.decode_median_tok_s && ps.decode_median_tok_s ? fmtX(pu.decode_median_tok_s / ps.decode_median_tok_s) : "—"}</b>
              <span>
                {fmtTokS(pu?.decode_median_tok_s)} vs {fmtTokS(ps?.decode_median_tok_s)} tok/s ·{" "}
                {((pu?.calls ?? 0) + (ps?.calls ?? 0)).toLocaleString("en-US")} calls
              </span>
            </dd>
          </div>
          <div>
            <dt>128 look-alikes on Ultra-fast</dt>
            <dd>
              <b>{bu?.timeline.complete ? `${fmtSec(bu.timeline.wall_ms, 1)} s` : "—"}</b>
              <span>first request to last answer · benchmark</span>
            </dd>
          </div>
        </dl>
        {loadErr && (
          <p className="sp-err" role="alert">
            {loadErr}
          </p>
        )}
      </header>

      <section className="hm-sec sp-sec" aria-labelledby="sp-race-title">
        <header className="hm-sec-head">
          <span className="hm-eyebrow">Race it yourself</span>
          <h2 id="sp-race-title" className="hm-sec-title">
            {info?.race.cells ?? 4} look-alikes, both servings, at the same moment
          </h2>
          <p className="hm-sec-lede">
            Press race and the same {info?.race.cells ?? 4} look-alike requests leave for Ultra-fast and for standard
            serving together. Each bar is one request: pale while the model reads the prompt, solid while it writes. The
            text is what each one wrote, streamed back as it arrived.
          </p>
        </header>

        <div className="sp-race">
          <div className="sp-controls">
            <div className="sp-pick" role="radiogroup" aria-label="Strategy to write look-alikes for">
              {(info?.race.strategies ?? []).map((s) => (
                <button
                  key={s.id}
                  type="button"
                  role="radio"
                  aria-checked={strategy === s.id}
                  className={`sp-chip ${strategy === s.id ? "on" : ""}`}
                  onClick={() => setStrategy(s.id)}
                  disabled={live}
                >
                  {s.name}
                </button>
              ))}
            </div>
            <div className="sp-actions">
              {record && !live && (
                <button type="button" className="hm-link" onClick={replay} disabled={mode === "replay"}>
                  {mode === "replay" ? "replaying…" : "Replay at real speed"}
                </button>
              )}
              <button
                type="button"
                className="sp-go"
                onClick={() => void start()}
                disabled={!info || live || (budget?.left ?? 1) <= 0}
              >
                {live ? (
                  <>
                    <span className="sp-go-pulse" aria-hidden="true" /> racing…
                  </>
                ) : (
                  <>
                    <span aria-hidden="true">▶</span> Race
                  </>
                )}
              </button>
            </div>
          </div>

          <p className="sp-status micro" aria-live="polite">
            {live
              ? `racing: ${stratName(strategy)}`
              : mode === "replay"
                ? `replaying the race from ${timeAgo(record?.created_at)} at real speed`
                : showing
                  ? `latest race · ${stratName(record?.strategy_id ?? null)} · ${timeAgo(record?.created_at)}`
                  : info
                    ? "no race yet: press race"
                    : "…"}
            {budget && !live && (
              <span className="sp-budget">
                {budget.left} of {budget.per_window} races left in this {budget.window_h}-hour window
                {info?.race.per_hour ? ` · ${info.race.per_hour} per visitor an hour` : ""}
              </span>
            )}
          </p>
          {notice && (
            <p className="sp-notice" role="alert">
              {notice}
            </p>
          )}

          {info && <RaceView state={race} now={now} live={live} info={info.lanes} />}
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

      {b && (
        <section className="hm-sec sp-sec" aria-labelledby="sp-bench-title">
          <header className="hm-sec-head">
            <span className="hm-eyebrow">At trial scale</span>
            <h2 id="sp-bench-title" className="hm-sec-title">
              A trial asks for 128 at once
            </h2>
            <p className="hm-sec-lede">
              The method was written and committed before the run, and every run is published, including the ones the
              plan's usage cap cut short.
            </p>
          </header>
          <BenchExhibit b={b} />
        </section>
      )}

      {pu && ps && (
        <section className="hm-sec sp-sec" aria-labelledby="sp-prod-title">
          <header className="hm-sec-head">
            <span className="hm-eyebrow">In real trials</span>
            <h2 id="sp-prod-title" className="hm-sec-title">
              {(pu.calls + ps.calls).toLocaleString("en-US")} look-alike calls, by the serving that answered
            </h2>
            <p className="hm-sec-lede">
              PLACEBO asks Fireworks' router for Ultra-fast. When Ultra-fast was busy, the router answered {ps.calls} of
              them on standard serving: same model, same prompts, same trials, a control nobody planned.
            </p>
          </header>
          <div className="sp-prod">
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
                    <div className="ultra">
                      <i style={{ width: `${((row.u ?? 0) / max) * 100}%` }} />
                      <span>
                        Ultra-fast <b>{row.fmt(row.u)}</b>
                      </span>
                    </div>
                    <div className="standard">
                      <i style={{ width: `${((row.s ?? 0) / max) * 100}%` }} />
                      <span>
                        Standard <b>{row.fmt(row.s)}</b>
                      </span>
                    </div>
                  </div>
                </div>
              );
            })}
            <p className="sp-prod-foot">
              {pu.calls.toLocaleString("en-US")} calls in {pu.trials} trials answered by{" "}
              <span className="mono">{shortModel(pu.served_model)}</span>; {ps.calls} in {ps.trials} trials by{" "}
              <span className="mono">{shortModel(ps.served_model)}</span>, under a trial's 64-at-once load.
              {otherModels.length
                ? ` ${otherModels.reduce((n, r) => n + r.calls, 0)} other call${otherModels.reduce((n, r) => n + r.calls, 0) === 1 ? " was" : "s were"} answered by a different model and is left out.`
                : ""}{" "}
              From now on a reply from any serving but Ultra-fast is sent again, so new trials are written on Ultra-fast
              only.
            </p>
          </div>
        </section>
      )}

      <section className="hm-sec sp-sec sp-why" aria-labelledby="sp-why-title">
        <header className="hm-sec-head">
          <span className="hm-eyebrow">Why it matters here</span>
          <h2 id="sp-why-title" className="hm-sec-title">
            The placebo has to exist before the verdict can
          </h2>
          <p className="hm-sec-lede">
            A strategy is judged against look-alikes written for it, on the spot. That writing is the one step that waits
            on a model, so its speed is the difference between watching a verdict arrive and coming back later. The
            Strategy Doctor writes its 48 treatments the same way.
          </p>
        </header>
        <div className="sp-ctas">
          <Link to="/" className="hm-btn">
            <span aria-hidden="true">▶</span> Put a strategy on trial
          </Link>
          <Link to="/library" className="hm-link">
            Or start from a classic <span aria-hidden="true">→</span>
          </Link>
        </div>
      </section>
    </div>
  );
}
