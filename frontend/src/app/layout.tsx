import type { Metadata } from "next";
import { AppShell } from "@/components/layout/app-shell";
import { Toaster } from "@/components/ui/sonner";
import { ConsoleProvider } from "@/features/console-context";
import "./globals.css";

export const metadata: Metadata = {
  title: "CSI Traffic Interlock — Operator Console",
  description: "Factory floor traffic and bay interlock operator console",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className="dark h-full antialiased">
      <body className="min-h-full flex flex-col">
        <ConsoleProvider>
          <AppShell>{children}</AppShell>
        </ConsoleProvider>
        <Toaster position="bottom-right" richColors closeButton />
      </body>
    </html>
  );
}
