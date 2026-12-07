"use client";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useConsole } from "./console-context";
import { ControllerControls } from "./controls/controller-controls";
import { OperatorCommands } from "./controls/operator-commands";
import { StressTest } from "./controls/stress-test";
import { VehicleControls } from "./controls/vehicle-controls";
import { AuditHistory } from "./history/audit-history";
import { IntersectionView } from "./intersection/intersection-view";
import { JunctionGate, PageHeader } from "./junction-gate";
import { OverviewStats } from "./overview/overview-stats";
import { VehicleQueuePanel } from "./vehicles/vehicle-queue-panel";

/** Overview: the complete operator console on one page. Every value comes from the API / live SSE state. */
export function OperatorConsole() {
  const { junctions, listedAt, action } = useConsole();

  return (
    <>
      <PageHeader title="Overview" description="Live state of the selected junction, every operator control, and its audit trail." />
      <JunctionGate>
        {(junction) => (
          <>
            <OverviewStats junction={junction} junctions={junctions ?? []} listedAt={listedAt} />
            <div className="grid gap-4 lg:grid-cols-12 [&>*]:min-w-0">
              <div className="lg:col-span-7 2xl:col-span-8">
                <IntersectionView junction={junction} />
              </div>
              <Card className="lg:col-span-5 2xl:col-span-4">
                <CardHeader>
                  <CardTitle>Operator controls</CardTitle>
                  <CardDescription>Every control calls the backend; results arrive live.</CardDescription>
                </CardHeader>
                <CardContent className="space-y-6 [&>section+section]:border-t [&>section+section]:pt-5">
                  <VehicleControls junction={junction} action={action} />
                  <OperatorCommands junction={junction} action={action} />
                  <ControllerControls junction={junction} action={action} />
                  <StressTest junction={junction} />
                </CardContent>
              </Card>
            </div>
            <VehicleQueuePanel junction={junction} />
            <AuditHistory junctionId={junction.id} version={junction.version} />
          </>
        )}
      </JunctionGate>
    </>
  );
}
