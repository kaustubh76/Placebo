// A whole-card action: an icon tile, a title, one line of what happens, and an arrow. It is one button (or one
// in-app link), so the whole card is the target. `cost="model"` marks actions that spend Fireworks model calls:
// a small marker, a line in the tip, and the UI audit never clicks them.
import type { MouseEvent, ReactNode, Ref } from "react";
import { navigate } from "../router";
import { cx } from "./Button";
import { IconArrowRight } from "./icons";

interface Props {
  icon: ReactNode;
  title: ReactNode;
  sub?: ReactNode;
  /** an in-app path makes it a link */
  to?: string;
  onClick?: () => void;
  /** "accent": the icon tile carries the accent gradient (one per group) */
  tone?: "accent" | "plain";
  cost?: "model";
  tip?: string;
  trailing?: ReactNode;
  className?: string;
  disabled?: boolean;
  ref?: Ref<HTMLButtonElement & HTMLAnchorElement>;
  "aria-label"?: string;
}

export function ActionCard(p: Props) {
  const tip = p.cost === "model" ? `${p.tip ? `${p.tip}\n` : ""}Uses Fireworks model calls` : p.tip;
  const cls = cx("ac", p.tone === "accent" && "ac-accent", p.className);
  const body = (
    <>
      <span className="ac-ic" aria-hidden="true">
        {p.icon}
      </span>
      <span className="ac-txt">
        <span className="ac-t">
          {p.title}
          {p.cost === "model" && (
            <span className="ac-cost" aria-hidden="true">
              ◆
            </span>
          )}
        </span>
        {p.sub && <span className="ac-s">{p.sub}</span>}
      </span>
      <span className="ac-go" aria-hidden="true">
        {p.trailing ?? <IconArrowRight />}
      </span>
    </>
  );
  if (p.to) {
    const to = p.to;
    const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      e.preventDefault();
      p.onClick?.();
      navigate(to);
    };
    return (
      <a ref={p.ref} href={to} className={cls} data-glow="" data-tip={tip} data-cost={p.cost} aria-label={p["aria-label"]} onClick={onClick}>
        {body}
      </a>
    );
  }
  return (
    <button
      ref={p.ref}
      type="button"
      className={cls}
      data-glow=""
      data-tip={tip}
      data-cost={p.cost}
      disabled={p.disabled}
      aria-label={p["aria-label"]}
      onClick={p.onClick}
    >
      {body}
    </button>
  );
}
