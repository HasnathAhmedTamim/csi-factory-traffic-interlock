import { KeyedSerialQueue } from "../../../shared/application/keyed-serial-queue.js";
import {
  applyOperatorCommand,
  controlStep,
  nextEvaluationAt,
  type CommandRejectionCode,
  type ControlConfig,
  type ControlEvent,
  type ControlState,
  type OperatorCommand,
} from "../domain/junction-control.js";
import type { Demand } from "../domain/scheduler.js";

export interface ControlSnapshot {
  junctionId: string;
  state: ControlState;
  config: ControlConfig;
  demand: Demand;
  nextEvaluationAt: Date | null;
}

export interface CommandRecord {
  requestId: string | null;
  command: OperatorCommand;
  accepted: boolean;
  /** Rejection code, or null when accepted. */
  code: CommandRejectionCode | null;
  message: string;
}

export interface ControlChange {
  now: Date;
  state: ControlState;
  events: ControlEvent[];
  nextEvaluationAt: Date | null;
  command?: CommandRecord;
}

export interface StoredCommand {
  id: string;
  junctionId: string;
  status: "ACCEPTED" | "REJECTED" | "SUPERSEDED" | "EXPIRED" | "COMPLETED";
  statusReason: string | null;
}

export interface JunctionControlRepository {
  /** Unlocked read, used to skip work when nothing is due. */
  load(junctionId: string): Promise<ControlSnapshot | null>;
  /**
   * Locks the junction row, re-reads the snapshot, calls `decide` and persists its change
   * atomically (junction, signals, transitions, commands, audit). Null if the junction is missing.
   * Throws DuplicateRequestError when a concurrent command used the same request id.
   */
  apply(
    junctionId: string,
    decide: (snapshot: ControlSnapshot) => ControlChange | null,
  ): Promise<{ snapshot: ControlSnapshot; change: ControlChange | null; commandId: string | null } | null>;
  /** Junctions whose next evaluation is due. */
  findDueJunctionIds(now: Date): Promise<string[]>;
  findCommandByRequestId(requestId: string): Promise<StoredCommand | null>;
}

export class DuplicateRequestError extends Error {
  constructor(readonly requestId: string) {
    super(`request_id ${requestId} is already in use`);
  }
}

export type EvaluationResult =
  | { kind: "NOT_FOUND" }
  | { kind: "EVALUATED"; changed: boolean; events: ControlEvent[]; state: ControlState };

export type CommandResult =
  | { kind: "NOT_FOUND" }
  | { kind: "ACCEPTED"; commandId: string; note: string; state: ControlState | null; replayed: boolean }
  | { kind: "REJECTED"; commandId: string; code: string; message: string; replayed: boolean };

const sameTime = (a: Date | null, b: Date | null) => (a?.getTime() ?? null) === (b?.getTime() ?? null);

/**
 * Drives junction control: evaluations (timers, telemetry), operator commands and the poll loop.
 * All work for one junction runs through the shared per-junction queue; the repository's row
 * lock serializes it across backend instances, so evaluating twice is harmless.
 */
export class JunctionControlService {
  private readonly queuedPokes = new Set<string>();
  private pollTimer: NodeJS.Timeout | null = null;
  private polling = false;

  constructor(
    private readonly repository: JunctionControlRepository,
    private readonly junctionQueue = new KeyedSerialQueue(),
    private readonly clock: () => Date = () => new Date(),
    private readonly logError: (message: string, error: unknown) => void = (m, e) => console.error(m, e),
  ) {}

  evaluate(junctionId: string): Promise<EvaluationResult> {
    return this.junctionQueue.run(junctionId, async () => {
      this.queuedPokes.delete(junctionId);
      const now = this.clock();

      const current = await this.repository.load(junctionId);
      if (!current) return { kind: "NOT_FOUND" };
      const preview = controlStep(current.state, current.demand, now, current.config);
      const previewNext = nextEvaluationAt(preview.state, current.demand, now, current.config);
      if (preview.events.length === 0 && sameTime(previewNext, current.nextEvaluationAt)) {
        return { kind: "EVALUATED", changed: false, events: [], state: current.state };
      }

      const applied = await this.repository.apply(junctionId, (fresh) => {
        const r = controlStep(fresh.state, fresh.demand, now, fresh.config);
        const next = nextEvaluationAt(r.state, fresh.demand, now, fresh.config);
        if (r.events.length === 0 && sameTime(next, fresh.nextEvaluationAt)) return null;
        return { now, state: r.state, events: r.events, nextEvaluationAt: next };
      });
      if (!applied) return { kind: "NOT_FOUND" };
      const { change, snapshot } = applied;
      return change
        ? { kind: "EVALUATED", changed: true, events: change.events, state: change.state }
        : { kind: "EVALUATED", changed: false, events: [], state: snapshot.state };
    });
  }

  /** Schedules an evaluation without waiting for it; repeated pokes while queued collapse into one. */
  poke(junctionId: string): void {
    if (this.queuedPokes.has(junctionId)) return;
    this.queuedPokes.add(junctionId);
    this.evaluate(junctionId).catch((error: unknown) => {
      this.queuedPokes.delete(junctionId);
      this.logError(`Evaluation of junction ${junctionId} failed`, error);
    });
  }

  async submitCommand(junctionId: string, command: OperatorCommand, requestId?: string): Promise<CommandResult> {
    if (requestId) {
      const replay = await this.replay(requestId);
      if (replay) return replay;
    }

    try {
      return await this.junctionQueue.run(junctionId, async () => {
        const now = this.clock();
        let accepted: { note: string } | null = null;
        let rejected: { code: CommandRejectionCode; message: string } | null = null;

        const applied = await this.repository.apply(junctionId, (fresh) => {
          const decision = applyOperatorCommand(fresh.state, command, now, fresh.config);
          if (!decision.accepted) {
            rejected = { code: decision.code, message: decision.message };
            return {
              now,
              state: fresh.state,
              events: [],
              nextEvaluationAt: fresh.nextEvaluationAt,
              command: { requestId: requestId ?? null, command, accepted: false, code: decision.code, message: decision.message },
            };
          }
          accepted = { note: decision.note };
          // Apply the first safe step immediately (e.g. GREEN → YELLOW) instead of waiting for the poll.
          const r = controlStep(decision.state, fresh.demand, now, fresh.config);
          return {
            now,
            state: r.state,
            events: [...decision.events, ...r.events],
            nextEvaluationAt: nextEvaluationAt(r.state, fresh.demand, now, fresh.config),
            command: { requestId: requestId ?? null, command, accepted: true, code: null, message: decision.note },
          };
        });

        if (!applied) return { kind: "NOT_FOUND" } as const;
        const commandId = applied.commandId!;
        const r = rejected as { code: CommandRejectionCode; message: string } | null;
        if (r) return { kind: "REJECTED", commandId, code: r.code, message: r.message, replayed: false } as const;
        const a = accepted as { note: string } | null;
        return { kind: "ACCEPTED", commandId, note: a!.note, state: applied.change!.state, replayed: false } as const;
      });
    } catch (error) {
      if (error instanceof DuplicateRequestError && requestId) {
        const replay = await this.replay(requestId);
        if (replay) return replay;
      }
      throw error;
    }
  }

  private async replay(requestId: string): Promise<CommandResult | null> {
    const stored = await this.repository.findCommandByRequestId(requestId);
    if (!stored) return null;
    if (stored.status === "REJECTED") {
      const [code, ...message] = (stored.statusReason ?? "REJECTED: ").split(": ");
      return { kind: "REJECTED", commandId: stored.id, code: code!, message: message.join(": "), replayed: true };
    }
    return { kind: "ACCEPTED", commandId: stored.id, note: `Already processed (${stored.status})`, state: null, replayed: true };
  }

  /** Starts the timer loop: every interval, evaluates junctions whose next evaluation is due. */
  start(intervalMs = 1_000): void {
    if (this.pollTimer) return;
    this.pollTimer = setInterval(() => void this.pollOnce(), intervalMs);
  }

  stop(): void {
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = null;
  }

  async pollOnce(): Promise<void> {
    if (this.polling) return;
    this.polling = true;
    try {
      for (const id of await this.repository.findDueJunctionIds(this.clock())) this.poke(id);
    } catch (error) {
      this.logError("Polling for due junctions failed", error);
    } finally {
      this.polling = false;
    }
  }
}
