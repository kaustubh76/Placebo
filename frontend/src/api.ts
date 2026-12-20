import type {
  ClaimCheck,
  ClaimSpec,
  DosageResult,
  ExampleStrategy,
  ForwardBoard,
  ForwardRun,
  HealthData,
  JobInfo,
  LibraryData,
  ScoreboardData,
  HomeShowcase,
  TrialDetail,
  TrialListItem,
  TrialSpec,
} from "./types";

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export const UNREACHABLE = "Cannot reach the PLACEBO API. Is the backend running?";

/** Facts the backend writes into the served page (backend/app.py `_boot_flags`), known before the
 *  first paint so a hosted copy shows its note and hint without waiting for /api/health. */
declare global {
  interface Window {
    PLACEBO_HOSTED?: number;
    PLACEBO_TRANSLATION_OFF?: number;
    PLACEBO_FEED?: number;
    PLACEBO_RECORDED?: unknown;
    PLACEBO_LEDGER?: { trials: number; no_better: number; approved: number; failed_safety: number };
  }
}
export const BOOT_TRANSLATION_OFF = typeof window !== "undefined" && window.PLACEBO_TRANSLATION_OFF === 1;
/** false only when the server said at first paint that no example carries a claim (no feed row to reserve) */
export const BOOT_HAS_FEED = typeof window === "undefined" || window.PLACEBO_FEED !== 0;

/** The hosted note's recorded-run chips, written into the page by the backend: complete at first
 *  paint on a cold visit, so the row never pushes the page down when /api/examples answers. */
export function bootRecorded(): ExampleStrategy[] {
  const v = typeof window !== "undefined" ? window.PLACEBO_RECORDED : null;
  if (!Array.isArray(v)) return [];
  const out: ExampleStrategy[] = [];
  for (const e of v) {
    const x = e as Partial<ExampleStrategy> | null;
    if (x && typeof x.id === "string" && typeof x.title === "string" && typeof x.recorded_trial_id === "string" && x.recorded_trial_id) {
      out.push({ ...x, source: "", format: x.format ?? "python", asset: x.asset ?? "", timeframe: x.timeframe ?? "", description: x.description ?? "" } as ExampleStrategy);
    }
  }
  return out;
}
/** The public ledger's counts at first paint (the home headline), or null when the page has none. */
export const BOOT_LEDGER: { trials: number; no_better: number; approved: number; failed_safety: number } | null =
  typeof window !== "undefined" &&
  window.PLACEBO_LEDGER &&
  Number.isFinite(window.PLACEBO_LEDGER.trials) &&
  Number.isFinite(window.PLACEBO_LEDGER.no_better)
    ? window.PLACEBO_LEDGER
    : null;

/** The server's own limit on pasted source (backend/app.py MAX_SOURCE_CHARS). */
export const MAX_SOURCE_CHARS = 50_000;

interface ValidationItem {
  type?: string;
  loc?: unknown[];
  msg?: string;
  ctx?: Record<string, unknown>;
}

/** One FastAPI validation entry as a sentence. Never echoes `input` (it can be the whole source). */
function validationSentence(item: ValidationItem): string {
  const loc = Array.isArray(item.loc) ? item.loc.filter((p) => p !== "body") : [];
  const field = loc.length ? String(loc[loc.length - 1]) : "";
  if (field === "source" && item.type === "string_too_long") {
    return `The strategy is too long — the limit is ${MAX_SOURCE_CHARS.toLocaleString("en-US")} characters.`;
  }
  if (field === "source" && item.type === "string_too_short") return "Paste a strategy first.";
  const msg = (item.msg ?? "is not valid").replace(/^Value error,\s*/i, "");
  return field ? `${field.replace(/_/g, " ")}: ${msg}` : msg;
}

/** Whatever the server sent back, as one readable sentence. */
function detailSentence(detail: unknown): string | null {
  if (typeof detail === "string") return detail.trim() || null;
  if (Array.isArray(detail) && detail.length) {
    const parts = [...new Set(detail.map((d) => validationSentence((d ?? {}) as ValidationItem)))];
    return parts.slice(0, 3).join(" · ");
  }
  return null;
}

export async function request<T>(url: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch {
    throw new ApiError(UNREACHABLE, 0);
  }
  if (!res.ok) {
    let detail: string | null = null;
    try {
      const body = await res.json();
      detail = detailSentence(body?.detail);
    } catch {
      // not JSON: a proxy page or a crash; fall through to the status line
    }
    const status = `${res.status}${res.statusText ? ` ${res.statusText}` : ""}`;
    if (!detail) {
      detail =
        res.status >= 500
          ? `The PLACEBO API hit a server error (${status}). Try again in a moment.`
          : res.status === 404
            ? "not found"
            : `The PLACEBO API refused the request (${status}).`;
    }
    throw new ApiError(detail, res.status);
  }
  try {
    return (await res.json()) as T;
  } catch {
    throw new ApiError("The PLACEBO API sent a response this page could not read.", res.status);
  }
}

export function createTrial(spec: TrialSpec): Promise<{ trial_id: string }> {
  return request("/api/trials", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(spec),
  });
}

export interface StrategyCheck {
  ok: boolean;
  errors: string[];
  asset?: string;
  timeframe?: string;
}

/** Checks a strategy-language document with the server's validator: no trial, no model calls. */
export function validateStrategy(source: string, signal?: AbortSignal): Promise<StrategyCheck> {
  return request("/api/strategies/validate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ source }),
    signal,
  });
}

export async function getTrial(id: string): Promise<TrialDetail> {
  const detail = await request<TrialDetail>(`/api/trials/${encodeURIComponent(id)}`);
  // read-time evidence travels with the report, so every report view can show it
  if (detail.report && detail.derived) detail.report.derived = detail.derived;
  return detail;
}

/** Claim on trial: decomposition, benchmarks, claimed vs measured, hidden-tries what-if. */
export function claimCheck(id: string, claim: ClaimSpec): Promise<ClaimCheck> {
  return request(`/api/trials/${encodeURIComponent(id)}/claim`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(claim),
  });
}

export async function listTrials(limit = 40): Promise<TrialListItem[]> {
  const data = await request<{ trials: TrialListItem[] }>(`/api/trials?limit=${limit}`);
  return data.trials ?? [];
}

// The launcher's examples are kept for the session and remembered between visits, so the "try" row is
// drawn on the first paint instead of arriving a moment later and pushing the editor down.
// v2: reel-style examples carry a claim; a v1 cache would drop it
const EXAMPLES_STORE = "placebo.examples.v2";
let examplesCache: ExampleStrategy[] | null = null;
let examplesPending: Promise<ExampleStrategy[]> | null = null;

function validExamples(v: unknown): ExampleStrategy[] | null {
  if (!Array.isArray(v)) return null;
  const ok = v.every(
    (e) =>
      !!e &&
      typeof e === "object" &&
      typeof (e as ExampleStrategy).id === "string" &&
      typeof (e as ExampleStrategy).title === "string" &&
      typeof (e as ExampleStrategy).format === "string" &&
      typeof (e as ExampleStrategy).source === "string",
  );
  return ok ? (v as ExampleStrategy[]) : null;
}

/** Examples available without waiting: this session's answer, else the last visit's (or none). */
export function knownExamples(): ExampleStrategy[] {
  if (examplesCache) return examplesCache;
  try {
    return validExamples(JSON.parse(localStorage.getItem(EXAMPLES_STORE) || "null")) ?? [];
  } catch {
    return [];
  }
}

export function getExamples(): Promise<ExampleStrategy[]> {
  if (!examplesPending) {
    examplesPending = request<{ examples: ExampleStrategy[] }>("/api/examples")
      .then((data) => {
        const list = validExamples(data.examples) ?? [];
        examplesCache = list;
        try {
          localStorage.setItem(EXAMPLES_STORE, JSON.stringify(list));
        } catch {
          // storage full or blocked: the next visit simply fetches again
        }
        return list;
      })
      .finally(() => {
        examplesPending = null;
      });
  }
  return examplesPending;
}

export function getScoreboard(): Promise<ScoreboardData> {
  return request("/api/scoreboard");
}

export function getHealth(): Promise<HealthData> {
  return request("/api/health");
}

// ----------------------------------------------------------------------------- Strategy Doctor
export function startDoctor(trialId: string): Promise<{ job_id: string; already_running?: boolean }> {
  return request(`/api/trials/${encodeURIComponent(trialId)}/doctor`, { method: "POST" });
}

export function getJob(jobId: string): Promise<JobInfo> {
  return request(`/api/jobs/${encodeURIComponent(jobId)}`);
}

export async function listTrialJobs(trialId: string): Promise<Array<{ id: string; kind: string; status: string; created_at: string }>> {
  const data = await request<{ jobs: Array<{ id: string; kind: string; status: string; created_at: string }> }>(
    `/api/trials/${encodeURIComponent(trialId)}/jobs`,
  );
  return data.jobs ?? [];
}

/** Put a strategy-language strategy (e.g. a Doctor treatment) on a full trial in the same lineage. */
export function trialFromStrategy(
  strategy: Record<string, unknown>,
  parentTrialId: string | null,
  opts: { fee_bps?: number; slippage_bps?: number; public?: boolean; manifest?: Record<string, unknown> | null } = {},
): Promise<{ trial_id: string }> {
  return createTrial({
    source: JSON.stringify(strategy),
    format: "dsl",
    asset: String(strategy.asset ?? "BTCUSDT"),
    timeframe: String(strategy.timeframe ?? "1h"),
    fee_bps: opts.fee_bps ?? 10,
    slippage_bps: opts.slippage_bps ?? 5,
    public: opts.public ?? false,
    parent_trial_id: parentTrialId,
    manifest: opts.manifest ?? null,
  });
}

export function getLibrary(): Promise<LibraryData> {
  return request("/api/library");
}

// ----------------------------------------------------------------------------- paper forward trials
export async function enrollForward(trialId: string): Promise<ForwardRun> {
  const data = await request<{ run: ForwardRun }>(`/api/trials/${encodeURIComponent(trialId)}/enroll`, {
    method: "POST",
  });
  return data.run;
}

export async function getTrialForward(trialId: string): Promise<ForwardRun | null> {
  const data = await request<{ run: ForwardRun | null }>(`/api/trials/${encodeURIComponent(trialId)}/forward`);
  return data.run ?? null;
}

export function getForwardBoard(): Promise<ForwardBoard> {
  return request("/api/forward");
}

export async function getForwardRun(runId: string): Promise<ForwardRun> {
  const data = await request<{ run: ForwardRun }>(`/api/forward/${encodeURIComponent(runId)}`);
  return data.run;
}

// ----------------------------------------------------------------------------- "If I invest $X"
export function getDosage(
  trialId: string,
  body: { capital: number; horizon_days: number; max_drawdown_pct: number },
): Promise<DosageResult> {
  return request(`/api/trials/${encodeURIComponent(trialId)}/dosage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export interface RecordedEvent {
  seq: number;
  type: string;
  payload: Record<string, unknown>;
  ts: number;
}

/** Every stored event of a finished trial. The SSE endpoint replays history and closes for
 *  finished trials, so a plain fetch of the stream body returns the whole recording. */
export async function getRecordedEvents(id: string): Promise<RecordedEvent[]> {
  let res: Response;
  try {
    res = await fetch(`/api/trials/${encodeURIComponent(id)}/events`, {
      headers: { Accept: "text/event-stream" },
    });
  } catch {
    throw new ApiError(UNREACHABLE, 0);
  }
  if (!res.ok) {
    throw new ApiError(
      res.status === 404 ? "trial not found" : `The PLACEBO API could not replay this trial (${res.status}).`,
      res.status,
    );
  }
  const text = await res.text();
  const out: RecordedEvent[] = [];
  for (const frame of text.split(/\n\n+/)) {
    const data = frame
      .split("\n")
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).trimStart())
      .join("\n");
    if (!data) continue;
    try {
      const ev = JSON.parse(data) as RecordedEvent;
      if (ev && typeof ev.type === "string") out.push(ev);
    } catch {
      /* skip malformed frame */
    }
  }
  return out.sort((a, b) => a.seq - b.seq);
}

/** Real verdicts for the home page: one stored run per verdict, replayed from its own events. */
/** The home page's real trials: a run per verdict with its figures, claims from posts, ledger totals. */
export async function getShowcase(): Promise<HomeShowcase> {
  const data = await request<Partial<HomeShowcase>>("/api/showcase");
  return {
    runs: Array.isArray(data.runs) ? data.runs : [],
    claims: Array.isArray(data.claims) ? data.claims : [],
    totals: data.totals ?? null,
  };
}
