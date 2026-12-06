-- AlterTable
ALTER TABLE "junctions" ADD COLUMN     "aspectSince" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "aspectStage" "TransitionStage" NOT NULL DEFAULT 'ALL_RED',
ADD COLUMN     "nextEvaluationAt" TIMESTAMP(3),
ADD COLUMN     "targetPhase" "Phase";

-- AlterTable
ALTER TABLE "phase_transitions" ALTER COLUMN "toPhase" DROP NOT NULL;

-- CreateIndex
CREATE INDEX "junctions_nextEvaluationAt_idx" ON "junctions"("nextEvaluationAt");

-- ALL_RED exactly when no phase is active: GREEN(p)/YELLOW(p) always name their phase.
ALTER TABLE "junctions"
  ADD CONSTRAINT "junctions_aspect_consistent" CHECK (("aspectStage" = 'ALL_RED') = ("activePhase" IS NULL));

-- A clearance may end back on the phase it left (e.g. the target switched back during YELLOW),
-- and a fail-safe clearance has no destination phase.
ALTER TABLE "phase_transitions" DROP CONSTRAINT "phase_transitions_changes_phase";
