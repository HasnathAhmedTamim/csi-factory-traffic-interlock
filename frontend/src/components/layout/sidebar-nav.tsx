"use client";

import { Car, Cpu, Gauge, LayoutDashboard, Network, ScrollText, TrafficCone, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

export const NAV_ITEMS: ReadonlyArray<{ href: string; label: string; icon: LucideIcon }> = [
  { href: "/", label: "Overview", icon: LayoutDashboard },
  { href: "/monitor", label: "Junction Monitor", icon: TrafficCone },
  { href: "/vehicles", label: "Vehicle Simulation", icon: Car },
  { href: "/controls", label: "Traffic Controls", icon: Gauge },
  { href: "/controller", label: "Controller Simulator", icon: Cpu },
  { href: "/audit", label: "Audit History", icon: ScrollText },
  { href: "/junctions", label: "Junction Management", icon: Network },
];

/** Main navigation. Links carry ?j= so the selected junction stays selected across pages and reloads. */
export function SidebarNav({ selectedId, onNavigate }: { selectedId: string | null; onNavigate?: () => void }) {
  const pathname = usePathname();
  return (
    <nav aria-label="Main" className="flex flex-col gap-0.5 p-3">
      {NAV_ITEMS.map(({ href, label, icon: Icon }) => {
        const active = pathname === href;
        return (
          <Link
            key={href}
            href={selectedId ? `${href}?j=${encodeURIComponent(selectedId)}` : href}
            onClick={onNavigate}
            aria-current={active ? "page" : undefined}
            className={cn(
              "flex items-center gap-3 rounded-lg border-l-2 px-3 py-2 text-sm transition-colors",
              active
                ? "border-primary bg-sidebar-accent font-medium text-sidebar-accent-foreground"
                : "border-transparent text-muted-foreground hover:bg-sidebar-accent/60 hover:text-sidebar-foreground",
            )}
          >
            <Icon className={cn("size-4 shrink-0", active && "text-primary")} />
            {label}
          </Link>
        );
      })}
    </nav>
  );
}
