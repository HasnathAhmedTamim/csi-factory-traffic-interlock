// Public interface of the junctions module (configuration and retrieval).
export {
  JunctionService,
  type CreateJunctionResult,
  type JunctionRepository,
  type JunctionSummary,
  type JunctionView,
  type NewJunction,
} from "./application/junction-service.js";
export {
  PrismaJunctionRepository,
  createJunction,
  findJunctionById,
} from "./infrastructure/prisma-junction-repository.js";
export { createJunctionSchema, junctionRouter, toJunctionDto, toSummaryDto } from "./presentation/junction-routes.js";
