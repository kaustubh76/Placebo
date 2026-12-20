import type { BenchLane, Benchmark, Lane } from "../../speedApi";
import { LANES, fmtSec, fmtTokS, fmtX, shortModel } from "../../speedApi";

const REPO = "https://github.com/kaustubh76/Placebo/blob/main";

function hash01(i: number, salt: number): number {
  let x = (i + 1) * 374761393 + salt * 668265263;
  x = (x ^ (x >>> 13)) * 1274126177;
  return ((x ^ (x >>> 16)) >>> 0) / 4294967295;
}

/** A round axis end and 4–6 round ticks up to it. */
function niceAxis(v: number): { max: number; ticks: number[] } {
  const raw = Math.max(v, 1e-9) / 5;
  const p = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * p).find((x) => x >= raw) ?? 10 * p;
  const max = Math.ceil(v / step) * step;
  const ticks: number[] = [];
  for (let t = 0; t <= max + step / 2; t += step) ticks.push(t);
  return { max, ticks };
}

/** The axis covers everything but the rare extreme call (the 98th percentile, with room). */
function robustTop(values: number[]): number {
  const v = [...values].sort((a, b) => a - b);
  if (!v.length) return 1;
  return v[Math.min(v.length - 1, Math.floor(0.98 * (v.length - 1)))] * 1.12;
}

/** One dot per answered call, by lane, on a shared axis; the line marks the lane's median. */
function Strip({
  title,
  unit,
  rows,
  fmt,
  top,
  better,
  beyond,
}: {
  title: string;
  unit: string;
  rows: Array<{ lane: Lane; label: string; values: number[]; median: number | null }>;
  fmt: (v: number) => string;
  top: number;
  better: string;
  /** what a call past the axis end means */
  beyond?: string;
}) {
  const { max, ticks } = niceAxis(top);
  const over = rows.reduce((n, r) => n + r.values.filter((v) => v > max).length, 0);
  return (
    <figure className="sx-strip">
      <figcaption>
        <b>{title}</b> <span>{better}</span>
      </figcaption>
      {rows.map((r) => (
        <div key={r.lane} className={`sx-strip-row ${r.lane}`}>
          <span className="sx-strip-label">
            {r.label}
            <i>{r.values.length} calls</i>
          </span>
          <div className="sx-strip-plot" role="img" aria-label={`${r.label}: median ${r.median == null ? "—" : fmt(r.median)} ${unit} over ${r.values.length} calls`}>
            {r.values.map((v, i) => (
              <i
                key={i}
                className={`sx-dot ${v > max ? "over" : ""}`}
                style={{ left: `${Math.min(100, (v / max) * 100)}%`, top: `${12 + hash01(i, r.lane === "ultra" ? 3 : 7) * 76}%` }}
              />
            ))}
            {r.median != null && (
              <span className="sx-median" style={{ left: `${Math.min(100, (r.median / max) * 100)}%` }}>
                <b>{fmt(r.median)}</b>
              </span>
            )}
          </div>
        </div>
      ))}
      <div className="sx-strip-axis" aria-hidden="true">
        <span className="sx-strip-label" />
        <div>
          {ticks.map((t) => (
            <span key={t} style={{ left: `${(t / max) * 100}%` }}>
              {fmt(t)}
            </span>
          ))}
        </div>
      </div>
      <p className="sx-unit">
        {unit}
        {over > 0 && beyond ? ` · ${over} call${over === 1 ? "" : "s"} past the axis end, drawn at its edge: ${beyond}` : ""}
      </p>
    </figure>
  );
}

/** One run's 128 calls, one line each: reading the prompt (pale), then writing (ink); red = no answer. */
function Timeline({ lane, l, scale }: { lane: Lane; l: BenchLane; scale: number }) {
  const t = l.timeline;
  const n = t.e.length;
  const h = 3;
  const x = (ms: number) => (ms / scale) * 1000;
  const answered = t.ok.filter(Boolean).length;
  return (
    <figure className={`sx-tl ${lane}`}>
      <figcaption>
        <b>{l.label}</b> · run {t.repeat}
        <span>
          {answered} of {n} answered{t.complete ? ` in ${fmtSec(t.wall_ms, 1)} s` : ""}
        </span>
      </figcaption>
      <svg viewBox={`0 0 1000 ${n * h}`} preserveAspectRatio="none" role="img"
        aria-label={`${l.label}, run ${t.repeat}: ${answered} of ${n} calls answered${t.complete ? `, the last at ${fmtSec(t.wall_ms, 1)} seconds` : ""}`}>
        {t.e.map((end, i) => {
          const s = t.s[i];
          const f = t.f[i];
          const y = i * h;
          if (!t.ok[i]) return <rect key={i} className="sx-tl-fail" x={x(s)} y={y} width={Math.max(2, x(end) - x(s))} height={h - 1} />;
          return (
            <g key={i}>
              <rect className="sx-tl-read" x={x(s)} y={y} width={Math.max(0.5, x(f ?? end) - x(s))} height={h - 1} />
              {f != null && <rect className="sx-tl-write" x={x(f)} y={y} width={Math.max(1, x(end) - x(f))} height={h - 1} />}
            </g>
          );
        })}
      </svg>
    </figure>
  );
}

export function BenchExhibit({ b }: { b: Benchmark }) {
  const u = b.lanes.ultra;
  const s = b.lanes.standard;
  if (!u || !s) return null;
  const decTop = robustTop([...u.per_call.decode, ...s.per_call.decode]);
  const ttftTop = Math.max(...u.per_call.ttft, ...s.per_call.ttft, 1) * 1.02;
  const tlScale = Math.max(u.timeline.wall_ms, s.timeline.wall_ms, 1000) * 1.02;
  const date = b.meta.started_at ? new Date(b.meta.started_at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "";
  const w = b.meta.workload;
  const capped = b.outcome.unanswered["plan usage cap"] ?? 0;
  const runs = LANES.flatMap((lane) => (b.lanes[lane]?.runs ?? []).map((r) => ({ lane, label: b.lanes[lane]!.label, r })));
  // the order they ran in
  const order = b.meta.order ?? [];
  const seen: Record<string, number> = {};
  const ordered = order
    .map((lane) => {
      seen[lane] = (seen[lane] ?? 0) + 1;
      return runs.find((x) => x.lane === lane && x.r.repeat === seen[lane]);
    })
    .filter(Boolean) as typeof runs;

  return (
    <article className="paper sx" aria-labelledby="sx-title">
      <header className="sx-head">
        <span className="sx-kicker">Exhibit S · pre-registered benchmark{date ? ` · ${date}` : ""}</span>
        <h3 id="sx-title" className="sx-title">
          {w?.calls_per_run ?? 128} look-alikes at once, on each serving
        </h3>
        <p className="sx-sub">
          The production look-alike request for the EMA 20/100 crossover, {w?.concurrency ?? 64} in flight, the same
          prompts in both lanes. <span className="mono">{shortModel(u.model)}</span> against{" "}
          <span className="mono">{shortModel(s.model)}</span>.
        </p>
      </header>

      {!b.outcome.headline_measured && (
        <div className="sx-note" role="note">
          <b>What happened.</b> The method called for three runs per lane, {b.outcome.calls} calls in all. After{" "}
          {b.outcome.answered} answers, the Fireworks plan's rolling 5-hour usage cap refused the other {capped}. Only one
          Ultra-fast run finished, so the registered headline (median time over three runs per lane) was not measured
          and no time-to-finish ratio is claimed. Every answered call is measured below, and every run is in the table.
        </div>
      )}

      <div className="sx-figs">
        <div className="sx-fig">
          <span className="sx-fig-x">{fmtX(b.headline?.decode_x)}</span>
          <span className="sx-fig-label">faster writing per request</span>
          <span className="sx-fig-detail">
            {fmtTokS(u.decode_median_tok_s)} vs {fmtTokS(s.decode_median_tok_s)} tokens/s, median of {u.answered} and{" "}
            {s.answered} answered calls
          </span>
        </div>
        <div className="sx-fig">
          <span className="sx-fig-x">{fmtX(b.headline?.ttft_x)}</span>
          <span className="sx-fig-label">sooner first token</span>
          <span className="sx-fig-detail">
            {fmtSec(u.ttft_median_ms)} s vs {fmtSec(s.ttft_median_ms)} s: mostly reading the ~5.5k-token prompt
          </span>
        </div>
        <div className="sx-fig">
          <span className="sx-fig-x">{fmtSec(u.timeline.complete ? u.timeline.wall_ms : null, 1)} s</span>
          <span className="sx-fig-label">all 128 answered on Ultra-fast</span>
          <span className="sx-fig-detail">run {u.timeline.repeat}, from the first request to the last answer</span>
        </div>
      </div>

      <Strip
        title="Writing speed, every answered call"
        better="further right is faster"
        unit="tokens per second, per request (output tokens ÷ time after the first token)"
        beyond="the whole answer arrived in one burst, so its writing time is near zero (kept in the medians)"
        top={decTop}
        fmt={(v) => fmtTokS(v)}
        rows={[
          { lane: "ultra", label: u.label, values: u.per_call.decode, median: u.decode_median_tok_s },
          { lane: "standard", label: s.label, values: s.per_call.decode, median: s.decode_median_tok_s },
        ]}
      />
      <Strip
        title="Time to first token, every answered call"
        better="further left is sooner"
        unit="seconds from sending the request to its first token"
        top={ttftTop}
        fmt={(v) => (v / 1000).toFixed(1)}
        rows={[
          { lane: "ultra", label: u.label, values: u.per_call.ttft, median: u.ttft_median_ms },
          { lane: "standard", label: s.label, values: s.per_call.ttft, median: s.ttft_median_ms },
        ]}
      />

      <div className="sx-tls">
        <Timeline lane="ultra" l={u} scale={tlScale} />
        <Timeline lane="standard" l={s} scale={tlScale} />
        <p className="sx-tl-key">
          <span><i className="r" /> reading the prompt</span>
          <span><i className="w" /> writing</span>
          <span><i className="f" /> no answer (plan cap)</span>
          <span className="sx-tl-scale">0 – {fmtSec(tlScale, 1)} s, same scale</span>
        </p>
      </div>

      <table className="sx-runs">
        <caption>Every run, in the order it ran</caption>
        <thead>
          <tr>
            <th scope="col">Run</th>
            <th scope="col">Answered</th>
            <th scope="col">Last answer</th>
            <th scope="col">First token</th>
            <th scope="col">Writing</th>
          </tr>
        </thead>
        <tbody>
          {ordered.map(({ lane, label, r }) => (
            <tr key={`${lane}-${r.repeat}`} className={r.complete ? "" : "cut"}>
              <th scope="row">
                {label} <span className="sx-run-n">{r.repeat}</span>
              </th>
              <td>
                {r.ok}/{r.calls}
                {!r.complete && (
                  <i>
                    {" "}
                    · {Object.entries(r.errors).map(([k, v]) => `${v} ${k}`).join(", ")}
                  </i>
                )}
              </td>
              <td>{r.complete ? `${fmtSec(r.wall_ms, 1)} s` : "—"}</td>
              <td>{r.ttft_median_ms == null ? "—" : `${fmtSec(r.ttft_median_ms)} s`}</td>
              <td>{r.decode_median_tok_s == null ? "—" : `${fmtTokS(r.decode_median_tok_s)} tok/s`}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <footer className="sx-foot">
        <span>{b.meta.client ? `Run from ${b.meta.client}.` : ""} Errors were counted, never retried.</span>
        <a href={`${REPO}/docs/speed-method.md`} target="_blank" rel="noreferrer">
          The method, written before the run →
        </a>
        <a href={`${REPO}/bench/speed-benchmark.json`} target="_blank" rel="noreferrer">
          Every call's raw record →
        </a>
      </footer>
    </article>
  );
}
