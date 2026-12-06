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

export async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      ...init,
      headers: { "Content-Type": "application/json", ...init?.headers },
      cache: "no-store",
    });
  } catch {
    throw new ApiError(0, "BACKEND_UNREACHABLE", `Cannot reach the backend at ${API_URL}`);
  }

  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const err = (body as { error?: { code?: string; message?: string; details?: unknown } } | null)?.error;
    throw new ApiError(res.status, err?.code ?? "HTTP_ERROR", err?.message ?? `Request failed (${res.status})`, err?.details);
  }
  return body as T;
}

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
