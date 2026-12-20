// ⌘K: one box to reach anything. Pages, actions, every public trial and every library result, matched as
// you type (prefix > word start > substring > letters in order). Enter runs the highlighted item; nothing
// here starts a model call by itself: "put on trial" actions only open the launcher, ready to run.
import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion, useIsPresent, useReducedMotion } from "motion/react";
import { getLibrary, listTrials } from "../api";
import { copyText, verdictColor, verdictShort } from "../format";
import { toast } from "../hooks";
import { navigate } from "../router";
import type { LibraryData, TrialListItem } from "../types";
import { cx, Kbd } from "./Button";
import { emitUi, motionPref, onUi, openShortcuts, setMotionPref } from "./bus";
import {
  IconArrowRight,
  IconBolt,
  IconCopy,
  IconDot,
  IconGauge,
  IconKeyboard,
  IconLayers,
  IconPlay,
  IconPlus,
  IconSearch,
  IconTrend,
} from "./icons";
import { trapTab, useOverlay } from "./overlay";

interface Cmd {
  id: string;
  group: "Recent" | "Go to" | "Actions" | "Trials" | "Library";
  label: string;
  meta?: string;
  keywords?: string;
  icon?: ReactNode;
  tone?: string;
  hint?: string;
  run: () => void;
}

const RECENT_KEY = "placebo.palette.recent";
const COIN = (a: string) => a.replace(/USDT$/, "");

function recentIds(): string[] {
  try {
    const v = JSON.parse(window.localStorage.getItem(RECENT_KEY) || "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "string").slice(0, 5) : [];
  } catch {
    return [];
  }
}

function remember(id: string) {
  try {
    const next = [id, ...recentIds().filter((x) => x !== id)].slice(0, 5);
    window.localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    /* fine */
  }
}

/** 0 = no match; higher is better. */
function score(q: string, c: Cmd): number {
  if (!q) return 1;
  const hay = `${c.label} ${c.meta ?? ""} ${c.keywords ?? ""}`.toLowerCase();
  const label = c.label.toLowerCase();
  let total = 0;
  for (const word of q.toLowerCase().split(/\s+/).filter(Boolean)) {
    if (label.startsWith(word)) total += 100;
    else if (new RegExp(`(^|[\\s·/(-])${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).test(hay)) total += 60;
    else if (hay.includes(word)) total += 30;
    else if (word.length <= 3) {
      // short words: the letters in order, within the label
      let i = 0;
      for (const ch of label) if (ch === word[i]) i++;
      if (i < word.length) return 0;
      total += 8;
    } else return 0;
  }
  return total;
}

function go(path: string, after?: () => void) {
  navigate(path);
  if (after) window.setTimeout(after, 260);
}

function baseCommands(): Cmd[] {
  const pages: Cmd[] = [
    { id: "p:/", group: "Go to", label: "Trial chamber", meta: "paste a strategy", hint: "g h", icon: <IconPlay />, run: () => go("/") },
    { id: "p:/library", group: "Go to", label: "Strategy library", meta: "15 pre-registered results", hint: "g l", icon: <IconLayers />, run: () => go("/library") },
    { id: "p:/scoreboard", group: "Go to", label: "Ledger", meta: "every public trial", hint: "g d", icon: <IconLayers />, run: () => go("/scoreboard") },
    { id: "p:/forward", group: "Go to", label: "Forward trials", meta: "paper, live bars", hint: "g f", icon: <IconTrend />, run: () => go("/forward") },
    { id: "p:/speed", group: "Go to", label: "Speed", meta: "Ultra-fast vs standard serving", hint: "g s", icon: <IconBolt />, run: () => go("/speed") },
    { id: "p:/system", group: "Go to", label: "Instruments", meta: "health, budget, data", hint: "g i", icon: <IconGauge />, run: () => go("/system") },
  ];
  const actions: Cmd[] = [
    {
      id: "a:new",
      group: "Actions",
      label: "Put a strategy on trial",
      meta: "open the launcher",
      keywords: "new run paste test",
      hint: "n",
      icon: <IconPlus />,
      run: () => go("/", () => emitUi("focus-launcher")),
    },
    {
      id: "a:race",
      group: "Actions",
      label: "Race Ultra-fast against standard serving",
      meta: "speed page",
      keywords: "fireworks race benchmark tok/s",
      icon: <IconBolt />,
      run: () => go("/speed", () => document.getElementById("race")?.scrollIntoView({ behavior: "smooth", block: "start" })),
    },
    { id: "a:approved", group: "Actions", label: "Ledger: approved trials only", keywords: "filter verdict pass", icon: <IconDot />, tone: verdictColor("APPROVED"), run: () => go("/scoreboard?v=approved") },
    { id: "a:safety", group: "Actions", label: "Ledger: failed safety", keywords: "filter verdict future look-ahead", icon: <IconDot />, tone: verdictColor("FAILED_SAFETY"), run: () => go("/scoreboard?v=failed-safety") },
    { id: "a:placebo", group: "Actions", label: "Ledger: no better than placebo", keywords: "filter verdict", icon: <IconDot />, tone: verdictColor("NO_BETTER_THAN_PLACEBO"), run: () => go("/scoreboard?v=no-better") },
    {
      id: "a:copy",
      group: "Actions",
      label: "Copy a link to this page",
      keywords: "share url",
      icon: <IconCopy />,
      run: async () => toast((await copyText(window.location.href)) ? "link copied" : "copy failed"),
    },
    { id: "a:keys", group: "Actions", label: "Keyboard shortcuts", hint: "?", icon: <IconKeyboard />, run: () => openShortcuts() },
    {
      id: "a:motion",
      group: "Actions",
      label: motionPref() === "reduce" ? "Turn motion back on" : "Reduce motion",
      keywords: "animation accessibility",
      icon: <IconArrowRight />,
      run: () => {
        const next = motionPref() === "reduce" ? "auto" : "reduce";
        setMotionPref(next);
        toast(next === "reduce" ? "motion reduced" : "motion on");
      },
    },
  ];
  return [...pages, ...actions];
}

function trialCommands(trials: TrialListItem[]): Cmd[] {
  return trials
    .filter((t) => t.status === "done" || t.status === "failed")
    .map((t) => ({
      id: `t:${t.id}`,
      group: "Trials" as const,
      // an unnamed strategy-language trial would otherwise show its JSON as a name
      label:
        t.name ||
        ((t.preview || "").trim().startsWith("{") ? "Strategy-language rule" : (t.preview || "").split("\n")[0].slice(0, 60)) ||
        `Trial ${t.id}`,
      meta: `${t.verdict ? verdictShort(t.verdict) : t.status} · ${COIN(t.asset)} ${t.timeframe}`,
      keywords: `${t.id} ${t.format} ${t.verdict_label ?? ""}`,
      icon: <IconDot />,
      tone: t.verdict ? verdictColor(t.verdict) : undefined,
      run: () => go(`/trial/${t.id}`),
    }));
}

function libraryCommands(lib: LibraryData | null): Cmd[] {
  if (!lib) return [];
  const out: Cmd[] = [];
  for (const e of lib.entries) {
    for (const m of e.markets) {
      const v = m.trial?.verdict ?? null;
      out.push({
        id: `l:${e.id}:${m.asset}`,
        group: "Library",
        label: `${e.name} · ${COIN(m.asset)}`,
        meta: v ? verdictShort(v) : "not run",
        keywords: `${e.id} ${e.timeframe} classic library`,
        icon: <IconDot />,
        tone: v ? verdictColor(v) : undefined,
        run: () => go(`/library?s=${encodeURIComponent(e.id)}&c=${encodeURIComponent(m.asset)}`),
      });
    }
  }
  return out;
}

export function CommandPalette() {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const [trials, setTrials] = useState<TrialListItem[] | null>(null);
  const [lib, setLib] = useState<LibraryData | null>(null);
  const [tick, setTick] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const restore = useRef<HTMLElement | null>(null);
  const reduce = useReducedMotion();
  useOverlay(open, () => setOpen(false), true);

  useEffect(
    () =>
      onUi("palette", () => {
        restore.current = document.activeElement as HTMLElement | null;
        setQ("");
        setActive(0);
        setTick((t) => t + 1);
        setOpen(true);
      }),
    [],
  );

  // the data loads on first open, and refreshes on each later open
  useEffect(() => {
    if (!open) return;
    listTrials(200)
      .then(setTrials)
      .catch(() => setTrials((t) => t ?? []));
    getLibrary()
      .then(setLib)
      .catch(() => undefined);
    window.requestAnimationFrame(() => input.current?.focus());
    return () => {
      const back = restore.current;
      if (back && back.isConnected && back !== document.body) back.focus({ preventScroll: true });
    };
  }, [open]);

  const all = useMemo(
    () => [...baseCommands(), ...trialCommands(trials ?? []), ...libraryCommands(lib)],
    // tick: the motion label reads the current preference on each open
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [trials, lib, tick],
  );

  const results = useMemo(() => {
    const query = q.trim();
    if (!query) {
      const rec = recentIds()
        .map((id) => all.find((c) => c.id === id))
        .filter(Boolean)
        .map((c) => ({ ...(c as Cmd), group: "Recent" as const }));
      const latest = all.filter((c) => c.group === "Trials").slice(0, 6);
      const rest = all.filter((c) => c.group === "Go to" || c.group === "Actions");
      return [...rec, ...rest, ...latest];
    }
    // grouped in a fixed order, the best first within each group
    const order: Cmd["group"][] = ["Go to", "Actions", "Trials", "Library"];
    const scored = all.map((c) => ({ c, s: score(query, c) })).filter((x) => x.s > 0);
    return order.flatMap((g) =>
      scored
        .filter((x) => x.c.group === g)
        .sort((a, b) => b.s - a.s)
        .slice(0, g === "Trials" ? 10 : 6)
        .map((x) => x.c),
    );
  }, [q, all]);

  useEffect(() => setActive(0), [q]);
  useEffect(() => {
    if (!open) return;
    box.current?.querySelector(`[data-i="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active, open]);

  const run = (c: Cmd | undefined) => {
    if (!c) return;
    remember(c.id);
    setOpen(false);
    window.setTimeout(() => c.run(), 0);
  };

  // group headers in display order
  const groups: Array<{ name: string; items: Array<{ c: Cmd; i: number }> }> = [];
  results.forEach((c, i) => {
    const g = c.group;
    let last = groups[groups.length - 1];
    if (!last || last.name !== g) {
      last = { name: g, items: [] };
      groups.push(last);
    }
    last.items.push({ c, i });
  });

  return createPortal(
    <AnimatePresence>
      {open && (
        <LeavingRoot key="layer">
          <motion.div
            className="pal-scrim"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: reduce ? 0 : 0.14 }}
            onClick={() => setOpen(false)}
            aria-hidden="true"
          />
          <motion.div
            ref={box}
            className="pal"
            role="dialog"
            aria-modal="true"
            aria-label="Search or jump"
            initial={reduce ? { opacity: 0 } : { opacity: 0, y: -8, scale: 0.985 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={reduce ? { opacity: 0 } : { opacity: 0, y: -6, transition: { duration: 0.1 } }}
            transition={{ duration: reduce ? 0 : 0.18, ease: [0.16, 1, 0.3, 1] }}
            onKeyDown={(e) => {
              trapTab(e, box.current);
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setActive((a) => (results.length ? (a + 1) % results.length : 0));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActive((a) => (results.length ? (a - 1 + results.length) % results.length : 0));
              } else if (e.key === "Enter") {
                e.preventDefault();
                run(results[active]);
              }
            }}
          >
            <div className="pal-in">
              <IconSearch className="pal-ic" />
              <input
                ref={input}
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Search trials, strategies, pages and actions…"
                role="combobox"
                aria-expanded="true"
                aria-controls="pal-list"
                aria-activedescendant={results.length ? `pal-opt-${active}` : undefined}
                aria-autocomplete="list"
                spellCheck={false}
              />
              <Kbd>esc</Kbd>
            </div>
            <div className="pal-list" id="pal-list" role="listbox" aria-label="Results">
              {results.length === 0 && (
                <p className="pal-empty">{trials === null ? "Loading the ledger…" : `Nothing matches “${q}”.`}</p>
              )}
              {groups.map((g) => (
                <div key={g.name} className="pal-group" role="presentation">
                  <div className="pal-gh" role="presentation">
                    {g.name}
                  </div>
                  {g.items.map(({ c, i }) => (
                    <div
                      key={`${c.group}:${c.id}`}
                      id={`pal-opt-${i}`}
                      data-i={i}
                      role="option"
                      aria-selected={i === active}
                      className={cx("pal-opt", i === active && "active")}
                      onPointerMove={() => setActive(i)}
                      onClick={() => run(c)}
                    >
                      <span className="pal-oi" style={c.tone ? { color: c.tone } : undefined}>
                        {c.icon}
                      </span>
                      <span className="pal-ol">{c.label}</span>
                      {c.meta && <span className="pal-om">{c.meta}</span>}
                      {c.hint && <Kbd className="pal-hint">{c.hint}</Kbd>}
                    </div>
                  ))}
                </div>
              ))}
            </div>
            <div className="pal-foot" aria-hidden="true">
              <span>
                <Kbd>↑</Kbd>
                <Kbd>↓</Kbd> move
              </span>
              <span>
                <Kbd>enter</Kbd> open
              </span>
              <span>
                <Kbd>?</Kbd> all shortcuts
              </span>
            </div>
          </motion.div>
        </LeavingRoot>
      )}
    </AnimatePresence>,
    document.body,
  );
}

function LeavingRoot({ children }: { children: ReactNode }) {
  const present = useIsPresent();
  return (
    <div className="pal-root" style={present ? undefined : { pointerEvents: "none" }} aria-hidden={present ? undefined : true}>
      {children}
    </div>
  );
}
