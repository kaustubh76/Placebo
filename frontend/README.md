# PLACEBO frontend — the chamber

A motion-first UI for PLACEBO. One stage, three acts, and one rail that persists through all of
them. The trial runs in a dark chamber (warm black, ivory type); every verdict is printed on paper
(the dossier, the home page's exhibits, both share cards).

1. **Idle**: the public ledger's own headline ("N of M public trials ended no better than a
   placebo", written into the page by the server so it is right at first paint), the eight-gate
   flow rail with its monitor trace, and the launch rail (specimen chips, expanding editor,
   settings popover, launch control). Below it the page tells how a trial works with three stored
   trials as paper exhibits, lists the claims filed from posts, and closes on the ledger.
2. **In session**: on launch the rail glides up and becomes the progress spine. The centre is a
   phase theatre: one gate at a time, each with its own motion graphic driven by real SSE events.
   These are the intake film strip, the time-travel checkpoint scan, source→language translation,
   fidelity traces snapping together, the streaming placebo histogram, the random-null bell, the
   threshold rails, and the verdict deliberation and stamp. Finished gates can be clicked for a
   second look while the run continues.
3. **Verdict + dossier**: the stamp travels from the stage onto a sheet of paper. The verdict at
   a glance comes first (masthead with Replay / Share / Save PDF, the ink stamp and its case file,
   the diagnosis, the claim strip, the explanation, the six gates as a scorecard), then chapters
   with a sticky contents list: The claim (when filed with one), The case, Exhibits (numbered
   figures with a takeaway and a method note), What next, The record. Secondary detail folds away;
   printing opens every fold. The rail stays on top, in the chamber, as the trial record: hover a
   gate for its finding, click it to open its evidence.

## The flow model (`flow.ts`, `useDirector.ts`)

- **Real order.** The rail reads left → right in the order the run's phases actually started.
  The current backend runs intake → safety → translate → fidelity → …. Older trials recorded
  translate-first still render correctly.
- **Real outcomes.** Gate state does not come from `phase_done.ok` alone. A FAILED_SAFETY run
  reports `ok:true, summary.pass:false`, so the rail shows Safety ✕. On UNTRIALABLE the last
  gate shows as *stopped*. Gates that never ran are struck through, and a dashed jump carries
  the line to the verdict.
- **The director.** Real phases are lopsided: fidelity takes ~30 ms and statistics ~70 ms, while
  safety and the placebo group take seconds. The director presents phases in start order:
  - each gate gets a minimum beat on stage;
  - a finished gate holds its conclusion briefly, and a failing gate holds longer;
  - while Claude writes the explanation, the verdict act *deliberates*. Known criteria are
    resolved, the others stay sealed, and they resolve when the verdict lands, followed by the
    stamp;
  - the dossier takes over only after the stamp has had its moment;
  - after a mid-run reload it rewinds quickly to "now" (telemetry shows *catching up*).

## What a scene may show

A scene shows only what is actually known at that moment:

- **Live runs.** The Translate scene shows the user's real source next to empty slots while Claude
  writes the rules. It never shows a guessed translation. The Backtest scene marks the strategy
  as "placed with the verdict", because the nulls aren't streamed. The Safety sweep pulses while
  it runs, and a ✓ appears only once the phase has passed.
- **Replay.** A replay already holds the final report (`run.preview`). Each scene can read
  its own phase's output: the translated rules and Claude's assumptions, the real 256 random-entry
  nulls with the strategy at its true position, and the actual failing checkpoints or static
  violation. Statistics stay sealed until the verdict.
- **Could not run is not failed.** A sandbox timeout or crash marks the gate *stopped* (neutral),
  not ✕. The evidence says "could not run — this is not a safety failure".
- **Unverifiable fidelity.** A plain-English source has nothing executable to compare, so the
  rail shows a neutral ring instead of ✓.
- **Claude's assumptions.** For plain-English strategies they lead the dossier ("read as …"),
  with a link to the full translation.
- **The offending line.** On FAILED SAFETY, when the page holds the source (a run started in
  this tab), the stage and the dossier show the offending line in context.

## Replay

Any finished trial can be watched again. Use **▶ replay the run** on the dossier, **▶ replay**
on a ledger row, or open `/trial/<id>?replay=1` (shareable). The replay fetches the trial's
recorded events (the SSE endpoint replays history and closes for finished trials) and
compresses long waits so a ~35 s run plays in ~20 s. It then plays them through the same stage.
"skip to result" jumps straight to the dossier. No backend change was needed.

## Run it

```bash
# from Placebo/ — the backend serves the built app at http://127.0.0.1:8000
.venv/bin/uvicorn backend.app:app --port 8000

# from Placebo/frontend/ — build once (or after any change)
npm install
npm run build
```

`backend/app.py` serves the build: `dist/index.html` for every page and `/assets` mounted from
`dist/assets` (asset names carry a content hash, so a rebuild is never masked by a cached bundle);
`/trial/<id>` gets OG tags injected into the built HTML.

### Iterate with hot reload

```bash
# terminal 1 — API on :8000
.venv/bin/uvicorn backend.app:app --reload --port 8000

# terminal 2 — Vite dev server on :5173, /api proxied to :8000
cd frontend && npm run dev
```

## The home page's trials (no synthetic data)

Everything below the launcher comes from `GET /api/showcase` (backend/showcase.py), which returns
`{runs, claims, totals}`, all read from stored reports:

- **runs**: one stored trial per verdict, with its figures (rank, random and holdout percentiles,
  gates, net return; for a safety failure the offending source line) and its real control-arm
  distributions. A run qualifies only if it finished under protocol v2+, kept its event stream,
  and is public or a trial of a strategy that ships in `trials/corpus/`. An Untrialable caused by
  the server (sandbox timeout, no sandbox) never counts, and a verdict with no qualifying run is
  simply absent. "Three trials from the ledger" prints them as paper exhibits: the claimed
  No-better run's placebo group, the Approved run's six gates, the Failed-safety run's line.
- **claims**: stored trials filed with a post's claim, one per strategy, for "Saw a backtest in a
  post?".
- **totals**: the public ledger's counts (`store.ledger_totals()`, the scoreboard's totals from
  one grouped query). The same counts reach the hero at first paint as `window.PLACEBO_LEDGER`.
  The hosted note's recorded-run chips ship in the page as well (`window.PLACEBO_RECORDED`: id, title,
  claim hook, never the source), so on a cold visit the row is complete at first paint.

Replay plays a run's own recorded events; the mode line names the trial and the day it ran. Old
`/?demo=<kind>` links wait on an opening state, then replay the real run of that verdict.
`scripts/record_examples.py` records fresh public runs of the examples on a running server.

## Behaviour worth knowing

- A live trial is re-attached from `localStorage` (`placebo.activeTrial`) on reload. A trial
  that has already finished is not re-opened on `/`; its permalink still works.
- The SSE stream is closed by the client on the terminal `verdict`/`error` event. The report is
  then fetched with a short retry, because the backend stores the report just after emitting the
  verdict.
- Claude's explanation is shown with long floats rounded (`-3.4386929300545876` → `−3.44`,
  `4.65e-10` → `≈ 0`). The raw report JSON keeps full precision.
- The placebo histogram uses a robust domain (Tukey fences around the bulk, always including the
  candidate). Stray siblings are counted at the edges instead of squashing the chart. The
  candidate is not counted as a sibling.
- Form settings persist in `localStorage`. `⌘/Ctrl+Enter` launches and `Esc` closes the settings
  popover.
- Every animation honours `prefers-reduced-motion`: there are no travelling pulses, shorter
  beats and the same end states.
- The tab title follows the chamber (`● Safety · 2/8`, `🟡 No better than placebo · 102/129`).
  A verdict that lands in a background tab is flagged `✓ verdict ready` until the tab is seen.
- Keyboard: the rail's gates are one group. ← / → move between gates and Enter opens one (on the
  dossier) or takes a second look (mid-run). Esc returns to the live gate.
- Replays give content-heavy gates a longer beat (translation with assumptions, real nulls). A
  replay of a slow English trial is therefore not much shorter than the run itself.

## Stack

React 19 + TypeScript + Vite, and [`motion`](https://motion.dev) (framer-motion) for springs,
`AnimatePresence`, shared layout and number animation. There are no chart or UI libraries: the
histogram and every scene are hand-built SVG/CSS driven by the real report data.

## Layout

```
src/
  App.tsx              routes: /  /trial/:id  /scoreboard  /system
  router.ts            tiny History-API router
  api.ts / types.ts    typed fetch wrappers (+ recorded events) and report/event shapes
  trialState.ts        SSE event reducer + run state (start order, restored, replay)
  flow.ts              real gate order, gate outcomes, findings, gate → evidence map
  useDirector.ts       presentation timeline: dwell, holds, deliberation, hand-off
  useTrialRunner.ts    live SSE, replay playback, skip, re-attach
  replay.ts            recorded run → compressed script
  prose.ts             explanation tidying + number/verdict emphasis
  motion.ts            easing, spring and variant tokens
  format.ts / hooks.ts formatting, typewriter, clock, toast bus
  styles.css           the chamber's visual system (layered: v4…v17)
  claim.css            claim on trial
  theme.css            chamber theme: warm black, ivory type, the paper tokens
  paper.css            `.paper` scope: chamber tokens redefined as paper and ink, the ink stamp
  home.css             the home page: hero, exhibits, claims register, ledger
  dossier.css          the dossier sheet, chapters, contents, exhibits, print
  fonts.css            self-hosted Instrument Serif + Geist / Geist Mono (latin), with
                       metric-matched local fallbacks so a font swap moves nothing
  components/
    Chamber.tsx        the persistent rail + idle / session / result composition
    Shell.tsx          top strip (brand, nav, status)
    FlowRail.tsx       the eight-gate rail (idle vital-sign trace / session spine / trial record)
    LaunchRail.tsx     intake: specimens, editor, settings popover, launch
    DocketTicker.tsx   recent trials ticker
    SessionStage.tsx   phase theatre, scene switch, gate peek
    scenes/Scenes.tsx  Intake, Safety, Translate, Fidelity, Placebo, Null, Stats, Verdict
    PlaceboHistogram.tsx  streaming / final histogram
    ResultView.tsx     the dossier: verdict at a glance, then chapters
    dossier/           Chapters (Chapter, Exhibit, Contents), ShareMenu, InkStamp
    home/              HomeHero (ledger headline), HomeSections, PaperExhibit
    SpeedRace.tsx      Nexus Ultra-fast vs Claude, as a race
    Disclosure.tsx     quiet expand-in-place row (per-call speed numbers)
    VerdictHero.tsx / VitalStrip.tsx / Evidence.tsx / ReportPanels.tsx
    motion/Motion.tsx  Reveal, PathDraw, NumberTicker, seeded RNG
  pages/               TrialPage, ReportPage, ScoreboardPage (ledger), SystemPage (instruments)
```
