import { useEffect, useRef, useState } from "react";
import { BOOT_TRANSLATION_OFF, bootRecorded, getExamples, getHealth, getShowcase, knownExamples } from "../api";
import { Chamber } from "../components/Chamber";
import { exampleHook } from "../components/ClaimPanels";
import { HomeHero } from "../components/home/HomeHero";
import { ClaimsTable, LedgerSection, TrialSteps } from "../components/home/HomeSections";
import { SpeedBand } from "../components/speed/SpeedBand";
import { LaunchRail } from "../components/LaunchRail";
import { RuleBuilder } from "../components/builder/RuleBuilder";
import { navigate, useRoute } from "../router";
import { Button, LinkButton } from "../ui/Button";
import { IconArrowRight, IconPlay } from "../ui/icons";
import { onUi } from "../ui/bus";
import { InfoButton } from "../ui/Popover";
import { Segmented } from "../ui/Segmented";
import type { ClaimSpec, ExampleStrategy, HomeShowcase, TrialSpec, VerdictCode } from "../types";
import { ACTIVE_KEY, useTrialRunner } from "../useTrialRunner";

// Old preview links (/?demo=<kind>) open the real stored run of that verdict instead.
const DEMO_LINKS: Record<string, VerdictCode> = {
  approved: "APPROVED",
  no_better: "NO_BETTER_THAN_PLACEBO",
  failed_safety: "FAILED_SAFETY",
  untrialable: "UNTRIALABLE",
};

function prefersReducedMotion(): boolean {
  return !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

function scrollTop() {
  window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? "auto" : "smooth" });
}

export function TrialPage() {
  const runner = useTrialRunner();
  const { run, startLive, attach, replay, reset } = runner;
  const { query } = useRoute();
  // a cold visit starts from the chips the server wrote into the page, a warm one from the cache
  const [examples, setExamples] = useState<ExampleStrategy[]>(() => knownExamples().length ? knownExamples() : bootRecorded());
  const [refreshKey, setRefreshKey] = useState(0);
  const [lastSource, setLastSource] = useState("");
  const [lastClaim, setLastClaim] = useState<ClaimSpec | null>(null);
  // deep links: /?example=<id> loads a strategy (and its claim); /?claim=1 opens the claim fields
  const [preselect] = useState<string | null>(() => query.get("example"));
  const [claimSignal, setClaimSignal] = useState(() => (query.get("claim") === "1" ? 1 : 0));
  // known from the first paint when the backend wrote the boot flag into the page (hosted copies)
  const [translationOff, setTranslationOff] = useState(BOOT_TRANSLATION_OFF);
  // the console: build a rule with sliders, or paste one. A hosted copy (strategy language only) opens on the
  // builder unless a deep link asked for an example or a claim, which live in the paste editor
  const [tab, setTab] = useState<"build" | "paste">(() =>
    BOOT_TRANSLATION_OFF && !query.get("example") && query.get("claim") !== "1" ? "build" : "paste",
  );
  const [seed, setSeed] = useState<{ source: string; asset: string; timeframe: string; nonce: number } | null>(null);
  // the home page's real trials: a stored run per verdict, claims from posts, ledger totals (null while loading)
  const [home, setHome] = useState<HomeShowcase | null>(null);
  const [demoLink] = useState<VerdictCode | null>(() => {
    const k = query.get("demo");
    return k && Object.prototype.hasOwnProperty.call(DEMO_LINKS, k) ? DEMO_LINKS[k] : null;
  });
  // an old preview link waits on a quiet "opening" state, never on the idle page it would replace
  const [demoSettled, setDemoSettled] = useState(() => !demoLink);
  const booted = useRef(false);

  useEffect(() => {
    getExamples()
      .then(setExamples)
      .catch(() => undefined);
    getHealth()
      .then((h) => setTranslationOff(h.translation === false))
      .catch(() => undefined);
    getShowcase()
      .then(setHome)
      .catch(() => setHome({ runs: [], claims: [], totals: null }));
  }, []);

  const runs = home?.runs ?? null;
  // "Watch a real trial": the stored run the home page's first exhibit uses (a replay, no model calls)
  const watchRun =
    runs?.find((r) => r.verdict === "NO_BETTER_THAN_PLACEBO" && r.exhibit) ?? runs?.find((r) => r.verdict === "APPROVED") ?? runs?.[0] ?? null;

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
  // "put a post's claim on trial": open the claim fields and bring the launcher into view
  const askForClaim = () => {
    setTab("paste");
    setClaimSignal((n) => n + 1);
    document.querySelector(".idle-launch")?.scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "center" });
  };

  // "Build a strategy" (the hero, the palette): open the builder and put focus on its chosen template
  useEffect(
    () =>
      onUi("focus-launcher", () => {
        setTab("build");
        window.setTimeout(() => {
          const box = document.querySelector<HTMLElement>(".hh-console");
          box?.scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "center" });
          box?.querySelector<HTMLElement>(".rb-tpl[aria-checked='true']")?.focus({ preventScroll: true });
        }, 60);
      }),
    [],
  );

  const submitSpec = (spec: TrialSpec) => {
    setLastSource(spec.source);
    setLastClaim(spec.claim ?? null);
    scrollTop();
    navigate("/", { replace: true, keepScroll: true });
    // an unedited strategy-language example keeps its registered look-alike choices
    const ex = liveExamples.find((e) => e.manifest && e.source === spec.source);
    void startLive(ex ? { ...spec, format: "dsl", manifest: ex.manifest } : spec);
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
    if (!demoLink || openedDemoLink.current || runs === null) return;
    openedDemoLink.current = true;
    navigate("/", { replace: true, keepScroll: true });
    const hit = runs.find((s) => s.verdict === demoLink);
    if (hit) openRecorded(hit.trial_id);
    setDemoSettled(true);
  }, [demoLink, runs]);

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

  if (!demoSettled) {
    return (
      <div className="chamber mode-opening">
        <div className="opening" role="status">
          <span className="spinner" aria-hidden="true" />
          <span className="micro">opening the recorded trial…</span>
        </div>
      </div>
    );
  }

  const claimCta = !translationOff ? (
    <button type="button" className="hm-btn" onClick={askForClaim}>
      Paste a post's rules and its claim <span aria-hidden="true">→</span>
    </button>
  ) : recordedClaim?.recorded_trial_id ? (
    <button type="button" className="hm-btn" onClick={() => openRecorded(recordedClaim.recorded_trial_id as string)}>
      <span aria-hidden="true">▶</span> See a post's claim put on trial
    </button>
  ) : null;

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
          <HomeHero
            runs={runs}
            totals={home?.totals ?? null}
            onWatch={watchRun ? () => openRecorded(watchRun.trial_id) : undefined}
            console={
              <div className="hh-console mod">
                <div className="mod-head">
                  <Segmented
                    size="sm"
                    label="How to write the strategy"
                    value={tab}
                    onChange={(v) => setTab(v)}
                    options={[
                      { value: "build", label: "Build a rule" },
                      { value: "paste", label: "Paste a strategy" },
                    ]}
                  />
                  <div className="mod-head-r">
                    {translationOff && (
                      <span className="chip-paper" data-tip="Python, Pine and plain English need Claude translation, which runs when you host PLACEBO yourself">
                        Strategy language only
                      </span>
                    )}
                    <InfoButton title="What you can put on trial" size="sm">
                      <p>
                        Paste a strategy as <b>Python</b>, <b>Pine Script</b>, <b>plain English</b> or the <b>strategy language</b>{" "}
                        (JSON). It is translated into causal rules, checked against the original, then tested.
                      </p>
                      {translationOff && (
                        <p>
                          This hosted copy runs the strategy language only. Python, Pine and English need Claude translation,
                          which runs when you host PLACEBO yourself; their examples open as recorded runs.
                        </p>
                      )}
                      <p>
                        Markets: BTC, ETH and SOL at 1h, 4h or 1d. Costs default to 10 bps fee + 5 bps slippage per side.
                        Press <b>⌘ Enter</b> to run.
                      </p>
                    </InfoButton>
                  </div>
                </div>
                <div className="idle-launch">
                  {tab === "build" ? (
                    <RuleBuilder
                      busy={run.status === "submitting"}
                      error={run.status === "idle" ? run.error : null}
                      onRun={submitSpec}
                      onEditJson={(source, asset, timeframe) => {
                        setSeed({ source, asset, timeframe, nonce: Date.now() });
                        setTab("paste");
                      }}
                    />
                  ) : (
                    <LaunchRail
                      examples={liveExamples}
                      busy={run.status === "submitting"}
                      error={run.status === "idle" ? run.error : null}
                      preselect={preselect}
                      openClaimSignal={claimSignal}
                      translationOff={translationOff}
                      seed={seed}
                      onSubmit={submitSpec}
                    />
                  )}
                </div>
                <div className="hh-console-foot">
                  {translationOff && recorded.length > 0 && (
                    <div className="hh-recorded" role="group" aria-label="Recorded runs">
                      <span className="hh-recorded-k">Recorded runs</span>
                      {recorded.map((ex) => (
                        <Button
                          key={ex.id}
                          size="sm"
                          variant="secondary"
                          icon={<IconPlay />}
                          tip={ex.description}
                          onClick={() => openRecorded(ex.recorded_trial_id as string)}
                        >
                          {exampleHook(ex) ? `${exampleHook(ex)} · ` : ""}
                          {ex.title}
                        </Button>
                      ))}
                    </div>
                  )}
                  <div className="hh-console-links">
                    {!translationOff ? (
                      <Button size="sm" variant="secondary" onClick={askForClaim}>
                        Put a post&rsquo;s claim on trial
                      </Button>
                    ) : (
                      recordedClaim?.recorded_trial_id && (
                        <Button size="sm" variant="secondary" icon={<IconPlay />} onClick={() => openRecorded(recordedClaim.recorded_trial_id as string)}>
                          See a post&rsquo;s claim on trial
                        </Button>
                      )
                    )}
                    <LinkButton to="/library" size="sm" variant="ghost" iconRight={<IconArrowRight />}>
                      Start from a classic
                    </LinkButton>
                  </div>
                </div>
              </div>
            }
          />
        ),
        caption: <div className="rail-caption micro">eight gates · about a minute · one stamp · hover a gate</div>,
        below: (
          <>
            {/* every figure below is read from stored trials (GET /api/showcase); nothing is illustrative */}
            <TrialSteps runs={runs} onReplay={openRecorded} />
            <SpeedBand />
            <ClaimsTable claims={home ? home.claims : null} cta={claimCta} onReplay={openRecorded} />
            <LedgerSection totals={home?.totals ?? null} refreshKey={refreshKey} />
          </>
        ),
      }}
    />
  );
}
