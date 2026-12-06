-- CreateEnum
CREATE TYPE "Direction" AS ENUM ('NORTH', 'SOUTH', 'EAST', 'WEST');

-- CreateEnum
CREATE TYPE "Phase" AS ENUM ('NORTH_SOUTH', 'EAST_WEST');

-- CreateEnum
CREATE TYPE "SignalColor" AS ENUM ('RED', 'YELLOW', 'GREEN');

-- CreateEnum
CREATE TYPE "OperatingMode" AS ENUM ('AUTOMATIC', 'MANUAL', 'EMERGENCY', 'DEGRADED');

-- CreateEnum
CREATE TYPE "ControllerStatus" AS ENUM ('UNKNOWN', 'ONLINE', 'OFFLINE');

-- CreateEnum
CREATE TYPE "VehicleType" AS ENUM ('EMERGENCY', 'TRUCK', 'FORKLIFT', 'EMPLOYEE_VEHICLE');

-- CreateEnum
CREATE TYPE "VehicleStatus" AS ENUM ('WAITING', 'CLEARED');

-- CreateEnum
CREATE TYPE "TelemetryEventType" AS ENUM ('VEHICLE_ARRIVED', 'VEHICLE_CLEARED');

-- CreateEnum
CREATE TYPE "TelemetryOutcome" AS ENUM ('APPLIED', 'IGNORED_STALE', 'IGNORED_NO_EFFECT');

-- CreateEnum
CREATE TYPE "TransitionStage" AS ENUM ('YELLOW', 'ALL_RED', 'GREEN');

-- CreateEnum
CREATE TYPE "TransitionStatus" AS ENUM ('IN_PROGRESS', 'COMPLETED', 'ABORTED');

-- CreateEnum
CREATE TYPE "TransitionReason" AS ENUM ('SCHEDULED', 'EMERGENCY', 'MANUAL', 'RECOVERY');

-- CreateEnum
CREATE TYPE "OperatorCommandType" AS ENUM ('MANUAL_GREEN_REQUEST', 'RETURN_TO_AUTOMATIC');

-- CreateEnum
CREATE TYPE "OperatorCommandStatus" AS ENUM ('ACCEPTED', 'REJECTED', 'SUPERSEDED', 'EXPIRED', 'COMPLETED');

-- CreateEnum
CREATE TYPE "ControllerCommandStatus" AS ENUM ('PENDING', 'ACKED', 'NACKED', 'OFFLINE', 'TIMED_OUT', 'SUPERSEDED');

-- CreateEnum
CREATE TYPE "AuditEventType" AS ENUM ('JUNCTION_CREATED', 'TELEMETRY_APPLIED', 'TELEMETRY_DUPLICATE', 'TELEMETRY_IGNORED', 'OPERATOR_COMMAND_ACCEPTED', 'OPERATOR_COMMAND_REJECTED', 'MODE_CHANGED', 'TRANSITION_STARTED', 'TRANSITION_STAGE_CHANGED', 'TRANSITION_COMPLETED', 'TRANSITION_ABORTED', 'CONTROLLER_COMMAND_SENT', 'CONTROLLER_ACK', 'CONTROLLER_NACK', 'CONTROLLER_OFFLINE', 'CONTROLLER_TIMEOUT', 'CONTROLLER_RESPONSE_IGNORED', 'MANUAL_OVERRIDE_EXPIRED', 'EMERGENCY_PREEMPTION', 'RECOVERY');

-- CreateTable
CREATE TABLE "junctions" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "mode" "OperatingMode" NOT NULL DEFAULT 'AUTOMATIC',
    "controllerStatus" "ControllerStatus" NOT NULL DEFAULT 'UNKNOWN',
    "activePhase" "Phase",
    "manualPhase" "Phase",
    "manualExpiresAt" TIMESTAMP(3),
    "degradedReason" TEXT,
    "minGreenSeconds" INTEGER NOT NULL DEFAULT 10,
    "starvationThresholdSeconds" INTEGER NOT NULL DEFAULT 60,
    "manualOverrideSeconds" INTEGER NOT NULL DEFAULT 120,
    "commandTimeoutSeconds" INTEGER NOT NULL DEFAULT 5,
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "junctions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "approaches" (
    "junctionId" TEXT NOT NULL,
    "direction" "Direction" NOT NULL,
    "desiredState" "SignalColor" NOT NULL DEFAULT 'RED',
    "actualState" "SignalColor",
    "actualConfirmedAt" TIMESTAMP(3),
    "lastGreenEndedAt" TIMESTAMP(3),

    CONSTRAINT "approaches_pkey" PRIMARY KEY ("junctionId","direction")
);

-- CreateTable
CREATE TABLE "vehicles" (
    "junctionId" TEXT NOT NULL,
    "vehicleId" TEXT NOT NULL,
    "vehicleType" "VehicleType" NOT NULL,
    "direction" "Direction" NOT NULL,
    "status" "VehicleStatus" NOT NULL,
    "arrivedAt" TIMESTAMP(3) NOT NULL,
    "clearedAt" TIMESTAMP(3),
    "lastSequenceNo" INTEGER NOT NULL,

    CONSTRAINT "vehicles_pkey" PRIMARY KEY ("junctionId","vehicleId")
);

-- CreateTable
CREATE TABLE "telemetry_events" (
    "id" UUID NOT NULL,
    "eventId" TEXT NOT NULL,
    "junctionId" TEXT NOT NULL,
    "vehicleId" TEXT NOT NULL,
    "vehicleType" "VehicleType" NOT NULL,
    "direction" "Direction" NOT NULL,
    "eventType" "TelemetryEventType" NOT NULL,
    "sequenceNo" INTEGER NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "outcome" "TelemetryOutcome" NOT NULL,
    "outcomeNote" TEXT,

    CONSTRAINT "telemetry_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "phase_transitions" (
    "id" UUID NOT NULL,
    "junctionId" TEXT NOT NULL,
    "fromPhase" "Phase",
    "toPhase" "Phase" NOT NULL,
    "reason" "TransitionReason" NOT NULL,
    "stage" "TransitionStage" NOT NULL,
    "status" "TransitionStatus" NOT NULL DEFAULT 'IN_PROGRESS',
    "stageDueAt" TIMESTAMP(3),
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "note" TEXT,

    CONSTRAINT "phase_transitions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "operator_commands" (
    "id" UUID NOT NULL,
    "junctionId" TEXT NOT NULL,
    "requestId" TEXT,
    "type" "OperatorCommandType" NOT NULL,
    "requestedPhase" "Phase",
    "status" "OperatorCommandStatus" NOT NULL,
    "statusReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),

    CONSTRAINT "operator_commands_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "controller_commands" (
    "id" UUID NOT NULL,
    "junctionId" TEXT NOT NULL,
    "transitionId" UUID,
    "targetSignals" JSONB NOT NULL,
    "status" "ControllerCommandStatus" NOT NULL DEFAULT 'PENDING',
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "timeoutAt" TIMESTAMP(3) NOT NULL,
    "respondedAt" TIMESTAMP(3),
    "responseNote" TEXT,

    CONSTRAINT "controller_commands_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" BIGSERIAL NOT NULL,
    "junctionId" TEXT NOT NULL,
    "eventType" "AuditEventType" NOT NULL,
    "direction" "Direction",
    "mode" "OperatingMode" NOT NULL,
    "message" TEXT NOT NULL,
    "data" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "vehicles_junctionId_status_direction_idx" ON "vehicles"("junctionId", "status", "direction");

-- CreateIndex
CREATE UNIQUE INDEX "telemetry_events_eventId_key" ON "telemetry_events"("eventId");

-- CreateIndex
CREATE INDEX "telemetry_events_junctionId_vehicleId_sequenceNo_idx" ON "telemetry_events"("junctionId", "vehicleId", "sequenceNo");

-- CreateIndex
CREATE INDEX "telemetry_events_junctionId_receivedAt_idx" ON "telemetry_events"("junctionId", "receivedAt");

-- CreateIndex
CREATE INDEX "phase_transitions_status_stageDueAt_idx" ON "phase_transitions"("status", "stageDueAt");

-- CreateIndex
CREATE INDEX "phase_transitions_junctionId_startedAt_idx" ON "phase_transitions"("junctionId", "startedAt");

-- CreateIndex
CREATE UNIQUE INDEX "operator_commands_requestId_key" ON "operator_commands"("requestId");

-- CreateIndex
CREATE INDEX "operator_commands_junctionId_createdAt_idx" ON "operator_commands"("junctionId", "createdAt");

-- CreateIndex
CREATE INDEX "controller_commands_status_timeoutAt_idx" ON "controller_commands"("status", "timeoutAt");

-- CreateIndex
CREATE INDEX "controller_commands_junctionId_sentAt_idx" ON "controller_commands"("junctionId", "sentAt");

-- CreateIndex
CREATE INDEX "audit_logs_junctionId_createdAt_idx" ON "audit_logs"("junctionId", "createdAt");

-- CreateIndex
CREATE INDEX "audit_logs_junctionId_eventType_idx" ON "audit_logs"("junctionId", "eventType");

-- CreateIndex
CREATE INDEX "audit_logs_junctionId_direction_idx" ON "audit_logs"("junctionId", "direction");

-- CreateIndex
CREATE INDEX "audit_logs_junctionId_mode_idx" ON "audit_logs"("junctionId", "mode");

-- AddForeignKey
ALTER TABLE "approaches" ADD CONSTRAINT "approaches_junctionId_fkey" FOREIGN KEY ("junctionId") REFERENCES "junctions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_junctionId_fkey" FOREIGN KEY ("junctionId") REFERENCES "junctions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "telemetry_events" ADD CONSTRAINT "telemetry_events_junctionId_fkey" FOREIGN KEY ("junctionId") REFERENCES "junctions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "phase_transitions" ADD CONSTRAINT "phase_transitions_junctionId_fkey" FOREIGN KEY ("junctionId") REFERENCES "junctions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "operator_commands" ADD CONSTRAINT "operator_commands_junctionId_fkey" FOREIGN KEY ("junctionId") REFERENCES "junctions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "controller_commands" ADD CONSTRAINT "controller_commands_junctionId_fkey" FOREIGN KEY ("junctionId") REFERENCES "junctions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "controller_commands" ADD CONSTRAINT "controller_commands_transitionId_fkey" FOREIGN KEY ("transitionId") REFERENCES "phase_transitions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_junctionId_fkey" FOREIGN KEY ("junctionId") REFERENCES "junctions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ─── Constraints not expressible in schema.prisma ─────────────────────────────

-- Junction ids are URL-safe slugs; configuration values must be positive.
ALTER TABLE "junctions"
  ADD CONSTRAINT "junctions_id_format" CHECK ("id" ~ '^[a-z0-9][a-z0-9-]{1,39}$'),
  ADD CONSTRAINT "junctions_config_positive" CHECK (
    "minGreenSeconds" > 0 AND "starvationThresholdSeconds" > 0
    AND "manualOverrideSeconds" > 0 AND "commandTimeoutSeconds" > 0
  ),
  ADD CONSTRAINT "junctions_version_non_negative" CHECK ("version" >= 0);

ALTER TABLE "vehicles"
  ADD CONSTRAINT "vehicles_sequence_non_negative" CHECK ("lastSequenceNo" >= 0);

ALTER TABLE "telemetry_events"
  ADD CONSTRAINT "telemetry_events_sequence_non_negative" CHECK ("sequenceNo" >= 0);

-- A transition always moves to a different phase.
ALTER TABLE "phase_transitions"
  ADD CONSTRAINT "phase_transitions_changes_phase" CHECK ("fromPhase" IS NULL OR "fromPhase" <> "toPhase");

-- At most one in-progress transition and one pending controller command per junction.
CREATE UNIQUE INDEX "phase_transitions_one_in_progress"
  ON "phase_transitions" ("junctionId") WHERE "status" = 'IN_PROGRESS';
CREATE UNIQUE INDEX "controller_commands_one_pending"
  ON "controller_commands" ("junctionId") WHERE "status" = 'PENDING';

-- Safety invariant (defence in depth): NORTH+SOUTH and EAST+WEST must never both be non-RED,
-- in either desired or actual state. Deferred so a multi-row update is checked at commit.
CREATE FUNCTION "approaches_check_no_conflict"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  ns_desired boolean; ew_desired boolean; ns_actual boolean; ew_actual boolean;
BEGIN
  SELECT
    coalesce(bool_or("direction" IN ('NORTH', 'SOUTH') AND "desiredState" <> 'RED'), false),
    coalesce(bool_or("direction" IN ('EAST', 'WEST') AND "desiredState" <> 'RED'), false),
    coalesce(bool_or("direction" IN ('NORTH', 'SOUTH') AND "actualState" <> 'RED'), false),
    coalesce(bool_or("direction" IN ('EAST', 'WEST') AND "actualState" <> 'RED'), false)
  INTO ns_desired, ew_desired, ns_actual, ew_actual
  FROM "approaches" WHERE "junctionId" = NEW."junctionId";

  IF ns_desired AND ew_desired THEN
    RAISE EXCEPTION 'Safety invariant violated at junction %: conflicting desired signals', NEW."junctionId"
      USING ERRCODE = 'check_violation';
  END IF;
  IF ns_actual AND ew_actual THEN
    RAISE EXCEPTION 'Safety invariant violated at junction %: conflicting actual signals', NEW."junctionId"
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "approaches_no_conflicting_signals"
  AFTER INSERT OR UPDATE ON "approaches"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION "approaches_check_no_conflict"();

-- Audit history is append-only.
CREATE FUNCTION "audit_logs_block_mutation"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only: % is not allowed', TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TRIGGER "audit_logs_append_only"
  BEFORE UPDATE OR DELETE ON "audit_logs"
  FOR EACH ROW EXECUTE FUNCTION "audit_logs_block_mutation"();
