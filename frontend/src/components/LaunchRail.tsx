import { useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { BOOT_HAS_FEED, MAX_SOURCE_CHARS, getHealth } from "../api";
import { detectFormat, scopeWarning } from "../format";
import type { ClaimSpec, ExampleStrategy, TrialSpec } from "../types";
import { ClaimInput, claimToSend, exampleHook } from "./ClaimPanels";
import { onUi } from "../ui/bus";

const STORAGE_KEY = "placebo.form.v2";

interface FormState {
  source: string;
  format: TrialSpec["format"];
  asset: string;
  timeframe: string;
  fee_bps: number;
  slippage_bps: number;
  public: boolean;
}

const DEFAULT_FORM: FormState = {
  source: "",
  format: "auto",
  asset: "BTCUSDT",
  timeframe: "1h",
  fee_bps: 10,
  slippage_bps: 5,
  public: false,
};

const ASSETS = ["BTCUSDT", "ETHUSDT", "SOLUSDT"];
const TIMEFRAMES = ["1h", "4h", "1d"];
const FORMATS: FormState["format"][] = ["auto", "python", "pine", "english"];

/** Basis points the server accepts: 0..100, never NaN. */
function clampBps(v: unknown, fallback: number): number {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(100, Math.max(0, Math.round(n * 100) / 100));
}

/** The saved form, field by field: anything malformed falls back to its default. */
function loadForm(): FormState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_FORM;
    const saved: Partial<Record<keyof FormState, unknown>> = JSON.parse(raw) ?? {};
    if (typeof saved !== "object") return DEFAULT_FORM;
    const pick = <T,>(v: unknown, allowed: readonly T[], d: T): T => (allowed.includes(v as T) ? (v as T) : d);
    return {
      source: typeof saved.source === "string" ? saved.source : DEFAULT_FORM.source,
      format: pick(saved.format, FORMATS, DEFAULT_FORM.format),
      asset: pick(saved.asset, ASSETS, DEFAULT_FORM.asset),
      timeframe: pick(saved.timeframe, TIMEFRAMES, DEFAULT_FORM.timeframe),
      fee_bps: clampBps(saved.fee_bps, DEFAULT_FORM.fee_bps),
      slippage_bps: clampBps(saved.slippage_bps, DEFAULT_FORM.slippage_bps),
      public: typeof saved.public === "boolean" ? saved.public : DEFAULT_FORM.public,
    };
  } catch {
    return DEFAULT_FORM;
  }
}

const FMT_SHORT: Record<string, string> = { python: "py", pine: "pine", english: "text" };

function Seg({
  options,
  value,
  onChange,
  ariaLabel,
}: {
  options: string[];
  value: string;
  onChange: (v: string) => void;
  ariaLabel: string;
}) {
  return (
    <div className="seg" role="group" aria-label={ariaLabel}>
      {options.map((o) => (
        <button
          key={o}
          type="button"
          className={`seg-btn ${value === o ? "on" : ""}`}
          aria-pressed={value === o}
          onClick={() => onChange(o)}
        >
          {o}
        </button>
      ))}
    </div>
  );
}

export function LaunchRail({
  examples,
  busy,
  error,
  onSubmit,
  preselect = null,
  openClaimSignal = 0,
  translationOff = false,
  seed = null,
}: {
  examples: ExampleStrategy[];
  busy: boolean;
  error: string | null;
  onSubmit: (spec: TrialSpec) => void;
  /** an example id to load once the list is known (deep link /?example=<id>) */
  preselect?: string | null;
  /** bump to open the claim fields (deep link /?claim=1, "put its claim on trial" prompts) */
  openClaimSignal?: number;
  /** a hosted copy without Claude translation: Python, Pine and English pastes are refused */
  translationOff?: boolean;
  /** a document to load into the editor (the rule builder's "Edit as JSON"); a new nonce loads it again */
  seed?: { source: string; asset: string; timeframe: string; nonce: number } | null;
}) {
  const reduce = useReducedMotion();
  // reel-style examples carry the post's claim: they get their own row with the claim as the hook
  const feed = useMemo(() => examples.filter((e) => !!e.claim?.metric), [examples]);
  const codeExamples = useMemo(() => examples.filter((e) => !e.claim?.metric), [examples]);
  // first visit: the example list is still loading; both rows keep their height with placeholders
  const loading = examples.length === 0;
  const [form, setForm] = useState<FormState>(loadForm);
  const [focused, setFocused] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [activeExample, setActiveExample] = useState<string | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);
  // "Put a strategy on trial" (hero button, the n key, the palette) lands the cursor in the editor
  useEffect(
    () =>
      onUi("focus-launcher", () => {
        const ta = taRef.current;
        if (!ta) return;
        ta.scrollIntoView({ block: "center", behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
        ta.focus({ preventScroll: true });
      }),
    [],
  );
  const gutterRef = useRef<HTMLPreElement>(null);
  const settingsRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  // what a post claimed about the pasted rules (not persisted with the form)
  const [claim, setClaim] = useState<ClaimSpec | null>(null);
  // null = unknown (older server or offline): never warn on a guess
  const [pythonSandbox, setPythonSandbox] = useState<boolean | null>(null);

  useEffect(() => {
    let live = true;
    getHealth()
      .then((h) => live && setPythonSandbox(typeof h.sandbox_available === "boolean" ? h.sandbox_available : null))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(form));
    } catch {
      /* ignore */
    }
  }, [form]);

  useEffect(() => {
    if (!settingsOpen) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      // the chip toggles itself on click; closing it here too would reopen it at once
      if (popRef.current?.contains(t) || settingsRef.current?.contains(t)) return;
      setSettingsOpen(false);
    };
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") setSettingsOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [settingsOpen]);

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  const detected = useMemo(() => detectFormat(form.source), [form.source]);
  const warning = useMemo(() => scopeWarning(form.source), [form.source]);
  const effectiveFormat = form.format === "auto" ? detected : form.format;
  const sandboxWarning =
    effectiveFormat === "python" && pythonSandbox === false
      ? "No Python sandbox on this server (Docker is not running), so a Python trial would be untrialable. Pine or plain English still work."
      : null;
  const expanded = focused || form.source.length > 0;
  const lines = Math.max(1, form.source.split("\n").length);
  const tooLong = form.source.length > MAX_SOURCE_CHARS;
  const claimSend = claimToSend(claim);
  const canSubmit = !busy && form.source.trim().length > 0 && !tooLong && claimSend !== "invalid";

  function loadExample(ex: ExampleStrategy) {
    setActiveExample(ex.id);
    setHint(ex.hint ?? null);
    setClaim(ex.claim ?? null);
    setForm((f) => ({
      ...f,
      source: ex.source,
      format: ex.format,
      asset: ex.asset,
      timeframe: ex.timeframe,
    }));
    // open at the top (the docstring explains the specimen), caret at the start, numbers in step
    window.requestAnimationFrame(() => {
      const ta = taRef.current;
      if (!ta) return;
      ta.focus({ preventScroll: true });
      ta.setSelectionRange(0, 0);
      ta.scrollTop = 0;
      if (gutterRef.current) gutterRef.current.scrollTop = 0;
    });
  }

  // a deep link names an example: load it once, as if its chip had been clicked
  const preselected = useRef<string | null>(null);
  useEffect(() => {
    if (!preselect || preselected.current === preselect) return;
    const ex = examples.find((e) => e.id === preselect);
    if (!ex) return;
    preselected.current = preselect;
    loadExample(ex);
    // loadExample is a plain function of this render; the example list and id decide when to run
  }, [preselect, examples]);

  // the builder handed over its document: load it as if pasted
  useEffect(() => {
    if (!seed) return;
    setActiveExample(null);
    setForm((f) => ({ ...f, source: seed.source, asset: seed.asset, timeframe: seed.timeframe, format: "auto" }));
    // the nonce decides when to load; the seed object is new on every render of the parent
  }, [seed?.nonce]);

  function submit() {
    if (!canSubmit) return;
    onSubmit({
      source: form.source,
      format: form.format,
      asset: form.asset,
      timeframe: form.timeframe,
      fee_bps: Number(form.fee_bps),
      slippage_bps: Number(form.slippage_bps),
      public: form.public,
      ...(claimSend ? { claim: claimSend } : {}), // canSubmit already excludes "invalid"
    });
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      submit();
      return;
    }
    // Escape leaves the editor for the next control, so keyboard users land right after it
    if (e.key === "Escape") {
      setFocused(false);
      if (settingsRef.current) settingsRef.current.focus();
      else taRef.current?.blur();
      return;
    }
    // Tab indents code; on an empty editor it moves focus on, so the editor never traps the keyboard
    if (e.key === "Tab" && !e.shiftKey && form.source.length > 0) {
      e.preventDefault();
      const ta = e.currentTarget;
      const start = ta.selectionStart;
      const end = ta.selectionEnd;
      set("source", form.source.slice(0, start) + "    " + form.source.slice(end));
      window.requestAnimationFrame(() => {
        ta.selectionStart = ta.selectionEnd = start + 4;
      });
    }
  }

  return (
    <motion.div
      layout={!reduce}
      transition={{ type: "spring", stiffness: 220, damping: 28 }}
      className={`launch ${expanded ? "expanded" : ""}`}
    >
      {/* both rows render from the first paint (one scrolling line, placeholders while loading):
          the launcher keeps its height when the examples arrive, so nothing below it jumps */}
      {/* reserve the feed row only when the server said at first paint that a feed exists: a hosted
          copy without claim examples would otherwise lose the row and jump when the list arrives */}
      {(feed.length > 0 || (loading && BOOT_HAS_FEED)) && (
        <div className="launch-specimens launch-feed" role="group" aria-label="Claims from strategy posts" aria-busy={loading}>
          <span className="micro launch-try">from the feed</span>
          {loading && [86, 128, 124].map((w, i) => <span key={i} className="specimen-skel" style={{ width: w }} aria-hidden="true" />)}
          {feed.map((ex) => (
            <button
              key={ex.id}
              type="button"
              className={`specimen feed-chip ${activeExample === ex.id ? "on" : ""}`}
              aria-label={`${ex.title}: the post claimed ${exampleHook(ex)}`}
              onClick={() => loadExample(ex)}
              onMouseEnter={() => setHint(ex.hint ?? null)}
              onMouseLeave={() => setHint(activeExample ? examples.find((e) => e.id === activeExample)?.hint ?? null : null)}
              onFocus={() => setHint(ex.hint ?? null)}
            >
              <span className="feed-hook">{exampleHook(ex)}</span>
              {ex.title}
            </button>
          ))}
        </div>
      )}
      <div className="launch-specimens launch-try-row" aria-busy={loading}>
        {(codeExamples.length > 0 || loading) && <span className="micro launch-try">try</span>}
        {loading && [112, 118, 110, 116].map((w, i) => <span key={i} className="specimen-skel" style={{ width: w }} aria-hidden="true" />)}
        {codeExamples.map((ex) => (
          <button
            key={ex.id}
            type="button"
            className={`specimen ${activeExample === ex.id ? "on" : ""}`}
            onClick={() => loadExample(ex)}
            onMouseEnter={() => setHint(ex.hint ?? null)}
            onMouseLeave={() => setHint(activeExample ? examples.find((e) => e.id === activeExample)?.hint ?? null : null)}
            onFocus={() => setHint(ex.hint ?? null)}
          >
            <span className={`specimen-fmt fmt-${ex.format}`}>{FMT_SHORT[ex.format] ?? ex.format}</span>
            {ex.title}
          </button>
        ))}
      </div>
      <div className="launch-hint micro" aria-live="polite">
        {hint ||
          (translationOff
            ? "or paste strategy language (JSON) — Python, Pine and English need translation, off on this hosted copy"
            : "or paste your own — Python, Pine Script, or plain English")}
      </div>

      <motion.div layout={!reduce} className="launch-editor">
        {expanded && (
          <pre className="launch-gutter mono" ref={gutterRef} aria-hidden="true">
            {Array.from({ length: lines }, (_, i) => i + 1).join("\n")}
          </pre>
        )}
        <textarea
          ref={taRef}
          className="launch-input mono"
          value={form.source}
          onChange={(e) => {
            set("source", e.target.value);
            setActiveExample(null);
          }}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onKeyDown={onKeyDown}
          onScroll={() => {
            if (gutterRef.current && taRef.current) gutterRef.current.scrollTop = taRef.current.scrollTop;
          }}
          wrap="off"
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          rows={expanded ? Math.min(14, Math.max(6, lines)) : 1}
          placeholder="Paste a strategy, or describe the rule…"
          aria-label="Strategy source"
          aria-describedby="launch-keys-hint"
        />
      </motion.div>

      <div className="launch-bar">
        <div className="launch-meta">
          {form.source.trim() ? (
            <span className={`fmt-detect ${effectiveFormat}`}>
              <i />
              {form.format === "auto" ? "detected" : "forced"} · {effectiveFormat}
            </span>
          ) : (
            <span className="micro">awaiting source</span>
          )}
          {expanded && (
            <span className={`micro ${tooLong ? "launch-over" : ""}`}>
              {form.source.length.toLocaleString("en-US")}
              {tooLong ? ` / ${MAX_SOURCE_CHARS.toLocaleString("en-US")}` : ""} chars
            </span>
          )}
          {form.source.length > 0 && (
            <button
              type="button"
              className="text-btn"
              onClick={() => {
                set("source", "");
                setActiveExample(null);
                setHint(null);
                taRef.current?.focus();
              }}
            >
              clear
            </button>
          )}
          {tooLong ? (
            <span className="launch-warn">
              too long — trim it under {MAX_SOURCE_CHARS.toLocaleString("en-US")} characters
            </span>
          ) : (
            warning && <span className="launch-warn">{warning}</span>
          )}
          {!tooLong && sandboxWarning && <span className="launch-warn">{sandboxWarning}</span>}
        </div>
        <div className="launch-actions">
          <button
            ref={settingsRef}
            type="button"
            className={`settings-chip ${settingsOpen ? "on" : ""}`}
            onClick={() => setSettingsOpen((v) => !v)}
            aria-expanded={settingsOpen}
            aria-label="Trial settings"
            title="market · timeframe · fee + slippage, basis points per side"
          >
            <span>{form.asset}</span>
            <i />
            <span>{form.timeframe}</span>
            <i />
            <span>
              {form.fee_bps}+{form.slippage_bps} bps
            </span>
            {form.public && (
              <>
                <i />
                <span className="settings-public">public</span>
              </>
            )}
          </button>
          {/* laid out whenever there is source; focus only changes its opacity. If it collapsed on
              blur, the chip beside it would slide out from under a click that starts in the editor. */}
          <span id="launch-keys-hint" className={`launch-keys micro ${focused && form.source ? "on" : ""}`}>
            {form.source ? "tab indents · esc leaves" : ""}
          </span>
          <span className="launch-kbd micro" aria-hidden="true">
            <kbd>⌘</kbd>
            <kbd>enter</kbd>
          </span>
          <button
            type="button"
            className="launch-go"
            onClick={submit}
            disabled={!canSubmit}
            title={tooLong ? `Over the ${MAX_SOURCE_CHARS.toLocaleString("en-US")}-character limit` : "Put on trial (⌘↵)"}
            aria-label="Put on trial"
          >
            {busy ? (
              <span className="spinner" aria-hidden="true" />
            ) : (
              <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true">
                <path d="M4 10h11M10.5 5l5 5-5 5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            )}
          </button>
        </div>
      </div>

      {(expanded || openClaimSignal > 0 || !!claim) && (
        <ClaimInput value={claim} onChange={setClaim} openSignal={openClaimSignal} />
      )}

      <AnimatePresence>
        {settingsOpen && (
          <motion.div
            ref={popRef}
            className="pop"
            initial={{ opacity: 0, y: 8, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 6, scale: 0.98 }}
            transition={{ duration: reduce ? 0 : 0.22, ease: [0.16, 1, 0.3, 1] }}
          >
            <div className="pop-row">
              <span className="micro">asset</span>
              <Seg options={ASSETS} value={form.asset} onChange={(v) => set("asset", v)} ariaLabel="Asset" />
            </div>
            <div className="pop-row">
              <span className="micro">timeframe</span>
              <Seg options={TIMEFRAMES} value={form.timeframe} onChange={(v) => set("timeframe", v)} ariaLabel="Timeframe" />
            </div>
            <div className="pop-row">
              <span className="micro">format</span>
              <Seg options={FORMATS} value={form.format} onChange={(v) => set("format", v as FormState["format"])} ariaLabel="Format" />
            </div>
            <div className="pop-row">
              <span className="micro">costs · bps</span>
              <div className="pop-costs">
                <label>
                  <span className="micro">fee</span>
                  <input
                    type="number"
                    inputMode="numeric"
                    min={0}
                    max={100}
                    value={form.fee_bps}
                    onChange={(e) => set("fee_bps", clampBps(e.target.value === "" ? 0 : e.target.value, 0))}
                  />
                </label>
                <label>
                  <span className="micro">slip</span>
                  <input
                    type="number"
                    inputMode="numeric"
                    min={0}
                    max={100}
                    value={form.slippage_bps}
                    onChange={(e) => set("slippage_bps", clampBps(e.target.value === "" ? 0 : e.target.value, 0))}
                  />
                </label>
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={form.public}
              className={`pop-switch ${form.public ? "on" : ""}`}
              onClick={() => set("public", !form.public)}
            >
              <span className="pop-switch-ui" aria-hidden="true" />
              <span>
                <span className="pop-switch-label">Public scoreboard</span>
                <span className="micro">strategy + verdict only</span>
              </span>
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {error && (
          <motion.div
            className="launch-error"
            role="alert"
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 4 }}
          >
            {error}
          </motion.div>
        )}
      </AnimatePresence>

    </motion.div>
  );
}
