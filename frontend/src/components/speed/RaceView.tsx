import type { Lane, RaceCell, RaceState, SpeedInfo } from "../../speedApi";
import { LANES, fmtSec, fmtTokS, fmtX, shortModel } from "../../speedApi";

/** The axis end: a round number of half-seconds past everything drawn so far. */
function axisEnd(state: RaceState, now: number): number {
  let m = Math.max(1500, now);
  for (const lane of LANES) for (const c of state.lanes[lane]) m = Math.max(m, c.endAt ?? 0);
  return Math.ceil((m * 1.04) / 500) * 500;
}

function Row({ c, now, scale, live }: { c: RaceCell; now: number; scale: number; live: boolean }) {
  const pct = (ms: number) => `${Math.max(0, Math.min(100, (ms / scale) * 100))}%`;
  const start = c.startMs || 0;
  const first = c.firstAt;
  const end = c.endAt;
  const readTo = first ?? end ?? (live ? now : start);
  const writeTo = end ?? (live && first != null ? now : first ?? start);
  // how long the answer took to write after its first token: measured directly, unlike a rate
  const writeMs = c.ok && c.ttftMs != null && c.totalMs != null ? Math.max(0, c.totalMs - c.ttftMs) : null;
  const state = c.ok === false ? "bad" : end != null ? "done" : first != null ? "writing" : live ? "reading" : "idle";
  // the tail of what it wrote, as it streams
  const tail = c.text.length > 160 ? "…" + c.text.slice(-160) : c.text;
  return (
    <div className={`sp-row ${state}`}>
      <span className="sp-idx mono" aria-hidden="true">
        {String(c.i).padStart(2, "0")}
      </span>
      <div
        className="sp-track"
        aria-hidden="true"
        data-tip={
          end != null
            ? c.ok
              ? `Request ${c.i}\nfirst token ${fmtSec(c.firstAt)} s · answered ${fmtSec(end)} s\n${c.tokens} tokens${writeMs != null ? ` · written in ${Math.round(writeMs)} ms` : ""}`
              : `Request ${c.i}\nno answer: ${c.why ?? "error"}`
            : undefined
        }
      >
        <i className="sp-read" style={{ left: pct(start), width: pct(readTo - start) }} />
        {first != null && <i className="sp-write" style={{ left: pct(first), width: pct(writeTo - first) }} />}
        {c.ok === false && end != null && <i className="sp-fail" style={{ left: pct(end) }} />}
      </div>
      <span className="sp-stat mono">
        {c.ok === false
          ? c.why ?? "no answer"
          : end != null
            ? (
                <>
                  {fmtSec(end)} s
                  {writeMs != null && <span className="sp-stat-w"> · wrote in {Math.round(writeMs)} ms</span>}
                </>
              )
            : first != null
              ? "writing…"
              : live
                ? "reading the prompt…"
                : ""}
      </span>
      <code className="sp-text" title={c.text || undefined}>
        {tail || (live ? " " : "")}
      </code>
    </div>
  );
}

function laneClock(cells: RaceCell[], now: number, live: boolean): { ms: number; done: boolean } {
  const ends = cells.map((c) => c.endAt);
  const done = ends.every((e) => e != null);
  if (done) return { ms: Math.max(...(ends as number[])), done: true };
  return { ms: live ? now : Math.max(0, ...ends.map((e) => e ?? 0)), done: false };
}

export function RaceView({
  state,
  now,
  live,
  info,
}: {
  state: RaceState;
  /** server-clock ms now (live) or the replay's position */
  now: number;
  live: boolean;
  info: SpeedInfo["lanes"];
}) {
  const scale = axisEnd(state, now);
  const ticks: number[] = [];
  const step = scale <= 3000 ? 500 : scale <= 8000 ? 1000 : 2000;
  for (let t = 0; t <= scale; t += step) ticks.push(t);
  const sum = state.summary;

  return (
    <div className="sp-race-view">
      {LANES.map((lane: Lane) => {
        const cells = state.lanes[lane];
        const clock = laneClock(cells, now, live);
        const ls = sum?.lanes[lane];
        const served = ls?.served_models?.[0] ?? cells.find((c) => c.served)?.served ?? null;
        return (
          <section key={lane} className={`sp-lane ${lane}`} aria-label={`${info[lane].label} lane`}>
            <header className="sp-lane-head">
              <div className="sp-lane-name">
                <span className="sp-lane-dot" aria-hidden="true" />
                <b>{info[lane].label}</b>
                <span className="sp-lane-model mono">{served ? shortModel(served) : shortModel(info[lane].model)}</span>
              </div>
              <div className={`sp-lane-clock ${clock.done ? "done" : ""}`}>
                <span className="mono">{fmtSec(clock.ms)}</span>
                <i>s</i>
                {clock.done && sum?.first === lane && <span className="sp-first">first</span>}
              </div>
            </header>
            <div className="sp-rows">
              {cells.map((c) => (
                <Row key={c.i} c={c} now={now} scale={scale} live={live} />
              ))}
            </div>
            <p className="sp-lane-foot mono">
              {ls ? (
                <>
                  {fmtTokS(ls.decode_median_tok_s)} tok/s writing · first token {fmtSec(ls.ttft_median_ms)} s · {ls.ok}/{ls.calls}{" "}
                  answered
                </>
              ) : (
                " "
              )}
            </p>
          </section>
        );
      })}
      <div className="sp-axis mono" aria-hidden="true">
        <span />
        <div className="sp-axis-ticks">
          {ticks.map((t) => (
            <span key={t} style={{ left: `${(t / scale) * 100}%` }}>
              {t === 0 ? "0" : `${(t / 1000).toFixed(step < 1000 ? 1 : 0)} s`}
            </span>
          ))}
        </div>
        <span />
      </div>
      <div className="sp-legend micro" aria-hidden="true">
        <span>
          <i className="sp-read" /> reading the prompt (to first token)
        </span>
        <span>
          <i className="sp-write" /> writing the look-alike
        </span>
      </div>
    </div>
  );
}

/** The race's outcome, in one or two sentences, from its own summary. The big figure is the robust one:
 *  how much sooner every request had answered. Writing speed follows; in a race this small it is noisy. */
export function RaceResult({ state, cells }: { state: RaceState; cells: number }) {
  const s = state.summary;
  if (!s) return null;
  const u = s.lanes.ultra;
  const d = s.lanes.standard;
  const unanswered = u.calls - u.ok + (d.calls - d.ok);
  if (!s.first) {
    return (
      <div className="sp-result" role="status">
        <p className="sp-result-sub">
          {unanswered} of {2 * cells} requests got no answer
          {s.cap_reached ? " (the Fireworks plan's usage cap)" : ""}, so no finishing order is claimed.
        </p>
      </div>
    );
  }
  const winner = s.first === "ultra" ? "Ultra-fast" : "Standard serving";
  return (
    <div className="sp-result" role="status">
      <p className="sp-result-main">
        <span className="sp-result-x">{fmtX(s.first === "ultra" ? s.wall_x : s.wall_x ? 1 / s.wall_x : null)}</span>
        <span>
          sooner on {winner}: all {cells} look-alikes answered in <b>{fmtSec(u.wall_ms)} s</b> on Ultra-fast and{" "}
          <b>{fmtSec(d.wall_ms)} s</b> on standard serving.
        </span>
      </p>
      <p className="sp-result-sub">
        Writing, after the first token: <b>{fmtTokS(u.decode_median_tok_s)}</b> against{" "}
        <b>{fmtTokS(d.decode_median_tok_s)}</b> tokens a second per request
        {s.decode_x != null ? ` (${fmtX(s.decode_x)})` : ""}. First tokens took {fmtSec(u.ttft_median_ms)} s and{" "}
        {fmtSec(d.ttft_median_ms)} s: both lanes first read the same 5.5k-token prompt, which is most of a request this
        short.
      </p>
    </div>
  );
}
