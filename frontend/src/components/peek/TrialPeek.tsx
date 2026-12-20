// What a peek shows for one trial, read from its stored report: the stamp and diagnosis, where it fell
// among its look-alikes, the six gates and the setup. The report loads once and is cached for the visit.
import { useEffect, useState } from "react";
import { getTrial } from "../../api";
import { fmtDay, fmtInt, fmtMs, fmtNum, verdictColor } from "../../format";
import type { Gate, TrialDetail } from "../../types";
import { InkStamp } from "../dossier/InkStamp";
import { PlaceboHistogram } from "../PlaceboHistogram";

const cache = new Map<string, Promise<TrialDetail>>();

export function loadTrial(id: string): Promise<TrialDetail> {
  let p = cache.get(id);
  if (!p) {
    p = getTrial(id).catch((e) => {
      cache.delete(id);
      throw e;
    });
    cache.set(id, p);
  }
  return p;
}

export function useTrialDetail(id: string | null) {
  const [state, setState] = useState<{ id: string | null; detail: TrialDetail | null; error: string | null }>({
    id: null,
    detail: null,
    error: null,
  });
  useEffect(() => {
    if (!id) return;
    let gone = false;
    setState((s) => (s.id === id ? s : { id, detail: null, error: null }));
    loadTrial(id)
      .then((d) => !gone && setState({ id, detail: d, error: null }))
      .catch((e) => !gone && setState({ id, detail: null, error: e instanceof Error ? e.message : String(e) }));
    return () => {
      gone = true;
    };
  }, [id]);
  return state.id === id ? state : { id, detail: null, error: null };
}

function gateValue(g: Gate): string {
  if (g.value == null) return "—";
  if (g.unit === "trades" || g.id === "E4" || g.id === "E6") return fmtInt(g.value);
  return fmtNum(g.value, 2);
}

export function GateChips({ gates }: { gates: Gate[] }) {
  return (
    <ul className="gchips" aria-label="The six pre-registered gates">
      {gates.map((g) => (
        <li
          key={g.id}
          className={`gchip ${g.pass ? "pass" : "fail"}`}
          tabIndex={0}
          data-tip={`${g.id} · ${g.name}\n${g.question ?? ""}${g.question ? "\n" : ""}value ${gateValue(g)} · needs ${g.unit === "trades" ? "≥" : "≥"} ${fmtNum(g.threshold, g.threshold >= 10 ? 0 : 2)} · ${g.pass ? "passed" : "missed"}`}
        >
          <span className="gchip-id">{g.id}</span>
          <span className="gchip-v">{gateValue(g)}</span>
          <span className="gchip-mark" aria-label={g.pass ? "passed" : "missed"}>
            {g.pass ? "✓" : "✗"}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function TrialPeekBody({ id }: { id: string }) {
  const { detail, error } = useTrialDetail(id);
  if (error) return <p className="peek-err">This trial's report could not be loaded ({error}).</p>;
  if (!detail) {
    return (
      <div className="peek-sk" aria-busy="true" aria-label="Loading the report">
        <span />
        <span />
        <span />
      </div>
    );
  }
  const rep = detail.report;
  const v = rep?.verdict;
  if (!rep || !v) {
    return <p className="peek-err">This trial has no verdict on file ({detail.status}).</p>;
  }
  const diag = v.diagnosis;
  const st = rep.stats;
  const pl = rep.placebo;
  const gates = v.gates ?? [];
  const facts: Array<[string, string]> = [
    ["Market", `${detail.asset} · ${detail.timeframe}${rep.data?.bars ? ` · ${fmtInt(rep.data.bars)} bars` : ""}`],
    ["In-sample", rep.split ? `${rep.split.is_start.slice(0, 10)} → ${rep.split.is_end.slice(0, 10)}` : "—"],
    ["Holdout", rep.split ? `${rep.split.holdout_start.slice(0, 10)} → ${rep.split.holdout_end.slice(0, 10)}` : "—"],
    ["Controls", `${pl ? `${fmtInt(pl.n_distinct)} AI look-alikes` : "—"}${rep.random_null ? ` · ${fmtInt(rep.random_null.n)} random-timing` : ""}`],
    ["Ran", `${fmtDay(detail.created_at)}${rep.duration_ms ? ` · ${fmtMs(rep.duration_ms)}` : ""}`],
  ];
  return (
    <div className="peek">
      <div className="paper peek-paper">
        <InkStamp code={v.code} sub={diag?.title} size="sm" />
        {diag?.headline && <p className="peek-headline">{diag.headline}</p>}
      </div>
      {pl && pl.sharpes?.length > 0 && st && (
        <section className="peek-sec">
          <h3 className="peek-h">
            Against its look-alikes
            <span className="mono" style={{ color: verdictColor(v.code) }}>
              {st.placebo_rank}/{st.of}
            </span>
          </h3>
          <PlaceboHistogram
            sharpes={pl.sharpes}
            candidate={st.candidate_is_sharpe}
            rank={st.placebo_rank}
            of={st.of}
            nulls={rep.random_null?.sharpes ?? null}
            height={150}
            showHead={false}
            scores={pl.scores ?? null}
          />
        </section>
      )}
      {gates.length > 0 && (
        <section className="peek-sec">
          <h3 className="peek-h">
            Gates
            <span className="mono">
              {gates.filter((g) => g.pass).length}/{gates.length} passed
            </span>
          </h3>
          <GateChips gates={gates} />
        </section>
      )}
      <dl className="peek-facts">
        {facts.map(([k, val]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{val}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
