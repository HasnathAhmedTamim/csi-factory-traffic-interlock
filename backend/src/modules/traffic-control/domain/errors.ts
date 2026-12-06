export type DomainErrorCode =
  | "SIGNAL_CONFLICT"
  | "DIRECT_GREEN_TO_GREEN"
  | "YELLOW_SKIPPED"
  | "CLEARANCE_TOO_SHORT"
  | "INVALID_SIGNAL_TRANSITION"
  | "INVALID_MODE_TRANSITION"
  | "DEGRADED_EXIT_UNVERIFIED"
  | "TARGET_NOT_ALLOWED_IN_MODE";

/** A business-rule violation. Carries a stable code that the presentation layer maps to HTTP. */
export class DomainError extends Error {
  constructor(
    readonly code: DomainErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "DomainError";
  }
}

/** A violation of a signal safety invariant. Never recoverable by retrying the same action. */
export class SafetyViolationError extends DomainError {
  constructor(code: DomainErrorCode, message: string) {
    super(code, message);
    this.name = "SafetyViolationError";
  }
}
