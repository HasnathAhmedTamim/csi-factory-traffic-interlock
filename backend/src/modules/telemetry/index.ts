// Public interface of the telemetry module.
export {
  TelemetryIngestionService,
  type IngestResult,
  type TelemetryRepository,
} from "./application/ingest-telemetry-event.js";
export * from "./domain/telemetry.js";
export { PrismaTelemetryRepository, readQueueSnapshot } from "./infrastructure/prisma-telemetry-repository.js";
export { telemetryRouter, toQueuesDto } from "./presentation/telemetry-routes.js";
