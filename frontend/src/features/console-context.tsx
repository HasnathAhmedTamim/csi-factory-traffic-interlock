"use client";

import { createContext, useContext, useEffect, type ReactNode } from "react";
import { useBackendHealth, type HealthStatus } from "@/components/layout/backend-status";
import type { Junction, JunctionSummary } from "@/lib/types";
import { useJunctionStream, type StreamStatus } from "@/lib/use-junction-stream";
import { useAction } from "./controls/use-action";
import { useJunctions } from "./junctions/use-junctions";

interface ConsoleState {
  junctions: JunctionSummary[] | null;
  listError: string | null;
  listedAt: number | null;
  selectedId: string | null;
  select: (id: string) => void;
  refresh: (select?: string) => Promise<void>;
  /** Live state of the selected junction (SSE); null until the first message arrives. */
  junction: Junction | null;
  streamStatus: StreamStatus;
  health: HealthStatus;
  action: ReturnType<typeof useAction>;
}

const ConsoleContext = createContext<ConsoleState | null>(null);

/**
 * Shared operator-console state. It lives in the root layout, so the one SSE connection, the
 * junction list and the health check survive navigation between pages.
 */
export function ConsoleProvider({ children }: { children: ReactNode }) {
  const { junctions, selectedId, select, refresh, error, listedAt } = useJunctions();
  const { junction, status } = useJunctionStream(selectedId);
  const health = useBackendHealth();
  const action = useAction();

  // Keep the list's mode labels current when the live junction changes mode.
  const liveMode = junction?.mode;
  useEffect(() => {
    if (liveMode) void refresh();
  }, [liveMode, refresh]);

  return (
    <ConsoleContext.Provider
      value={{
        junctions,
        listError: error,
        listedAt,
        selectedId,
        select,
        refresh,
        junction,
        streamStatus: status,
        health,
        action,
      }}
    >
      {children}
    </ConsoleContext.Provider>
  );
}

export function useConsole(): ConsoleState {
  const value = useContext(ConsoleContext);
  if (!value) throw new Error("useConsole must be used inside <ConsoleProvider>");
  return value;
}
