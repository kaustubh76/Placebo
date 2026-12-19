import { useEffect, useRef } from "react";
import { Chamber } from "../components/Chamber";
import { Link, navigate, useRoute } from "../router";
import { BASE_TITLE, useDocumentTitle } from "../hooks";
import { useTrialRunner } from "../useTrialRunner";

export function ReportPage({ trialId }: { trialId: string }) {
  const runner = useTrialRunner();
  const { run, attach, replay, reset } = runner;
  const { query } = useRoute();
  const wantsReplay = query.get("replay") === "1";
  const replayRef = useRef(wantsReplay);
  replayRef.current = wantsReplay;

  useEffect(() => {
    if (replayRef.current) void replay(trialId);
    else void attach(trialId);
    return () => reset();
  }, [trialId, attach, replay, reset]);

  const notFound = run.mode === "idle" && run.error;
  useDocumentTitle(notFound ? `Trial not found — ${BASE_TITLE}` : null);
  if (notFound) {
    return (
      <div className="chamber mode-session">
        {/not found/i.test(run.error ?? "") ? (
          <div className="fatal">
            <span className="micro bad">404 · trial</span>
            <h1>No trial with that ID.</h1>
            <span className="fatal-id mono">{trialId}</span>
            <p className="fatal-sub">It may be private, or the link is mistyped.</p>
            <div className="fatal-links">
              <Link to="/" className="text-btn big">
                ← put a strategy on trial
              </Link>
              <Link to="/scoreboard" className="text-btn big">
                the ledger →
              </Link>
            </div>
          </div>
        ) : (
          <div className="fatal">
            <span className="micro bad">could not open the trial</span>
            <h1>{run.error}</h1>
            <Link to="/" className="text-btn big">
              ← put a strategy on trial
            </Link>
          </div>
        )}
      </div>
    );
  }

  // A permalink is looked up before anything is staged: a finished trial opens straight onto its
  // dossier instead of flashing the live stage ("queued", "connecting") on the way.
  if (run.opening || (run.mode === "idle" && !run.error)) {
    return (
      <div className="chamber mode-opening">
        <div className="opening" role="status">
          <span className="spinner" aria-hidden="true" />
          <span className="micro">
            opening trial <span className="mono">{trialId}</span>…
          </span>
        </div>
      </div>
    );
  }

  return (
    <Chamber
      runner={runner}
      onNew={() => navigate("/")}
      onReplay={(id) => {
        window.scrollTo({ top: 0 });
        navigate(`/trial/${id}?replay=1`, { replace: true, keepScroll: true });
        void replay(id);
      }}
      fallback={(message) => (
        <div className="fatal">
          <span className="micro bad">trial failed</span>
          <h1>{message}</h1>
          <Link to="/" className="text-btn big">
            ← put a strategy on trial
          </Link>
        </div>
      )}
    />
  );
}
