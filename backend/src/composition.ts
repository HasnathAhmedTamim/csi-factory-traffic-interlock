import type { PrismaClient } from "@prisma/client";
import type { Express } from "express";
import { createApp } from "./app.js";
import { AuditHistoryService, PrismaAuditRepository, auditRouter } from "./modules/audit/index.js";
import { SimulatedPlc, controllerRouter } from "./modules/controller/index.js";
import { JunctionService, PrismaJunctionRepository, junctionRouter, toJunctionDto } from "./modules/junctions/index.js";
import { JunctionChangeBus, streamRouter, type StreamOptions } from "./modules/realtime/index.js";
import { PrismaTelemetryRepository, TelemetryIngestionService, telemetryRouter } from "./modules/telemetry/index.js";
import {
  JunctionControlService,
  PrismaJunctionControlRepository,
  commandRouter,
} from "./modules/traffic-control/index.js";
import { KeyedSerialQueue } from "./shared/application/keyed-serial-queue.js";

export interface SystemOptions {
  prisma: PrismaClient;
  corsOrigins: string[];
  clock?: () => Date;
  plcAckDelayMs?: number;
  stream?: StreamOptions;
  logError?: (message: string, error: unknown) => void;
}

export interface System {
  app: Express;
  control: JunctionControlService;
  telemetry: TelemetryIngestionService;
  junctions: JunctionService;
  plc: SimulatedPlc;
  changes: JunctionChangeBus;
}

/** Wires the modules together (composition root), shared by the server and the integration tests. */
export function createSystem(options: SystemOptions): System {
  const { prisma } = options;
  const changes = new JunctionChangeBus();

  // One queue per process: telemetry, commands, controller responses and timers for a junction never overlap.
  const junctionQueue = new KeyedSerialQueue();
  const control = new JunctionControlService(
    new PrismaJunctionControlRepository(prisma),
    junctionQueue,
    options.clock,
    options.logError,
  );
  control.onChange((id) => changes.publish(id));

  const telemetry = new TelemetryIngestionService(new PrismaTelemetryRepository(prisma), junctionQueue, (id, result) => {
    changes.publish(id);
    // A changed queue may change the scheduling decision (e.g. emergency pre-emption).
    if (result.kind === "RECORDED" && result.outcome === "APPLIED") control.poke(id);
  });

  // A new junction is synchronised with its controller straight away (ALL_RED must be confirmed first).
  const junctions = new JunctionService(new PrismaJunctionRepository(prisma), (id) => control.poke(id));
  const audit = new AuditHistoryService(new PrismaAuditRepository(prisma));

  // Simulated PLC link: receives committed controller commands and answers through the same use case.
  const plc = new SimulatedPlc((response) => control.handleControllerResponse(response), options.plcAckDelayMs, options.logError);
  control.onCommandIssued((command) => plc.receive(command));

  const app = createApp({
    corsOrigins: options.corsOrigins,
    checkDatabase: async () => {
      await prisma.$queryRaw`SELECT 1`;
    },
    apiRouters: [
      junctionRouter(junctions),
      auditRouter(audit),
      streamRouter(
        changes,
        {
          snapshot: async (id) => {
            const view = await junctions.view(id);
            return view ? { version: view.version, body: toJunctionDto(view) } : null;
          },
          version: (id) => junctions.version(id),
        },
        options.stream,
      ),
      telemetryRouter(telemetry),
      commandRouter(control),
      controllerRouter(control, plc),
    ],
  });

  return { app, control, telemetry, junctions, plc, changes };
}
