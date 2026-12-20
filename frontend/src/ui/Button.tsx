// Buttons for every action: one component, four looks, three sizes. A `to` makes it a link that navigates
// in-app (modified clicks open a new tab, as links should). `cost="model"` marks actions that spend
// Fireworks model calls: they show a small marker, and the UI audit never clicks them.
import type { ButtonHTMLAttributes, MouseEvent, PointerEvent, ReactNode, Ref } from "react";
import { navigate } from "../router";

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

type Variant = "primary" | "secondary" | "ghost" | "quiet";
type Size = "sm" | "md" | "lg";

interface Common {
  variant?: Variant;
  size?: Size;
  icon?: ReactNode;
  iconRight?: ReactNode;
  /** a key hint shown inside the button (e.g. "⌘K") */
  kbd?: string;
  loading?: boolean;
  /** spends Fireworks model calls */
  cost?: "model";
  /** tooltip text (data-tip); icon-only buttons default it to their label */
  tip?: string;
  /** square, icon only: `label` becomes its accessible name and tooltip */
  iconOnly?: boolean;
  label?: string;
  /** a toggle's pressed state */
  pressed?: boolean;
  className?: string;
  children?: ReactNode;
}

export function Kbd({ children, className }: { children: ReactNode; className?: string }) {
  return <kbd className={cx("kbd", className)}>{children}</kbd>;
}

function Inner({ icon, iconRight, kbd, loading, cost, children, iconOnly }: Common) {
  return (
    <>
      {loading ? <span className="btn-spin" aria-hidden="true" /> : icon ? <span className="btn-ic">{icon}</span> : null}
      {!iconOnly && children != null && <span className="btn-lb">{children}</span>}
      {iconRight && <span className="btn-ic btn-ic-r">{iconRight}</span>}
      {kbd && <Kbd className="btn-kbd">{kbd}</Kbd>}
      {cost === "model" && (
        <span className="btn-cost" aria-hidden="true">
          ◆
        </span>
      )}
    </>
  );
}

/** The press ripple starts where the pointer landed; flipping a/b restarts the CSS animation. */
function ripple(e: PointerEvent<HTMLElement>) {
  const el = e.currentTarget;
  const r = el.getBoundingClientRect();
  el.style.setProperty("--rx", `${e.clientX - r.left}px`);
  el.style.setProperty("--ry", `${e.clientY - r.top}px`);
  el.dataset.ripple = el.dataset.ripple === "a" ? "b" : "a";
}

function classes(p: Common) {
  return cx(
    "btn",
    `btn-${p.variant ?? "secondary"}`,
    `btn-${p.size ?? "md"}`,
    p.iconOnly && "btn-icon",
    p.loading && "is-loading",
    p.pressed && "is-pressed",
    p.className,
  );
}

function tipOf(p: Common): string | undefined {
  const base = p.tip ?? (p.iconOnly ? p.label : undefined);
  if (p.cost === "model") return `${base ?? (typeof p.children === "string" ? p.children : "")}\nUses Fireworks model calls`.trim();
  return base;
}

export function Button(
  props: Common & Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> & { ref?: Ref<HTMLButtonElement> },
) {
  const { variant, size, icon, iconRight, kbd, loading, cost, tip, iconOnly, label, pressed, className, children, type, ref, onPointerDown, ...rest } =
    props;
  const common = { variant, size, icon, iconRight, kbd, loading, cost, tip, iconOnly, label, pressed, className, children };
  return (
    <button
      ref={ref}
      type={type ?? "button"}
      className={classes(common)}
      data-cost={cost}
      data-tip={tipOf(common)}
      aria-label={iconOnly ? label : rest["aria-label"]}
      aria-pressed={pressed === undefined ? undefined : pressed}
      aria-busy={loading || undefined}
      {...rest}
      onPointerDown={(e) => {
        ripple(e);
        onPointerDown?.(e);
      }}
    >
      <Inner {...common} />
    </button>
  );
}

/** A link styled as a button. In-app paths navigate without a reload. */
export function LinkButton(
  props: Common & {
    to: string;
    external?: boolean;
    onNavigate?: () => void;
    ref?: Ref<HTMLAnchorElement>;
    "aria-label"?: string;
    "data-testid"?: string;
  },
) {
  const { to, external, onNavigate, ref, variant, size, icon, iconRight, kbd, loading, cost, tip, iconOnly, label, pressed, className, children } =
    props;
  const common = { variant, size, icon, iconRight, kbd, loading, cost, tip, iconOnly, label, pressed, className, children };
  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (external) return;
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    onNavigate?.();
    const [path, hash] = to.split("#");
    navigate(path || "/");
    if (hash) window.setTimeout(() => document.getElementById(hash)?.scrollIntoView({ behavior: "smooth", block: "start" }), 220);
  };
  return (
    <a
      ref={ref}
      href={to}
      className={classes(common)}
      data-cost={cost}
      data-tip={tipOf(common)}
      aria-label={iconOnly ? label : props["aria-label"]}
      onClick={onClick}
      onPointerDown={ripple}
      target={external ? "_blank" : undefined}
      rel={external ? "noreferrer" : undefined}
    >
      <Inner {...common} />
    </a>
  );
}
