import { useCallback, useMemo, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { ApiError, getLibrary, trialFromStrategy } from "../api";
import { TrialPeekBody } from "../components/peek/TrialPeek";
import { copyText, fmtDate, fmtNum, fmtPct, fmtSignedPct, verdictColor, verdictShort } from "../format";
import { BASE_TITLE, toast, useDocumentTitle, usePoll } from "../hooks";
import { Link, navigate, useRoute } from "../router";
import type { LibraryData, LibraryEntry, LibraryMarket, LibraryTrialSummary } from "../types";
import { Button, LinkButton } from "../ui/Button";
import { Drawer } from "../ui/Drawer";
import { VerdictWall } from "../components/VerdictWall";
import { IconArrowRight, IconCode, IconCopy, IconPlay, IconPlus, IconTrend } from "../ui/icons";
import { PageBar } from "../ui/PageBar";
import { Segmented } from "../ui/Segmented";
import { useListNav } from "../ui/shortcuts";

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

function RunElsewhere({ e, asset: startAsset }: { e: LibraryEntry; asset: string }) {
  const [asset, setAsset] = useState(startAsset);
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
    <div className="lib-run">
      <span className="lib-run-k">Put it on trial again</span>
      <div className="lib-run-row">
        <Segmented size="sm" label="Coin" value={asset} onChange={setAsset} options={COINS.map((a) => ({ value: a, label: COIN(a) }))} />
        <Segmented
          size="sm"
          label="Bars"
          value={tf}
          onChange={setTf}
          options={["1h", "4h", "1d"].map((x) => ({ value: x, label: x }))}
        />
        <Button size="sm" variant="secondary" cost="model" icon={<IconPlay />} loading={busy} onClick={go} disabled={busy}>
          {busy ? "Starting…" : "Run"}
        </Button>
      </div>
    </div>
  );
}

/** One board cell: the verdict word, the diagnosis, six gate pips and the forward-trial dot. */
function Cell({
  e,
  m,
  open,
  nearMiss,
  onToggle,
  selected,
  dim,
}: {
  e: LibraryEntry;
  m: LibraryMarket;
  open: boolean;
  nearMiss: boolean;
  onToggle: () => void;
  selected: boolean;
  dim: boolean;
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
    "Open the peek.",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <div className="lib-cellwrap">
      <button
        type="button"
        className={`lib-cell ${approved ? "approved" : ""} ${open ? "open" : ""} ${dim ? "dim" : ""}`}
        aria-haspopup="dialog"
        aria-label={label}
        data-s={e.id}
        data-c={m.asset}
        data-row-key={`${e.id}:${m.asset}`}
        data-selected={selected || undefined}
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

/** The peek for one library cell: the stored trial (stamp, look-alikes, gates, setup), then what is
 *  particular to the library: the registered rule, the Strategy Doctor, the paper forward trial. */
function LibPeek({ e, m, nearMiss, v2 }: { e: LibraryEntry; m: LibraryMarket; nearMiss: boolean; v2: LibraryTrialSummary["verdict_v2"] }) {
  const t = m.trial;
  return (
    <div className="lib-peek">
      {t?.trial_id && t.status === "done" ? (
        <TrialPeekBody id={t.trial_id} />
      ) : (
        <p className="peek-err">{t ? `This trial is ${t.status}.` : "Not run yet."}</p>
      )}
      {v2 && t && v2.code !== t.verdict && (
        <p className="lib-was-note">
          Was <b>{verdictShort(v2.code)}</b> under protocol v2{v2.diagnosis_title ? ` (${v2.diagnosis_title})` : ""}; v2.1 added the
          sixth gate, at least 30 distinct look-alikes.
        </p>
      )}
      <section className="peek-sec">
        <h3 className="peek-h">The registered rule</h3>
        <p className="lib-detail-rule">{e.rules}</p>
        <p className="lib-ref">
          Source: {e.reference}
          <br />
          Look-alikes vary{" "}
          {e.manifest.choices.map((c) => `${c.path.split(".").slice(-2).join(".")} ${c.range ? `${c.range[0]}–${c.range[1]}` : ""}`).join(", ")}
        </p>
      </section>
      {(m.treatment || nearMiss) && (
        <section className="peek-sec">
          <h3 className="peek-h">Strategy Doctor</h3>
          <TreatmentBlock m={m} nearMiss={nearMiss} />
        </section>
      )}
      <section className="peek-sec">
        <h3 className="peek-h">Paper forward trial</h3>
        <ForwardLine m={m} />
      </section>
      <RunElsewhere e={e} asset={m.asset} />
    </div>
  );
}

const cellKey = (x: { e: LibraryEntry; m: LibraryMarket }) => `${x.e.id}:${x.m.asset}`;
type CoinFilter = "ALL" | "BTCUSDT" | "ETHUSDT" | "SOLUSDT";
type ResultFilter = "ALL" | "PASSED" | "NOT" | "TREATED";

export function LibraryPage() {
  useDocumentTitle(`Strategy library — ${BASE_TITLE}`);
  const { query } = useRoute();
  const [data, setData] = useState<LibraryData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const boardRef = useRef<HTMLDivElement>(null);
  const [coin, setCoin] = useState<CoinFilter>("ALL");
  const [result, setResult] = useState<ResultFilter>("ALL");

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
      forward: ms.filter(({ m }) => m.forward).length,
    };
  }, [data]);

  const entries = useMemo(() => {
    const score = (e: LibraryEntry) =>
      e.markets.filter((m) => m.trial?.verdict === "APPROVED").length * 10 +
      e.markets.filter((m) => m.treatment?.child?.verdict === "APPROVED").length;
    return [...(data?.entries ?? [])].sort((a, b) => score(b) - score(a));
  }, [data]);

  const coins = coin === "ALL" ? COINS : [coin];
  const matches = useCallback(
    (m: LibraryMarket) => {
      if (result === "ALL") return true;
      if (result === "PASSED") return m.trial?.verdict === "APPROVED";
      if (result === "TREATED") return !!m.treatment;
      return m.trial?.status === "done" && m.trial?.verdict !== "APPROVED";
    },
    [result],
  );
  // every visible cell in reading order: what j/k step through
  const cells = useMemo(
    () => entries.flatMap((e) => e.markets.filter((m) => coins.includes(m.asset)).map((m) => ({ e, m }))),
    [entries, coins],
  );

  const reg = data?.registry;
  const running = data?.run?.stage && data.run.stage !== "done";
  const nearMisses = data?.run?.near_misses ?? [];
  const amendment = data?.run?.near_miss_amendment;

  // the peeked cell lives in the URL (?s=<strategy>&c=<coin>), so it survives a reload and can be linked
  const sParam = query.get("s");
  const cParam = query.get("c");
  const setOpen = (next: { s: string; c: string } | null) => {
    if (next) navigate(`/library?s=${encodeURIComponent(next.s)}&c=${encodeURIComponent(next.c)}`, { replace: true, keepScroll: true });
    else navigate("/library", { replace: true, keepScroll: true });
  };
  const openCell = sParam && cParam ? cells.find((x) => x.e.id === sParam && x.m.asset === cParam) ?? null : null;
  const openIdx = openCell ? cells.indexOf(openCell) : -1;
  const nav = useListNav(cells, cellKey, {
    open: (x) => x.m.trial?.trial_id && navigate(`/trial/${x.m.trial.trial_id}`),
    peek: (x) => setOpen({ s: x.e.id, c: x.m.asset }),
    replay: (x) => x.m.trial?.trial_id && navigate(`/trial/${x.m.trial.trial_id}?replay=1`),
    copy: async (x) =>
      x.m.trial?.trial_id &&
      toast((await copyText(`${window.location.origin}/trial/${x.m.trial.trial_id}`)) ? "trial link copied" : "copy failed"),
  });

  const onBoardKey = (ev: KeyboardEvent<HTMLDivElement>) => {
    const btns = [...(boardRef.current?.querySelectorAll<HTMLButtonElement>(".lib-cell") ?? [])];
    const i = btns.indexOf(document.activeElement as HTMLButtonElement);
    if (i < 0) return;
    const n = btns.length;
    const cols = coins.length;
    const next =
      ev.key === "ArrowRight" ? (i + 1) % n
      : ev.key === "ArrowLeft" ? (i - 1 + n) % n
      : ev.key === "ArrowDown" ? (i + cols) % n
      : ev.key === "ArrowUp" ? (i - cols + n) % n
      : ev.key === "Home" ? 0
      : ev.key === "End" ? n - 1
      : -1;
    if (next >= 0) {
      ev.preventDefault();
      btns[next].focus();
    }
  };

  const t = openCell?.m.trial;
  return (
    <div className="lib page">
      <PageBar
        kicker={
          <span data-tip={reg?.registered_at ? `Written down ${fmtDate(reg.registered_at)}, before any test ran` : undefined}>
            Pre-registered before any test · judged under protocol v2.1
          </span>
        }
        title="Strategy library"
        stats={[
          { key: "done", label: `of ${stats.total || 15} finished${running ? " · running" : ""}`, value: data ? stats.done : "–", tone: "var(--blue)" },
          {
            key: "passed",
            label: "passed as registered",
            value: data ? stats.approved.length : "–",
            tone: "var(--green)",
            active: result === "PASSED",
            onClick: () => setResult(result === "PASSED" ? "ALL" : "PASSED"),
            tip: "Show only the cells that passed all six gates",
          },
          {
            key: "doctor",
            label: "after the Doctor",
            value: data ? stats.treated.length : "–",
            tone: "var(--slate)",
            active: result === "TREATED",
            onClick: () => setResult(result === "TREATED" ? "ALL" : "TREATED"),
            tip: `${stats.sent} near misses went to the Strategy Doctor\nShow only those cells`,
          },
          {
            key: "not",
            label: "did not pass",
            value: data ? stats.done - stats.approved.length : "–",
            tone: "var(--amber)",
            active: result === "NOT",
            onClick: () => setResult(result === "NOT" ? "ALL" : "NOT"),
            tip: "Show only the cells that did not pass",
          },
        ]}
        actions={
          <>
            <LinkButton to="/forward" variant="ghost" icon={<IconTrend />}>
              Forward trials
            </LinkButton>
            <LinkButton to="/" variant="primary" icon={<IconPlus />}>
              Your own strategy
            </LinkButton>
          </>
        }
        info={{
          title: "How this library was run",
          body: (
            <>
              {reg?.registered_at && (
                <p>
                  Registered under protocol v{reg.protocol} on <b>{fmtDate(reg.registered_at)}</b>, before any test ran.
                </p>
              )}
              <p>
                Five classic, published strategies, fixed with their textbook settings <b>before</b> testing, each put on
                trial on BTC, ETH and SOL. Every result is shown, failures included: listing only winners is the
                cherry-picking PLACEBO exists to catch.
              </p>
              <p>
                <b>Passed</b> means all six pre-registered gates were met. Protocol v2.1 added the sixth (at least 30
                distinct look-alikes) after these results were known, so earlier verdicts are shown next to the new ones.
              </p>
              <p>
                A trial one gate short goes to the Strategy Doctor; anything it promotes is a new trial whose deflated
                Sharpe counts every treatment tried. Every strategy also runs as a paper forward trial on fresh bars.
              </p>
              {amendment && (
                <p>
                  <b>Amended {fmtDate(amendment.at)}, after results were known:</b> {amendment.text}
                </p>
              )}
              {reg && (
                <p>
                  Costs {reg.defaults.fee_bps} bps fee + {reg.defaults.slippage_bps} bps slippage per side · seed{" "}
                  {reg.defaults.seed} · {reg.defaults.direction.replace("_", "-")} · position {fmtPct(reg.defaults.fraction, 0)}.{" "}
                  {reg.disclaimer}
                </p>
              )}
            </>
          ),
        }}
        toolbar={
          <>
            <Segmented
              label="Coin"
              value={coin}
              onChange={setCoin}
              options={[
                { value: "ALL", label: "All coins" },
                ...COINS.map((a) => ({ value: a as CoinFilter, label: COIN(a) })),
              ]}
            />
            <Segmented
              label="Result"
              value={result}
              onChange={setResult}
              options={[
                { value: "ALL", label: "Every result" },
                { value: "PASSED", label: "Passed", tone: "var(--green)", count: data ? stats.approved.length : null },
                { value: "NOT", label: "Did not pass", tone: "var(--amber)", count: data ? stats.done - stats.approved.length : null },
                { value: "TREATED", label: "Doctor", tone: "var(--slate)", count: data ? stats.sent : null },
              ]}
            />
            <span className="tbar-grow" />
            <span className="tbar-note">Click a cell, or press j/k then space</span>
          </>
        }
      />

      {error && <p className="dr-err">{error}</p>}

      {data && stats.done === stats.total && stats.approved.length === 0 && stats.treated.length === 0 && (
        <p className="lib-none-line">
          None of the {stats.total} pre-registered trials passed: an honest result, not a bug. Each cell has its diagnosis.
        </p>
      )}

      {!data && !error && (
        <div className="lib-board" aria-hidden="true">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="sk lib-sk" />
          ))}
        </div>
      )}

      {data && entries.length > 0 && (
        <VerdictWall
          title="Every strategy on every coin"
          tiles={entries.flatMap((e) =>
            e.markets.map((m) => {
              const v = m.trial?.status === "done" ? m.trial?.verdict ?? null : null;
              const doc = m.treatment?.child?.verdict === "APPROVED" ? " · passed after the Doctor" : m.treatment ? " · sent to the Doctor" : "";
              return {
                key: `${e.id}:${m.asset}`,
                tone: v ? verdictColor(v) : "var(--slate)",
                mark: COIN(m.asset).slice(0, 1),
                label: `${e.name} on ${COIN(m.asset)}: ${v ? verdictShort(v) : "not run yet"}${doc}. Open`,
                tip: `${e.name} · ${COIN(m.asset)}\n${v ? verdictShort(v) : "not run yet"}${doc}`,
                on: coins.includes(m.asset) && matches(m),
              };
            }),
          )}
          legend={(
            [
              ["ALL", "Every result", undefined, stats.total],
              ["PASSED", "Passed", "var(--green)", stats.approved.length],
              ["NOT", "Did not pass", "var(--amber)", stats.done - stats.approved.length],
              ["TREATED", "Doctor", "var(--blue)", stats.sent],
            ] as [ResultFilter, string, string | undefined, number][]
          ).map(([k, label, tone, count]) => ({ key: k, label, tone, count, active: result === k, onClick: () => setResult(k) }))}
          onOpen={(key) => {
            const [sId, c] = key.split(":");
            setOpen({ s: sId, c });
          }}
        />
      )}
      {data && (
        <div className={`lib-board cols-${coins.length}`} ref={boardRef} onKeyDown={onBoardKey}>
          <div className="lib-brow lib-bhead" aria-hidden="true">
            <div className="lib-bstrat">
              <span>Strategy · rule</span>
            </div>
            {coins.map((a) => (
              <div key={a} className="lib-bcoin">
                <span>{COIN(a)}</span>
              </div>
            ))}
          </div>
          {entries.map((e) => {
            const passed = e.markets.filter((m) => m.trial?.verdict === "APPROVED").length;
            return (
              <article key={e.id} className="lib-item">
                <div className="lib-brow">
                  <div className="lib-bstrat">
                    <span className="lib-fam">
                      {e.timeframe} · {e.manifest.family ?? "classic"}
                    </span>
                    <h2 className="lib-name">{e.name}</h2>
                    <span className={`lib-count ${passed ? "good" : ""}`}>
                      {passed} of {e.markets.length} passed
                    </span>
                  </div>
                  {e.markets
                    .filter((m) => coins.includes(m.asset))
                    .map((m) => (
                      <Cell
                        key={m.key}
                        e={e}
                        m={m}
                        open={openCell?.e.id === e.id && openCell.m.key === m.key}
                        selected={nav.sel === `${e.id}:${m.asset}`}
                        dim={!matches(m)}
                        nearMiss={nearMisses.includes(m.key)}
                        onToggle={() => {
                          nav.setSel(`${e.id}:${m.asset}`);
                          setOpen({ s: e.id, c: m.asset });
                        }}
                      />
                    ))}
                </div>
              </article>
            );
          })}
          <p className="lib-foot">Passing PLACEBO&rsquo;s test is not a recommendation. Every number links to the full report.</p>
        </div>
      )}

      <Drawer
        open={!!openCell}
        onClose={() => setOpen(null)}
        kicker={openCell ? `${COIN(openCell.m.asset)} ${openCell.e.timeframe} · ${openCell.e.manifest.family ?? "classic"}` : ""}
        title={openCell?.e.name ?? ""}
        position={openIdx >= 0 ? `${openIdx + 1} of ${cells.length}` : undefined}
        onPrev={openIdx > 0 ? () => setOpen({ s: cells[openIdx - 1].e.id, c: cells[openIdx - 1].m.asset }) : undefined}
        onNext={
          openIdx >= 0 && openIdx < cells.length - 1
            ? () => setOpen({ s: cells[openIdx + 1].e.id, c: cells[openIdx + 1].m.asset })
            : undefined
        }
        footer={
          openCell && (
            <>
              {t?.trial_id && t.status === "done" && (
                <>
                  <LinkButton to={`/trial/${t.trial_id}`} variant="primary" iconRight={<IconArrowRight />}>
                    Open the dossier
                  </LinkButton>
                  <LinkButton to={`/trial/${t.trial_id}?replay=1`} variant="secondary" icon={<IconPlay />}>
                    Replay
                  </LinkButton>
                </>
              )}
              <Button
                variant="ghost"
                icon={<IconCode />}
                onClick={async () =>
                  toast((await copyText(JSON.stringify(openCell.e.strategy, null, 2))) ? "strategy json copied" : "copy failed")
                }
              >
                Copy JSON
              </Button>
              {t?.trial_id && (
                <Button
                  variant="ghost"
                  iconOnly
                  icon={<IconCopy />}
                  label="Copy the trial link"
                  onClick={async () =>
                    toast((await copyText(`${window.location.origin}/trial/${t.trial_id}`)) ? "trial link copied" : "copy failed")
                  }
                />
              )}
            </>
          )
        }
      >
        {openCell && (
          <LibPeek e={openCell.e} m={openCell.m} nearMiss={nearMisses.includes(openCell.m.key)} v2={openCell.m.trial?.verdict_v2 ?? null} />
        )}
      </Drawer>
    </div>
  );
}
