"use client";

import { AlertTriangle, TrafficCone, WifiOff, X } from "lucide-react";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { useConsole } from "@/features/console-context";
import { cn } from "@/lib/utils";
import { SidebarNav } from "./sidebar-nav";
import { TopBar } from "./top-bar";

function Brand() {
  return (
    <Link href="/" className="flex items-center gap-2.5">
      <span className="flex size-8 items-center justify-center rounded-lg bg-primary/15 text-primary ring-1 ring-primary/30">
        <TrafficCone className="size-4.5" />
      </span>
      <span className="leading-tight">
        <span className="block font-mono text-sm font-semibold tracking-wider uppercase">CSI Interlock</span>
        <span className="block text-[11px] text-muted-foreground">Factory traffic &amp; bay control</span>
      </span>
    </Link>
  );
}

/** Connection problems, shown on every page above the content. */
function ConnectionBanners() {
  const { junctions, listError, streamStatus, selectedId } = useConsole();
  return (
    <>
      {listError && junctions && (
        <div role="alert" className="flex items-center gap-2 rounded-lg border border-stop-500/40 bg-stop-500/10 p-3 text-sm text-stop-200">
          <WifiOff className="size-4 shrink-0" /> Backend unreachable ({listError}). Showing the last known state; retrying…
        </div>
      )}
      {selectedId && streamStatus === "reconnecting" && (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-lg border border-caution-500/40 bg-caution-500/10 p-3 text-sm text-caution-200"
        >
          <AlertTriangle className="size-4 shrink-0" /> Live updates lost — reconnecting. The values below may be out of date.
        </div>
      )}
    </>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const { selectedId } = useConsole();
  const [navOpen, setNavOpen] = useState(false);

  return (
    <div className="flex min-h-full flex-1">
      {/* Desktop sidebar */}
      <aside className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col border-r bg-sidebar lg:flex">
        <div className="border-b px-4 py-3.5">
          <Brand />
        </div>
        <SidebarNav selectedId={selectedId} />
        <div className="mt-auto border-t p-4 text-[11px] leading-relaxed text-muted-foreground">
          Signals change only through YELLOW → ALL RED → GREEN, and only after the PLC acknowledges.
        </div>
      </aside>

      {/* Mobile / tablet drawer */}
      <div className={cn("fixed inset-0 z-40 lg:hidden", !navOpen && "pointer-events-none")} aria-hidden={!navOpen}>
        <div className={cn("absolute inset-0 bg-black/60 transition-opacity", navOpen ? "opacity-100" : "opacity-0")} onClick={() => setNavOpen(false)} />
        <aside
          className={cn(
            "absolute inset-y-0 left-0 flex w-64 flex-col border-r bg-sidebar transition-transform",
            navOpen ? "translate-x-0" : "-translate-x-full",
          )}
        >
          <div className="flex items-center justify-between border-b px-4 py-3">
            <Brand />
            <Button variant="ghost" size="icon" onClick={() => setNavOpen(false)} aria-label="Close navigation">
              <X />
            </Button>
          </div>
          {navOpen && <SidebarNav selectedId={selectedId} onNavigate={() => setNavOpen(false)} />}
        </aside>
      </div>

      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar onMenuClick={() => setNavOpen(true)} />
        <main className="mx-auto w-full max-w-[1760px] flex-1 space-y-4 px-4 py-5 lg:px-6">
          <ConnectionBanners />
          {children}
        </main>
      </div>
    </div>
  );
}
