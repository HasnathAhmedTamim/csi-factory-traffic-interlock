import type { ControllerResponseInput, IssuedCommand } from "../../traffic-control/index.js";

/**
 * AUTO_ACK: the simulated PLC acknowledges every command after a short delay.
 * MANUAL:   commands stay PENDING until a response is posted to /api/controller/ack
 *           (used to simulate NACK, OFFLINE, delayed ACK and timeouts).
 */
export const PLC_MODES = ["AUTO_ACK", "MANUAL"] as const;
export type PlcMode = (typeof PLC_MODES)[number];

/**
 * In-process stand-in for the PLC link. Simulation only: modes live in memory and reset to
 * AUTO_ACK when the process restarts.
 */
export class SimulatedPlc {
  private readonly modes = new Map<string, PlcMode>();

  constructor(
    private readonly respond: (response: ControllerResponseInput) => Promise<unknown>,
    private readonly ackDelayMs = 300,
    private readonly logError: (message: string, error: unknown) => void = (m, e) => console.error(m, e),
  ) {}

  mode(junctionId: string): PlcMode {
    return this.modes.get(junctionId) ?? "AUTO_ACK";
  }

  setMode(junctionId: string, mode: PlcMode): void {
    this.modes.set(junctionId, mode);
  }

  /** Called for every committed controller command. */
  receive(command: IssuedCommand): void {
    if (this.mode(command.junctionId) !== "AUTO_ACK") return;
    this.respondLater({ commandId: command.id, status: "ACK", junctionId: command.junctionId }, this.ackDelayMs);
  }

  /** Delivers a response after `delayMs` without blocking the caller (delayed ACK simulation). */
  respondLater(response: ControllerResponseInput, delayMs: number): void {
    setTimeout(() => {
      this.respond(response).catch((error: unknown) =>
        this.logError(`Simulated controller response for ${response.commandId} failed`, error),
      );
    }, delayMs);
  }
}
