import type {
  HistoryPage,
  Junction,
  JunctionSummary,
  OperatorCommandBody,
  PlcMode,
  TelemetryEventBody,
} from "./types";

/** Base URL of the backend API, configured via NEXT_PUBLIC_API_URL. */
export const API_URL = (process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000").replace(/\/$/, "");

/** Error returned by the backend ({ error: { code, message, details } }) or a network failure. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export interface ApiResult<T> {
  ok: boolean;
  /** HTTP status; 0 when the backend could not be reached. */
  status: number;
  data: T | null;
  error: ApiError | null;
  ms: number;
}

/** Performs a request and never throws: used where every outcome is shown (e.g. the stress test). */
export async function apiCall<T>(path: string, init?: RequestInit): Promise<ApiResult<T>> {
  const start = performance.now();
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      ...init,
      headers: { "Content-Type": "application/json", ...init?.headers },
      cache: "no-store",
    });
  } catch {
    const error = new ApiError(0, "BACKEND_UNREACHABLE", `Cannot reach the backend at ${API_URL}`);
    return { ok: false, status: 0, data: null, error, ms: performance.now() - start };
  }
  const body: unknown = await res.json().catch(() => null);
  const ms = performance.now() - start;
  if (!res.ok) {
    const err = (body as { error?: { code?: string; message?: string; details?: unknown } } | null)?.error;
    const error = new ApiError(res.status, err?.code ?? "HTTP_ERROR", err?.message ?? `Request failed (${res.status})`, err?.details);
    return { ok: false, status: res.status, data: null, error, ms };
  }
  return { ok: true, status: res.status, data: body as T, error: null, ms };
}

/** Performs a request and throws ApiError on failure. */
export async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const result = await apiCall<T>(path, init);
  if (!result.ok) throw result.error!;
  return result.data as T;
}

const post = (body: unknown): RequestInit => ({ method: "POST", body: JSON.stringify(body) });
const junctionPath = (id: string) => `/api/junctions/${encodeURIComponent(id)}`;

export interface HealthResponse {
  status: "ok" | "degraded";
  database: "up" | "down";
}

/** Health endpoint returns 503 with a body when the DB is down, so read it without throwing. */
export async function fetchHealth(): Promise<HealthResponse> {
  try {
    return await apiFetch<HealthResponse>("/api/health");
  } catch (error) {
    if (error instanceof ApiError && error.status === 503) {
      return { status: "degraded", database: "down" };
    }
    throw error;
  }
}

export const api = {
  listJunctions: () => apiFetch<{ items: JunctionSummary[] }>("/api/junctions").then((r) => r.items),
  getJunction: (id: string) => apiFetch<Junction>(junctionPath(id)),
  createJunction: (body: {
    id: string;
    name: string;
    min_green_seconds?: number;
    starvation_threshold_seconds?: number;
    manual_override_seconds?: number;
    command_timeout_seconds?: number;
  }) => apiFetch<Junction>("/api/junctions", post(body)),
  history: (id: string, filters: { eventType?: string; direction?: string; mode?: string; beforeId?: string; limit?: number }) => {
    const q = new URLSearchParams();
    if (filters.eventType) q.set("event_type", filters.eventType);
    if (filters.direction) q.set("direction", filters.direction);
    if (filters.mode) q.set("mode", filters.mode);
    if (filters.beforeId) q.set("before_id", filters.beforeId);
    q.set("limit", String(filters.limit ?? 50));
    return apiFetch<HistoryPage>(`${junctionPath(id)}/history?${q}`);
  },
  telemetry: (event: TelemetryEventBody) =>
    apiCall<{ event_id: string; duplicate: boolean; outcome: string; note: string | null }>("/api/telemetry/events", post(event)),
  command: (id: string, body: OperatorCommandBody) =>
    apiCall<{ command_id: string; status: string; note: string; replayed: boolean }>(`${junctionPath(id)}/commands`, post(body)),
  controllerResponse: (body: { command_id: string; junction_id?: string; status: "ACK" | "NACK" | "OFFLINE"; delay_ms?: number }) =>
    apiCall<{ applied?: boolean; ignored?: string; message?: string; scheduled?: boolean }>("/api/controller/ack", post(body)),
  plcMode: (id: string) => apiFetch<{ junction_id: string; mode: PlcMode }>(`/api/controller/simulation/${encodeURIComponent(id)}`),
  setPlcMode: (id: string, mode: PlcMode) =>
    apiFetch<{ junction_id: string; mode: PlcMode }>(`/api/controller/simulation/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify({ mode }),
    }),
  streamUrl: (id: string) => `${API_URL}${junctionPath(id)}/stream`,
};
