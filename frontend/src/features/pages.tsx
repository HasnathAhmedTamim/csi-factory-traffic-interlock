"use client";

import type { ReactNode } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useConsole } from "./console-context";
import { ControllerStatusPanel } from "./controller/controller-status-panel";
import { ControllerControls } from "./controls/controller-controls";
import { OperatorCommands } from "./controls/operator-commands";
import { StressTest } from "./controls/stress-test";
import { VehicleControls } from "./controls/vehicle-controls";
import { AuditHistory } from "./history/audit-history";
import { IntersectionView } from "./intersection/intersection-view";
import { JunctionGate, PageHeader } from "./junction-gate";
import { JunctionManagement } from "./junctions/junction-management";
import { VehicleQueuePanel } from "./vehicles/vehicle-queue-panel";

// Focused pages. Each reuses the Overview components and the shared live state (one SSE connection).

function ControlCard({ title, description, children }: { title: string; description: string; children: ReactNode }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      {/* The card title already names the section; its inner heading stays for screen readers only. */}
      <CardContent className="[&_h3]:sr-only">{children}</CardContent>
    </Card>
  );
}

export function MonitorPage() {
  return (
    <>
      <PageHeader title="Junction Monitor" description="Desired and actual signals, transitions, queues and controller state." />
      <JunctionGate>
        {(junction) => (
          <div className="grid gap-4 xl:grid-cols-12 [&>*]:min-w-0">
            <div className="xl:col-span-7 2xl:col-span-8">
              <IntersectionView junction={junction} />
            </div>
            <div className="space-y-4 xl:col-span-5 2xl:col-span-4">
              <VehicleQueuePanel junction={junction} compact />
              <ControllerStatusPanel junction={junction} />
            </div>
          </div>
        )}
      </JunctionGate>
    </>
  );
}

export function VehiclesPage() {
  const { action } = useConsole();
  return (
    <>
      <PageHeader title="Vehicle Simulation" description="Send real telemetry events: arrivals, clearances and emergency vehicles." />
      <JunctionGate>
        {(junction) => (
          <div className="grid gap-4 xl:grid-cols-12 [&>*]:min-w-0">
            <div className="xl:col-span-4">
              <ControlCard title="Vehicle events" description="Each button posts a telemetry event to the backend.">
                <VehicleControls junction={junction} action={action} />
              </ControlCard>
            </div>
            <div className="xl:col-span-8">
              <VehicleQueuePanel junction={junction} />
            </div>
          </div>
        )}
      </JunctionGate>
    </>
  );
}

export function ControlsPage() {
  const { action } = useConsole();
  return (
    <>
      <PageHeader title="Traffic Controls" description="Operator commands and the concurrent stress test, with the live intersection alongside." />
      <JunctionGate>
        {(junction) => (
          <div className="grid gap-4 xl:grid-cols-12 [&>*]:min-w-0">
            <div className="space-y-4 xl:col-span-5">
              <ControlCard title="Operator commands" description="Requests are validated by the backend's safety rules.">
                <OperatorCommands junction={junction} action={action} />
              </ControlCard>
              <ControlCard title="Vehicles" description="Arrivals, clearances and emergency vehicles.">
                <VehicleControls junction={junction} action={action} />
              </ControlCard>
              <ControlCard title="Concurrency" description="Five simultaneous requests against this junction.">
                <StressTest junction={junction} />
              </ControlCard>
            </div>
            <div className="xl:col-span-7">
              <IntersectionView junction={junction} />
            </div>
          </div>
        )}
      </JunctionGate>
    </>
  );
}

export function ControllerPage() {
  const { action } = useConsole();
  return (
    <>
      <PageHeader title="Controller Simulator" description="Answer PLC commands with ACK, NACK, OFFLINE or a delayed ACK." />
      <JunctionGate>
        {(junction) => (
          <div className="grid gap-4 xl:grid-cols-12 [&>*]:min-w-0">
            <div className="xl:col-span-4">
              <ControlCard title="Simulated PLC" description="Responses go to POST /api/controller/ack.">
                <ControllerControls junction={junction} action={action} />
              </ControlCard>
            </div>
            <div className="xl:col-span-8">
              <ControllerStatusPanel junction={junction} />
            </div>
          </div>
        )}
      </JunctionGate>
    </>
  );
}

export function AuditPage() {
  return (
    <>
      <PageHeader title="Audit History" description="Append-only record of every decision, command and controller response." />
      <JunctionGate>{(junction) => <AuditHistory junctionId={junction.id} version={junction.version} />}</JunctionGate>
    </>
  );
}

export function JunctionsPage() {
  return (
    <>
      <PageHeader title="Junction Management" description="Junctions, their read-only configuration, and creating new ones." />
      <JunctionManagement />
    </>
  );
}
