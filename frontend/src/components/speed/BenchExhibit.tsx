import type { BenchLane, Benchmark, Lane } from "../../speedApi";
import { LANES, fmtSec, fmtTokS, fmtX } from "../../speedApi";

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

/** The axis covers the bulk of the calls (the 95th percentile, with room); the rest sit at its edge. */
function robustTop(values: number[]): number {
  const v = [...values].sort((a, b) => a - b);
  if (!v.length) return 1;
  return v[Math.min(v.length - 1, Math.floor(0.95 * (v.length - 1)))] * 1.15;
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
  unitShort,
}: {
  title: string;
  unit: string;
  unitShort: string;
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
                data-tip={`${r.label} · call ${i + 1}\n${fmt(v)} ${unitShort}`}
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

/** One run's 128 calls, one line each: reading the prompt (pale), then writing (ink); red = no answer.
 *  Hover a line for that call's times; `byFinish` orders the lines by when they answered. */
function Timeline({ lane, l, scale, byFinish }: { lane: Lane; l: BenchLane; scale: number; byFinish: boolean }) {
  const t = l.timeline;
  const n = t.e.length;
  const h = 3;
  const x = (ms: number) => (ms / scale) * 1000;
  const answered = t.ok.filter(Boolean).length;
  const order = [...Array(n).keys()];
  if (byFinish) order.sort((a, b) => t.e[a] - t.e[b]);
  const sec = (ms: number | null) => (ms == null ? "—" : `${(ms / 1000).toFixed(2)} s`);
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
        {order.map((i, row) => {
          const end = t.e[i];
          const s = t.s[i];
          const f = t.f[i];
          const y = row * h;
          const tip = t.ok[i]
            ? `Call ${i + 1}\nsent ${sec(s)} · first token ${sec(f)} · answered ${sec(end)}\nwriting took ${f == null ? "—" : `${Math.round(end - f)} ms`}`
            : `Call ${i + 1}\nrefused by the plan's usage cap at ${sec(end)}`;
          if (!t.ok[i]) return <rect key={i} className="sx-tl-fail" data-tip={tip} x={x(s)} y={y} width={Math.max(2, x(end) - x(s))} height={h - 1} />;
          return (
            <g key={i} data-tip={tip}>
              <rect className="sx-tl-hit" x={0} y={y} width={1000} height={h} />
              <rect className="sx-tl-read" x={x(s)} y={y} width={Math.max(0.5, x(f ?? end) - x(s))} height={h - 1} />
              {f != null && <rect className="sx-tl-write" x={x(f)} y={y} width={Math.max(1, x(end) - x(f))} height={h - 1} />}
            </g>
          );
        })}
      </svg>
    </figure>
  );
}

export type BenchView = "calls" | "timeline" | "runs";

export function benchFacts(b: Benchmark) {
  const u = b.lanes.ultra;
  const s = b.lanes.standard;
  const date = b.meta.started_at
    ? new Date(b.meta.started_at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })
    : "";
  return { u, s, date, capped: b.outcome.unanswered["plan usage cap"] ?? 0 };
}

/** What the plan's usage cap cut, said once: a note on paper. */
export function BenchNote({ b }: { b: Benchmark }) {
  const { capped } = benchFacts(b);
  if (b.outcome.headline_measured) return null;
  return (
    <div className="sx-note" role="note">
      <b>What happened.</b> The method called for three runs per lane, {b.outcome.calls} calls in all. After{" "}
      {b.outcome.answered} answers, the Fireworks plan&rsquo;s rolling 5-hour usage cap refused the other {capped}. Only one
      Ultra-fast run finished, so the registered headline (median time over three runs per lane) was not measured and no
      time-to-finish ratio is claimed. Every answered call is measured here, and every run is in the Runs tab.
    </div>
  );
}

export function BenchFigs({ b }: { b: Benchmark }) {
  const { u, s } = benchFacts(b);
  if (!u || !s) return null;
  return (
    <div className="sx-figs">
      <div className="sx-fig" data-tip={`median of ${u.answered} and ${s.answered} answered calls`}>
        <span className="sx-fig-x">{fmtX(b.headline?.decode_x)}</span>
        <span className="sx-fig-label">faster writing per request</span>
        <span className="sx-fig-detail">
          {fmtTokS(u.decode_median_tok_s)} vs {fmtTokS(s.decode_median_tok_s)} tokens/s
        </span>
      </div>
      <div className="sx-fig" data-tip="mostly reading the ~5.5k-token prompt">
        <span className="sx-fig-x">{fmtX(b.headline?.ttft_x)}</span>
        <span className="sx-fig-label">sooner first token</span>
        <span className="sx-fig-detail">
          {fmtSec(u.ttft_median_ms)} s vs {fmtSec(s.ttft_median_ms)} s
        </span>
      </div>
      <div className="sx-fig" data-tip={`run ${u.timeline.repeat}, from the first request to the last answer`}>
        <span className="sx-fig-x">{fmtSec(u.timeline.complete ? u.timeline.wall_ms : null, 1)} s</span>
        <span className="sx-fig-label">all 128 answered on Ultra-fast</span>
        <span className="sx-fig-detail">one complete run</span>
      </div>
    </div>
  );
}

export function BenchCalls({ b }: { b: Benchmark }) {
  const { u, s } = benchFacts(b);
  if (!u || !s) return null;
  const decTop = robustTop([...u.per_call.decode, ...s.per_call.decode]);
  const ttftTop = Math.max(...u.per_call.ttft, ...s.per_call.ttft, 1) * 1.02;
  return (
    <>
      <Strip
        title="Writing speed, every answered call"
        better="further right is faster · hover a dot"
        unit="tokens per second, per request (output tokens ÷ time after the first token)"
        unitShort="tok/s"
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
        unitShort="s to first token"
        top={ttftTop}
        fmt={(v) => (v / 1000).toFixed(1)}
        rows={[
          { lane: "ultra", label: u.label, values: u.per_call.ttft, median: u.ttft_median_ms },
          { lane: "standard", label: s.label, values: s.per_call.ttft, median: s.ttft_median_ms },
        ]}
      />
    </>
  );
}

export function BenchTimeline({ b, byFinish }: { b: Benchmark; byFinish: boolean }) {
  const { u, s } = benchFacts(b);
  if (!u || !s) return null;
  const tlScale = Math.max(u.timeline.wall_ms, s.timeline.wall_ms, 1000) * 1.02;
  return (
    <div className="sx-tls">
      <Timeline lane="ultra" l={u} scale={tlScale} byFinish={byFinish} />
      <Timeline lane="standard" l={s} scale={tlScale} byFinish={byFinish} />
      <p className="sx-tl-key">
        <span><i className="r" /> reading the prompt</span>
        <span><i className="w" /> writing</span>
        <span><i className="f" /> no answer (plan cap)</span>
        <span className="sx-tl-scale">0 – {fmtSec(tlScale, 1)} s, same scale · hover a line</span>
      </p>
    </div>
  );
}

export function BenchRuns({ b }: { b: Benchmark }) {
  const runs = LANES.flatMap((lane) => (b.lanes[lane]?.runs ?? []).map((r) => ({ lane, label: b.lanes[lane]!.label, r })));
  const order = b.meta.order ?? [];
  const seen: Record<string, number> = {};
  const ordered = order
    .map((lane) => {
      seen[lane] = (seen[lane] ?? 0) + 1;
      return runs.find((x) => x.lane === lane && x.r.repeat === seen[lane]);
    })
    .filter(Boolean) as typeof runs;
  return (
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
  );
}

export const METHOD_URL = `${REPO}/docs/speed-method.md`;
export const RAW_URL = `${REPO}/bench/speed-benchmark.json`;
