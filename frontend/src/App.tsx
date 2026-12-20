import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { AnimatePresence, MotionConfig, motion, useReducedMotion } from "motion/react";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { Shell } from "./components/Shell";
import { Toaster } from "./components/Toaster";
import { BASE_TITLE, useDocumentTitle, useFocusIntoView } from "./hooks";
import { ForwardPage } from "./pages/ForwardPage";
import { LibraryPage } from "./pages/LibraryPage";
import { ReportPage } from "./pages/ReportPage";
import { ScoreboardPage } from "./pages/ScoreboardPage";
import { SpeedPage } from "./pages/SpeedPage";
import { SystemPage } from "./pages/SystemPage";
import { TrialPage } from "./pages/TrialPage";
import { Link, useRoute } from "./router";
import { Button, LinkButton } from "./ui/Button";
import { Backdrop } from "./ui/Backdrop";
import { motionPref, onUi, openPalette, openShortcuts } from "./ui/bus";
import { CommandPalette } from "./ui/CommandPalette";
import { IconKeyboard, IconSearch } from "./ui/icons";
import { ShortcutSheet, useGlobalShortcuts } from "./ui/shortcuts";
import { TipLayer } from "./ui/TipLayer";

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
  useFocusIntoView();
  const { path } = useRoute();
  useGlobalShortcuts();
  const [motionMode, setMotionMode] = useState(motionPref);
  useEffect(() => {
    document.documentElement.classList.toggle("motion-reduce", motionMode === "reduce");
    return onUi("motion", (v) => setMotionMode(v === "reduce" ? "reduce" : "auto"));
  }, [motionMode]);
  const reduce = useReducedMotion() || motionMode === "reduce";
  const [announce, setAnnounce] = useState("");
  // the title of the page being left: never announced as if it were the new one
  const staleTitle = useRef("");
  // After a route swap: if the element that had focus went away with the old page (a clicked row),
  // focus lands on the content instead of <body>, and the new page's title is read out. Pages that
  // load first (a dossier names its verdict once the report arrives) set their title a moment later,
  // so the first new title within a few seconds is the one announced.
  const settle = useCallback(() => {
    window.setTimeout(() => {
      const a = document.activeElement;
      if (!a || a === document.body || !a.isConnected) document.getElementById("main")?.focus({ preventScroll: true });
      const fresh = () => {
        const t = document.title;
        if (!t || t === staleTitle.current) return false;
        setAnnounce(t.replace(/^[^\p{L}\p{N}]+/u, "").trim()); // "🟢 Approved…" is read without the emoji
        return true;
      };
      if (fresh()) return;
      const el = document.querySelector("title");
      if (!el) return;
      const mo = new MutationObserver(() => {
        if (fresh()) mo.disconnect();
      });
      mo.observe(el, { childList: true, characterData: true, subtree: true });
      window.setTimeout(() => mo.disconnect(), 4000);
    }, 80);
  }, []);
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
  } else if (path.startsWith("/speed")) {
    routeKey = "speed";
    content = <SpeedPage />;
  } else if (path.startsWith("/system")) {
    routeKey = "instruments";
    content = <SystemPage />;
  } else {
    content = (
      <div className="page nf2" role="region" aria-labelledby="nf-title">
        <span className="nf2-code">404 · NOT ON THE RECORD</span>
        <h1 id="nf-title">That page does not exist.</h1>
        <p>The address is wrong, or the trial is no longer on the public record. Search for it, or start somewhere known.</p>
        <div className="nf2-actions">
          <Button variant="primary" icon={<IconSearch />} kbd="⌘K" onClick={openPalette}>
            Search the ledger
          </Button>
          <LinkButton to="/" variant="secondary">
            Trial chamber
          </LinkButton>
          <LinkButton to="/scoreboard" variant="ghost">
            Ledger
          </LinkButton>
          <LinkButton to="/library" variant="ghost">
            Library
          </LinkButton>
        </div>
      </div>
    );
  }

  // runs when the route changes, before the new page mounts: the tab still shows the old title
  // (declared before the 404 title below, so it captures the title being left, not the new one)
  useEffect(() => {
    staleTitle.current = document.title;
  }, [routeKey]);
  useDocumentTitle(routeKey === "404" ? `Page not found — ${BASE_TITLE}` : null);

  return (
    <MotionConfig reducedMotion={motionMode === "reduce" ? "always" : "user"}>
    <div className="app">
      <a
        href="#main"
        className="skip-link"
        onClick={(e) => {
          e.preventDefault();
          document.getElementById("main")?.focus();
        }}
      >
        skip to the content
      </a>
      <Backdrop route={routeKey.startsWith("trial:") ? "trial" : routeKey} />
      <div className="grain" aria-hidden="true" />
      <Shell />
      <main className="main" id="main" tabIndex={-1}>
        <AnimatePresence mode="wait" initial={false} onExitComplete={settle}>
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
                    <h1>This view hit a problem.</h1>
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
        <span className="foot-actions">
          <Button variant="quiet" size="sm" icon={<IconSearch />} onClick={openPalette}>
            Search
          </Button>
          <Button variant="quiet" size="sm" icon={<IconKeyboard />} onClick={openShortcuts}>
            Keyboard shortcuts
          </Button>
        </span>
      </footer>
      <Toaster />
      <TipLayer />
      <CommandPalette />
      <ShortcutSheet />
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {announce}
      </div>
    </div>
    </MotionConfig>
  );
}
