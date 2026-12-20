// The rule builder: pick a template, tune it with sliders, see the rule in one sentence and a live "valid" check
// from the server's own validator, then run it. What runs is an ordinary strategy-language document, the same
// thing a visitor could paste; the builder only spares them writing the JSON. Running spends model calls (the
// look-alikes are written on Fireworks), so the Run button carries the cost marker; checking never does.
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { validateStrategy } from "../../api";
import {
  EXITS,
  MARKETS,
  TEMPLATES,
  TIMEFRAMES,
  activeExits,
  buildStrategy,
  defaultsFor,
  describe,
  enforce,
  fmtValue,
  templateOf,
  type Build,
  type Direction,
  type ParamDef,
} from "../../builder/build";
import { copyText } from "../../format";
import { toast } from "../../hooks";
import type { TrialSpec } from "../../types";
import { Button, cx } from "../../ui/Button";
import { IconCheck, IconCode, IconCopy, IconGauge, IconPlay } from "../../ui/icons";
import { Popover } from "../../ui/Popover";
import { Segmented } from "../../ui/Segmented";

const STORE = "placebo.builder.v1";

function loadBuild(): Build {
  try {
    const raw = window.localStorage.getItem(STORE);
    if (!raw) return defaultsFor("cross");
    const saved = JSON.parse(raw) as Partial<Build>;
    const t = templateOf(saved.tpl ?? "cross");
    const b = defaultsFor(t.id, saved);
    for (const p of t.params) {
      const v = saved.values?.[p.key];
      if (p.kind === "choice" ? p.options?.some((o) => o.value === v) : typeof v === "number" && v >= (p.min ?? -1e9) && v <= (p.max ?? 1e9))
        b.values[p.key] = v as number | string;
    }
    if (!MARKETS.some((m) => m.value === b.asset)) b.asset = "BTCUSDT";
    if (!TIMEFRAMES.includes(b.timeframe)) b.timeframe = "4h";
    const exits: Record<string, number> = {};
    for (const e of EXITS) {
      const v = saved.exits?.[e.key];
      if (typeof v === "number" && v >= e.min && v <= e.max) exits[e.key] = v;
    }
    return enforce({ ...b, exits });
  } catch {
    return defaultsFor("cross");
  }
}

/** A tiny drawing of what each template trades on. */
function Glyph({ id }: { id: string }) {
  const common = { fill: "none", strokeWidth: 1.6, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  return (
    <svg className="rb-glyph" viewBox="0 0 48 28" aria-hidden="true">
      {id === "cross" && (
        <>
          <path d="M2 22 C14 20 26 13 46 9" stroke="currentColor" opacity="0.45" {...common} />
          <path d="M2 25 C10 25 15 9 24 8 S38 16 46 3" stroke="var(--rb-ink)" {...common} />
          <circle cx="19.5" cy="13.6" r="2.2" fill="var(--rb-ink)" />
        </>
      )}
      {id === "rsi" && (
        <>
          <path d="M2 7 H46 M2 21 H46" stroke="currentColor" opacity="0.35" strokeDasharray="2 3" {...common} />
          <path d="M2 13 C7 4 11 5 15 15 S21 27 25 23 S33 6 39 9 S45 12 46 11" stroke="var(--rb-ink)" {...common} />
          <circle cx="22" cy="25" r="2.2" fill="var(--rb-ink)" />
        </>
      )}
      {id === "breakout" && (
        <>
          <rect x="2" y="11" width="28" height="11" rx="1.5" stroke="currentColor" opacity="0.4" strokeDasharray="2 3" {...common} />
          <path d="M2 17 L8 13 L13 19 L19 13 L25 18 L31 9 L38 5 L46 2" stroke="var(--rb-ink)" {...common} />
          <circle cx="31" cy="9" r="2.2" fill="var(--rb-ink)" />
        </>
      )}
      {id === "momentum" && (
        <>
          <path d="M2 25 L10 20 L16 22 L24 14 L30 15 L38 8 L46 4" stroke="var(--rb-ink)" {...common} />
          <path d="M40 4 H46 V10" stroke="var(--rb-ink)" {...common} />
        </>
      )}
    </svg>
  );
}

function Slider({
  label,
  value,
  min,
  max,
  step,
  unit,
  onChange,
  disabled,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit?: string;
  onChange: (v: number) => void;
  disabled?: boolean;
}) {
  const pct = ((value - min) / (max - min)) * 100;
  return (
    <label className={cx("rb-sl", disabled && "off")} style={{ "--p": `${pct}%` } as CSSProperties}>
      <span className="rb-sl-row">
        <span className="rb-sl-k">{label}</span>
        <span className="rb-sl-v mono">
          {fmtValue(value)}
          {unit ? (unit === "%" ? "%" : ` ${unit}`) : ""}
        </span>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))}
        aria-valuetext={`${fmtValue(value)}${unit ? ` ${unit}` : ""}`}
      />
    </label>
  );
}

type Check = { state: "checking" | "ok" | "bad" | "offline"; errors: string[] };

export function RuleBuilder({
  busy,
  error,
  onRun,
  onEditJson,
}: {
  busy: boolean;
  error: string | null;
  onRun: (spec: TrialSpec) => void;
  /** open the same document in the paste editor */
  onEditJson: (source: string, asset: string, timeframe: string) => void;
}) {
  const [b, setB] = useState<Build>(loadBuild);
  const [isPublic, setPublic] = useState(false);
  const [showJson, setShowJson] = useState(false);
  const [costsOpen, setCostsOpen] = useState(false);
  const costsRef = useRef<HTMLButtonElement>(null);
  const t = templateOf(b.tpl);
  const strategy = useMemo(() => buildStrategy(b), [b]);
  const source = useMemo(() => JSON.stringify(strategy, null, 2), [strategy]);
  const sentence = describe(b);
  const [check, setCheck] = useState<Check>({ state: "checking", errors: [] });

  useEffect(() => {
    try {
      window.localStorage.setItem(STORE, JSON.stringify(b));
    } catch {
      /* private mode: nothing to keep */
    }
  }, [b]);

  // the server's own validator, a moment after the last change
  useEffect(() => {
    const ctl = new AbortController();
    setCheck((c) => (c.state === "checking" ? c : { ...c, state: "checking" }));
    const id = window.setTimeout(() => {
      validateStrategy(source, ctl.signal)
        .then((r) => setCheck({ state: r.ok ? "ok" : "bad", errors: r.errors ?? [] }))
        .catch((e: unknown) => {
          if ((e as { name?: string })?.name !== "AbortError") setCheck({ state: "offline", errors: [] });
        });
    }, 300);
    return () => {
      ctl.abort();
      window.clearTimeout(id);
    };
  }, [source]);

  const setValue = (p: ParamDef, v: number | string) => setB((prev) => enforce({ ...prev, values: { ...prev.values, [p.key]: v } }, p.key));
  const toggleExit = (key: string, def: number) =>
    setB((prev) => {
      const exits = { ...prev.exits };
      if (exits[key] != null) delete exits[key];
      else exits[key] = def;
      return { ...prev, exits };
    });
  const longOnly = b.direction === "long_only";
  const run = () =>
    onRun({
      source,
      format: "dsl",
      asset: b.asset,
      timeframe: b.timeframe,
      fee_bps: b.fee_bps,
      slippage_bps: b.slippage_bps,
      public: isPublic,
    });

  return (
    <div className="rb">
      <div className="rb-tpls" role="radiogroup" aria-label="Rule template">
        {TEMPLATES.map((x) => (
          <button
            key={x.id}
            type="button"
            role="radio"
            aria-checked={b.tpl === x.id}
            className={cx("rb-tpl", b.tpl === x.id && "on")}
            data-glow=""
            onClick={() => setB((prev) => (prev.tpl === x.id ? prev : defaultsFor(x.id, prev)))}
          >
            <Glyph id={x.id} />
            <span className="rb-tpl-t">{x.title}</span>
            <span className="rb-tpl-s">{x.blurb}</span>
          </button>
        ))}
      </div>

      <div className="rb-params">
        {t.params.map((p) =>
          p.kind === "choice" ? (
            <div key={p.key} className="rb-choice">
              <span className="rb-sl-k">{p.label}</span>
              <Segmented
                size="sm"
                label={p.label}
                value={String(b.values[p.key])}
                onChange={(v) => setValue(p, v)}
                options={(p.options ?? []).map((o) => ({ value: o.value, label: o.label }))}
              />
            </div>
          ) : (
            <Slider
              key={p.key}
              label={p.label}
              value={Number(b.values[p.key])}
              min={p.min ?? 0}
              max={p.max ?? 100}
              step={p.step ?? 1}
              unit={p.unit}
              onChange={(v) => setValue(p, v)}
            />
          ),
        )}
      </div>

      <div className="rb-market">
        <Segmented
          size="sm"
          label="Market"
          value={b.asset}
          onChange={(v) => setB((prev) => ({ ...prev, asset: v }))}
          options={MARKETS.map((m) => ({ value: m.value, label: m.label }))}
        />
        <Segmented
          size="sm"
          label="Timeframe"
          value={b.timeframe}
          onChange={(v) => setB((prev) => ({ ...prev, timeframe: v }))}
          options={TIMEFRAMES.map((tf) => ({ value: tf, label: tf }))}
        />
        <Segmented<Direction>
          size="sm"
          label="Direction"
          value={b.direction}
          onChange={(v) => setB((prev) => ({ ...prev, direction: v }))}
          options={[
            { value: "long_only", label: "Long only" },
            { value: "long_short", label: "Long & short", tip: "The exit flips the position short until the next entry" },
          ]}
        />
      </div>

      <div className="rb-exits" role="group" aria-label="Extra exits">
        <span className="rb-sl-k">Extra exits</span>
        {EXITS.map((e) => {
          const on = longOnly && b.exits[e.key] != null;
          return (
            <div key={e.key} className={cx("rb-exit", on && "on")}>
              <Button
                size="sm"
                variant="secondary"
                pressed={on}
                disabled={!longOnly}
                tip={longOnly ? undefined : "Extra exits apply to long-only rules: in long & short an exit flips the position"}
                onClick={() => toggleExit(e.key, e.default)}
              >
                {e.label}
              </Button>
              {on && (
                <Slider
                  label={e.label}
                  value={b.exits[e.key]}
                  min={e.min}
                  max={e.max}
                  step={e.step}
                  unit={e.unit}
                  onChange={(v) => setB((prev) => ({ ...prev, exits: { ...prev.exits, [e.key]: v } }))}
                />
              )}
            </div>
          );
        })}
      </div>

      <p className="rb-say" aria-live="polite">
        {sentence}
      </p>

      <div className="rb-foot">
        <span className={cx("rb-check", check.state)} role="status">
          {check.state === "ok" && (
            <>
              <IconCheck /> Valid strategy
            </>
          )}
          {check.state === "checking" && (
            <>
              <span className="btn-spin" aria-hidden="true" /> Checking…
            </>
          )}
          {check.state === "bad" && <>{check.errors.length} problem{check.errors.length === 1 ? "" : "s"}</>}
          {check.state === "offline" && <>Not checked yet</>}
        </span>
        <Button
          ref={costsRef}
          size="sm"
          variant="ghost"
          icon={<IconGauge />}
          aria-expanded={costsOpen}
          onClick={() => setCostsOpen((o) => !o)}
          tip="Trading costs per side"
        >
          {b.fee_bps}+{b.slippage_bps} bps
        </Button>
        <Popover open={costsOpen} onClose={() => setCostsOpen(false)} anchor={costsRef} label="Trading costs" align="start" className="rb-costs">
          <span className="pop-kicker">Costs per side</span>
          <Slider label="Fee" value={b.fee_bps} min={0} max={50} step={1} unit="bps" onChange={(v) => setB((p) => ({ ...p, fee_bps: v }))} />
          <Slider label="Slippage" value={b.slippage_bps} min={0} max={50} step={1} unit="bps" onChange={(v) => setB((p) => ({ ...p, slippage_bps: v }))} />
        </Popover>
        <Button size="sm" variant="ghost" icon={<IconCode />} pressed={showJson} onClick={() => setShowJson((s) => !s)}>
          Strategy language
        </Button>
        <label className="rb-switch">
          <input type="checkbox" checked={isPublic} onChange={(e) => setPublic(e.target.checked)} />
          <span className="rb-switch-ui" aria-hidden="true" />
          Public ledger
        </label>
        <Button variant="primary" cost="model" icon={<IconPlay />} loading={busy} disabled={busy || check.state === "bad"} onClick={run} className="rb-run">
          Run the trial
        </Button>
      </div>

      {check.state === "bad" && check.errors.length > 0 && (
        <ul className="rb-errs" role="alert">
          {check.errors.slice(0, 4).map((e) => (
            <li key={e}>{e}</li>
          ))}
        </ul>
      )}
      {error && (
        <p className="rb-err" role="alert">
          {error}
        </p>
      )}

      {showJson && (
        <div className="rb-json">
          <div className="rb-json-bar">
            <span className="rb-sl-k">The document that runs · {activeExits(b).length ? "with extra exits" : "rule only"}</span>
            <Button
              size="sm"
              variant="ghost"
              icon={<IconCopy />}
              onClick={() => void copyText(source).then((ok) => toast(ok ? "Strategy copied" : "Could not copy"))}
            >
              Copy
            </Button>
            <Button size="sm" variant="secondary" icon={<IconCode />} onClick={() => onEditJson(source, b.asset, b.timeframe)}>
              Edit as JSON
            </Button>
          </div>
          <pre className="mono">{source}</pre>
        </div>
      )}
    </div>
  );
}
