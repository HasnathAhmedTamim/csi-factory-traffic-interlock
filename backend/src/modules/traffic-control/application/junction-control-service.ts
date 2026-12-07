import { KeyedSerialQueue } from "../../../shared/application/keyed-serial-queue.js";
import {
  applyControllerResponse,
  applyOperatorCommand,
  controlStep,
  nextEvaluationAt,
  startRecovery,
  type CommandRejectionCode,
  type ControlConfig,
  type ControlEvent,
  type ControllerResponseStatus,
  type ControlState,
  type OperatorCommand,
  type StoredCommandStatus,
} from "../domain/junction-control.js";
import type { Demand } from "../domain/scheduler.js";
import type { SignalSet } from "../domain/signals.js";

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

/** An audit entry that is not derived from a control event (e.g. an ignored controller response). */
export interface AuditNote {
  eventType: "CONTROLLER_RESPONSE_IGNORED";
  message: string;
  data?: { [key: string]: string | number | boolean | null };
}

export interface ControlChange {
  now: Date;
  state: ControlState;
  events: ControlEvent[];
  nextEvaluationAt: Date | null;
  command?: CommandRecord;
  notes?: AuditNote[];
}

export interface IssuedCommand {
  id: string;
  junctionId: string;
  target: SignalSet;
  /** When the command was decided; replaced by the dispatch time once it is handed to the controller. */
  sentAt: Date;
  timeoutAt: Date;
}

export interface ApplyResult {
  snapshot: ControlSnapshot;
  change: ControlChange | null;
  commandId: string | null;
  issuedCommands: IssuedCommand[];
}

export interface StoredCommand {
  id: string;
  junctionId: string;
  status: "ACCEPTED" | "REJECTED" | "SUPERSEDED" | "EXPIRED" | "COMPLETED";
  statusReason: string | null;
}

export interface StoredControllerCommand {
  id: string;
  junctionId: string;
  status: StoredCommandStatus;
}

export interface JunctionControlRepository {
  /** Unlocked read, used to skip work when nothing is due. */
  load(junctionId: string): Promise<ControlSnapshot | null>;
  /**
   * Locks the junction row, re-reads the snapshot, calls `decide` and persists its change
   * atomically (junction, signals, transitions, controller and operator commands, audit).
   * Null if the junction is missing. Throws DuplicateRequestError for a concurrent request id.
   */
  apply(junctionId: string, decide: (snapshot: ControlSnapshot) => ControlChange | null): Promise<ApplyResult | null>;
  findDueJunctionIds(now: Date): Promise<string[]>;
  listJunctionIds(): Promise<string[]>;
  findCommandByRequestId(requestId: string): Promise<StoredCommand | null>;
  findControllerCommand(id: string): Promise<StoredControllerCommand | null>;
  /**
   * Moves a still-pending command's send time and timeout window to its actual dispatch time
   * (and the junction's next evaluation with it, if that was the provisional timeout).
   */
  markDispatched(command: IssuedCommand, dispatchedAt: Date, timeoutAt: Date): Promise<void>;
  /** Records when a response for a pending command first arrived, before it waits in the queue. */
  recordResponseReceipt(commandId: string, receivedAt: Date): Promise<void>;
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

export interface ControllerResponseInput {
  commandId: string;
  status: ControllerResponseStatus;
  reported?: SignalSet | null;
  /** Optional: if given, must match the command's junction. */
  junctionId?: string;
}

export type ControllerResponseResult =
  | { kind: "UNKNOWN_COMMAND"; commandId: string }
  | { kind: "JUNCTION_MISMATCH"; commandId: string; junctionId: string }
  | { kind: "IGNORED"; commandId: string; junctionId: string; reason: "DUPLICATE" | "LATE"; message: string }
  | { kind: "APPLIED"; commandId: string; junctionId: string; state: ControlState; events: ControlEvent[] };

const sameTime = (a: Date | null, b: Date | null) => (a?.getTime() ?? null) === (b?.getTime() ?? null);

/**
 * Drives junction control: evaluations (timers, telemetry), operator commands, controller
 * responses, restart recovery and the poll loop. All work for one junction runs through the
 * shared per-junction queue; the repository's row lock serializes it across backend instances.
 */
export class JunctionControlService {
  private readonly queuedPokes = new Set<string>();
  private pollTimer: NodeJS.Timeout | null = null;
  private polling = false;
  /** Junctions whose startup recovery has not yet succeeded; nothing else may run for them first. */
  private readonly unrecovered = new Set<string>();
  private commandListener: (command: IssuedCommand) => void = () => {};
  private changeListener: (junctionId: string) => void = () => {};

  constructor(
    private readonly repository: JunctionControlRepository,
    private readonly junctionQueue = new KeyedSerialQueue(),
    private readonly clock: () => Date = () => new Date(),
    private readonly logError: (message: string, error: unknown) => void = (m, e) => console.error(m, e),
    /** Waits between startup-recovery attempts (a transient database error must not stop the process). */
    private readonly retryDelaysMs: readonly number[] = [500, 2_000, 5_000],
  ) {}

  /**
   * Runs work for a junction in its queue. If the junction's startup recovery has not succeeded
   * yet, recovery runs first (in the same queue slot), so no stale state is ever acted on.
   */
  private runForJunction<T>(junctionId: string, work: () => Promise<T>): Promise<T> {
    return this.junctionQueue.run(junctionId, async () => {
      if (this.unrecovered.has(junctionId)) await this.recoverOne(junctionId);
      return work();
    });
  }

  /** Fail-safe recovery of one junction; throws on failure and the junction stays unrecovered. */
  private async recoverOne(junctionId: string): Promise<void> {
    const now = this.clock();
    await this.applyAndDispatch(junctionId, (fresh) => {
      const r = startRecovery(fresh.state, fresh.demand, now, fresh.config);
      return { now, state: r.state, events: r.events, nextEvaluationAt: nextEvaluationAt(r.state, fresh.demand, now, fresh.config) };
    });
    this.unrecovered.delete(junctionId);
  }

  private async withRetries<T>(label: string, attempt: () => Promise<T>): Promise<T> {
    for (let i = 0; ; i++) {
      try {
        return await attempt();
      } catch (error) {
        if (i >= this.retryDelaysMs.length) throw error;
        this.logError(`${label} failed (attempt ${i + 1}); retrying in ${this.retryDelaysMs[i]} ms`, error);
        await new Promise((resolve) => setTimeout(resolve, this.retryDelaysMs[i]));
      }
    }
  }

  /** Receives every controller command after it has been committed (the controller link). */
  onCommandIssued(listener: (command: IssuedCommand) => void): void {
    this.commandListener = listener;
  }

  /** Notified after any committed change to a junction (state, commands or audit history). */
  onChange(listener: (junctionId: string) => void): void {
    this.changeListener = listener;
  }

  /**
   * Applies a change and then hands new controller commands to the controller link. The timeout
   * window starts at dispatch (after commit), so database latency never eats into the time the
   * controller has to respond. This runs inside the junction's queue task, so no other work for
   * the junction in this process can observe the provisional timeout.
   */
  private async applyAndDispatch(junctionId: string, decide: (snapshot: ControlSnapshot) => ControlChange | null) {
    const applied = await this.repository.apply(junctionId, decide);
    for (const command of applied?.issuedCommands ?? []) {
      try {
        const dispatchedAt = this.clock();
        const delay = dispatchedAt.getTime() - command.sentAt.getTime();
        if (delay > 0) {
          const timeoutAt = new Date(command.timeoutAt.getTime() + delay);
          await this.repository.markDispatched(command, dispatchedAt, timeoutAt);
          command.sentAt = dispatchedAt;
          command.timeoutAt = timeoutAt;
        }
        this.commandListener(command);
      } catch (error) {
        this.logError(`Dispatching controller command ${command.id} failed`, error);
      }
    }
    if (applied?.change) {
      try {
        this.changeListener(junctionId);
      } catch (error) {
        this.logError(`Change notification for junction ${junctionId} failed`, error);
      }
    }
    return applied;
  }

  evaluate(junctionId: string): Promise<EvaluationResult> {
    return this.runForJunction(junctionId, async () => {
      this.queuedPokes.delete(junctionId);
      const now = this.clock();

      const current = await this.repository.load(junctionId);
      if (!current) return { kind: "NOT_FOUND" };
      const preview = controlStep(current.state, current.demand, now, current.config);
      const previewNext = nextEvaluationAt(preview.state, current.demand, now, current.config);
      if (preview.events.length === 0 && sameTime(previewNext, current.nextEvaluationAt)) {
        return { kind: "EVALUATED", changed: false, events: [], state: current.state };
      }

      const applied = await this.applyAndDispatch(junctionId, (fresh) => {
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
      return await this.runForJunction(junctionId, async () => {
        const now = this.clock();
        // Filled in by the decide callback (which runs inside the locked transaction).
        const outcome: {
          value: { accepted: true; note: string } | { accepted: false; code: CommandRejectionCode; message: string } | null;
        } = { value: null };

        const applied = await this.applyAndDispatch(junctionId, (fresh) => {
          const decision = applyOperatorCommand(fresh.state, command, now, fresh.config);
          if (!decision.accepted) {
            outcome.value = decision;
            return {
              now,
              state: fresh.state,
              events: [],
              nextEvaluationAt: fresh.nextEvaluationAt,
              command: { requestId: requestId ?? null, command, accepted: false, code: decision.code, message: decision.message },
            };
          }
          outcome.value = { accepted: true, note: decision.note };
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
        const result = outcome.value;
        if (result && !result.accepted) {
          return { kind: "REJECTED", commandId, code: result.code, message: result.message, replayed: false } as const;
        }
        return {
          kind: "ACCEPTED",
          commandId,
          note: result?.accepted ? result.note : "",
          state: applied.change!.state,
          replayed: false,
        } as const;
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

  findControllerCommand(commandId: string): Promise<StoredControllerCommand | null> {
    return this.repository.findControllerCommand(commandId);
  }

  /**
   * Applies an ACK / NACK / OFFLINE from the controller. Only the currently pending command can
   * change state; duplicate and late responses are recorded in the audit history and ignored.
   */
  async handleControllerResponse(input: ControllerResponseInput): Promise<ControllerResponseResult> {
    // Judged by arrival time: queueing or database latency on our side never makes a response late.
    const receivedAt = this.clock();
    const stored = await this.repository.findControllerCommand(input.commandId);
    if (!stored) return { kind: "UNKNOWN_COMMAND", commandId: input.commandId };
    if (input.junctionId && input.junctionId !== stored.junctionId) {
      return { kind: "JUNCTION_MISMATCH", commandId: input.commandId, junctionId: stored.junctionId };
    }
    const junctionId = stored.junctionId;
    // Recorded before queueing, so a timeout evaluation that runs first knows the controller answered.
    if (stored.status === "PENDING") await this.repository.recordResponseReceipt(input.commandId, receivedAt);

    return this.runForJunction(junctionId, async () => {
      const now = this.clock();
      const ignored: { value: { reason: "DUPLICATE" | "LATE"; message: string } | null } = { value: null };

      const applied = await this.applyAndDispatch(junctionId, (fresh) => {
        const decision = applyControllerResponse(
          fresh.state,
          { commandId: input.commandId, status: input.status, reported: input.reported ?? null, receivedAt },
          stored.status,
          fresh.demand,
          now,
          fresh.config,
        );
        if (decision.ignored) {
          ignored.value = { reason: decision.reason, message: decision.message };
          return {
            now,
            state: fresh.state,
            events: [],
            nextEvaluationAt: fresh.nextEvaluationAt,
            notes: [
              {
                eventType: "CONTROLLER_RESPONSE_IGNORED",
                message: decision.message,
                data: { commandId: input.commandId, response: input.status, reason: decision.reason },
              },
            ],
          };
        }
        return {
          now,
          state: decision.state,
          events: decision.events,
          nextEvaluationAt: nextEvaluationAt(decision.state, fresh.demand, now, fresh.config),
        };
      });

      if (!applied) return { kind: "UNKNOWN_COMMAND", commandId: input.commandId };
      const skip = ignored.value;
      if (skip) return { kind: "IGNORED", commandId: input.commandId, junctionId, ...skip };
      return { kind: "APPLIED", commandId: input.commandId, junctionId, state: applied.change!.state, events: applied.change!.events };
    });
  }

  /**
   * Restart recovery for every junction: drop pending commands, mark actual signals unverified and
   * fail safe until the controller confirms ALL_RED. Never resumes a GREEN blindly.
   */
  async recoverAll(): Promise<{ recovered: string[]; pending: string[] }> {
    // Listing fails before any junction is touched, so giving up here (after retries) is safe.
    const ids = await this.withRetries("Listing junctions for recovery", () => this.repository.listJunctionIds());
    for (const id of ids) this.unrecovered.add(id);
    const recovered: string[] = [];
    const pending: string[] = [];
    for (const junctionId of ids) {
      try {
        await this.withRetries(`Recovery of junction ${junctionId}`, () => this.runForJunction(junctionId, async () => {}));
        recovered.push(junctionId);
      } catch (error) {
        // Stays unrecovered: the poller retries it, and any work for it recovers it first.
        pending.push(junctionId);
        this.logError(`Recovery of junction ${junctionId} failed; it stays fail-safe and is retried`, error);
      }
    }
    return { recovered, pending };
  }

  /** Junctions still waiting for startup recovery (normally empty). */
  pendingRecovery(): string[] {
    return [...this.unrecovered];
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

  /** Resolves once all queued and running junction work has finished (graceful shutdown, tests). */
  drain(): Promise<void> {
    return this.junctionQueue.idle();
  }

  async pollOnce(): Promise<void> {
    if (this.polling) return;
    this.polling = true;
    try {
      // Retry any recovery that failed at startup, then evaluate junctions that are due.
      for (const id of this.unrecovered) this.poke(id);
      for (const id of await this.repository.findDueJunctionIds(this.clock())) this.poke(id);
    } catch (error) {
      this.logError("Polling for due junctions failed", error);
    } finally {
      this.polling = false;
    }
  }
}
