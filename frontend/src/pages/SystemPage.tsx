import { useDocumentTitle, BASE_TITLE, usePoll } from "../hooks";
import { useState } from "react";
import { ApiError, getHealth } from "../api";
import { fmtInt, fmtPct, fmtTokens } from "../format";
import type { HealthData } from "../types";

const ASSETS = ["BTCUSDT", "ETHUSDT", "SOLUSDT"];
const TIMEFRAMES = ["1h", "4h", "1d"];

export function SystemPage() {
  useDocumentTitle(`Instruments — ${BASE_TITLE}`);
  const [health, setHealth] = useState<HealthData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [errStatus, setErrStatus] = useState(0);
  const [loading, setLoading] = useState(true);

  function load(signal?: AbortSignal) {
    setLoading(true);
    return getHealth()
      .then((h) => {
        if (signal?.aborted) return;
        setHealth(h);
        setError(null);
      })
      .catch((e) => {
        if (signal?.aborted) return;
        setError(e instanceof Error ? e.message : String(e));
        setErrStatus(e instanceof ApiError ? e.status : 0);
      })
      .finally(() => !signal?.aborted && setLoading(false));
  }

  usePoll((signal) => load(signal), 15_000);

  // every figure is read defensively: an older or newer API may omit a block
  const router = health?.router;
  const ultraShare = router && router.requests > 0 ? router.served_ultra / router.requests : null;
  const budgetShare = health
    ? Math.min(1, Math.max(0, (health.daily_output_tokens ?? 0) / Math.max(1, health.daily_cap ?? 0)))
    : 0;
  const dataAvailable = health?.data_available ?? {};

  return (
    <div className="inst">
      <header className="ledger-head">
        <div>
          <span className="micro">diagnostics</span>
          <h1 className="page-title">Instruments</h1>
        </div>
        <button type="button" className="text-btn big" onClick={() => void load()} disabled={loading}>
          {loading ? "checking…" : "re-check"}
        </button>
      </header>

      {error && (
        <div className="alert" role="alert">
          <div className="alert-kicker">{errStatus === 0 ? "api unreachable" : "api error"}</div>
          <p className="alert-reason">{error}</p>
        </div>
      )}

      {!health && !error && (
        <div className="ltable" aria-hidden="true">
          <div className="lsk" />
          <div className="lsk" />
        </div>
      )}

      {health && (
        <>
          <div className="inst-grid">
            <div className="inst-cell">
              <span className="micro">judgement model</span>
              <div className="inst-big">{health.claude_backend ?? "—"}</div>
              <div className="inst-kv">
                <span>claude</span>
                <b className="mono">{health.claude_model ?? "—"}</b>
              </div>
              <p className="micro inst-note">
                translates the strategy, writes the choice manifest, explains the verdict
              </p>
            </div>

            <div className="inst-cell">
              <span className="micro">user code isolation</span>
              <div className="inst-big">{health.sandbox_mode ?? "—"}</div>
              <div className="inst-kv">
                <span>docker</span>
                <b className="mono">{health.sandbox_mode === "docker" ? "available" : (health.docker_reason ?? "—")}</b>
              </div>
              {health.sandbox_available === false && (
                <div className="inst-kv inst-kv-block">
                  <span>python trials</span>
                  <p className="inst-warn">{health.sandbox_reason ?? "no sandbox on this platform"}</p>
                </div>
              )}
              <p className="micro inst-note">
                only the pasted python runs here — never ai output; network denied, time and memory capped
              </p>
            </div>

            <div className="inst-cell">
              <span className="micro">placebo generation · ultra-fast router</span>
              <div className="inst-big">{ultraShare === null ? "—" : fmtPct(ultraShare, 1)}</div>
              <div className="inst-kv">
                <span>served by ultra-fast</span>
                <b className="mono">
                  {fmtInt(router?.served_ultra)} / {fmtInt(router?.requests)}
                </b>
              </div>
              <div className="inst-kv">
                <span>reroutes</span>
                <b className="mono">{fmtInt(router?.reroutes)}</b>
              </div>
              <div className="inst-kv">
                <span>errors</span>
                <b className="mono">{fmtInt(router?.errors)}</b>
              </div>
            </div>

            <div className="inst-cell">
              <span className="micro">budget guard · output tokens today</span>
              <div className="inst-big">
                {fmtTokens(health.daily_output_tokens)} <i>/ {fmtTokens(health.daily_cap)}</i>
              </div>
              <div className="inst-bar">
                <span style={{ width: `${budgetShare * 100}%` }} />
              </div>
              <div className="inst-kv">
                <span>per-trial cap</span>
                <b className="mono">{fmtTokens(health.trial_cap)}</b>
              </div>
              <p className="micro inst-note">new trials are refused once the daily cap is reached</p>
            </div>
          </div>

          <div className="inst-data">
            <span className="micro">cached market data · local parquet · no api keys at trial time</span>
            <div className="inst-matrix">
              <div className="im-corner" />
              {TIMEFRAMES.map((tf) => (
                <div key={tf} className="micro im-head">
                  {tf}
                </div>
              ))}
              {ASSETS.map((a) => (
                <div key={a} className="im-row">
                  <span className="mono im-asset">{a}</span>
                  {TIMEFRAMES.map((tf) => {
                    const ok = dataAvailable[`${a}_${tf}`];
                    return (
                      <span key={tf} className={`im-cell ${ok ? "ok" : "miss"}`}>
                        <i />
                        {ok ? "available" : "missing"}
                      </span>
                    );
                  })}
                </div>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
