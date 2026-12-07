"use client";

import { useState, type ReactNode } from "react";
import { Button } from "./button";
import { Dialog } from "./dialog";

/**
 * A sensitive operator action that needs a deliberate second click. `trigger` receives `open`;
 * the request is only sent when the operator presses Confirm in the dialog.
 */
export function ConfirmAction({
  trigger,
  title,
  description,
  details,
  tone = "default",
  onConfirm,
}: {
  trigger: (open: () => void) => ReactNode;
  title: string;
  description: ReactNode;
  details?: ReactNode;
  tone?: "default" | "danger";
  onConfirm: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      {trigger(() => setOpen(true))}
      <Dialog open={open} onOpenChange={setOpen} title={title} description={description}>
        {details && <div className="mb-4 rounded-lg border bg-muted/40 p-3 text-sm">{details}</div>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button
            variant={tone === "danger" ? "destructive" : "default"}
            autoFocus
            onClick={() => {
              setOpen(false);
              onConfirm();
            }}
          >
            Confirm
          </Button>
        </div>
      </Dialog>
    </>
  );
}
