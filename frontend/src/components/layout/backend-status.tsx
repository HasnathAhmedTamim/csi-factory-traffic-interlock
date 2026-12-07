"use client";

import { useEffect, useState } from "react";
import { API_URL, fetchHealth } from "@/lib/api";
import { cn } from "@/lib/utils";

export type HealthStatus = "checking" | "ok" | "db-down" | "unreachable";

const POLL_INTERVAL_MS = 10_000;

const LABELS: Record<HealthStatus, string> = {
  checking: "Checking backend…",
  ok: "Backend online · DB up",
  "db-down": "Backend online · DB down",
  unreachable: "Backend unreachable",
};

/** Polls GET /api/health: whether the API and its database are reachable. */
export function useBackendHealth(): HealthStatus {
  const [status, setStatus] = useState<HealthStatus>("checking");

  useEffect(() => {
    let active = true;
    const check = async () => {
      try {
        const health = await fetchHealth();
        if (active) setStatus(health.database === "up" ? "ok" : "db-down");
      } catch {
        if (active) setStatus("unreachable");
      }
    };
    void check();
    const timer = setInterval(check, POLL_INTERVAL_MS);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);

  return status;
}

export function BackendStatus({ status }: { status: HealthStatus }) {
  return (
    <div role="status" title={API_URL} className="flex items-center gap-2 font-mono text-xs whitespace-nowrap">
      <span
        aria-hidden
        className={cn(
          "size-2.5 rounded-full",
          status === "ok" && "bg-go-500",
          status === "db-down" && "bg-caution-500",
          status === "unreachable" && "bg-stop-500",
          status === "checking" && "animate-pulse bg-muted-foreground",
        )}
      />
      {LABELS[status]}
    </div>
  );
}
