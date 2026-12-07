"use client";

import { WifiOff } from "lucide-react";
import type { ReactNode } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import type { Junction } from "@/lib/types";
import { useConsole } from "./console-context";
import { CreateJunctionForm } from "./junctions/create-junction-form";

export function PageHeader({ title, description, children }: { title: string; description: string; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
        <p className="text-sm text-muted-foreground">{description}</p>
      </div>
      {children}
    </div>
  );
}

function LoadingGrid() {
  return (
    <div className="grid gap-4 lg:grid-cols-12" aria-busy="true" aria-label="Loading">
      <Skeleton className="h-[480px] lg:col-span-7" />
      <Skeleton className="h-[480px] lg:col-span-5" />
    </div>
  );
}

/**
 * Renders `children` with the live junction once it is available. Until then it shows what is
 * really happening: backend unreachable, loading, or no junction created yet.
 */
export function JunctionGate({ children, loading }: { children: (junction: Junction) => ReactNode; loading?: ReactNode }) {
  const { junctions, listError, junction, refresh } = useConsole();

  if (listError && !junctions) {
    return (
      <div role="alert" className="flex items-start gap-3 rounded-xl border border-stop-500/40 bg-stop-500/10 p-4 text-stop-200">
        <WifiOff className="mt-0.5 size-5 shrink-0" />
        <div>
          <div className="font-semibold">Backend unreachable</div>
          <div className="text-sm">{listError}. Retrying every 5 seconds…</div>
        </div>
      </div>
    );
  }

  if (!junctions) return loading ?? <LoadingGrid />;

  if (junctions.length === 0) {
    return (
      <Card className="mx-auto max-w-2xl">
        <CardHeader>
          <CardTitle>No junctions yet</CardTitle>
          <CardDescription>Create the first junction to start operating it.</CardDescription>
        </CardHeader>
        <CardContent>
          <CreateJunctionForm onCreated={(id) => void refresh(id)} />
        </CardContent>
      </Card>
    );
  }

  if (!junction) return loading ?? <LoadingGrid />;
  return <>{children(junction)}</>;
}
