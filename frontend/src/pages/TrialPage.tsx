import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { BOOT_TRANSLATION_OFF, getExamples, getHealth, knownExamples } from "../api";
import { Chamber } from "../components/Chamber";
import { exampleHook } from "../components/ClaimPanels";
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
  // known from the first paint when the backend wrote the boot flag into the page (hosted copies)
  const [translationOff, setTranslationOff] = useState(BOOT_TRANSLATION_OFF);
  const booted = useRef(false);

  useEffect(() => {
    getExamples()
      .then(setExamples)
      .catch(() => undefined);
    getHealth()
      .then((h) => setTranslationOff(h.translation === false))
      .catch(() => undefined);
  }, []);

  // A server that cannot translate offers strategy-language examples that run live, and opens the
  // recorded run of each Python / English example instead.
  const liveExamples = examples.filter((e) => !e.recorded_trial_id);
  const recorded = examples.filter((e) => e.recorded_trial_id);
  // a recorded run filed with a post's claim: what a hosted copy offers instead of pasting reel rules
  const recordedClaim = recorded.find((e) => e.claim?.metric);
  const openRecorded = (id: string) => {
    scrollTop();
    void replay(id);
  };

  // /?example=<id> naming an example this server only has as a recorded run: open that run
  const openedRecorded = useRef(false);
  useEffect(() => {
    if (openedRecorded.current || !preselect) return;
    const rec = recorded.find((e) => e.id === preselect);
    if (rec?.recorded_trial_id) {
      openedRecorded.current = true;
      openRecorded(rec.recorded_trial_id);
    }
    // recorded changes only when the example list arrives
  }, [preselect, recorded.length]);

  // /?demo=<kind> on arrival starts the preview before the first paint, so the idle hero never
  // flashes and is then replaced by the stage
  useLayoutEffect(() => {
    if (booted.current) return;
    const demo = query.get("demo");
    if (demo && DEMO_SET.has(demo as DemoKind)) {
      booted.current = true;
      runDemo(demo as DemoKind);
    }
  }, [query, runDemo]);

  useEffect(() => {
    if (booted.current) return;
    booted.current = true;
    try {
      const saved = localStorage.getItem(ACTIVE_KEY);
      if (saved) void attach(saved, { onlyIfRunning: true });
    } catch {
      /* storage unavailable */
    }
  }, [attach]);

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
                examples={liveExamples}
                busy={run.status === "submitting"}
                error={run.status === "idle" ? run.error : null}
                preselect={preselect}
                openClaimSignal={claimSignal}
                translationOff={translationOff}
                onSubmit={(spec) => {
                  setLastSource(spec.source);
                  setLastClaim(spec.claim ?? null);
                  scrollTop();
                  navigate("/", { replace: true, keepScroll: true });
                  // an unedited strategy-language example keeps its registered look-alike choices
                  const ex = liveExamples.find((e) => e.manifest && e.source === spec.source);
                  void startLive(ex ? { ...spec, format: "dsl", manifest: ex.manifest } : spec);
                }}
              />
            </Reveal>
            {translationOff && (
              <div className="hosted-note">
                <p className="lib-cta micro">
                  this hosted copy runs strategy-language trials · Python, Pine and English need Claude
                  translation, which is off here (run PLACEBO locally for it)
                </p>
                {recorded.length > 0 && (
                  <div className="demo-row">
                    <span className="micro">recorded runs</span>
                    {recorded.map((ex) => (
                      <button
                        key={ex.id}
                        type="button"
                        className="demo-link"
                        title={ex.description}
                        onClick={() => openRecorded(ex.recorded_trial_id as string)}
                      >
                        {exampleHook(ex) ? `${exampleHook(ex)} · ` : ""}
                        {ex.title}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
            {/* without translation a pasted reel (Pine / English) would be refused: offer a recorded one */}
            {!translationOff ? (
              <p className="lib-cta micro">
                saw a backtest in a post?{" "}
                <button type="button" className="text-btn" onClick={() => setClaimSignal((n) => n + 1)}>
                  paste its rules and put the claim on trial →
                </button>
              </p>
            ) : (
              recordedClaim?.recorded_trial_id && (
                <p className="lib-cta micro">
                  saw a backtest in a post?{" "}
                  <button type="button" className="text-btn" onClick={() => openRecorded(recordedClaim.recorded_trial_id as string)}>
                    see one put on trial →
                  </button>
                </p>
              )
            )}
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
