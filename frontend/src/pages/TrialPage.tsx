import { useEffect, useRef, useState } from "react";
import { getExamples, knownExamples } from "../api";
import { Chamber } from "../components/Chamber";
import { DocketTicker } from "../components/DocketTicker";
import { LaunchRail } from "../components/LaunchRail";
import { Reveal } from "../components/motion/Motion";
import { DEMO_KINDS, type DemoKind } from "../demo";
import { Link, navigate, useRoute } from "../router";
import type { ClaimSpec, ExampleStrategy } from "../types";
import { ACTIVE_KEY, useTrialRunner } from "../useTrialRunner";

const DEMO_SET = new Set(DEMO_KINDS.map((d) => d.kind));

function scrollTop() {
  const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  window.scrollTo({ top: 0, behavior: reduce ? "auto" : "smooth" });
}

export function TrialPage() {
  const runner = useTrialRunner();
  const { run, startLive, runDemo, attach, replay, reset } = runner;
  const { query } = useRoute();
  const [examples, setExamples] = useState<ExampleStrategy[]>(knownExamples);
  const [refreshKey, setRefreshKey] = useState(0);
  const [lastSource, setLastSource] = useState("");
  const [lastClaim, setLastClaim] = useState<ClaimSpec | null>(null);
  // deep links: /?example=<id> loads a strategy (and its claim); /?claim=1 opens the claim fields
  const [preselect] = useState<string | null>(() => query.get("example"));
  const [claimSignal, setClaimSignal] = useState(() => (query.get("claim") === "1" ? 1 : 0));
  const booted = useRef(false);

  useEffect(() => {
    getExamples()
      .then(setExamples)
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (booted.current) return;
    booted.current = true;
    const demo = query.get("demo");
    if (demo && DEMO_SET.has(demo as DemoKind)) {
      runDemo(demo as DemoKind);
      return;
    }
    try {
      const saved = localStorage.getItem(ACTIVE_KEY);
      if (saved) void attach(saved, { onlyIfRunning: true });
    } catch {
      /* storage unavailable */
    }
  }, [attach, query, runDemo]);

  useEffect(() => {
    if (run.status === "done" || run.status === "failed") setRefreshKey((k) => k + 1);
  }, [run.status]);

  const handleDemo = (kind: DemoKind) => {
    scrollTop();
    runDemo(kind);
    navigate(`/?demo=${kind}`, { replace: true, keepScroll: true });
  };
  const backToIdle = () => {
    reset();
    navigate("/", { replace: true, keepScroll: true });
    scrollTop();
  };

  return (
    <Chamber
      runner={runner}
      source={lastSource}
      claim={lastClaim}
      onNew={backToIdle}
      onExitDemo={backToIdle}
      onReplay={(id) => {
        scrollTop();
        void replay(id);
      }}
      fallback={(message) => (
        <div className="fatal">
          <span className="micro bad">trial failed</span>
          <h1>{message}</h1>
          <button type="button" className="text-btn big" onClick={backToIdle}>
            ← start a new trial
          </button>
        </div>
      )}
      idle={{
        above: (
          <div className="idle-hero">
            <Reveal>
              <span className="micro">placebo · trial protocol</span>
            </Reveal>
            <Reveal delay={0.08}>
              <h1 className="idle-title">
                Paste a strategy.
                <br />
                <span>Watch it face a placebo group.</span>
              </h1>
            </Reveal>
          </div>
        ),
        caption: <div className="rail-caption micro">eight gates · about a minute · one stamp</div>,
        below: (
          <>
            <div className="idle-gap" />
            <Reveal delay={0.42} className="idle-launch">
              <LaunchRail
                examples={examples}
                busy={run.status === "submitting"}
                error={run.status === "idle" ? run.error : null}
                preselect={preselect}
                openClaimSignal={claimSignal}
                onSubmit={(spec) => {
                  setLastSource(spec.source);
                  setLastClaim(spec.claim ?? null);
                  scrollTop();
                  navigate("/", { replace: true, keepScroll: true });
                  void startLive(spec);
                }}
              />
            </Reveal>
            <p className="lib-cta micro">
              saw a backtest in a post?{" "}
              <button type="button" className="text-btn" onClick={() => setClaimSignal((n) => n + 1)}>
                paste its rules and put the claim on trial →
              </button>
            </p>
            <p className="lib-cta micro lib-cta-2">
              no strategy at hand?{" "}
              <Link to="/library" className="text-btn">
                start from a pre-registered classic strategy →
              </Link>
            </p>
            <DocketTicker refreshKey={refreshKey} />
            <div className="demo-row">
              <span className="micro">preview states · no model calls</span>
              {DEMO_KINDS.map((d) => (
                <button key={d.kind} type="button" className="demo-link" onClick={() => handleDemo(d.kind)}>
                  {d.label}
                </button>
              ))}
            </div>
          </>
        ),
      }}
    />
  );
}
