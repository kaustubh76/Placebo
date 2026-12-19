import { useEffect, useMemo, useState } from "react";
import { ApiError, getLibrary, trialFromStrategy } from "../api";
import { copyText, fmtDate, fmtNum, fmtPct, fmtSignedPct, verdictColor, verdictShort } from "../format";
import { BASE_TITLE, toast, useDocumentTitle } from "../hooks";
import { Link, navigate } from "../router";
import type { LibraryData, LibraryEntry, LibraryMarket, LibraryTrialSummary } from "../types";

const COIN = (a: string) => a.replace("USDT", "");
const GATE_SHORT: Record<string, string> = {
  E1: "timing",
  E2: "DSR",
  E3: "holdout",
  E4: "trades",
  E5: "robust",
  E6: "look-alikes",
};
// The Doctor's own outcome (its validation + sealed-holdout check), not the full six-gate verdict.
const DOCTOR_OUTCOME: Record<string, string> = {
  improved: "found a better version",
  promising: "found a promising version",
  not_better: "nothing better found",
  no_survivor: "no treatment survived",
};
const FW_TONE: Record<string, string> = {
  "WITHIN EXPECTATIONS": "good",
  "AHEAD OF BACKTEST": "good",
  "DRIFT ALERT": "bad",
};

function Gates({ t }: { t: LibraryTrialSummary }) {
  if (!t.gates?.length) return <span className="micro">—</span>;
  return (
    <span className="lib-gates">
      {t.gates.map((g) => (
        <i
          key={g.id}
          className={g.pass ? "pass" : "fail"}
          title={`${g.id} ${g.name}: ${g.value === null ? "n/a" : fmtNum(g.value, g.id === "E4" || g.id === "E6" ? 0 : 3)} (needs ${g.threshold})`}
        >
          {g.id} {GATE_SHORT[g.id] ?? ""} {g.pass ? "✓" : "✕"}
        </i>
      ))}
    </span>
  );
}

function VerdictCell({ t }: { t: LibraryTrialSummary | null }) {
  if (!t) return <span className="micro lib-pending">not run yet</span>;
  if (t.status !== "done") return <span className="micro lib-pending">{t.status}</span>;
  return (
    <span className="lib-v">
      <b style={{ color: verdictColor(t.verdict ?? null) }}>{verdictShort(t.verdict ?? null)}</b>
      {t.diagnosis_title && <em>{t.diagnosis_title}</em>}
      {t.verdict_v2 && t.verdict_v2.code !== t.verdict && (
        <span className="micro lib-was">
          was {verdictShort(t.verdict_v2.code)} under v2
          {t.verdict_v2.diagnosis_title ? ` · ${t.verdict_v2.diagnosis_title}` : ""}
        </span>
      )}
      {t.n_lookalikes != null && (
        <span className={`micro lib-look ${t.n_lookalikes < 30 ? "warn" : ""}`}>
          {t.n_lookalikes} distinct look-alikes{t.n_lookalikes < 30 ? " (E6 needs 30)" : ""}
        </span>
      )}
    </span>
  );
}

function MarketRow({ m, nearMiss }: { m: LibraryMarket; nearMiss: boolean }) {
  const t = m.trial;
  const fw = m.forward;
  const tr = m.treatment;
  return (
    <>
      <tr className={t?.verdict === "APPROVED" ? "lib-approved" : ""}>
        <td className="lib-coin">{COIN(m.asset)}</td>
        <td>
          <VerdictCell t={t} />
          {t?.headline && <p className="lib-headline">{t.headline}</p>}
        </td>
        <td>{t ? <Gates t={t} /> : null}</td>
        <td>
          {fw ? (
            <span className="lib-fw">
              <b className={FW_TONE[fw.status ?? ""] ?? ""}>{fw.status ?? "waiting"}</b>
              <span className="micro">
                {fw.forward_return == null ? "" : `${fmtSignedPct(fw.forward_return, 1)} vs coin ${fmtSignedPct(fw.bh_return, 1)}`}
                {fw.days ? ` · ${fmtNum(fw.days, 1)} d` : ""}
                {fw.position ? ` · ${fw.position}` : ""}
              </span>
            </span>
          ) : (
            <span className="micro">—</span>
          )}
        </td>
        <td className="lib-links">
          {t?.trial_id && t.status !== "missing" && (
            <Link to={`/trial/${t.trial_id}`} className="text-btn">
              report →
            </Link>
          )}
        </td>
      </tr>
      {!tr && nearMiss && (
        <tr className="lib-treat">
          <td />
          <td colSpan={4}>
            <span className="micro">one gate short · queued for the strategy doctor</span>
          </td>
        </tr>
      )}
      {tr && (
        <tr className="lib-treat">
          <td />
          <td colSpan={4}>
            <span className="micro">
              strategy doctor ·{" "}
              {tr.error
                ? "error"
                : tr.outcome
                  ? (DOCTOR_OUTCOME[tr.outcome] ?? tr.outcome.replace("_", " "))
                  : "treating now"}
              {!tr.child && tr.outcome && tr.outcome !== "improved" && tr.outcome !== "promising"
                ? " · nothing was promoted"
                : ""}
            </span>{" "}
            {tr.change ? <code>{tr.change}</code> : null}
            {tr.child ? (
              <>
                {" → "}
                <Link to={`/trial/${tr.child.trial_id}`} className="text-btn">
                  full six-gate trial
                </Link>{" "}
                {tr.child.status === "done" ? (
                  <>
                    <b style={{ color: verdictColor(tr.child.verdict ?? null) }}>{verdictShort(tr.child.verdict ?? null)}</b>
                    {tr.child.diagnosis_title ? <em> · {tr.child.diagnosis_title}</em> : null}
                    {tr.child.n_lookalikes != null ? (
                      <span className="micro"> · {tr.child.n_lookalikes} look-alikes</span>
                    ) : null}
                    {tr.child.n_trials ? <span className="micro"> · DSR N = {tr.child.n_trials}</span> : null}
                  </>
                ) : (
                  <span className="micro">{tr.child.status}</span>
                )}
              </>
            ) : null}
            {tr.summary ? <p className="lib-headline">{tr.summary}</p> : null}
            {tr.error ? <p className="lib-headline dr-err">{tr.error}</p> : null}
          </td>
        </tr>
      )}
    </>
  );
}

function RunElsewhere({ e }: { e: LibraryEntry }) {
  const [asset, setAsset] = useState("BTCUSDT");
  const [tf, setTf] = useState(e.timeframe);
  const [busy, setBusy] = useState(false);
  async function go() {
    setBusy(true);
    try {
      const s = { ...e.strategy, asset, timeframe: tf };
      const r = await trialFromStrategy(s, null, { public: true, manifest: e.manifest });
      navigate(`/trial/${r.trial_id}`);
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "could not start the trial");
    } finally {
      setBusy(false);
    }
  }
  return (
    <span className="lib-run">
      <select value={asset} onChange={(ev) => setAsset(ev.target.value)} aria-label="coin">
        {["BTCUSDT", "ETHUSDT", "SOLUSDT"].map((a) => (
          <option key={a} value={a}>
            {COIN(a)}
          </option>
        ))}
      </select>
      <select value={tf} onChange={(ev) => setTf(ev.target.value)} aria-label="timeframe">
        {["1h", "4h", "1d"].map((x) => (
          <option key={x} value={x}>
            {x}
          </option>
        ))}
      </select>
      <button type="button" className="text-btn" onClick={go} disabled={busy}>
        {busy ? "starting…" : "put it on trial here →"}
      </button>
    </span>
  );
}

function Card({ e, nearMisses }: { e: LibraryEntry; nearMisses: string[] }) {
  const passed = e.markets.filter((m) => m.trial?.verdict === "APPROVED").length;
  const treated = e.markets.filter((m) => m.treatment?.child?.verdict === "APPROVED").length;
  return (
    <article className={`lib-card ${passed ? "passed" : ""}`}>
      <header className="lib-card-head">
        <div>
          <span className="micro">
            {e.timeframe} candles · {e.manifest.family ?? "classic"}
          </span>
          <h2>{e.name}</h2>
        </div>
        <span className={`lib-count ${passed ? "good" : ""}`}>
          {passed} of {e.markets.length} passed{treated ? ` · ${treated} after treatment` : ""}
        </span>
      </header>
      <p className="lib-rules">{e.rules}</p>
      <p className="lib-ref micro">
        source: {e.reference} · look-alikes vary:{" "}
        {e.manifest.choices.map((c) => `${c.path.split(".").slice(-2).join(".")} ${c.range ? `${c.range[0]}–${c.range[1]}` : ""}`).join(", ")}
      </p>
      <div className="tbl-wrap">
        <table className="tbl lib-tbl">
          <thead>
            <tr>
              <th>coin</th>
              <th>verdict · diagnosis</th>
              <th>gates</th>
              <th>paper forward trial (since 30 Nov)</th>
              <th>
                <span className="sr-only">open</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {e.markets.map((m) => (
              <MarketRow key={m.key} m={m} nearMiss={nearMisses.includes(m.key)} />
            ))}
          </tbody>
        </table>
      </div>
      <footer className="lib-card-foot">
        <RunElsewhere e={e} />
        <button
          type="button"
          className="text-btn"
          onClick={async () => toast((await copyText(JSON.stringify(e.strategy, null, 2))) ? "strategy json copied" : "copy failed")}
        >
          copy strategy json
        </button>
        <span className="micro lib-disc">passing PLACEBO's test is not a recommendation</span>
      </footer>
    </article>
  );
}

export function LibraryPage() {
  useDocumentTitle(`Strategy library — ${BASE_TITLE}`);
  const [data, setData] = useState<LibraryData | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const load = () =>
      getLibrary()
        .then((d) => alive && (setData(d), setError(null)))
        .catch((e) => alive && setError(e instanceof Error ? e.message : String(e)));
    load();
    const id = window.setInterval(load, 20_000);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, []);

  const stats = useMemo(() => {
    const ms = (data?.entries ?? []).flatMap((e) => e.markets.map((m) => ({ e, m })));
    const done = ms.filter(({ m }) => m.trial?.status === "done");
    return {
      total: ms.length,
      done: done.length,
      approved: done.filter(({ m }) => m.trial?.verdict === "APPROVED"),
      treated: ms.filter(({ m }) => m.treatment?.child?.verdict === "APPROVED"),
      sent: ms.filter(({ m }) => m.treatment).length,
    };
  }, [data]);

  const entries = useMemo(() => {
    const score = (e: LibraryEntry) =>
      e.markets.filter((m) => m.trial?.verdict === "APPROVED").length * 10 +
      e.markets.filter((m) => m.treatment?.child?.verdict === "APPROVED").length;
    return [...(data?.entries ?? [])].sort((a, b) => score(b) - score(a));
  }, [data]);

  const reg = data?.registry;
  const running = data?.run?.stage && data.run.stage !== "done";
  const nearMisses = data?.run?.near_misses ?? [];
  const doctorRunning = data?.run?.stage === "treatments";
  const amendment = data?.run?.near_miss_amendment;
  return (
    <div className="ledger lib">
      <header className="ledger-head">
        <div>
          <span className="micro">
            pre-registered under protocol v{reg?.protocol ?? 2} · now judged under v2.1
            {reg?.registered_at ? (
              ` · written down ${fmtDate(reg.registered_at)}, before any test ran`
            ) : (
              // holds the line's final width while loading, so the title below does not jump
              <span className="lib-kicker-hold" aria-hidden="true">
                {" · written down Dec 17, 11:22 AM, before any test ran"}
              </span>
            )}
          </span>
          <h1 className="page-title">Strategy library</h1>
        </div>
        <Link to="/" className="text-btn big">
          put your own on trial →
        </Link>
      </header>
      <p className="fwp-intro">
        Five classic, published strategies, fixed with their textbook settings <b>before</b> testing, each put on trial on BTC,
        ETH and SOL. Every result is shown, including the failures — listing only the winners would be exactly the
        cherry-picking PLACEBO exists to catch. <b>Passed</b> means all six pre-registered gates were met; protocol v2.1
        added the sixth (at least 30 distinct look-alikes) after these results were known, so every earlier verdict is
        shown next to the new one. Trials that miss by exactly one gate get the strategy doctor; anything it promotes is
        a new trial whose deflated Sharpe counts every treatment tried. Every strategy is also running as a paper forward
        trial on fresh bars. <em>{reg?.disclaimer}</em>
      </p>
      {amendment && (
        <p className="lineage-note rejudged lib-amend">
          <span className="micro">amendment · {fmtDate(amendment.at)}</span> {amendment.text}
        </p>
      )}

      {error && <p className="dr-err">{error}</p>}

      {data && (
        <div className="lib-totals">
          <div>
            <b>{stats.done}</b>
            <span className="micro">of {stats.total} trials finished{running ? " · running now" : ""}</span>
          </div>
          <div className={stats.approved.length ? "good" : ""}>
            <b>{stats.approved.length}</b>
            <span className="micro">passed as registered</span>
          </div>
          {doctorRunning ? (
            <div>
              <b>{nearMisses.length}</b>
              <span className="micro">
                one gate short · with the strategy doctor now ({stats.sent} started)
              </span>
            </div>
          ) : stats.sent > 0 ? (
            <div className={stats.treated.length ? "good" : ""}>
              <b>{stats.treated.length}</b>
              <span className="micro">
                passed after the strategy doctor · of {stats.sent} treated
              </span>
            </div>
          ) : (
            <div>
              <b>—</b>
              <span className="micro">
                {nearMisses.length
                  ? `strategy doctor not run yet · ${nearMisses.length} one gate short`
                  : "strategy doctor not run · no trial was one gate short"}
              </span>
            </div>
          )}
          <div>
            <b>{stats.done - stats.approved.length}</b>
            <span className="micro">did not pass</span>
          </div>
        </div>
      )}

      {data && (stats.approved.length > 0 || stats.treated.length > 0) && (
        <section className="lib-passed">
          <span className="micro">passed</span>
          <ul>
            {stats.approved.map(({ e, m }) => (
              <li key={m.key}>
                <Link to={`/trial/${m.trial!.trial_id}`} className="text-btn">
                  {e.name} · {COIN(m.asset)} {e.timeframe}
                </Link>{" "}
                <em>{m.trial?.diagnosis_title}</em>
              </li>
            ))}
            {stats.treated.map(({ e, m }) => (
              <li key={`${m.key}-t`}>
                <Link to={`/trial/${m.treatment!.child!.trial_id}`} className="text-btn">
                  {e.name} · {COIN(m.asset)} {e.timeframe} — after treatment
                </Link>{" "}
                <em>
                  {m.treatment?.change} · DSR N = {m.treatment?.child?.n_trials}
                </em>
              </li>
            ))}
          </ul>
        </section>
      )}
      {data && stats.done === stats.total && stats.approved.length === 0 && stats.treated.length === 0 && (
        <p className="lib-none">
          None of the {stats.total} pre-registered trials passed. That is an honest result, not a bug: see each strategy's
          diagnosis below, and watch the forward trials to see whether that judgement holds on fresh data.
        </p>
      )}

      <div className="lib-list">
        {entries.map((e) => (
          <Card key={e.id} e={e} nearMisses={nearMisses} />
        ))}
      </div>

      {reg && (
        <details className="lib-rules-box">
          <summary className="micro">the pre-registered rules</summary>
          <p>{reg.listing_rule}</p>
          <p>{reg.near_miss_rule}</p>
          {amendment && (
            <p>
              <b>Amended {fmtDate(amendment.at)}, after results were known:</b> {amendment.text}
            </p>
          )}
          <p className="micro">
            A promoted treatment keeps the registered look-alike ranges for every setting it did not move; only
            settings the treatment added or moved get automatic ranges.
          </p>
          <p className="micro">
            costs {reg.defaults.fee_bps} bps fee + {reg.defaults.slippage_bps} bps slippage per side · seed {reg.defaults.seed} ·{" "}
            {reg.defaults.direction.replace("_", "-")} · position {fmtPct(reg.defaults.fraction, 0)}
          </p>
        </details>
      )}
    </div>
  );
}
