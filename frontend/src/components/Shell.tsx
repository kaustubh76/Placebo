import { useEffect, useRef, useState } from "react";
import { motion, useReducedMotion } from "motion/react";
import { usePoll } from "../hooks";
import { getHealth } from "../api";
import { fmtTokens } from "../format";
import { Link, useRoute } from "../router";
import { getSpeed } from "../speedApi";
import type { HealthData } from "../types";
import { Kbd, LinkButton } from "../ui/Button";
import { openPalette } from "../ui/bus";
import { IconArrowRight, IconSearch } from "../ui/icons";
import { Popover } from "../ui/Popover";

/** The mark: a capsule seen end-on — half filled, half empty — with the red dot of the trial at its centre. */
export function LogoMark({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <circle cx="16" cy="16" r="12.5" fill="none" stroke="var(--text)" strokeWidth="1.6" />
      <path d="M16 3.5a12.5 12.5 0 0 0 0 25z" fill="var(--text)" />
      <circle cx="16" cy="16" r="3.4" fill="var(--ink)" />
      <circle cx="16" cy="16" r="1.5" fill="#d9453c" />
    </svg>
  );
}

const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

function StatusPanel({ health, offline, ultra }: { health: HealthData | null; offline: boolean; ultra: number | null }) {
  if (offline) {
    return <p className="stp-off">The PLACEBO API is not answering. Pages show what they last loaded.</p>;
  }
  if (!health) return <p className="stp-off">Checking…</p>;
  const used = health.daily_output_tokens ?? 0;
  const cap = Math.max(1, health.daily_cap ?? 1);
  const share = Math.min(1, used / cap);
  const data = Object.values(health.data_available ?? {});
  const rows: Array<[string, string, "ok" | "warn" | "off"]> = [
    ["Mode", health.hosted ? "hosted copy" : "local", "ok"],
    [
      "Translation",
      health.translation === false ? "off: strategy language only" : `on · ${health.claude_backend}`,
      health.translation === false ? "warn" : "ok",
    ],
    [
      "Python sandbox",
      health.sandbox_available === false ? "none on this server" : health.sandbox_mode || "available",
      health.sandbox_available === false ? "warn" : "ok",
    ],
    ["Market data", `${data.filter(Boolean).length} of ${data.length} series`, data.every(Boolean) ? "ok" : "warn"],
  ];
  return (
    <div className="stp">
      <dl className="stp-rows">
        {rows.map(([k, v, tone]) => (
          <div key={k} className="stp-row">
            <dt>{k}</dt>
            <dd>
              <i className={`stp-dot ${tone}`} aria-hidden="true" />
              {v}
            </dd>
          </div>
        ))}
      </dl>
      <div className="stp-budget">
        <div className="stp-budget-k">
          <span>Model budget today</span>
          <span className="mono">
            {fmtTokens(used)} / {fmtTokens(cap)}
          </span>
        </div>
        <div className="stp-bar" aria-hidden="true">
          <i style={{ width: `${Math.max(1.5, share * 100)}%` }} />
        </div>
      </div>
      {ultra != null && (
        <p className="stp-ultra">
          Look-alikes are written on Fireworks Ultra-fast at a measured <b>{Math.round(ultra).toLocaleString("en-US")}</b>{" "}
          tokens a second per request.
        </p>
      )}
      <div className="stp-foot">
        <LinkButton to="/system" size="sm" variant="secondary" iconRight={<IconArrowRight />}>
          All instruments
        </LinkButton>
        <LinkButton to="/speed" size="sm" variant="ghost">
          Speed
        </LinkButton>
      </div>
    </div>
  );
}

export function Shell() {
  const { path } = useRoute();
  const reduce = useReducedMotion();
  const [health, setHealth] = useState<HealthData | null>(null);
  const [offline, setOffline] = useState(false);
  const [statusOpen, setStatusOpen] = useState(false);
  const [ultra, setUltra] = useState<number | null>(null);
  const statusRef = useRef<HTMLButtonElement>(null);

  usePoll(
    (signal) =>
      getHealth()
        .then((h) => {
          if (signal.aborted) return;
          setHealth(h);
          setOffline(false);
        })
        .catch(() => !signal.aborted && setOffline(true)),
    20_000,
  );

  useEffect(() => {
    if (!statusOpen || ultra != null) return;
    getSpeed()
      .then((d) => setUltra(d.benchmark?.lanes.ultra?.decode_median_tok_s ?? null))
      .catch(() => undefined);
  }, [statusOpen, ultra]);

  const nav = [
    { to: "/", label: "Trial", on: path === "/" || path.startsWith("/trial") },
    { to: "/library", label: "Library", on: path.startsWith("/library") },
    { to: "/scoreboard", label: "Ledger", on: path.startsWith("/scoreboard") },
    { to: "/forward", label: "Forward", on: path.startsWith("/forward") },
    { to: "/speed", label: "Speed", on: path.startsWith("/speed") },
    { to: "/system", label: "Instruments", on: path.startsWith("/system") },
  ];

  const tone = offline ? "off" : health?.sandbox_available === false || health?.translation === false ? "warn" : "ok";
  const statusText = offline ? "offline" : health ? (health.hosted ? "hosted" : "local") : "…";

  return (
    <header className="strip">
      <Link to="/" className="strip-brand" title="PLACEBO: home">
        <LogoMark />
        <span className="strip-name">PLACEBO</span>
      </Link>
      <nav className="strip-nav" aria-label="Primary">
        {nav.map((n) => (
          <Link key={n.to} to={n.to} className={`strip-link ${n.on ? "on" : ""}`} current={n.on}>
            {n.on && (
              <motion.span
                layoutId="nav-ind"
                className="strip-ind"
                transition={reduce ? { duration: 0 } : { type: "spring", stiffness: 480, damping: 38 }}
              />
            )}
            <span className="strip-lb">{n.label}</span>
          </Link>
        ))}
      </nav>
      <div className="strip-right">
        <button type="button" className="cmdk" onClick={openPalette} aria-label="Search or jump (Command K)">
          <IconSearch />
          <span className="cmdk-lb">Search or jump…</span>
          <span className="cmdk-keys" aria-hidden="true">
            <Kbd>{IS_MAC ? "⌘" : "Ctrl"}</Kbd>
            <Kbd>K</Kbd>
          </span>
        </button>
        <button
          ref={statusRef}
          type="button"
          className={`strip-status ${tone}`}
          aria-expanded={statusOpen}
          aria-label={`Server status: ${statusText}`}
          onClick={() => setStatusOpen((o) => !o)}
        >
          <span className="strip-dot" aria-hidden="true" />
          <span className="strip-status-lb">{statusText}</span>
        </button>
        <Popover open={statusOpen} onClose={() => setStatusOpen(false)} anchor={statusRef} label="Server status" align="end" className="pop-status">
          <span className="pop-kicker">This server</span>
          <StatusPanel health={health} offline={offline} ultra={ultra} />
        </Popover>
      </div>
    </header>
  );
}
