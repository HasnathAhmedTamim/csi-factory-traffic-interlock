"use client";

import { Hourglass } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DIRECTIONS, VEHICLE_TYPES, type Junction, type VehicleType } from "@/lib/types";
import { useNow } from "@/lib/use-now";
import { cn } from "@/lib/utils";

/** Type priority as documented by the backend: EMERGENCY pre-empts; then TRUCK > FORKLIFT > EMPLOYEE_VEHICLE. */
const PRIORITY: Record<VehicleType, { rank: number; label: string; style: string }> = {
  EMERGENCY: { rank: 1, label: "P1 · pre-empts", style: "bg-stop-500/20 text-stop-200 ring-stop-500/40" },
  TRUCK: { rank: 2, label: "P2", style: "bg-caution-500/15 text-caution-200 ring-caution-500/30" },
  FORKLIFT: { rank: 3, label: "P3", style: "bg-info-500/15 text-info-200 ring-info-500/30" },
  EMPLOYEE_VEHICLE: { rank: 4, label: "P4", style: "bg-foreground/5 text-muted-foreground ring-foreground/10" },
};

function formatWait(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
}

const waitSeconds = (iso: string, now: number) => Math.max(0, Math.floor((now - Date.parse(iso)) / 1000));

export function PriorityBadge({ type }: { type: VehicleType }) {
  const p = PRIORITY[type];
  return <span className={cn("rounded px-1.5 py-0.5 font-mono text-[11px] ring-1", p.style)}>{p.label}</span>;
}

/**
 * Waiting vehicles of the selected junction, from the live junction state. The backend's priority
 * score is not exposed by the API, so only the documented type priority and real waiting times are shown.
 */
export function VehicleQueuePanel({ junction, compact = false }: { junction: Junction; compact?: boolean }) {
  const now = useNow(1_000);
  const starvation = junction.config.starvation_threshold_seconds;
  const total = DIRECTIONS.reduce((sum, d) => sum + junction.queues[d].total, 0);
  const vehicles = [...junction.waiting].sort(
    (a, b) => PRIORITY[a.vehicle_type].rank - PRIORITY[b.vehicle_type].rank || Date.parse(a.arrived_at) - Date.parse(b.arrived_at),
  );

  return (
    <Card data-testid="vehicle-queues">
      <CardHeader>
        <CardTitle>Vehicle queues</CardTitle>
        <CardDescription>
          {total} waiting · sorted by type priority, then arrival · starvation threshold {starvation}s
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className={cn("grid grid-cols-2 gap-2", !compact && "xl:grid-cols-4")}>
          {DIRECTIONS.map((d) => {
            const q = junction.queues[d];
            const oldest = q.oldest_arrived_at ? waitSeconds(q.oldest_arrived_at, now) : null;
            const starving = oldest !== null && oldest >= starvation;
            return (
              <div key={d} className={cn("rounded-lg border p-3", q.total > 0 && "border-primary/30 bg-primary/[0.04]")}>
                <div className="flex items-baseline justify-between">
                  <span className="font-mono text-xs font-semibold tracking-wider">{d}</span>
                  <span className="font-mono text-xl font-bold">{q.total}</span>
                </div>
                <div className="mt-1 flex min-h-5 flex-wrap gap-1">
                  {VEHICLE_TYPES.filter((t) => q.by_type[t] > 0).map((t) => (
                    <span key={t} className={cn("rounded px-1.5 py-0.5 font-mono text-[11px] ring-1", PRIORITY[t].style)}>
                      {t === "EMPLOYEE_VEHICLE" ? "EMPLOYEE" : t} {q.by_type[t]}
                    </span>
                  ))}
                </div>
                <div className={cn("mt-1.5 flex items-center gap-1 font-mono text-[11px]", starving ? "text-caution-300" : "text-muted-foreground")}>
                  <Hourglass className="size-3" />
                  {oldest === null ? "no wait" : `oldest ${formatWait(oldest)}${starving ? " · over starvation threshold" : ""}`}
                </div>
              </div>
            );
          })}
        </div>

        {!compact && (
          <div className="max-h-[420px] overflow-auto rounded-lg border">
            <table className="w-full text-left text-[13px]">
              <thead className="sticky top-0 bg-card text-xs tracking-wide text-muted-foreground uppercase">
                <tr className="border-b">
                  <th className="px-3 py-2 font-medium">Vehicle</th>
                  <th className="px-3 py-2 font-medium">Type</th>
                  <th className="px-3 py-2 font-medium">Direction</th>
                  <th className="px-3 py-2 font-medium">Priority</th>
                  <th className="px-3 py-2 text-right font-medium">Waiting</th>
                </tr>
              </thead>
              <tbody>
                {vehicles.map((v) => {
                  const wait = waitSeconds(v.arrived_at, now);
                  return (
                    <tr key={v.vehicle_id} className="border-t border-foreground/5 odd:bg-foreground/[0.02]" data-testid="waiting-vehicle">
                      <td className="px-3 py-1.5 font-mono text-xs">{v.vehicle_id}</td>
                      <td className="px-3 py-1.5 font-mono text-xs">{v.vehicle_type}</td>
                      <td className="px-3 py-1.5 font-mono text-xs">{v.direction}</td>
                      <td className="px-3 py-1.5">
                        <PriorityBadge type={v.vehicle_type} />
                      </td>
                      <td className={cn("px-3 py-1.5 text-right font-mono text-xs", wait >= starvation && "text-caution-300")}>
                        {formatWait(wait)}
                      </td>
                    </tr>
                  );
                })}
                {vehicles.length === 0 && (
                  <tr>
                    <td colSpan={5} className="px-3 py-8 text-center text-muted-foreground">
                      No vehicles waiting at this junction.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
            {vehicles.length < total && (
              <p className="border-t px-3 py-2 text-xs text-muted-foreground">
                Showing the {vehicles.length} oldest of {total} waiting vehicles (the API lists at most {vehicles.length}).
              </p>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
