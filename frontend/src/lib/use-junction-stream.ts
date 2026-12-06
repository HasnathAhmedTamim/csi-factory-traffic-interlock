"use client";

import { useEffect, useState } from "react";
import { api } from "./api";
import type { Junction } from "./types";

export type StreamStatus = "connecting" | "live" | "reconnecting" | "removed";

interface StreamState {
  junctionId: string | null;
  junction: Junction | null;
  status: StreamStatus;
}

const RETRY_MS = 3_000;

/**
 * Live junction state over Server-Sent Events (GET /api/junctions/:id/stream).
 * EventSource reconnects by itself after network errors; if the server refuses the connection
 * (e.g. backend restarting) we retry. Updates with an older version are ignored.
 */
export function useJunctionStream(junctionId: string | null) {
  const [state, setState] = useState<StreamState>({ junctionId: null, junction: null, status: "connecting" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!junctionId) return;
    let retry: ReturnType<typeof setTimeout> | null = null;
    const source = new EventSource(api.streamUrl(junctionId));

    source.addEventListener("junction", (event) => {
      const next = JSON.parse((event as MessageEvent<string>).data) as Junction;
      setState((prev) =>
        prev.junctionId === junctionId && prev.junction && prev.junction.version > next.version
          ? prev // never go back to an older version
          : { junctionId, junction: next, status: "live" },
      );
    });
    source.addEventListener("junction_removed", () => {
      setState({ junctionId, junction: null, status: "removed" });
      source.close();
    });
    source.onerror = () => {
      setState((prev) => ({
        junctionId,
        junction: prev.junctionId === junctionId ? prev.junction : null,
        status: "reconnecting",
      }));
      if (source.readyState === EventSource.CLOSED) {
        retry = setTimeout(() => setAttempt((n) => n + 1), RETRY_MS);
      }
    };

    return () => {
      source.close();
      if (retry) clearTimeout(retry);
    };
  }, [junctionId, attempt]);

  // State from a previously selected junction is never shown for the current one.
  const current = state.junctionId === junctionId;
  return {
    junction: current ? state.junction : null,
    status: current ? state.status : ("connecting" as StreamStatus),
  };
}
