// Public interface of the traffic-control module. Other modules import from here only.
export * from "./domain/errors.js";
export * from "./domain/junction-control.js";
export * from "./domain/operating-mode.js";
export * from "./domain/scheduler.js";
export * from "./domain/signal-timeline.js";
export * from "./domain/signals.js";
export * from "./domain/traffic.js";
export {
  DuplicateRequestError,
  JunctionControlService,
  type CommandResult,
  type ControllerResponseInput,
  type ControllerResponseResult,
  type ControlSnapshot,
  type EvaluationResult,
  type IssuedCommand,
  type JunctionControlRepository,
} from "./application/junction-control-service.js";
export { PrismaJunctionControlRepository } from "./infrastructure/prisma-junction-control-repository.js";
export { commandRouter, toControlStateDto } from "./presentation/command-routes.js";
