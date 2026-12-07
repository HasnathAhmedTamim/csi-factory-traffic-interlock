"use client";

import { AlertTriangle, CheckCircle2, Clock, Cpu, ShieldCheck, Siren } from "lucide-react";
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

/** The aspect the controller has actually confirmed, derived from the actual signals (never from desired). */
function actualAspect(junction: Junction): string {
  const actual = DIRECTIONS.map((d) => junction.signals[d].actual);
  if (actual.some((c) => c === null)) return "NOT VERIFIED";
  const lit = DIRECTIONS.filter((d) => junction.signals[d].actual !== "RED");
  if (lit.length === 0) return "ALL RED";
  return `${junction.signals[lit[0]!].actual} ${PHASE_LABEL[PHASE_OF[lit[0]!]]}`;
}

function Approach({ junction, direction }: { junction: Junction; direction: Direction }) {
  const signal = junction.signals[direction];
  const queue = junction.queues[direction];
  return (
    <div
      className={cn(
        "space-y-2 rounded-lg border bg-background/40 p-3",
        signal.desired === "GREEN" && "border-go-500/50",
        signal.desired === "YELLOW" && "border-caution-500/50",
      )}
      data-testid={`approach-${direction}`}
    >
      <div className="flex items-baseline justify-between gap-2">
        <span className="font-mono text-sm font-semibold tracking-wider">{direction}</span>
        <span className="font-mono text-2xl leading-none font-bold" data-testid={`queue-${direction}`}>
          {queue.total}
          <span className="ml-1 text-xs font-normal text-muted-foreground">waiting</span>
        </span>
      </div>
      <SignalHead direction={direction} desired={signal.desired} actual={signal.actual} />
      <div className="flex min-h-5 flex-wrap gap-1">
        {VEHICLE_TYPES.filter((t) => queue.by_type[t] > 0).map((t) => (
          <span
            key={t}
            title={t}
            className={cn(
              "rounded px-1.5 py-0.5 font-mono text-[11px]",
              t === "EMERGENCY" ? "bg-stop-500/25 font-semibold text-stop-200" : "bg-white/10 text-muted-foreground",
            )}
          >
            {TYPE_SHORT[t]} {queue.by_type[t]}
          </span>
        ))}
      </div>
    </div>
  );
}

/** Configured minimum for the current stage; the backend also waits for the PLC before advancing. */
function stageMinimum(junction: Junction): number {
  const { stage } = junction.aspect;
  if (stage === "YELLOW") return junction.config.yellow_seconds;
  if (stage === "ALL_RED") return junction.config.all_red_seconds;
  return junction.config.min_green_seconds;
}

type Safety = { label: string; detail: string; tone: "go" | "caution" | "stop" };

function safetyState(junction: Junction, conflictDetected: boolean): Safety {
  if (conflictDetected) return { label: "CONFLICT", detail: "Conflicting greens reported", tone: "stop" };
  if (DIRECTIONS.some((d) => junction.signals[d].actual === null))
    return { label: "NOT VERIFIED", detail: "Actual signals unconfirmed; holding fail-safe", tone: "caution" };
  if (junction.controller.pending_command) return { label: "AWAITING PLC", detail: "Desired change not yet acknowledged", tone: "caution" };
  if (junction.mode === "DEGRADED") return { label: "FAIL-SAFE", detail: "Holding ALL RED", tone: "caution" };
  return { label: "SAFE", detail: "Desired = actual, no conflicting greens", tone: "go" };
}

const TONE: Record<Safety["tone"], string> = {
  go: "border-go-500/40 bg-go-500/10 text-go-300",
  caution: "border-caution-500/50 bg-caution-500/10 text-caution-300",
  stop: "border-stop-500/60 bg-stop-500/15 text-stop-300",
};

function TransitionStrip({ junction, conflictDetected, now }: { junction: Junction; conflictDetected: boolean; now: number }) {
  const { aspect } = junction;
  const atRest =
    (aspect.stage === "GREEN" && aspect.phase === junction.target_phase) || (aspect.stage === "ALL_RED" && junction.target_phase === null);
  const inStage = Math.max(0, Math.floor((now - Date.parse(aspect.since)) / 1000));
  const minimum = stageMinimum(junction);
  const nextCheck = secondsUntil(junction.next_evaluation_at, now);
  const safety = safetyState(junction, conflictDetected);
  const cell = "flex flex-col gap-0.5 rounded-lg border bg-background/40 px-3 py-2";
  const label = "text-[11px] tracking-wider text-muted-foreground uppercase";

  return (
    <div className="grid grid-cols-2 gap-2 lg:grid-cols-5" data-testid="transition-status" data-at-rest={atRest}>
      <div className={cell}>
        <span className={label}>Current stage</span>
        <span className="font-mono text-sm font-semibold">
          {aspect.stage === "ALL_RED" ? "ALL RED" : `${aspect.stage} ${PHASE_LABEL[aspect.phase!]}`}
        </span>
      </div>
      <div className={cell}>
        <span className={label}>Transition</span>
        <span className={cn("font-mono text-sm font-semibold", !atRest && "text-caution-300")}>{atRest ? "At rest" : "In progress"}</span>
      </div>
      <div className={cell}>
        <span className={label}>Next phase</span>
        <span className="font-mono text-sm font-semibold">
          {junction.target_phase ? PHASE_LABEL[junction.target_phase] : "ALL RED (hold)"}
        </span>
      </div>
      <div className={cell} title="Time since this stage began, and its configured minimum. Each step also waits for the PLC.">
        <span className={label}>In stage / minimum</span>
        <span className="font-mono text-sm font-semibold">
          {inStage}s <span className="text-muted-foreground">/ ≥{minimum}s</span>
        </span>
        {nextCheck !== null && <span className="font-mono text-[11px] text-muted-foreground">next backend check in {nextCheck}s</span>}
      </div>
      <div className={cn(cell, "col-span-2 lg:col-span-1", TONE[safety.tone])} data-testid="safety-state" data-state={safety.label}>
        <span className="text-[11px] tracking-wider uppercase opacity-80">Safety</span>
        <span className="flex items-center gap-1.5 font-mono text-sm font-bold">
          {safety.tone === "go" ? <ShieldCheck className="size-4" /> : <AlertTriangle className="size-4" />}
          {safety.label}
        </span>
        <span className="text-[11px] opacity-90">{safety.detail}</span>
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
    <Card
      data-testid="intersection"
      className={cn(
        junction.mode === "EMERGENCY" && "ring-2 ring-stop-500/70",
        junction.mode === "DEGRADED" && "ring-2 ring-caution-500/70",
      )}
    >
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
        {junction.mode === "EMERGENCY" && (
          <div
            role="alert"
            className="flex items-center gap-3 rounded-lg border border-stop-500/60 bg-stop-500/15 p-3 text-stop-100"
            data-testid="emergency-banner"
          >
            <Siren className="size-6 shrink-0 animate-pulse text-stop-300" />
            <div>
              <div className="font-semibold tracking-wide">EMERGENCY PRE-EMPTION</div>
              <div className="text-sm">
                Serving {junction.target_phase ? PHASE_LABEL[junction.target_phase] : "—"} through YELLOW → ALL RED → GREEN.
                Operator commands are locked until the emergency vehicle has cleared.
              </div>
            </div>
          </div>
        )}
        {junction.degraded_reason && (
          <div
            role="alert"
            className="flex items-start gap-3 rounded-lg border border-caution-500/60 bg-caution-500/15 p-3 text-caution-100"
          >
            <AlertTriangle className="mt-0.5 size-6 shrink-0 text-caution-300" />
            <div>
              <div className="font-semibold tracking-wide">Fail-safe (DEGRADED): holding ALL RED</div>
              <div className="font-mono text-sm">{junction.degraded_reason}</div>
              <div className="mt-1 text-xs text-caution-200/80">
                Return to automatic is accepted once the PLC is online and ALL RED is confirmed.
              </div>
            </div>
          </div>
        )}

        {/* Intersection layout: N on top, S at the bottom, W left, E right. */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 sm:grid-rows-3 [&>*]:min-w-0">
          <div className="sm:col-start-2 sm:row-start-1">
            <Approach junction={junction} direction="NORTH" />
          </div>
          <div className="sm:col-start-1 sm:row-start-2">
            <Approach junction={junction} direction="WEST" />
          </div>
          <div
            className="flex flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-white/15 p-3 text-center sm:col-start-2 sm:row-start-2"
            data-testid="aspect"
            data-stage={aspect.stage}
            data-phase={aspect.phase ?? ""}
          >
            <div className="text-[11px] tracking-wider text-muted-foreground uppercase">Desired</div>
            <div
              className={cn(
                "font-mono text-xl font-bold",
                aspect.stage === "GREEN" && "text-go-300",
                aspect.stage === "YELLOW" && "text-caution-300",
                aspect.stage === "ALL_RED" && "text-stop-300",
              )}
            >
              {aspect.stage === "ALL_RED" ? "ALL RED" : `${aspect.stage} ${PHASE_LABEL[aspect.phase!]}`}
            </div>
            <div className="font-mono text-xs text-muted-foreground" data-testid="actual-aspect">
              Actual (PLC): <span className="text-foreground">{actualAspect(junction)}</span>
            </div>
            <div className="font-mono text-xs text-muted-foreground">
              {inTransition ? (
                <>→ target {junction.target_phase ? PHASE_LABEL[junction.target_phase] : "ALL RED (hold)"}</>
              ) : (
                <>at rest</>
              )}
            </div>
            {nextIn !== null && (
              <div className="flex items-center gap-1 font-mono text-xs text-muted-foreground">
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

        <TransitionStrip junction={junction} conflictDetected={desiredConflict || actualConflict} now={now} />

        <div className="grid gap-2 text-sm sm:grid-cols-2">
          <div
            className={cn(
              "flex items-center gap-2 rounded-lg border p-2.5",
              desiredConflict || actualConflict
                ? "border-stop-500/50 bg-stop-500/10 text-stop-300"
                : "border-go-500/30 bg-go-500/5 text-go-300",
            )}
            data-testid="conflict-check"
            data-conflict={desiredConflict || actualConflict}
          >
            {desiredConflict || actualConflict ? <AlertTriangle className="size-4" /> : <CheckCircle2 className="size-4" />}
            {desiredConflict || actualConflict ? "CONFLICTING GREENS DETECTED" : "No conflicting greens (desired & actual)"}
          </div>
          <div className="flex items-center gap-2 rounded-lg border border-white/10 p-2.5 text-muted-foreground" data-testid="pending-command">
            <Cpu className="size-4 shrink-0" />
            {pending ? (
              <span className="font-mono text-xs">
                Command <span className="text-foreground">{pending.id.slice(0, 8)}</span> sent, awaiting PLC ACK ·{" "}
                {pending.response_received_at
                  ? "response received, processing"
                  : `command timeout in ${secondsUntil(pending.timeout_at, now)}s`}
              </span>
            ) : (
              <span className="text-xs">No controller command pending</span>
            )}
          </div>
        </div>

        <div className="space-y-1 text-xs text-muted-foreground">
          <div>
            <span className="mr-1 inline-block size-2.5 rounded-full align-middle ring-2 ring-white/60" /> ring = desired
            (commanded by the backend) · <span className="mr-1 ml-1 inline-block size-2.5 rounded-full bg-white/70 align-middle" />
            lit = actual (confirmed by the PLC) · <span className="font-mono text-caution-300">?</span> = not verified
          </div>
          <div className="flex flex-wrap gap-x-4 gap-y-1 font-mono">
            {junction.manual && (
              <span className="text-info-300">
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
        </div>
      </CardContent>
    </Card>
  );
}
