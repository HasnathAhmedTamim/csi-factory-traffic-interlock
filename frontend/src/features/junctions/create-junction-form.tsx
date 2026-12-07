"use client";

import { Plus } from "lucide-react";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api, ApiError } from "@/lib/api";

const ID_PATTERN = /^[a-z0-9][a-z0-9-]{1,39}$/;

interface Field {
  key: "min_green_seconds" | "starvation_threshold_seconds" | "manual_override_seconds" | "command_timeout_seconds";
  label: string;
  min: number;
  max: number;
  fallback: number;
}

const FIELDS: Field[] = [
  { key: "min_green_seconds", label: "Min green (s)", min: 1, max: 600, fallback: 10 },
  { key: "starvation_threshold_seconds", label: "Starvation (s)", min: 10, max: 3600, fallback: 60 },
  { key: "manual_override_seconds", label: "Manual override (s)", min: 10, max: 3600, fallback: 120 },
  { key: "command_timeout_seconds", label: "PLC timeout (s)", min: 1, max: 60, fallback: 5 },
];

/** Creates a junction (e.g. "junction-b"). Validated here for quick feedback and again by the backend. */
export function CreateJunctionForm({
  onCreated,
  onCancel,
  idPrefix = "",
}: {
  onCreated: (id: string) => void;
  onCancel?: () => void;
  /** Distinguishes input ids when the form appears twice on a page (page form + dialog). */
  idPrefix?: string;
}) {
  const [id, setId] = useState("");
  const [name, setName] = useState("");
  const [config, setConfig] = useState<Record<Field["key"], string>>({
    min_green_seconds: "",
    starvation_threshold_seconds: "",
    manual_override_seconds: "",
    command_timeout_seconds: "",
  });
  const [submitting, setSubmitting] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  const idError = id && !ID_PATTERN.test(id) ? "2–40 lowercase letters, digits or dashes" : null;
  const fieldError = (f: Field) => {
    const raw = config[f.key];
    if (!raw) return null;
    const n = Number(raw);
    return Number.isInteger(n) && n >= f.min && n <= f.max ? null : `${f.min}–${f.max}`;
  };
  const invalid = !id || !name.trim() || !!idError || FIELDS.some((f) => fieldError(f));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (invalid) return;
    setSubmitting(true);
    setServerError(null);
    try {
      const body = Object.fromEntries(FIELDS.filter((f) => config[f.key]).map((f) => [f.key, Number(config[f.key])]));
      const created = await api.createJunction({ id, name: name.trim(), ...body });
      toast.success(`Junction ${created.name} created`, { description: "Synchronising with its controller (ALL_RED)…" });
      onCreated(created.id);
    } catch (e) {
      if (e instanceof ApiError) {
        const details = Array.isArray(e.details)
          ? (e.details as Array<{ path: string; message: string }>).map((d) => `${d.path}: ${d.message}`).join("; ")
          : "";
        setServerError(`${e.code}: ${e.message}${details ? ` (${details})` : ""}`);
      } else {
        setServerError(String(e));
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-3" aria-label="Create junction" noValidate>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor={`${idPrefix}junction-id`}>Junction id</Label>
          <Input
            id={`${idPrefix}junction-id`}
            placeholder="junction-b"
            value={id}
            onChange={(e) => setId(e.target.value.toLowerCase())}
            aria-invalid={!!idError}
            autoComplete="off"
          />
          {idError && <p className="text-xs text-destructive">{idError}</p>}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${idPrefix}junction-name`}>Name</Label>
          <Input id={`${idPrefix}junction-name`} placeholder="Junction B" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {FIELDS.map((f) => (
          <div key={f.key} className="space-y-1.5">
            <Label htmlFor={`${idPrefix}${f.key}`} className="text-xs">
              {f.label}
            </Label>
            <Input
              id={`${idPrefix}${f.key}`}
              type="number"
              inputMode="numeric"
              placeholder={String(f.fallback)}
              value={config[f.key]}
              onChange={(e) => setConfig((c) => ({ ...c, [f.key]: e.target.value }))}
              aria-invalid={!!fieldError(f)}
            />
            {fieldError(f) && <p className="text-xs text-destructive">{fieldError(f)}</p>}
          </div>
        ))}
      </div>
      {serverError && (
        <div role="alert" className="rounded-lg border border-stop-500/40 bg-stop-500/10 p-2 text-sm text-stop-300">
          {serverError}
        </div>
      )}
      <div className="flex gap-2">
        <Button type="submit" disabled={invalid || submitting}>
          <Plus /> {submitting ? "Creating…" : "Create junction"}
        </Button>
        {onCancel && (
          <Button type="button" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        )}
      </div>
    </form>
  );
}
