import { expect, test as base, type APIRequestContext, type Page } from "@playwright/test";
import { E2E_API_URL } from "./test-env";

/** Expected browser noise: Chrome logs every 4xx/5xx response a test deliberately triggers. */
const EXPECTED_CONSOLE_ERRORS = [/Failed to load resource: the server responded with a status of 4\d\d/];

export const test = base.extend<{ consoleErrors: string[] }>({
  // (The fixture callback is named `provide`, not `use`, so the React hooks lint rule does not misfire.)
  consoleErrors: async ({ page }, provide) => {
    const errors: string[] = [];
    page.on("console", (m) => {
      if (m.type() === "error" && !EXPECTED_CONSOLE_ERRORS.some((re) => re.test(m.text()))) errors.push(m.text());
    });
    page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
    await provide(errors);
    // Every test fails on unexpected console errors or uncaught exceptions.
    expect(errors, "unexpected browser console errors").toEqual([]);
  },
});
export { expect };

let counter = 0;
export function uniqueJunctionId(): string {
  counter++;
  return `e2e-${Date.now().toString(36)}-${counter}`;
}

/** Creates a junction through the real API. */
export async function createJunction(request: APIRequestContext, id: string, extra: Record<string, unknown> = {}) {
  const res = await request.post(`${E2E_API_URL}/api/junctions`, { data: { id, name: `E2E ${id}`, ...extra } });
  expect(res.status(), await res.text()).toBe(201);
}

export async function api<T>(request: APIRequestContext, path: string): Promise<T> {
  const res = await request.get(`${E2E_API_URL}${path}`);
  expect(res.ok()).toBe(true);
  return (await res.json()) as T;
}

/** Opens the console on a junction and waits until it is live and its controller has confirmed ALL_RED. */
export async function openJunction(page: Page, id: string) {
  await page.addInitScript((junctionId) => localStorage.setItem("csi.selectedJunction", junctionId), id);
  await page.goto(`/?j=${encodeURIComponent(id)}`);
  await expect(page.getByLabel("Junction", { exact: true })).toHaveValue(id);
  await expect(page.getByTestId("stream-status")).toHaveAttribute("data-status", "live");
  await expect(page.getByTestId("intersection")).toContainText(id);
  await expect(page.getByTestId("controller-badge")).toHaveText(/ONLINE/);
  for (const d of ["NORTH", "SOUTH", "EAST", "WEST"]) {
    await expect(page.getByTestId(`signal-${d}`)).toHaveAttribute("data-actual", "RED");
  }
}

/** Presses Confirm in the open confirmation dialog (sensitive actions need a deliberate second click). */
export async function confirm(page: Page) {
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Confirm" }).click();
  await expect(dialog).toHaveCount(0);
}

export const signal = (page: Page, direction: string) => page.getByTestId(`signal-${direction}`);

/** Samples the live conflict check until `done` resolves; returns how often a conflict was shown. */
export async function watchConflicts<T>(page: Page, done: Promise<T>): Promise<{ result: T; samples: number; conflicts: number }> {
  let finished = false;
  let samples = 0;
  let conflicts = 0;
  const sampler = (async () => {
    while (!finished) {
      const value = await page.getByTestId("conflict-check").getAttribute("data-conflict").catch(() => null);
      if (value !== null) {
        samples++;
        if (value === "true") conflicts++;
      }
      await page.waitForTimeout(200);
    }
  })();
  const result = await done;
  finished = true;
  await sampler;
  return { result, samples, conflicts };
}
