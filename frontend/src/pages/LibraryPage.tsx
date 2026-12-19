import { useMemo, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { ApiError, getLibrary, trialFromStrategy } from "../api";
import { Disclosure } from "../components/Disclosure";
import { copyText, fmtDate, fmtNum, fmtPct, fmtSignedPct, verdictColor, verdictShort } from "../format";
import { BASE_TITLE, toast, useDocumentTitle, usePoll } from "../hooks";
import { Link, navigate, useRoute } from "../router";
import type { LibraryData, LibraryEntry, LibraryMarket, LibraryTrialSummary } from "../types";

const COIN = (a: string) => a.replace("USDT", "");
const COINS = ["BTCUSDT", "ETHUSDT", "SOLUSDT"];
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

/** Six quiet pips for the board cell: one per pre-registered gate, green when it passed. */
function Pips({ t }: { t: LibraryTrialSummary | null }) {
  if (!t?.gates?.length) return null;
  return (
    <span className="lib-pips" aria-hidden="true">
      {t.gates.map((g) => (
        <i key={g.id} className={g.pass ? "pass" : "fail"} title={`${g.id} ${GATE_SHORT[g.id] ?? ""}: ${g.pass ? "pass" : "fail"}`} />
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

function ForwardLine({ m }: { m: LibraryMarket }) {
  const fw = m.forward;
  if (!fw) return <span className="micro">—</span>;
  return (
    <span className="lib-fw">
      <b className={FW_TONE[fw.status ?? ""] ?? ""}>{fw.status ?? "waiting"}</b>
      <span className="micro">
        {fw.forward_return == null ? "" : `${fmtSignedPct(fw.forward_return, 1)} vs coin ${fmtSignedPct(fw.bh_return, 1)}`}
        {fw.days ? ` · ${fmtNum(fw.days, 1)} d` : ""}
        {fw.position ? ` · ${fw.position}` : ""}
      </span>
    </span>
  );
}

function TreatmentBlock({ m, nearMiss }: { m: LibraryMarket; nearMiss: boolean }) {
  const tr = m.treatment;
  if (!tr && !nearMiss) return null;
  if (!tr) {
    return (
      <p className="micro lib-near">
        <span className="lib-trmark">one gate short</span> queued for the strategy doctor
      </p>
    );
  }
  return (
    <div className="lib-treat">
      <span className="micro">
        strategy doctor ·{" "}
        {tr.error
          ? "error"
          : tr.outcome
            ? (DOCTOR_OUTCOME[tr.outcome] ?? tr.outcome.replace("_", " "))
            : "treating now"}
        {!tr.child && tr.outcome && tr.outcome !== "improved" && tr.outcome !== "promising" ? " · nothing was promoted" : ""}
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
              {tr.child.n_lookalikes != null ? <span className="micro"> · {tr.child.n_lookalikes} look-alikes</span> : null}
              {tr.child.n_trials ? <span className="micro"> · DSR N = {tr.child.n_trials}</span> : null}
            </>
          ) : (
            <span className="micro">{tr.child.status}</span>
          )}
        </>
      ) : null}
      {tr.summary ? <p className="lib-headline">{tr.summary}</p> : null}
      {tr.error ? <p className="lib-headline dr-err">{tr.error}</p> : null}
    </div>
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
      <span className="micro">run it on</span>
      <select value={asset} onChange={(ev) => setAsset(ev.target.value)} aria-label="coin">
        {COINS.map((a) => (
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

interface Open {
  s: string;
  c: string;
}

/** One board cell: the verdict word, the diagnosis, six gate pips and the forward-trial dot. */
function Cell({
  e,
  m,
  open,
  nearMiss,
  onToggle,
}: {
  e: LibraryEntry;
  m: LibraryMarket;
  open: boolean;
  nearMiss: boolean;
  onToggle: () => void;
}) {
  const t = m.trial;
  const fw = m.forward;
  const tr = m.treatment;
  const done = t?.status === "done";
  const approved = t?.verdict === "APPROVED";
  const passedGates = t?.gates?.filter((g) => g.pass).length ?? 0;
  const nGates = t?.gates?.length ?? 0;
  const label = [
    `${e.name} on ${COIN(m.asset)} ${e.timeframe}:`,
    done ? `${verdictShort(t?.verdict ?? null)}${t?.diagnosis_title ? `, ${t.diagnosis_title}` : ""}.` : t ? `${t.status}.` : "not run yet.",
    nGates ? `${passedGates} of ${nGates} gates pass.` : "",
    fw ? `Paper forward trial ${fw.status ?? "waiting"}.` : "",
    tr ? "Sent to the strategy doctor." : nearMiss ? "One gate short; queued for the strategy doctor." : "",
    open ? "Details open." : "Open details.",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <div className="lib-cellwrap">
      <button
        type="button"
        className={`lib-cell ${approved ? "approved" : ""} ${open ? "open" : ""}`}
        aria-expanded={open}
        aria-controls={`lib-detail-${e.id}`}
        aria-label={label}
        data-s={e.id}
        data-c={m.asset}
        onClick={onToggle}
      >
        <span className="lib-cell-top">
          {done ? (
            <b className="lib-verdict" style={{ color: verdictColor(t?.verdict ?? null) }}>
              {verdictShort(t?.verdict ?? null)}
            </b>
          ) : (
            <span className="micro lib-pending">{t ? t.status : "not run yet"}</span>
          )}
          {fw && <span className={`lib-fwdot ${FW_TONE[fw.status ?? ""] ?? ""}`} aria-hidden="true" />}
        </span>
        <span className="lib-diag">{done ? (t?.diagnosis_title ?? "") : ""}</span>
        <span className="lib-cell-bot">
          <Pips t={t} />
          {tr ? (
            <span
              className={`lib-trmark ${tr.child?.verdict === "APPROVED" ? "good" : ""}`}
              title={
                tr.child
                  ? `strategy doctor: ${DOCTOR_OUTCOME[tr.outcome ?? ""] ?? "treated"} → ${verdictShort(tr.child.verdict ?? null)}`
                  : "the strategy doctor is treating this market"
              }
            >
              {tr.child?.verdict === "APPROVED" ? "treated · passed" : tr.child ? "treated" : "treating"}
            </span>
          ) : nearMiss ? (
            <span className="lib-trmark">one gate short</span>
          ) : null}
        </span>
      </button>
    </div>
  );
}

/** The opened cell's evidence, under its strategy row. Reuses the verdict, gates, forward, treatment
 *  and run-elsewhere pieces the page already had. */
function Detail({
  e,
  m,
  nearMiss,
  onClose,
}: {
  e: LibraryEntry;
  m: LibraryMarket;
  nearMiss: boolean;
  onClose: () => void;
}) {
  const t = m.trial;
  return (
    <div className="lib-detail" id={`lib-detail-${e.id}`} role="region" aria-label={`${e.name} on ${COIN(m.asset)}: details`}>
      <div className="lib-detail-grid">
        <div className="lib-dcol">
          <span className="micro">verdict · {COIN(m.asset)} {e.timeframe}</span>
          <VerdictCell t={t} />
          <p className="lib-detail-rule">{e.rules}</p>
          {t?.headline && <p className="lib-headline">{t.headline}</p>}
          {t?.trial_id && t.status !== "missing" && (
            <Link to={`/trial/${t.trial_id}`} className="text-btn lib-report">
              open the full report →
            </Link>
          )}
        </div>
        <div className="lib-dcol">
          <span className="micro">six pre-registered gates</span>
          {t ? <Gates t={t} /> : <span className="micro">—</span>}
          <TreatmentBlock m={m} nearMiss={nearMiss} />
        </div>
        <div className="lib-dcol">
          <span className="micro">paper forward trial</span>
          <ForwardLine m={m} />
          <p className="micro lib-ref">source: {e.reference}</p>
          <p className="micro lib-ref">
            look-alikes vary:{" "}
            {e.manifest.choices.map((c) => `${c.path.split(".").slice(-2).join(".")} ${c.range ? `${c.range[0]}–${c.range[1]}` : ""}`).join(", ")}
          </p>
        </div>
      </div>
      <div className="lib-detail-foot">
        <RunElsewhere e={e} />
        <button
          type="button"
          className="text-btn"
          onClick={async () => toast((await copyText(JSON.stringify(e.strategy, null, 2))) ? "strategy json copied" : "copy failed")}
        >
          copy strategy json
        </button>
        <button type="button" className="text-btn lib-close" onClick={onClose}>
          close ✕
        </button>
      </div>
    </div>
  );
}

export function LibraryPage() {
  useDocumentTitle(`Strategy library — ${BASE_TITLE}`);
  const { query } = useRoute();
  const [data, setData] = useState<LibraryData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const boardRef = useRef<HTMLDivElement>(null);

  usePoll(
    (signal) =>
      getLibrary()
        .then((d) => !signal.aborted && (setData(d), setError(null)))
        .catch((e) => !signal.aborted && setError(e instanceof Error ? e.message : String(e))),
    20_000,
  );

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
  const amendment = data?.run?.near_miss_amendment;

  // the opened cell lives in the URL (?s=<strategy>&c=<coin>), so it survives a reload and can be linked
  const sParam = query.get("s");
  const cParam = query.get("c");
  const open: Open | null = sParam && cParam ? { s: sParam, c: cParam } : null;
  const setOpen = (next: Open | null) => {
    if (next) navigate(`/library?s=${encodeURIComponent(next.s)}&c=${encodeURIComponent(next.c)}`, { replace: true, keepScroll: true });
    else navigate("/library", { replace: true, keepScroll: true });
  };

  const onBoardKey = (ev: KeyboardEvent<HTMLDivElement>) => {
    if (ev.key === "Escape" && open) {
      ev.preventDefault();
      const el = boardRef.current?.querySelector<HTMLButtonElement>(`.lib-cell[data-s="${CSS.escape(open.s)}"][data-c="${CSS.escape(open.c)}"]`);
      setOpen(null);
      el?.focus();
      return;
    }
    const btns = [...(boardRef.current?.querySelectorAll<HTMLButtonElement>(".lib-cell") ?? [])];
    const i = btns.indexOf(document.activeElement as HTMLButtonElement);
    if (i < 0) return;
    const n = btns.length;
    const next =
      ev.key === "ArrowRight" ? (i + 1) % n
      : ev.key === "ArrowLeft" ? (i - 1 + n) % n
      : ev.key === "ArrowDown" ? (i + 3) % n
      : ev.key === "ArrowUp" ? (i - 3 + n) % n
      : ev.key === "Home" ? 0
      : ev.key === "End" ? n - 1
      : -1;
    if (next >= 0) {
      ev.preventDefault();
      btns[next].focus();
    }
  };

  return (
    <div className="ledger lib">
      <header className="ledger-head lib-head">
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
      <p className="lib-lede">
        Five published strategies, fixed with their textbook settings before testing, each trialled on BTC, ETH and SOL. Every
        result is shown — <span className="lib-lede-hint">click any cell for its evidence.</span>
      </p>

      {error && <p className="dr-err">{error}</p>}

      {data && (
        <p className="lib-tally">
          <span>
            <b>{stats.done}</b> of {stats.total} trials finished{running ? " · running now" : ""}
          </span>
          <span className={stats.approved.length ? "good" : ""}>
            <b>{stats.approved.length}</b> passed as registered
          </span>
          {stats.sent > 0 ? (
            <span className={stats.treated.length ? "good" : ""}>
              <b>{stats.treated.length}</b> passed after the doctor · {stats.sent} treated
            </span>
          ) : nearMisses.length ? (
            <span>
              <b>{nearMisses.length}</b> one gate short · doctor not run yet
            </span>
          ) : null}
          <span>
            <b>{stats.done - stats.approved.length}</b> did not pass
          </span>
        </p>
      )}
      {data && stats.done === stats.total && stats.approved.length === 0 && stats.treated.length === 0 && (
        <p className="lib-none-line">
          None of the {stats.total} pre-registered trials passed. That is an honest result, not a bug: see each strategy&rsquo;s
          diagnosis below, and watch the forward trials to see whether that judgement holds on fresh data.
        </p>
      )}

      <div className="lib-how">
        <Disclosure label="how this library was run" hint="protocol · amendment · pre-registered rules">
          <p className="fwp-intro">
            Five classic, published strategies, fixed with their textbook settings <b>before</b> testing, each put on trial on
            BTC, ETH and SOL. Every result is shown, including the failures — listing only the winners would be exactly the
            cherry-picking PLACEBO exists to catch. <b>Passed</b> means all six pre-registered gates were met; protocol v2.1
            added the sixth (at least 30 distinct look-alikes) after these results were known, so every earlier verdict is shown
            next to the new one. Trials that miss by exactly one gate get the strategy doctor; anything it promotes is a new
            trial whose deflated Sharpe counts every treatment tried. Every strategy is also running as a paper forward trial on
            fresh bars.
          </p>
          {amendment && (
            <p className="lineage-note rejudged lib-amend">
              <span className="micro">amendment · {fmtDate(amendment.at)}</span> {amendment.text}
            </p>
          )}
          {reg && (
            <div className="lib-rules-box">
              <p className="micro">the pre-registered rules</p>
              <p>{reg.listing_rule}</p>
              <p>{reg.near_miss_rule}</p>
              {amendment && (
                <p>
                  <b>Amended {fmtDate(amendment.at)}, after results were known:</b> {amendment.text}
                </p>
              )}
              <p className="micro">
                A promoted treatment keeps the registered look-alike ranges for every setting it did not move; only settings the
                treatment added or moved get automatic ranges.
              </p>
              <p className="micro">
                costs {reg.defaults.fee_bps} bps fee + {reg.defaults.slippage_bps} bps slippage per side · seed {reg.defaults.seed} ·{" "}
                {reg.defaults.direction.replace("_", "-")} · position {fmtPct(reg.defaults.fraction, 0)}
              </p>
              <p className="micro">{reg.disclaimer}</p>
            </div>
          )}
        </Disclosure>
      </div>

      {data && (
        <div className="lib-board" ref={boardRef} onKeyDown={onBoardKey}>
          <div className="lib-brow lib-bhead" aria-hidden="true">
            <div className="lib-bstrat">
              <span className="micro">strategy · rule</span>
            </div>
            {COINS.map((a) => (
              <div key={a} className="lib-bcoin">
                <span className="micro">{COIN(a)}</span>
              </div>
            ))}
          </div>
          {entries.map((e) => {
            const openM = open && open.s === e.id ? e.markets.find((m) => m.asset === open.c) : null;
            return (
              <article key={e.id} className={`lib-item ${openM ? "open" : ""}`}>
                <div className="lib-brow">
                  <div className="lib-bstrat">
                    <span className="micro">
                      {e.timeframe} · {e.manifest.family ?? "classic"}
                    </span>
                    <h2 className="lib-name">{e.name}</h2>
                    <span className={`micro lib-count ${e.markets.filter((m) => m.trial?.verdict === "APPROVED").length ? "good" : ""}`}>
                      {e.markets.filter((m) => m.trial?.verdict === "APPROVED").length} of {e.markets.length} passed
                    </span>
                  </div>
                  {e.markets.map((m) => (
                    <Cell
                      key={m.key}
                      e={e}
                      m={m}
                      open={openM?.key === m.key}
                      nearMiss={nearMisses.includes(m.key)}
                      onToggle={() => setOpen(openM?.key === m.key ? null : { s: e.id, c: m.asset })}
                    />
                  ))}
                </div>
                {openM && (
                  <Detail
                    e={e}
                    m={openM}
                    nearMiss={nearMisses.includes(openM.key)}
                    onClose={() => {
                      const el = boardRef.current?.querySelector<HTMLButtonElement>(
                        `.lib-cell[data-s="${CSS.escape(e.id)}"][data-c="${CSS.escape(openM.asset)}"]`,
                      );
                      setOpen(null);
                      el?.focus();
                    }}
                  />
                )}
              </article>
            );
          })}
          <p className="lib-foot micro">
            passing PLACEBO&rsquo;s test is not a recommendation · every number links to the full report
          </p>
        </div>
      )}
    </div>
  );
}
