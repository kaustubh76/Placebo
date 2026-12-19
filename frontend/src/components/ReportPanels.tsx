import { useMemo, useState } from "react";
import type { ReactNode } from "react";
import {
  fmtDate,
  fmtDay,
  fmtInt,
  fmtMs,
  fmtNum,
  fmtPct,
  fmtSignedPct,
  fmtTokens,
  copyText,
} from "../format";
import { scrollReachable, toast } from "../hooks";
import type { RunLogEntry, TrialReport } from "../types";

// ------------------------------------------------------------------ primitives

export function Badge({
  tone,
  children,
}: {
  tone: "good" | "bad" | "warn" | "info" | "dim";
  children: ReactNode;
}) {
  return <span className={`bd bd-${tone}`}>{children}</span>;
}

function Meter({ value, threshold }: { value: number; threshold: number }) {
  const clamped = Math.max(0, Math.min(1, value));
  const pass = value >= threshold;
  return (
    <div className={`mtr ${pass ? "good" : "bad"}`} aria-hidden="true">
      <div className="mtr-fill" style={{ width: `${clamped * 100}%` }} />
      <div className="mtr-tick" style={{ left: `${Math.min(100, threshold * 100)}%` }} />
    </div>
  );
}

export function JsonBlock({ value, maxHeight }: { value: unknown; maxHeight?: number }) {
  const text = useMemo(() => JSON.stringify(value, null, 2), [value]);
  return (
    <div className="jb">
      <button
        type="button"
        className="text-btn jb-copy"
        onClick={async () => {
          (await copyText(text)) ? toast("copied json") : toast("copy failed");
        }}
      >
        copy
      </button>
      <pre ref={scrollReachable} style={maxHeight ? { maxHeight, overflow: "auto" } : undefined}>{text}</pre>
    </div>
  );
}

// ------------------------------------------------------------------ safety

export function SafetyPanel({ report }: { report: TrialReport }) {
  const s = report.safety;
  if (!s) return null;
  const cps = s.dynamic?.checkpoints ?? [];
  const warnings = s.static?.warnings ?? [];
  const violations = s.static?.violations ?? [];
  const fd = s.first_diff;
  return (
    <div className="pnl-stack">
      <div className={`st-line ${s.pass ? "good" : s.error && !fd ? "warn" : "bad"}`}>
        <i />
        <b>{s.pass ? "passed" : s.error && !fd ? "could not run" : "failed"}</b>
        <span>
          {s.error && !fd
            ? `${s.note ? `${s.note}: ` : ""}${s.error}. Nothing was learned about look-ahead — this is not a safety failure.`
            : s.note ||
              (s.pass
                ? "signals did not change when future bars were hidden or shuffled, and no fill-timing violation was found"
                : "the strategy behaved differently when future data was altered")}
        </span>
      </div>

      {fd && (
        <div className="alert" role="alert">
          <div className="alert-kicker">offending construct</div>
          <div className="alert-rows">
            {fd.line !== undefined && fd.line !== null && (
              <div>
                <span className="micro">source line</span>
                <span className="mono">line {fd.line}</span>
              </div>
            )}
            {fd.time && (
              <div>
                <span className="micro">first differing bar</span>
                <span className="mono">{fd.time}</span>
              </div>
            )}
            {fd.rule && (
              <div>
                <span className="micro">rule</span>
                <span className="mono">{fd.rule}</span>
              </div>
            )}
            {fd.trunc_value !== undefined && fd.shuffled_value !== undefined && (
              <div>
                <span className="micro">full vs shuffled</span>
                <span className="mono">
                  {fd.trunc_value} vs {fd.shuffled_value}
                </span>
              </div>
            )}
          </div>
          {fd.reason && <p className="alert-reason">{fd.reason}</p>}
          {fd.static_hint && (
            <div className="alert-hint micro">
              hint · line {fd.static_hint.line}: {fd.static_hint.message}
            </div>
          )}
        </div>
      )}

      {s.error && (
        <div className="alert">
          <div className="alert-kicker">could not execute the original</div>
          <p className="alert-reason">{s.error}</p>
        </div>
      )}

      {cps.length > 0 && (
        <div className="pnl-block">
          <div className="micro pnl-cap">time-travel test · 8 checkpoints · future bars shuffled</div>
          <div className="tbl-wrap" ref={scrollReachable}>
            <table className="tbl">
              <thead>
                <tr>
                  <th>#</th>
                  <th>bar</th>
                  <th>checkpoint time</th>
                  <th>result</th>
                </tr>
              </thead>
              <tbody>
                {cps.map((cp, i) => (
                  <tr key={i} className={cp.match ? "" : "row-bad"}>
                    <td className="mono">{i + 1}</td>
                    <td className="mono">{fmtInt(cp.t)}</td>
                    <td className="mono">{cp.time ?? "—"}</td>
                    <td>
                      {cp.match ? (
                        <Badge tone="good">identical</Badge>
                      ) : (
                        <Badge tone="bad">{cp.error ?? `${cp.diffs ?? "?"} differing bars`}</Badge>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {(violations.length > 0 || warnings.length > 0) && (
        <div className="pnl-block">
          <div className="micro pnl-cap">static analysis · advisory flags from the source</div>
          <ul className="find">
            {violations.map((v, i) => (
              <li key={`v${i}`} className="viol">
                <span className="mono">line {v.line ?? "?"}</span>
                <Badge tone="bad">{v.rule}</Badge>
                <span>{v.message}</span>
              </li>
            ))}
            {warnings.map((w, i) => (
              <li key={`w${i}`} className="warn">
                <span className="mono">line {w.line ?? "?"}</span>
                <Badge tone="warn">{w.rule}</Badge>
                <span>{w.message}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {violations.length === 0 && warnings.length === 0 && s.static && (
        <div className="micro pnl-note">no look-ahead or fill-timing patterns found in the source.</div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ fidelity

export function FidelityPanel({ report }: { report: TrialReport }) {
  const f = report.fidelity;
  if (!f) return null;
  if (!f.verifiable) {
    return (
      <div className="pnl-stack">
        <div className="st-line dim">
          <i />
          <b>not verifiable</b>
          <span>
            {f.note || "the source is not executable, so the translation cannot be compared to an original"}. The
            verdict still runs, but carries this flag.
          </span>
        </div>
      </div>
    );
  }
  if (f.error) {
    return (
      <div className="alert">
        <div className="alert-kicker">original could not be executed</div>
        <p className="alert-reason">{f.error}</p>
      </div>
    );
  }
  const th = f.thresholds ?? { signal_match: 0.95, return_rel_diff: 0.1 };
  const match = f.daily_signal_match ?? 0;
  const rel = f.return_rel_diff ?? 0;
  return (
    <div className="pnl-stack">
      <div className={`st-line ${f.pass ? "good" : "bad"}`}>
        <i />
        <b>{f.pass ? "passed" : "failed"}</b>
        <span>
          daily signal states must match on ≥ {fmtPct(th.signal_match, 0)} of days and total return within{" "}
          {fmtPct(th.return_rel_diff, 0)} relative
        </span>
      </div>
      <div className="pnl-2col">
        <div className="pnl-meter">
          <div className="pnl-meter-top">
            <span className="micro">daily signal match</span>
            <span className={`pnl-meter-val ${match >= th.signal_match ? "good" : "bad"}`}>{fmtPct(match, 2)}</span>
          </div>
          <Meter value={match} threshold={th.signal_match} />
          <span className="micro">threshold ≥ {fmtPct(th.signal_match, 0)}</span>
        </div>
        <div className="pnl-meter">
          <div className="pnl-meter-top">
            <span className="micro">total-return difference</span>
            <span className={`pnl-meter-val ${rel <= th.return_rel_diff ? "good" : "bad"}`}>{fmtPct(rel, 2)}</span>
          </div>
          <Meter value={1 - Math.min(1, rel / th.return_rel_diff)} threshold={0} />
          <span className="micro">threshold ≤ {fmtPct(th.return_rel_diff, 0)} relative</span>
        </div>
      </div>
      <div className="kv">
        <div>
          <span className="micro">original total return</span>
          <span className="kv-val">{fmtSignedPct(f.orig_total_return, 1)}</span>
        </div>
        <div>
          <span className="micro">translated total return</span>
          <span className="kv-val">{fmtSignedPct(f.translated_total_return, 1)}</span>
        </div>
        {report.original_signals_summary && (
          <div>
            <span className="micro">bars with a position</span>
            <span className="kv-val">{fmtPct(report.original_signals_summary.nonzero_share, 1)}</span>
          </div>
        )}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ translation

export function TranslationPanel({ report }: { report: TrialReport }) {
  const t = report.translation;
  if (!t) return null;
  const choices = t.manifest?.choices ?? [];
  const notes = t.notes ?? [];
  const family = t.family || t.manifest?.family;
  return (
    <div className="pnl-stack">
      {family && (
        <div className="pnl-line">
          <span className="micro">family</span>
          <span className="pnl-line-val">{family}</span>
        </div>
      )}
      {report.interpretation?.interpreted && (
        <div className="pnl-block">
          <div className="micro pnl-cap">interpreted from description</div>
          <p className="muted small">
            {report.interpretation.note ||
              "English description formalised into explicit rules by Claude; fidelity is not verifiable."}
          </p>
        </div>
      )}
      {notes.length > 0 && (
        <div className="pnl-block">
          <div className="micro pnl-cap">{report.interpretation?.interpreted ? "assumptions" : "translation notes"}</div>
          <ul className="pnl-notes">
            {notes.map((n, i) => (
              <li key={i}>{n}</li>
            ))}
          </ul>
        </div>
      )}
      {choices.length > 0 && (
        <div className="pnl-block">
          <div className="micro pnl-cap">choice manifest · the free choices siblings vary</div>
          <div className="tbl-wrap" ref={scrollReachable}>
            <table className="tbl">
              <thead>
                <tr>
                  <th>path</th>
                  <th>type</th>
                  <th>allowed values</th>
                </tr>
              </thead>
              <tbody>
                {choices.map((c, i) => (
                  <tr key={i}>
                    <td className="mono">{c.path}</td>
                    <td>
                      <Badge tone="info">{c.type}</Badge>
                    </td>
                    <td className="mono">
                      {c.range ? `${c.range[0]} … ${c.range[1]}` : c.options ? `${c.options.length} options` : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {t.strategy && (
        <div className="pnl-block">
          <div className="micro pnl-cap">strategy language · causal json · never executed as code</div>
          <JsonBlock value={t.strategy} maxHeight={420} />
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ placebo

export function PlaceboPanel({ report }: { report: TrialReport }) {
  const p = report.placebo;
  const rn = report.random_null;
  const [sortKey, setSortKey] = useState<"i" | "sharpe" | "total_return">("sharpe");
  const [sortDir, setSortDir] = useState<1 | -1>(-1);
  const [showAll, setShowAll] = useState(false);
  const scores = p?.scores ?? [];
  const sorted = useMemo(() => {
    const arr = [...scores];
    arr.sort((a, b) => (a[sortKey] - b[sortKey]) * sortDir);
    return arr;
  }, [scores, sortKey, sortDir]);
  const visible = showAll ? sorted : sorted.slice(0, 14);

  function toggleSort(k: "i" | "sharpe" | "total_return") {
    if (k === sortKey) setSortDir((d) => (d === 1 ? -1 : 1));
    else {
      setSortKey(k);
      setSortDir(-1);
    }
  }

  if (!p && !rn) return null;
  return (
    <div className="pnl-stack">
      {p && (
        <>
          <div className="ms">
            <Mini label="distinct siblings" value={fmtInt(p.n_distinct)} tone="info" />
            <Mini label="requested" value={fmtInt(p.requested)} />
            <Mini label="valid" value={fmtInt(p.valid)} />
            <Mini label="invalid dropped" value={fmtInt(p.invalid_dropped)} />
            <Mini label="exact duplicates" value={fmtInt(p.exact_dups)} />
            <Mini label="near duplicates" value={fmtInt(p.near_dups)} />
            <Mini label="source" value={p.source === "llm" ? "ultra-fast llm" : p.source} tone={p.source === "llm" ? "good" : "warn"} />
            <Mini label="fallback" value={p.fallback_used ? "used" : "no"} tone={p.fallback_used ? "warn" : "good"} />
            <Mini label="manifest sampled" value={fmtInt(p.manifest_sampled)} />
            <Mini label="reroutes" value={fmtInt(p.reroutes)} tone={p.reroutes > 0 ? "warn" : undefined} />
            <Mini label="model errors" value={fmtInt(p.model_errors)} tone={p.model_errors > 0 ? "bad" : undefined} />
          </div>
          <div className="pnl-block">
            <div className="micro pnl-cap">sibling scores · click a column to sort</div>
            <div className="tbl-wrap" ref={scrollReachable} style={{ maxHeight: showAll ? 520 : undefined, overflowY: "auto" }}>
              <table className="tbl sortable">
                <thead>
                  <tr>
                    <th onClick={() => toggleSort("i")} className={sortKey === "i" ? "sorted" : ""}>
                      # {sortKey === "i" ? (sortDir === -1 ? "↓" : "↑") : ""}
                    </th>
                    <th onClick={() => toggleSort("sharpe")} className={sortKey === "sharpe" ? "sorted" : ""}>
                      is sharpe (ann.) {sortKey === "sharpe" ? (sortDir === -1 ? "↓" : "↑") : ""}
                    </th>
                    <th onClick={() => toggleSort("total_return")} className={sortKey === "total_return" ? "sorted" : ""}>
                      total return {sortKey === "total_return" ? (sortDir === -1 ? "↓" : "↑") : ""}
                    </th>
                    <th>vs you</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((s) => {
                    const cand = report.stats?.candidate_is_sharpe;
                    const above = cand !== undefined && s.sharpe > cand;
                    return (
                      <tr key={s.i}>
                        <td className="mono">{s.i}</td>
                        <td className="mono">{fmtNum(s.sharpe, 3)}</td>
                        <td className="mono">{fmtSignedPct(s.total_return, 1)}</td>
                        <td>
                          {cand === undefined ? (
                            "—"
                          ) : above ? (
                            <Badge tone="bad">beats you</Badge>
                          ) : (
                            <Badge tone="good">below you</Badge>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {scores.length > 14 && (
              <button type="button" className="text-btn" onClick={() => setShowAll((v) => !v)}>
                {showAll ? "show fewer" : `show all ${scores.length} siblings`}
              </button>
            )}
          </div>
        </>
      )}
      {rn && (
        <div className="pnl-block">
          <div className="micro pnl-cap">random-entry null · deterministic monte carlo · no llm</div>
          <div className="kv">
            <div>
              <span className="micro">null strategies</span>
              <span className="kv-val">{fmtInt(rn.n)}</span>
            </div>
            <div>
              <span className="micro">trade count matched</span>
              <span className="kv-val">{fmtInt(rn.trade_count_matched)}</span>
            </div>
            <div>
              <span className="micro">avg hold matched</span>
              <span className="kv-val">{fmtNum(rn.avg_hold_matched, 1)} bars</span>
            </div>
            <div>
              <span className="micro">seed</span>
              <span className="kv-val mono">{rn.seed}</span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function Mini({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone?: "info" | "good" | "warn" | "bad";
}) {
  return (
    <div className={`ms-i ${tone ? `t-${tone}` : ""}`}>
      <span className="micro">{label}</span>
      <span className="ms-v">{value}</span>
    </div>
  );
}

// ------------------------------------------------------------------ data & split

export function DataSplitPanel({ report }: { report: TrialReport }) {
  const d = report.data;
  const sp = report.split;
  const c = report.candidate;
  return (
    <div className="pnl-stack">
      {c && (
        <div className="kv">
          <div>
            <span className="micro">is sharpe · annualised</span>
            <span className="kv-val">{fmtNum(c.is_sharpe, 2)}</span>
          </div>
          <div>
            <span className="micro">holdout sharpe</span>
            <span className="kv-val">{fmtNum(c.holdout_sharpe, 2)}</span>
          </div>
          <div>
            <span className="micro">total return</span>
            <span className="kv-val">{fmtSignedPct(c.total_return, 1)}</span>
          </div>
          <div>
            <span className="micro">trades</span>
            <span className="kv-val">{fmtInt(c.trade_count)}</span>
          </div>
          <div>
            <span className="micro">avg hold</span>
            <span className="kv-val">{fmtNum(c.avg_hold_bars, 1)} bars</span>
          </div>
        </div>
      )}
      {d && (
        <div className="kv">
          <div>
            <span className="micro">market</span>
            <span className="kv-val">
              {d.asset} · {d.timeframe}
            </span>
          </div>
          <div>
            <span className="micro">bars</span>
            <span className="kv-val">{fmtInt(d.bars)}</span>
          </div>
          <div>
            <span className="micro">range</span>
            <span className="kv-val mono small">
              {fmtDay(d.range_start)} → {fmtDay(d.range_end)}
            </span>
          </div>
          <div>
            <span className="micro">gaps found</span>
            <span className="kv-val">{fmtInt(d.gaps_found)}</span>
          </div>
          <div>
            <span className="micro">duplicates dropped</span>
            <span className="kv-val">{fmtInt(d.duplicates_dropped)}</span>
          </div>
        </div>
      )}
      {sp && (
        <div className="pnl-block">
          <div className="micro pnl-cap">
            split · is = first {Math.round(sp.is_fraction * 100)}% · holdout = last {Math.round((1 - sp.is_fraction) * 100)}%
          </div>
          <div className="split" aria-hidden="true">
            <div className="split-is" style={{ width: `${sp.is_fraction * 100}%` }}>
              <span>in-sample · bar {fmtInt(sp.split_bar)}</span>
            </div>
            <div className="split-ho">
              <span>holdout</span>
            </div>
          </div>
          <div className="kv" style={{ marginTop: 12 }}>
            <div>
              <span className="micro">in-sample</span>
              <span className="kv-val mono small">
                {fmtDay(sp.is_start)} → {fmtDay(sp.is_end)}
              </span>
            </div>
            <div>
              <span className="micro">holdout</span>
              <span className="kv-val mono small">
                {fmtDay(sp.holdout_start)} → {fmtDay(sp.holdout_end)}
              </span>
            </div>
          </div>
        </div>
      )}
      <div className="kv">
        <div>
          <span className="micro">seed</span>
          <span className="kv-val mono">{report.seed ?? "—"}</span>
        </div>
        <div>
          <span className="micro">costs</span>
          <span className="kv-val">
            {report.input?.fee_bps ?? "—"} + {report.input?.slippage_bps ?? "—"} bps
          </span>
        </div>
        <div>
          <span className="micro">sandbox</span>
          <span className="kv-val">{report.sandbox_mode ?? "—"}</span>
        </div>
        <div>
          <span className="micro">created</span>
          <span className="kv-val">{fmtDate(report.created_at)}</span>
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ run log

export function RunLogTable({ report }: { report: TrialReport }) {
  const log = report.run_log ?? [];
  if (!log.length) return <div className="micro pnl-note">no model calls were made for this trial.</div>;
  const totalOut = log.reduce((a, r) => a + (r.output_tokens ?? 0), 0);
  const totalCost = log.reduce((a, r) => a + (r.cost_usd ?? 0), 0);
  return (
    <div className="tbl-wrap" ref={scrollReachable}>
      <table className="tbl compact">
        <thead>
          <tr>
            <th>phase</th>
            <th>role</th>
            <th>model</th>
            <th>served</th>
            <th>status</th>
            <th className="num">prompt</th>
            <th className="num">output</th>
            <th className="num">cached</th>
            <th className="num">ttft</th>
            <th className="num">total</th>
            <th className="num">reroutes</th>
            <th className="num">cost</th>
          </tr>
        </thead>
        <tbody>
          {log.map((r: RunLogEntry, i: number) => (
            <tr key={i}>
              <td>{r.phase || "—"}</td>
              <td>{r.role || "—"}</td>
              <td className="mono">{r.model || "—"}</td>
              <td className="mono">
                {r.served_model ? <span className={r.reroutes ? "warn-txt" : ""}>{r.served_model}</span> : "—"}
              </td>
              <td>
                {String(r.status) === "200" ? <Badge tone="good">200</Badge> : <Badge tone="bad">{String(r.status ?? "err")}</Badge>}
              </td>
              <td className="num mono">{fmtTokens(r.prompt_tokens)}</td>
              <td className="num mono">{fmtTokens(r.output_tokens)}</td>
              <td className="num mono">{fmtTokens(r.cached_tokens)}</td>
              <td className="num mono">{r.ttft_ms ? fmtMs(r.ttft_ms) : "—"}</td>
              <td className="num mono">{r.total_ms ? fmtMs(r.total_ms) : "—"}</td>
              <td className="num mono">{r.reroutes ?? 0}</td>
              <td className="num mono">{r.cost_usd ? `$${r.cost_usd.toFixed(4)}` : "—"}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <td colSpan={6}>totals</td>
            <td className="num mono">{fmtTokens(totalOut)}</td>
            <td colSpan={4} />
            <td className="num mono">${totalCost.toFixed(4)}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}


// ------------------------------------------------------------------ speed

export function SpeedPanel({ report }: { report: TrialReport }) {
  const sp = report.speed;
  if (!sp) return null;
  const fmt1 = (v: number | null | undefined, d = 1) =>
    v == null || !Number.isFinite(Number(v)) ? "—" : Number(v).toFixed(d);
  const c = sp.claude;
  const n = sp.nexus;
  const cmp = sp.comparison;
  const claudePhases = Object.entries(c.by_phase || {});
  return (
    <div className="pnl-stack">
      <div className="tbl-wrap" ref={scrollReachable}>
        <table className="tbl">
          <thead>
            <tr>
              <th>model role</th>
              <th>calls</th>
              <th>output tokens</th>
              <th>wall time</th>
              <th>output rate</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <Badge tone="info">Claude</Badge> translate + explain
              </td>
              <td className="mono">{c.calls}</td>
              <td className="mono">{c.output_tokens}</td>
              <td className="mono">{fmt1(c.wall_s, 1)} s</td>
              <td className="mono">{fmt1(c.tok_s, 1)} tok/s</td>
            </tr>
            <tr>
              <td>
                <Badge tone="good">Nexus Ultra-fast</Badge> placebo siblings
              </td>
              <td className="mono">{n.calls}</td>
              <td className="mono">{n.output_tokens}</td>
              <td className="mono">{fmt1(n.wall_s, 1)} s</td>
              <td className="mono">{fmt1(n.aggregate_tok_s, 1)} tok/s aggregate</td>
            </tr>
          </tbody>
        </table>
      </div>

      {claudePhases.length > 0 && (
        <div className="pnl-block">
          <div className="micro pnl-cap">claude calls</div>
          <div className="tbl-wrap" ref={scrollReachable}>
            <table className="tbl">
              <thead>
                <tr>
                  <th>phase</th>
                  <th>calls</th>
                  <th>output tokens</th>
                  <th>seconds</th>
                  <th>tok/s</th>
                </tr>
              </thead>
              <tbody>
                {claudePhases.map(([phase, d]) => (
                  <tr key={phase}>
                    <td>{phase}</td>
                    <td className="mono">{d.calls}</td>
                    <td className="mono">{d.output_tokens}</td>
                    <td className="mono">{fmt1(d.seconds, 2)}</td>
                    <td className="mono">{fmt1(d.tok_s, 1)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <div className="pnl-block">
        <div className="micro pnl-cap">nexus ultra-fast sibling generation</div>
        <div className="pnl-line">
          <span className="micro">per-stream decode rate (median)</span>
          <span className="pnl-line-val">{fmt1(n.per_stream_tok_s_median, 1)} tok/s</span>
        </div>
        <div className="pnl-line">
          <span className="micro">time to first token (median)</span>
          <span className="pnl-line-val">{fmt1(n.ttft_median_ms, 0)} ms</span>
        </div>
        <div className="pnl-line">
          <span className="micro">prompt cache hit</span>
          <span className="pnl-line-val">{fmt1(n.cache_hit_pct, 1)} %</span>
        </div>
        <div className="pnl-line">
          <span className="micro">re-routed calls</span>
          <span className="pnl-line-val">{n.reroutes}</span>
        </div>
      </div>

      {cmp.nexus_to_claude_tok_s_ratio != null && (
        <div className="pnl-block">
          <div className="micro pnl-cap">why nexus is faster for the output part</div>
          <p>
            Nexus wrote <strong>{n.output_tokens}</strong> sibling tokens in{" "}
            <strong>{fmt1(n.wall_s, 1)} s</strong> (aggregate{" "}
            <strong>{fmt1(n.aggregate_tok_s, 1)} tok/s</strong>) —{" "}
            <strong>{fmt1(cmp.nexus_to_claude_tok_s_ratio, 1)}×</strong> Claude's effective{" "}
            <strong>{fmt1(c.tok_s, 1)} tok/s</strong>. At Claude's rate the same placebo output
            would take about <strong>{fmt1(cmp.claude_equivalent_s, 0)} s</strong>
            {cmp.speedup_vs_claude != null ? ` (≈ ${fmt1(cmp.speedup_vs_claude, 1)}× longer)` : ""}.
            Claude handles the 2–3 correctness-critical calls; Nexus handles the 128-call volume.
          </p>
          {cmp.note && <p className="muted small">{cmp.note}</p>}
        </div>
      )}
    </div>
  );
}
