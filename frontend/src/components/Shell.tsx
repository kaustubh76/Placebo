import { useState } from "react";
import { usePoll } from "../hooks";
import { getHealth } from "../api";
import { Link, useRoute } from "../router";
import type { HealthData } from "../types";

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

export function Shell() {
  const { path } = useRoute();
  const [health, setHealth] = useState<HealthData | null>(null);
  const [offline, setOffline] = useState(false);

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

  const nav = [
    { to: "/", label: "Trial", on: path === "/" || path.startsWith("/trial") },
    { to: "/library", label: "Library", on: path.startsWith("/library") },
    { to: "/scoreboard", label: "Ledger", on: path.startsWith("/scoreboard") },
    { to: "/forward", label: "Forward", on: path.startsWith("/forward") },
    { to: "/speed", label: "Speed", on: path.startsWith("/speed") },
    { to: "/system", label: "Instruments", on: path.startsWith("/system") },
  ];

  return (
    <header className="strip">
      <Link to="/" className="strip-brand" title="PLACEBO">
        <LogoMark />
        <span className="strip-name">PLACEBO</span>
      </Link>
      <nav className="strip-nav" aria-label="Primary">
        {nav.map((n) => (
          <Link key={n.to} to={n.to} className={`strip-link ${n.on ? "on" : ""}`} current={n.on}>
            {n.label}
          </Link>
        ))}
      </nav>
      <div className="strip-right">
        <Link
          to="/system"
          className={`strip-status ${offline ? "off" : health?.sandbox_available === false ? "warn" : ""}`}
          title={
            !offline && health?.sandbox_available === false
              ? `System instruments: no Python sandbox (${health.sandbox_reason ?? "unavailable"})`
              : "System instruments"
          }
        >
          <span className="strip-dot" />
          <span>
            {offline
              ? "api offline"
              : health
                ? health.translation === false
                  ? "hosted · strategy language"
                  : [health.claude_backend, health.sandbox_mode].filter(Boolean).join(" · ") || "api online"
                : "…"}
          </span>
        </Link>
      </div>
    </header>
  );
}
