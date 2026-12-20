// Ultra-fast vs standard serving: the measured benchmark, the run log, and the live race.
// Every number here is read from the server (GET /api/speed, POST /api/race); nothing is illustrative.
import { ApiError, UNREACHABLE, request } from "./api";

export type Lane = "ultra" | "standard";
export const LANES: Lane[] = ["ultra", "standard"];

export interface BenchRun {
  repeat: number;
  calls: number;
  ok: number;
  complete: boolean;
  errors: Record<string, number>;
  wall_ms: number;
  t90_ms: number;
  ttft_median_ms: number | null;
  decode_median_tok_s: number | null;
  output_tokens: number;
}

export interface BenchLane {
  label: string;
  model: string | null;
  runs: BenchRun[];
  complete_runs: number;
  measured_as_registered: boolean;
  wall_median_ms: number | null;
  ttft_median_ms: number | null;
  decode_median_tok_s: number | null;
  calls: number;
  answered: number;
  unanswered: Record<string, number>;
  served_models: string[];
  per_call: { decode: number[]; ttft: number[] };
  timeline: {
    repeat: number;
    complete: boolean;
    wall_ms: number;
    s: number[];
    f: Array<number | null>;
    e: number[];
    ok: boolean[];
  };
}

export interface Benchmark {
  meta: {
    title?: string;
    method?: string;
    started_at?: string;
    client?: string;
    workload?: { strategy_id: string; calls_per_run: number; concurrency: number };
    order?: string[];
    lanes?: Record<Lane, string>;
  };
  lanes: Partial<Record<Lane, BenchLane>>;
  outcome: { calls: number; answered: number; unanswered: Record<string, number>; headline_measured: boolean };
  headline: { wall_x: number | null; decode_x: number | null; ttft_x: number | null } | null;
}

export interface ProductionRow {
  served_model: string;
  ultra: boolean;
  calls: number;
  trials: number;
  ttft_median_ms: number | null;
  decode_median_tok_s: number | null;
  total_median_ms: number | null;
}

export interface RaceLaneSummary {
  calls: number;
  ok: number;
  errors: Record<string, number>;
  wall_ms: number;
  ttft_median_ms: number | null;
  decode_median_tok_s: number | null;
  output_tokens: number;
  served_models: string[];
}

export interface RaceSummary {
  lanes: Record<Lane, RaceLaneSummary>;
  first: Lane | null;
  wall_x: number | null;
  decode_x: number | null;
  ttft_x: number | null;
  cap_reached?: boolean;
}

export interface RaceRecord {
  id: string;
  created_at: string;
  strategy_id: string;
  summary: RaceSummary;
  events?: RaceEvent[];
}

export interface SpeedInfo {
  model: string;
  lanes: Record<Lane, { label: string; model: string }>;
  benchmark: Benchmark | null;
  production: ProductionRow[];
  races: {
    count: number;
    unfinished: number;
    ultra_first: number;
    wall_x_median: number | null;
    decode_x_median: number | null;
    last: RaceRecord | null;
  };
  race: {
    cells: number;
    strategies: Array<{ id: string; name: string; timeframe: string }>;
    per_hour: number | null;
    budget: { per_window: number; window_h: number; left: number };
    running: boolean;
  };
}

let cached: Promise<SpeedInfo> | null = null;

/** GET /api/speed, shared by every component on the page; `fresh` refetches (after a race). */
export function getSpeed(fresh = false): Promise<SpeedInfo> {
  if (!cached || fresh) {
    cached = request<SpeedInfo>("/api/speed").catch((e) => {
      cached = null;
      throw e;
    });
  }
  return cached;
}

export async function getRaces(limit = 20): Promise<RaceRecord[]> {
  const d = await request<{ races: RaceRecord[] }>(`/api/races?limit=${limit}`);
  return Array.isArray(d.races) ? d.races : [];
}

export function getRace(id: string): Promise<RaceRecord> {
  return request<RaceRecord>(`/api/race/${encodeURIComponent(id)}`);
}

// ------------------------------------------------------------------ race events and state
export type RaceEvent =
  | { type: "start"; race_id: string; strategy_id: string; cells: number; lanes: Record<Lane, { label: string; model: string }> }
  | { type: "text"; lane: Lane; t: number; chunks: Record<string, string> }
  | {
      type: "cell";
      lane: Lane;
      cell: number;
      start_ms: number;
      ttft_ms: number | null;
      total_ms: number;
      output_tokens: number;
      served_model: string | null;
      status: number | string;
      why: string | null;
      t: number;
    }
  | ({ type: "done"; race_id: string } & RaceSummary)
  | { type: "error"; message: string };

export interface RaceCell {
  i: number;
  text: string;
  /** server clock (ms since the race started) of the first text seen, and of the answer */
  firstAt: number | null;
  endAt: number | null;
  startMs: number;
  ttftMs: number | null;
  totalMs: number | null;
  tokens: number;
  served: string | null;
  why: string | null;
  ok: boolean | null;
}

export interface RaceState {
  raceId: string | null;
  strategyId: string | null;
  cells: number;
  lanes: Record<Lane, RaceCell[]>;
  /** latest server time seen (ms) */
  t: number;
  summary: RaceSummary | null;
  error: string | null;
}

export function emptyRace(cells: number): RaceState {
  const mk = (): RaceCell[] =>
    Array.from({ length: cells }, (_, k) => ({
      i: k + 1,
      text: "",
      firstAt: null,
      endAt: null,
      startMs: 0,
      ttftMs: null,
      totalMs: null,
      tokens: 0,
      served: null,
      why: null,
      ok: null,
    }));
  return { raceId: null, strategyId: null, cells, lanes: { ultra: mk(), standard: mk() }, t: 0, summary: null, error: null };
}

/** Apply one race event. Pure. */
export function applyRaceEvent(s: RaceState, ev: RaceEvent): RaceState {
  switch (ev.type) {
    case "start":
      return { ...emptyRace(ev.cells), raceId: ev.race_id, strategyId: ev.strategy_id };
    case "text": {
      const cells = s.lanes[ev.lane].map((c) => {
        const add = ev.chunks[String(c.i)];
        return add ? { ...c, text: c.text + add, firstAt: c.firstAt ?? ev.t } : c;
      });
      return { ...s, t: Math.max(s.t, ev.t), lanes: { ...s.lanes, [ev.lane]: cells } };
    }
    case "cell": {
      const ok = String(ev.status) === "200" && !ev.why;
      const cells = s.lanes[ev.lane].map((c) =>
        c.i === ev.cell
          ? {
              ...c,
              startMs: ev.start_ms,
              ttftMs: ev.ttft_ms,
              totalMs: ev.total_ms,
              endAt: ev.start_ms + ev.total_ms,
              firstAt: ev.ttft_ms != null ? ev.start_ms + ev.ttft_ms : c.firstAt,
              tokens: ev.output_tokens,
              served: ev.served_model,
              why: ev.why,
              ok,
            }
          : c,
      );
      return { ...s, t: Math.max(s.t, ev.t ?? s.t), lanes: { ...s.lanes, [ev.lane]: cells } };
    }
    case "done":
      return { ...s, summary: ev, raceId: ev.race_id };
    case "error":
      return { ...s, error: ev.message };
    default:
      return s;
  }
}

/** POST /api/race and hand each server-sent event to `onEvent` as it arrives. */
export async function runRace(strategyId: string, onEvent: (ev: RaceEvent) => void, signal?: AbortSignal): Promise<void> {
  let res: Response;
  try {
    res = await fetch("/api/race", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
      body: JSON.stringify({ strategy_id: strategyId }),
      signal,
    });
  } catch (e) {
    if ((e as Error)?.name === "AbortError") throw e;
    throw new ApiError(UNREACHABLE, 0);
  }
  if (!res.ok || !res.body) {
    let detail = `The race could not start (${res.status}).`;
    try {
      const body = await res.json();
      if (typeof body?.detail === "string") detail = body.detail;
    } catch {
      /* not JSON */
    }
    throw new ApiError(detail, res.status);
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let k: number;
    while ((k = buf.indexOf("\n\n")) >= 0) {
      const frame = buf.slice(0, k);
      buf = buf.slice(k + 2);
      const data = frame
        .split("\n")
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).trimStart())
        .join("\n");
      if (!data) continue;
      try {
        onEvent(JSON.parse(data) as RaceEvent);
      } catch {
        /* skip a malformed frame */
      }
    }
  }
}

// ------------------------------------------------------------------ small helpers
export const fmtTokS = (v: number | null | undefined) =>
  v == null || !Number.isFinite(v) ? "—" : Math.round(v).toLocaleString("en-US");
export const fmtSec = (ms: number | null | undefined, digits = 2) =>
  ms == null || !Number.isFinite(ms) ? "—" : (ms / 1000).toFixed(digits);
export const fmtX = (v: number | null | undefined) =>
  v == null || !Number.isFinite(v) ? "—" : `${v.toFixed(1)}×`;

/** The served-model id without the account prefix, as Fireworks reports it on each response. */
export const shortModel = (m: string | null | undefined) => (m ? m.split("/").pop() ?? m : "—");

/** Same-model rows of the run log (the router's rare other-model answers are noted, not compared). */
export function sameModelRows(rows: ProductionRow[], family = "deepseek-v4p1-flash"): ProductionRow[] {
  return rows.filter((r) => r.served_model.startsWith(family));
}
