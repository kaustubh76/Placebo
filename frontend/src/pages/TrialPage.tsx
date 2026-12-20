import { useEffect, useRef, useState } from "react";
import { BOOT_TRANSLATION_OFF, getExamples, getHealth, getShowcase, knownExamples } from "../api";
import { Chamber } from "../components/Chamber";
import { claimedValue, exampleHook } from "../components/ClaimPanels";
import { DocketTicker } from "../components/DocketTicker";
import { LaunchRail } from "../components/LaunchRail";
import { Reveal } from "../components/motion/Motion";
import { VERDICT_META } from "../format";
import { Link, navigate, useRoute } from "../router";
import type { ClaimSpec, ExampleStrategy, ShowcaseRun, VerdictCode } from "../types";
import { ACTIVE_KEY, useTrialRunner } from "../useTrialRunner";

// Old preview links (/?demo=<kind>) open the real stored run of that verdict instead.
const DEMO_LINKS: Record<string, VerdictCode> = {
  approved: "APPROVED",
  no_better: "NO_BETTER_THAN_PLACEBO",
  failed_safety: "FAILED_SAFETY",
  untrialable: "UNTRIALABLE",
};

const market = (asset: string, tf: string) => `${asset.replace(/USDT$/, "")} ${tf}`;

/** "🟡 No better than placebo · 9/21 EMA crossover · BTC 1h · claimed +44.54%" — every part from the stored run. */
function showcaseLabel(s: ShowcaseRun): string {
  const meta = VERDICT_META[s.verdict];
  const verdict = meta ? meta.short.charAt(0) + meta.short.slice(1).toLowerCase() : s.verdict;
  const tail =
    s.claim?.metric && s.claim.value != null ? `claimed ${claimedValue(s.claim.metric, s.claim.value)}` : s.diagnosis;
  return [`${meta?.emoji ?? ""} ${verdict}`.trim(), s.name, market(s.asset, s.timeframe), tail].filter(Boolean).join(" · ");
}

function scrollTop() {
  const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  window.scrollTo({ top: 0, behavior: reduce ? "auto" : "smooth" });
}

export function TrialPage() {
  const runner = useTrialRunner();
  const { run, startLive, attach, replay, reset } = runner;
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
  // real stored runs, one per verdict (null while loading)
  const [showcase, setShowcase] = useState<ShowcaseRun[] | null>(null);
  const [demoLink] = useState<VerdictCode | null>(() => {
    const k = query.get("demo");
    return k && Object.prototype.hasOwnProperty.call(DEMO_LINKS, k) ? DEMO_LINKS[k] : null;
  });
  const booted = useRef(false);

  useEffect(() => {
    getExamples()
      .then(setExamples)
      .catch(() => undefined);
    getHealth()
      .then((h) => setTranslationOff(h.translation === false))
      .catch(() => undefined);
    getShowcase()
      .then((h) => setShowcase(h.runs))
      .catch(() => setShowcase([]));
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

  // /?demo=<kind> (old preview links): replay the real stored run of that verdict once the list
  // arrives; with none on this server, stay on the home page
  const openedDemoLink = useRef(false);
  useEffect(() => {
    if (!demoLink || openedDemoLink.current || showcase === null) return;
    openedDemoLink.current = true;
    navigate("/", { replace: true, keepScroll: true });
    const hit = showcase.find((s) => s.verdict === demoLink);
    if (hit) openRecorded(hit.trial_id);
  }, [demoLink, showcase]);

  useEffect(() => {
    if (booted.current || demoLink) return;
    booted.current = true;
    try {
      const saved = localStorage.getItem(ACTIVE_KEY);
      if (saved) void attach(saved, { onlyIfRunning: true });
    } catch {
      /* storage unavailable */
    }
  }, [attach, demoLink]);

  useEffect(() => {
    if (run.status === "done" || run.status === "failed") setRefreshKey((k) => k + 1);
  }, [run.status]);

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
      onExitReplay={backToIdle}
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
            {/* real verdicts: stored runs replayed from their own events (nothing synthetic); a
                verdict with no real run on this server is simply absent */}
            {(showcase === null || showcase.length > 0) && (
              <div className="demo-row showcase-row" role="group" aria-label="Real verdicts, recorded runs" aria-busy={showcase === null}>
                <span className="micro">real verdicts · recorded runs, sped up</span>
                {showcase === null
                  ? [230, 270, 210].map((w, i) => <span key={i} className="specimen-skel" style={{ width: w }} aria-hidden="true" />)
                  : showcase.map((s) => (
                      <button
                        key={s.trial_id}
                        type="button"
                        className="demo-link"
                        title={`${s.headline ?? s.diagnosis ?? ""} · trial ${s.trial_id}`.replace(/^ · /, "")}
                        onClick={() => openRecorded(s.trial_id)}
                      >
                        {showcaseLabel(s)}
                      </button>
                    ))}
              </div>
            )}
          </>
        ),
      }}
    />
  );
}
