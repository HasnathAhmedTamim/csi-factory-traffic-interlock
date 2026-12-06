import Link from "next/link";
import type { ReactNode } from "react";
import { BackendStatus } from "./backend-status";

const NAV_ITEMS = [{ href: "/", label: "Operator Console" }] as const;

export function AppShell({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-full flex-1 flex-col">
      <header className="border-b bg-card">
        <div className="mx-auto flex w-full max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-6">
            <Link href="/" className="font-mono text-sm font-semibold tracking-wider uppercase">
              CSI <span className="text-muted-foreground">Traffic Interlock</span>
            </Link>
            <nav aria-label="Main" className="flex gap-4 text-sm">
              {NAV_ITEMS.map((item) => (
                <Link key={item.href} href={item.href} className="text-muted-foreground hover:text-foreground">
                  {item.label}
                </Link>
              ))}
            </nav>
          </div>
          <BackendStatus />
        </div>
      </header>
      <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-6">{children}</main>
    </div>
  );
}
