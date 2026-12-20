import { useEffect, useState } from "react";
import { fmtInt } from "../format";
import { Link } from "../router";
import type { SpeedInfo } from "../speedApi";
import { fmtSec, fmtTokS, fmtX, getSpeed, shortModel } from "../speedApi";
import type { TrialReport } from "../types";

/** The dossier's speed record: this trial's look-alikes as Ultra-fast wrote them, beside the same model on
 *  standard serving as the pre-registered benchmark measured it (labelled as such), and any calls the
 *  router answered on standard serving inside this very trial. */
export function SpeedRace({ report }: { report: TrialReport }) {
  const [info, setInfo] = useState<SpeedInfo | null>(null);
  useEffect(() => {
    let gone = false;
    getSpeed()
      .then((d) => !gone && setInfo(d))
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, []);
  const n = report.speed?.nexus;
  if (!n || !n.calls) return null;
  const fb = n.fallback ?? null;
  const mine = n.per_stream_tok_s_median;
  const std = info?.benchmark?.lanes.standard;
  const stdRate = std?.decode_median_tok_s ?? null;
  const x = mine && stdRate ? mine / stdRate : null;
  const max = Math.max(mine ?? 0, stdRate ?? 0, fb?.per_stream_tok_s_median ?? 0, 1);
  const date = info?.benchmark?.meta.started_at
    ? new Date(info.benchmark.meta.started_at).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })
    : null;

  return (
    <div className="sr">
      <div className="sr-head">
        {x != null && (
          <span className="sr-x">
            {x.toFixed(1)}
            <i>×</i>
          </span>
        )}
        <p className="sr-copy">
          Fireworks Ultra-fast wrote this trial's look-alikes at a median <b>{fmtTokS(mine)} tokens a second</b> per
          request: {fmtInt(n.calls)} calls and {fmtInt(n.output_tokens)} tokens
          {n.wall_s ? (
            <>
              {" "}
              in <b>{n.wall_s.toFixed(1)} s</b> for the whole look-alike step
            </>
          ) : null}
          .
          {stdRate != null && (
            <>
              {" "}
              The same model on standard serving writes <b>{fmtTokS(stdRate)}</b> (the benchmark
              {date ? `, ${date}` : ""}).
            </>
          )}
        </p>
      </div>

      <div className="sr-lanes">
        <div className="sr-lane ultra">
          <span className="sr-name">Ultra-fast · this trial</span>
          <div className="sr-track">
            <i style={{ width: `${((mine ?? 0) / max) * 100}%` }} />
          </div>
          <span className="sr-val">
            {fmtTokS(mine)} tok/s · first token {fmtSec(n.ttft_median_ms)} s
          </span>
        </div>
        {fb?.per_stream_tok_s_median != null && (
          <div className="sr-lane fallback">
            <span className="sr-name">Standard · this trial</span>
            <div className="sr-track">
              <i style={{ width: `${(fb.per_stream_tok_s_median / max) * 100}%` }} />
            </div>
            <span className="sr-val">
              {fmtTokS(fb.per_stream_tok_s_median)} tok/s · {fmtInt(fb.calls)} calls the router sent to{" "}
              {fb.served_models.map(shortModel).join(", ")}
            </span>
          </div>
        )}
        {stdRate != null && (
          <div className="sr-lane standard">
            <span className="sr-name">Standard · benchmark</span>
            <div className="sr-track">
              <i style={{ width: `${(stdRate / max) * 100}%` }} />
            </div>
            <span className="sr-val">
              {fmtTokS(stdRate)} tok/s · first token {fmtSec(std?.ttft_median_ms)} s · {std?.answered} calls
            </span>
          </div>
        )}
      </div>
      <p className="sr-foot">
        Writing speed is a request's output tokens over the time after its first token.
        {x != null ? ` ${fmtX(x)} is this trial's median against the benchmark's.` : ""}{" "}
        <Link to="/speed" className="sr-link">
          How it was measured, and a live race →
        </Link>
      </p>
    </div>
  );
}
