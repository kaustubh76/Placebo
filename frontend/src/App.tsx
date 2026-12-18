import type { ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { Shell } from "./components/Shell";
import { Toaster } from "./components/Toaster";
import { ForwardPage } from "./pages/ForwardPage";
import { LibraryPage } from "./pages/LibraryPage";
import { ReportPage } from "./pages/ReportPage";
import { ScoreboardPage } from "./pages/ScoreboardPage";
import { SystemPage } from "./pages/SystemPage";
import { TrialPage } from "./pages/TrialPage";
import { Link, useRoute } from "./router";

const DISCLAIMER =
  "PLACEBO tests strategies. It does not recommend trades. Past performance does not predict future results.";

function trialIdFrom(path: string): string {
  try {
    return decodeURIComponent(path.slice("/trial/".length).split("/")[0] || "").trim();
  } catch {
    // a malformed escape such as /trial/%E0 is not an ID
    return "";
  }
}

export function App() {
  const { path } = useRoute();
  const reduce = useReducedMotion();
  let content: ReactNode;
  let routeKey = "404";
  if (path === "/" || path === "") {
    routeKey = "home";
    content = <TrialPage />;
  } else if (path.startsWith("/trial/") && trialIdFrom(path)) {
    const id = trialIdFrom(path);
    routeKey = `trial:${id}`;
    content = <ReportPage trialId={id} />;
  } else if (path.startsWith("/scoreboard")) {
    routeKey = "ledger";
    content = <ScoreboardPage />;
  } else if (path.startsWith("/library")) {
    routeKey = "library";
    content = <LibraryPage />;
  } else if (path.startsWith("/forward")) {
    routeKey = "forward";
    content = <ForwardPage />;
  } else if (path.startsWith("/system")) {
    routeKey = "instruments";
    content = <SystemPage />;
  } else {
    content = (
      <div className="chamber">
        <div className="fatal">
          <span className="micro bad">404</span>
          <h2>That page does not exist.</h2>
          <Link to="/" className="text-btn big">
            ← back to the trial chamber
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="app">
      <div className="spot" aria-hidden="true" />
      <div className="grain" aria-hidden="true" />
      <Shell />
      <main className="main">
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={routeKey}
            className="route"
            initial={reduce ? false : { opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reduce ? { opacity: 0, transition: { duration: 0 } } : { opacity: 0, y: -6, transition: { duration: 0.16 } }}
            transition={{ duration: 0.32, ease: [0.16, 1, 0.3, 1] }}
          >
            <ErrorBoundary
              label={routeKey}
              fallback={(error, reset) => (
                <div className="chamber">
                  <div className="fatal">
                    <span className="micro bad">something broke</span>
                    <h2>This view hit a problem.</h2>
                    <span className="fatal-id mono">{error.message || "render error"}</span>
                    <p className="fatal-sub">Nothing was lost. Try it again, or go back to the chamber.</p>
                    <div className="fatal-links">
                      <button type="button" className="text-btn big" onClick={reset}>
                        try again ↻
                      </button>
                      <Link to="/" className="text-btn big">
                        ← back to the trial chamber
                      </Link>
                    </div>
                  </div>
                </div>
              )}
            >
              {content}
            </ErrorBoundary>
          </motion.div>
        </AnimatePresence>
      </main>
      <footer className="foot">
        <span className="micro">{DISCLAIMER}</span>
      </footer>
      <Toaster />
    </div>
  );
}
