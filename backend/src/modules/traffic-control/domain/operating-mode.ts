import { DomainError } from "./errors.js";
import type { OperatingMode, Phase } from "./traffic.js";

/**
 * Allowed operating-mode changes.
 * - EMERGENCY outranks MANUAL; a manual request cannot replace an active emergency.
 * - DEGRADED (fail-safe) is entered from any mode and left only to AUTOMATIC, after verification.
 */
const ALLOWED_MODE_CHANGES: Readonly<Record<OperatingMode, readonly OperatingMode[]>> = {
  AUTOMATIC: ["MANUAL", "EMERGENCY", "DEGRADED"],
  MANUAL: ["AUTOMATIC", "EMERGENCY", "DEGRADED"],
  EMERGENCY: ["AUTOMATIC", "DEGRADED"],
  DEGRADED: ["AUTOMATIC"],
};

export interface DegradedExitCheck {
  /** The controller is reachable and answering commands. */
  controllerOnline: boolean;
  /** Every actual signal is confirmed and equals the desired signal. */
  signalsInSync: boolean;
}

export function canChangeMode(from: OperatingMode, to: OperatingMode): boolean {
  return ALLOWED_MODE_CHANGES[from].includes(to);
}

export function assertModeChange(from: OperatingMode, to: OperatingMode, degradedExit?: DegradedExitCheck): void {
  if (!canChangeMode(from, to)) {
    throw new DomainError("INVALID_MODE_TRANSITION", `Operating mode cannot change from ${from} to ${to}`);
  }
  if (from === "DEGRADED" && !(degradedExit?.controllerOnline && degradedExit.signalsInSync)) {
    throw new DomainError(
      "DEGRADED_EXIT_UNVERIFIED",
      "Cannot leave DEGRADED until the controller is online and actual signals match desired signals",
    );
  }
}

/** In DEGRADED (fail-safe) mode the only allowed target is ALL_RED (null). */
export function assertTargetAllowed(mode: OperatingMode, target: Phase | null): void {
  if (mode === "DEGRADED" && target !== null) {
    throw new DomainError(
      "TARGET_NOT_ALLOWED_IN_MODE",
      `No phase may be given GREEN while the junction is DEGRADED (requested ${target})`,
    );
  }
}
