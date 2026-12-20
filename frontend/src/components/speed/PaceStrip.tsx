import { useEffect, useState } from "react";
import { fmtInt } from "../../format";
import { fmtTokS, getSpeed } from "../../speedApi";
import type { PlaceboPace } from "../../trialState";

/** The look-alike phase's live pace: what Ultra-fast has written so far, and its writing speed per
 *  request beside the same model on standard serving as the benchmark measured it. */
export function PaceStrip({ pace }: { pace: PlaceboPace | null | undefined }) {
  const [std, setStd] = useState<number | null>(null);
  useEffect(() => {
    let gone = false;
    getSpeed()
      .then((d) => !gone && setStd(d.benchmark?.lanes.standard?.decode_median_tok_s ?? null))
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, []);
  if (!pace) return null;
  const rate = pace.decode_tok_s;
  const max = Math.max(rate ?? 0, std ?? 0, 1);
  return (
    <div className={`pace ${pace.final ? "final" : ""}`}>
      <p className="pace-line">
        <span className="pace-k">Ultra-fast {pace.final ? "answered" : "has answered"}</span>
        <span>
          <b>{fmtInt(pace.done)}</b> of {fmtInt(pace.planned)} requests
        </span>
        <span>
          <b>{fmtInt(pace.tokens)}</b> tokens
        </span>
        <span>
          <b>{(pace.elapsed_ms / 1000).toFixed(1)}</b> s
        </span>
      </p>
      {rate != null && (
        <div className="pace-meter" aria-label={`Writing speed per request: ${fmtTokS(rate)} tokens a second${std ? `; standard serving measured ${fmtTokS(std)}` : ""}`}>
          <div className="pace-bar ultra">
            <i style={{ width: `${(rate / max) * 100}%` }} />
            <span>
              <b>{fmtTokS(rate)}</b> tok/s per request, this trial
            </span>
          </div>
          {std != null && (
            <div className="pace-bar standard">
              <i style={{ width: `${(std / max) * 100}%` }} />
              <span>
                <b>{fmtTokS(std)}</b> same model, standard serving (benchmark)
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
