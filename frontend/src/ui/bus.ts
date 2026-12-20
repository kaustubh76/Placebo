// Tiny app-wide signals: open the palette, open the shortcut sheet, focus the launcher. Kept apart from
// React state so any button (or a key) anywhere can ask without prop drilling.
type Topic = "palette" | "shortcuts" | "focus-launcher" | "motion";

const subs = new Map<Topic, Set<(arg?: string) => void>>();

export function emitUi(topic: Topic, arg?: string) {
  subs.get(topic)?.forEach((cb) => cb(arg));
}

export function onUi(topic: Topic, cb: (arg?: string) => void): () => void {
  if (!subs.has(topic)) subs.set(topic, new Set());
  subs.get(topic)!.add(cb);
  return () => subs.get(topic)?.delete(cb);
}

export const openPalette = () => emitUi("palette");
export const openShortcuts = () => emitUi("shortcuts");

// ------------------------------------------------------------------ reduced motion, by choice
const MOTION_KEY = "placebo.motion";

export function motionPref(): "reduce" | "auto" {
  try {
    return window.localStorage.getItem(MOTION_KEY) === "reduce" ? "reduce" : "auto";
  } catch {
    return "auto";
  }
}

export function setMotionPref(v: "reduce" | "auto") {
  try {
    window.localStorage.setItem(MOTION_KEY, v);
  } catch {
    /* private mode: the choice lasts this visit */
  }
  document.documentElement.classList.toggle("motion-reduce", v === "reduce");
  emitUi("motion", v);
}
