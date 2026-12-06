"use client";

import { AlertTriangle, CheckCircle2, Clock, Cpu } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatTime, secondsUntil, useNow } from "@/lib/use-now";
import { cn } from "@/lib/utils";
import {
  DIRECTIONS,
  PHASE_OF,
  VEHICLE_TYPES,
  type Direction,
  type Junction,
  type Phase,
  type SignalColor,
  type VehicleType,
} from "@/lib/types";
import { SignalHead } from "./signal-head";
import { ControllerBadge, ModeBadge } from "./status-badges";

const PHASE_LABEL: Record<Phase, string> = { NORTH_SOUTH: "N–S", EAST_WEST: "E–W" };
const TYPE_SHORT: Record<VehicleType, string> = { EMERGENCY: "EMG", TRUCK: "TRK", FORKLIFT: "FRK", EMPLOYEE_VEHICLE: "EMP" };

/** Both phases non-RED at once (desired or actual). The backend makes this impossible; shown as a live check. */
function conflict(colors: Array<[Direction, SignalColor | null]>): boolean {
  const active = new Set(colors.filter(([, c]) => c !== null && c !== "RED").map(([d]) => PHASE_OF[d]));
  return active.size > 1;
}

function Approach({ junction, direction }: { junction: Junction; direction: Direction }) {
  const signal = junction.signals[direction];
  const queue = junction.queues[direction];
  return (
    <div className="flex items-center gap-3 rounded-lg border border-white/10 bg-card/60 p-2.5" data-testid={`approach-${direction}`}>
      <SignalHead direction={direction} desired={signal.desired} actual={signal.actual} />
      <div className="min-w-0 space-y-1">
        <div className="font-mono text-xs font-semibold tracking-wider">{direction}</div>
        <div className="font-mono text-2xl leading-none font-bold" data-testid={`queue-${direction}`}>
          {queue.total}
          <span className="ml-1 text-xs font-normal text-muted-foreground">waiting</span>
        </div>
        <div className="flex flex-wrap gap-1">
          {VEHICLE_TYPES.filter((t) => queue.by_type[t] > 0).map((t) => (
            <span
              key={t}
              className={cn(
                "rounded px-1 font-mono text-[10px]",
                t === "EMERGENCY" ? "bg-red-500/20 text-red-300" : "bg-white/10 text-muted-foreground",
              )}
            >
              {TYPE_SHORT[t]} {queue.by_type[t]}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

export function IntersectionView({ junction }: { junction: Junction }) {
  const now = useNow();
  const { aspect, controller } = junction;
  const desiredConflict = conflict(DIRECTIONS.map((d) => [d, junction.signals[d].desired]));
  const actualConflict = conflict(DIRECTIONS.map((d) => [d, junction.signals[d].actual]));
  const inTransition = junction.target_phase !== aspect.phase || aspect.stage !== "GREEN";
  const nextIn = secondsUntil(junction.next_evaluation_at, now);
  const pending = controller.pending_command;
  const manualLeft = secondsUntil(junction.manual?.expires_at, now);

  return (
    <Card data-testid="intersection">
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
        <CardTitle className="flex items-center gap-2">
          {junction.name}
          <span className="font-mono text-xs font-normal text-muted-foreground">
            {junction.id} · v{junction.version}
          </span>
        </CardTitle>
        <div className="flex items-center gap-2">
          <ModeBadge mode={junction.mode} />
          <ControllerBadge status={controller.status} />
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        {junction.degraded_reason && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-200"
          >
            <AlertTriangle className="mt-0.5 size-4 shrink-0" />
            <div>
              <div className="font-semibold">Fail-safe: holding ALL_RED</div>
              <div className="font-mono text-xs">{junction.degraded_reason}</div>
            </div>
          </div>
        )}

        {/* Intersection layout: N on top, S at the bottom, W left, E right. */}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3 sm:grid-rows-3">
          <div className="sm:col-start-2 sm:row-start-1">
            <Approach junction={junction} direction="NORTH" />
          </div>
          <div className="sm:col-start-1 sm:row-start-2">
            <Approach junction={junction} direction="WEST" />
          </div>
          <div
            className="flex flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-white/15 p-3 text-center sm:col-start-2 sm:row-start-2"
            data-testid="aspect"
            data-stage={aspect.stage}
            data-phase={aspect.phase ?? ""}
          >
            <div
              className={cn(
                "font-mono text-lg font-bold",
                aspect.stage === "GREEN" && "text-emerald-300",
                aspect.stage === "YELLOW" && "text-amber-300",
                aspect.stage === "ALL_RED" && "text-red-300",
              )}
            >
              {aspect.stage === "ALL_RED" ? "ALL RED" : `${aspect.stage} ${PHASE_LABEL[aspect.phase!]}`}
            </div>
            <div className="font-mono text-xs text-muted-foreground">
              {inTransition ? (
                <>→ target {junction.target_phase ? PHASE_LABEL[junction.target_phase] : "ALL RED (hold)"}</>
              ) : (
                <>at rest</>
              )}
            </div>
            {nextIn !== null && (
              <div className="flex items-center gap-1 font-mono text-[11px] text-muted-foreground">
                <Clock className="size-3" /> next check {nextIn}s
              </div>
            )}
          </div>
          <div className="sm:col-start-3 sm:row-start-2">
            <Approach junction={junction} direction="EAST" />
          </div>
          <div className="sm:col-start-2 sm:row-start-3">
            <Approach junction={junction} direction="SOUTH" />
          </div>
        </div>

        <div className="grid gap-2 text-sm sm:grid-cols-2">
          <div
            className={cn(
              "flex items-center gap-2 rounded-lg border p-2",
              desiredConflict || actualConflict
                ? "border-red-500/50 bg-red-500/10 text-red-300"
                : "border-emerald-500/30 bg-emerald-500/5 text-emerald-300",
            )}
            data-testid="conflict-check"
            data-conflict={desiredConflict || actualConflict}
          >
            {desiredConflict || actualConflict ? <AlertTriangle className="size-4" /> : <CheckCircle2 className="size-4" />}
            {desiredConflict || actualConflict ? "CONFLICTING GREENS DETECTED" : "No conflicting greens (desired & actual)"}
          </div>
          <div className="flex items-center gap-2 rounded-lg border border-white/10 p-2 text-muted-foreground" data-testid="pending-command">
            <Cpu className="size-4 shrink-0" />
            {pending ? (
              <span className="font-mono text-xs">
                Command {pending.id.slice(0, 8)} awaiting PLC ·{" "}
                {pending.response_received_at ? "response received" : `timeout in ${secondsUntil(pending.timeout_at, now)}s`}
              </span>
            ) : (
              <span className="text-xs">No controller command pending</span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap gap-x-4 gap-y-1 font-mono text-[11px] text-muted-foreground">
          {junction.manual && (
            <span className="text-sky-300">
              Manual {PHASE_LABEL[junction.manual.phase]} · expires in {manualLeft}s
            </span>
          )}
          <span>aspect since {formatTime(aspect.since)}</span>
          <span>
            min green {junction.config.min_green_seconds}s · yellow {junction.config.yellow_seconds}s · all-red{" "}
            {junction.config.all_red_seconds}s · starvation {junction.config.starvation_threshold_seconds}s · PLC timeout{" "}
            {junction.config.command_timeout_seconds}s
          </span>
        </div>
      </CardContent>
    </Card>
  );
}
