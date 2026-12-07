"use client";

import { Cpu, Gauge, Network, Users, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { DIRECTIONS, type Junction, type JunctionSummary } from "@/lib/types";
import { formatTime } from "@/lib/use-now";
import { ControllerBadge, ModeBadge } from "../intersection/status-badges";

function Stat({
  icon: Icon,
  label,
  value,
  detail,
  tone,
  testId,
}: {
  icon: LucideIcon;
  label: string;
  value: ReactNode;
  detail: ReactNode;
  tone?: "stop" | "caution";
  testId: string;
}) {
  return (
    <div
      data-testid={testId}
      className={cn(
        "flex flex-col gap-2 rounded-xl border bg-card p-4",
        tone === "stop" && "border-stop-500/50 bg-stop-500/[0.06]",
        tone === "caution" && "border-caution-500/50 bg-caution-500/[0.06]",
      )}
    >
      <div className="flex items-center justify-between text-xs tracking-wider text-muted-foreground uppercase">
        {label}
        <Icon className="size-4" />
      </div>
      <div className="min-h-8 font-mono text-2xl leading-8 font-semibold">{value}</div>
      <div className="text-xs leading-snug text-muted-foreground">{detail}</div>
    </div>
  );
}

/** Headline figures. Selected-junction values are live (SSE); totals come from the junction list. */
export function OverviewStats({
  junction,
  junctions,
  listedAt,
}: {
  junction: Junction;
  junctions: JunctionSummary[];
  listedAt: number | null;
}) {
  const activeApproaches = DIRECTIONS.filter((d) => junction.queues[d].total > 0).length;
  const waitingHere = DIRECTIONS.reduce((sum, d) => sum + junction.queues[d].total, 0);
  const waitingAll = junctions.reduce((sum, j) => sum + (j.id === junction.id ? waitingHere : j.waiting_vehicles), 0);
  const attention = junctions.filter((j) => j.mode === "DEGRADED" || j.mode === "EMERGENCY").length;
  const pending = junction.controller.pending_command;

  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <Stat
        testId="stat-junctions"
        icon={Network}
        label="Total junctions"
        value={junctions.length}
        tone={attention > 0 ? "caution" : undefined}
        detail={
          <>
            {attention > 0 ? `${attention} in DEGRADED or EMERGENCY` : "None in DEGRADED or EMERGENCY"}
            {listedAt && <> · list as of {formatTime(new Date(listedAt).toISOString())}</>}
          </>
        }
      />
      <Stat
        testId="stat-queues"
        icon={Users}
        label="Active vehicle queues"
        value={
          <>
            {activeApproaches}
            <span className="text-base text-muted-foreground"> / 4 approaches</span>
          </>
        }
        detail={`${waitingHere} vehicle${waitingHere === 1 ? "" : "s"} waiting here · ${waitingAll} across all junctions`}
      />
      <Stat
        testId="stat-mode"
        icon={Gauge}
        label="Operating mode"
        value={<ModeBadge mode={junction.mode} testId="stat-mode-badge" />}
        tone={junction.mode === "EMERGENCY" ? "stop" : junction.mode === "DEGRADED" ? "caution" : undefined}
        detail={
          junction.degraded_reason ??
          (junction.manual
            ? `Manual GREEN ${junction.manual.phase.replace("_", "–")}`
            : junction.mode === "EMERGENCY"
              ? "Emergency vehicle being served"
              : "Scheduling by queue priority")
        }
      />
      <Stat
        testId="stat-controller"
        icon={Cpu}
        label="Controller"
        value={<ControllerBadge status={junction.controller.status} testId="stat-controller-badge" />}
        tone={junction.controller.status === "OFFLINE" ? "stop" : junction.controller.status === "UNKNOWN" ? "caution" : undefined}
        detail={pending ? `Command ${pending.id.slice(0, 8)} awaiting acknowledgement` : "No command awaiting acknowledgement"}
      />
    </div>
  );
}
