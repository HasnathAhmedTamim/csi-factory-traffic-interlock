import {
  Prisma,
  type AuditEventType,
  type Junction,
  type OperatingMode,
  type PrismaClient,
  type TransitionReason,
} from "@prisma/client";
import {
  DuplicateRequestError,
  type ControlChange,
  type ControlSnapshot,
  type JunctionControlRepository,
  type StoredCommand,
} from "../application/junction-control-service.js";
import type { ControlEvent } from "../domain/junction-control.js";
import { buildDemand, type TargetReason } from "../domain/scheduler.js";
import { isAtRest, pendingStep } from "../domain/signal-timeline.js";
import { describeAspect, signalsFor, type SignalAspect } from "../domain/signals.js";
import { DIRECTIONS, PHASE_DIRECTIONS, type Direction, type SignalColor } from "../domain/traffic.js";

type Tx = Prisma.TransactionClient;
type Db = Tx | PrismaClient;

const TRANSACTION_OPTIONS = { maxWait: 20_000, timeout: 30_000 } as const;

export class PrismaJunctionControlRepository implements JunctionControlRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async load(junctionId: string): Promise<ControlSnapshot | null> {
    const [junction, demandRows] = await Promise.all([
      this.prisma.junction.findUnique({ where: { id: junctionId } }),
      readDemandRows(this.prisma, junctionId),
    ]);
    return junction ? toSnapshot(junction, demandRows) : null;
  }

  async apply(junctionId: string, decide: (snapshot: ControlSnapshot) => ControlChange | null) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        // Row lock taken before reading any state; serializes control across instances.
        let junction: Junction;
        try {
          junction = await tx.junction.update({ where: { id: junctionId }, data: { version: { increment: 1 } } });
        } catch (error) {
          if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") return null;
          throw error;
        }
        const snapshot = toSnapshot(junction, await readDemandRows(tx, junctionId));
        const change = decide(snapshot);
        if (!change) return { snapshot, change: null, commandId: null };
        const commandId = await persist(tx, snapshot, change);
        return { snapshot, change, commandId };
      }, TRANSACTION_OPTIONS);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        const target = String(error.meta?.target ?? "");
        if (target.includes("requestId")) throw new DuplicateRequestError(target);
      }
      throw error;
    }
  }

  async findDueJunctionIds(now: Date): Promise<string[]> {
    const rows = await this.prisma.junction.findMany({
      where: { nextEvaluationAt: { lte: now } },
      select: { id: true },
      orderBy: { nextEvaluationAt: "asc" },
    });
    return rows.map((r) => r.id);
  }

  async findCommandByRequestId(requestId: string): Promise<StoredCommand | null> {
    return this.prisma.operatorCommand.findUnique({
      where: { requestId },
      select: { id: true, junctionId: true, status: true, statusReason: true },
    });
  }
}

// ─── reading ───────────────────────────────────────────────────────────────────

async function readDemandRows(db: Db, junctionId: string) {
  const groups = await db.vehicle.groupBy({
    by: ["direction", "vehicleType"],
    where: { junctionId, status: "WAITING" },
    _count: { _all: true },
    _min: { arrivedAt: true },
  });
  return groups.map((g) => ({
    direction: g.direction,
    vehicleType: g.vehicleType,
    count: g._count._all,
    oldestArrivedAt: g._min.arrivedAt,
  }));
}

function toAspect(junction: Junction): SignalAspect {
  return junction.aspectStage === "ALL_RED" || !junction.activePhase
    ? { stage: "ALL_RED" }
    : { stage: junction.aspectStage, phase: junction.activePhase };
}

function toSnapshot(junction: Junction, demandRows: Awaited<ReturnType<typeof readDemandRows>>): ControlSnapshot {
  return {
    junctionId: junction.id,
    state: {
      mode: junction.mode,
      timeline: { aspect: toAspect(junction), since: junction.aspectSince, target: junction.targetPhase },
      manualPhase: junction.manualPhase,
      manualExpiresAt: junction.manualExpiresAt,
    },
    config: {
      minGreenMs: junction.minGreenSeconds * 1000,
      starvationThresholdMs: junction.starvationThresholdSeconds * 1000,
      manualOverrideMs: junction.manualOverrideSeconds * 1000,
    },
    demand: buildDemand(demandRows),
    nextEvaluationAt: junction.nextEvaluationAt,
  };
}

// ─── writing ───────────────────────────────────────────────────────────────────

async function persist(tx: Tx, before: ControlSnapshot, change: ControlChange): Promise<string | null> {
  const { junctionId } = before;
  const { state, events, now } = change;
  const aspect = state.timeline.aspect;

  await tx.junction.update({
    where: { id: junctionId },
    data: {
      mode: state.mode,
      manualPhase: state.manualPhase,
      manualExpiresAt: state.manualExpiresAt,
      aspectStage: aspect.stage,
      activePhase: aspect.stage === "ALL_RED" ? null : aspect.phase,
      aspectSince: state.timeline.since,
      targetPhase: state.timeline.target,
      nextEvaluationAt: change.nextEvaluationAt,
    },
  });

  // Desired signals follow the aspect. Actual signals are only ever set from controller ACKs.
  const steps = events.filter((e): e is Extract<ControlEvent, { type: "STEP" }> => e.type === "STEP");
  if (steps.length > 0) await writeDesiredSignals(tx, junctionId, before.state.timeline.aspect, aspect, steps);

  // Operator command bookkeeping: close the previous manual override, then record this command.
  for (const e of events) {
    if (e.type !== "MANUAL_ENDED") continue;
    const status = e.outcome === "RETURNED" ? "COMPLETED" : e.outcome;
    await tx.operatorCommand.updateMany({
      where: { junctionId, type: "MANUAL_GREEN_REQUEST", status: "ACCEPTED" },
      data: { status, statusReason: e.reason, resolvedAt: now },
    });
  }
  let commandId: string | null = null;
  if (change.command) {
    const c = change.command;
    const created = await tx.operatorCommand.create({
      data: {
        junctionId,
        requestId: c.requestId,
        type: c.command.type,
        requestedPhase: c.command.type === "MANUAL_GREEN_REQUEST" ? c.command.phase : null,
        // RETURN_TO_AUTOMATIC completes immediately; a manual request stays ACCEPTED until it ends.
        status: !c.accepted ? "REJECTED" : c.command.type === "RETURN_TO_AUTOMATIC" ? "COMPLETED" : "ACCEPTED",
        statusReason: c.accepted ? c.message : `${c.code}: ${c.message}`,
        resolvedAt: c.accepted && c.command.type === "MANUAL_GREEN_REQUEST" ? null : now,
      },
    });
    commandId = created.id;
  }

  if (events.some((e) => e.type === "STEP" || e.type === "TARGET_CHANGED")) {
    await reconcileTransition(tx, before, change);
  }

  const audit = toAuditEntries(junctionId, before.state.mode, change);
  if (audit.length > 0) await tx.auditLog.createMany({ data: audit });
  return commandId;
}

/** Writes only the directions whose desired color changed (one statement per step in practice). */
async function writeDesiredSignals(
  tx: Tx,
  junctionId: string,
  previous: SignalAspect,
  aspect: SignalAspect,
  steps: Array<Extract<ControlEvent, { type: "STEP" }>>,
) {
  const before = signalsFor(previous);
  const desired = signalsFor(aspect);
  const byColor = new Map<SignalColor, Direction[]>();
  for (const d of DIRECTIONS) {
    if (before[d] !== desired[d]) byColor.set(desired[d], [...(byColor.get(desired[d]) ?? []), d]);
  }

  // RED first, then the active phase (the conflict trigger is deferred, but keep the order safe anyway).
  const leftGreen = steps.find((s) => s.from.stage === "GREEN");
  for (const color of ["RED", "YELLOW", "GREEN"] as const) {
    const directions = byColor.get(color);
    if (!directions) continue;
    await tx.approach.updateMany({
      where: { junctionId, direction: { in: directions } },
      data: {
        desiredState: color,
        ...(color === "YELLOW" && leftGreen ? { lastGreenEndedAt: leftGreen.at } : {}),
      },
    });
  }
}

const TRANSITION_REASON: Partial<Record<TargetReason, TransitionReason>> = {
  EMERGENCY: "EMERGENCY",
  MANUAL: "MANUAL",
  FAIL_SAFE: "RECOVERY",
};

/** Keeps one IN_PROGRESS phase_transitions row in sync with the timeline (state-based). */
async function reconcileTransition(tx: Tx, before: ControlSnapshot, change: ControlChange) {
  const { junctionId } = before;
  const timeline = change.state.timeline;
  const lastTarget = [...change.events].reverse().find((e) => e.type === "TARGET_CHANGED");
  const reason = lastTarget?.type === "TARGET_CHANGED" ? (TRANSITION_REASON[lastTarget.reason] ?? "SCHEDULED") : undefined;
  // Update the (at most one) in-progress row directly; create one only if none was updated.
  const inProgress = { junctionId, status: "IN_PROGRESS" as const };

  if (isAtRest(timeline)) {
    const completed = await tx.phaseTransition.updateMany({
      where: inProgress,
      data: { status: "COMPLETED", stage: timeline.aspect.stage, stageDueAt: null, completedAt: change.now },
    });
    if (completed.count === 0 && change.events.some((e) => e.type === "STEP")) {
      // Started and finished within one evaluation (e.g. ALL_RED already held long enough).
      const leaving = before.state.timeline.aspect;
      await tx.phaseTransition.create({
        data: {
          junctionId,
          fromPhase: leaving.stage === "ALL_RED" ? null : leaving.phase,
          toPhase: timeline.target,
          reason: reason ?? "SCHEDULED",
          stage: timeline.aspect.stage,
          status: "COMPLETED",
          startedAt: change.now,
          completedAt: change.now,
        },
      });
    }
    return;
  }

  const stageDueAt = pendingStep(timeline)?.dueAt ?? null;
  const updated = await tx.phaseTransition.updateMany({
    where: inProgress,
    data: { toPhase: timeline.target, stage: timeline.aspect.stage, stageDueAt, ...(reason ? { reason } : {}) },
  });
  if (updated.count === 0) {
    const leaving = before.state.timeline.aspect;
    await tx.phaseTransition.create({
      data: {
        junctionId,
        fromPhase: leaving.stage === "ALL_RED" ? null : leaving.phase,
        toPhase: timeline.target,
        reason: reason ?? "SCHEDULED",
        stage: timeline.aspect.stage,
        stageDueAt,
      },
    });
  }
}

function toAuditEntries(junctionId: string, initialMode: OperatingMode, change: ControlChange): Prisma.AuditLogCreateManyInput[] {
  const entries: Prisma.AuditLogCreateManyInput[] = [];
  let mode = initialMode;
  const add = (eventType: AuditEventType, message: string, data?: Prisma.InputJsonValue, direction?: Direction) =>
    entries.push({ junctionId, eventType, mode, message, data, direction });

  if (change.command) {
    const c = change.command;
    const what = c.command.type === "MANUAL_GREEN_REQUEST" ? `MANUAL_GREEN_REQUEST ${c.command.phase}` : c.command.type;
    add(
      c.accepted ? "OPERATOR_COMMAND_ACCEPTED" : "OPERATOR_COMMAND_REJECTED",
      c.accepted ? `${what} accepted: ${c.message}` : `${what} rejected (${c.code}): ${c.message}`,
      { requestId: c.requestId, code: c.code },
    );
  }

  for (const e of change.events) {
    switch (e.type) {
      case "MODE_CHANGED":
        mode = e.to;
        add("MODE_CHANGED", `Mode ${e.from} → ${e.to}: ${e.reason}`, { from: e.from, to: e.to });
        break;
      case "MANUAL_ENDED":
        add(
          e.outcome === "EXPIRED" ? "MANUAL_OVERRIDE_EXPIRED" : e.outcome === "SUPERSEDED" && mode === "EMERGENCY" ? "EMERGENCY_PREEMPTION" : "MODE_CHANGED",
          `Manual override for ${e.phase} ${e.outcome.toLowerCase()}: ${e.reason}`,
          { phase: e.phase, outcome: e.outcome },
        );
        break;
      case "TARGET_CHANGED":
        add(
          e.reason === "EMERGENCY" ? "EMERGENCY_PREEMPTION" : "TRANSITION_STARTED",
          `Target ${e.from ?? "ALL_RED"} → ${e.to ?? "ALL_RED"} (${e.reason})`,
          { from: e.from, to: e.to, reason: e.reason },
        );
        break;
      case "STEP": {
        const directions = e.to.stage === "ALL_RED" ? undefined : PHASE_DIRECTIONS[e.to.phase];
        add(
          e.to.stage === "GREEN" ? "TRANSITION_COMPLETED" : "TRANSITION_STAGE_CHANGED",
          `Desired signals ${describeAspect(e.from)} → ${describeAspect(e.to)}`,
          { from: describeAspect(e.from), to: describeAspect(e.to), directions: directions ? [...directions] : [] },
        );
        break;
      }
    }
  }
  return entries;
}
