import { Router, type Response } from "express";
import { AppError } from "../../../shared/presentation/errors.js";
import type { JunctionChangeBus } from "../application/junction-change-bus.js";

export interface StreamSource {
  /** Current junction state as sent to clients (with its version), or null if it does not exist. */
  snapshot(junctionId: string): Promise<{ version: number; body: unknown } | null>;
  /** Cheap version read, used to notice changes made by other backend instances. */
  version(junctionId: string): Promise<number | null>;
}

export interface StreamOptions {
  /** Bursts of notifications within this window cause a single re-read. */
  debounceMs?: number;
  /** Version polling interval (cross-instance safety net). */
  pollMs?: number;
  /** Comment line sent to keep proxies from closing an idle connection. */
  heartbeatMs?: number;
}

function send(res: Response, event: string, data: unknown): void {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

/**
 * GET /api/junctions/:id/stream (Server-Sent Events).
 * Sends `junction` with the full state immediately and after every change; `junction_removed` if
 * the junction disappears (not named `error`: EventSource uses that name for connection failures).
 * The client reconnects automatically (EventSource) after `retry` ms.
 */
export function streamRouter(bus: JunctionChangeBus, source: StreamSource, options: StreamOptions = {}): Router {
  const { debounceMs = 150, pollMs = 3_000, heartbeatMs = 15_000 } = options;
  const router = Router();

  router.get("/junctions/:id/stream", async (req, res) => {
    const junctionId = req.params.id;
    const first = await source.snapshot(junctionId);
    if (!first) throw new AppError(404, "JUNCTION_NOT_FOUND", `Junction ${junctionId} does not exist`);

    res.status(200).set({
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.flushHeaders();
    res.write("retry: 3000\n\n");
    send(res, "junction", first.body);

    let lastVersion = first.version;
    let closed = false;
    let inFlight = false;
    let again = false;
    let debounce: NodeJS.Timeout | null = null;

    // Re-read and push if the version moved; overlapping requests collapse into one follow-up read.
    const refresh = async (): Promise<void> => {
      if (closed) return;
      if (inFlight) {
        again = true;
        return;
      }
      inFlight = true;
      try {
        const snap = await source.snapshot(junctionId);
        if (closed) return;
        if (!snap) {
          send(res, "junction_removed", { code: "JUNCTION_NOT_FOUND" });
          res.end();
          return;
        }
        if (snap.version !== lastVersion) {
          lastVersion = snap.version;
          send(res, "junction", snap.body);
        }
      } catch {
        // Transient database error: the next notification or poll retries.
      } finally {
        inFlight = false;
        if (again && !closed) {
          again = false;
          void refresh();
        }
      }
    };

    const unsubscribe = bus.subscribe(junctionId, () => {
      if (debounce) clearTimeout(debounce);
      debounce = setTimeout(() => void refresh(), debounceMs);
    });
    const poll = setInterval(async () => {
      try {
        const version = await source.version(junctionId);
        if (version !== null && version !== lastVersion) void refresh();
      } catch {
        // ignore; retried on the next tick
      }
    }, pollMs);
    const heartbeat = setInterval(() => res.write(": ping\n\n"), heartbeatMs);

    req.on("close", () => {
      closed = true;
      unsubscribe();
      if (debounce) clearTimeout(debounce);
      clearInterval(poll);
      clearInterval(heartbeat);
    });
  });

  return router;
}
