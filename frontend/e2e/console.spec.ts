import type { Page } from "@playwright/test";
import type { Junction } from "../src/lib/types";
import { api, confirm, createJunction, expect, openJunction, signal, test, uniqueJunctionId, watchConflicts } from "./fixtures";
import { E2E_API_URL } from "./test-env";

const PAGES = [
  { path: "/", link: "Overview", testIds: ["intersection", "audit-history", "stress-test"] },
  { path: "/monitor", link: "Junction Monitor", testIds: ["intersection", "controller-status", "vehicle-queues"] },
  { path: "/vehicles", link: "Vehicle Simulation", testIds: ["vehicle-queues"] },
  { path: "/controls", link: "Traffic Controls", testIds: ["intersection", "stress-test"] },
  { path: "/controller", link: "Controller Simulator", testIds: ["controller-status", "controller-pending"] },
  { path: "/audit", link: "Audit History", testIds: ["audit-history"] },
  { path: "/junctions", link: "Junction Management", testIds: ["junction-list", "junction-config"] },
] as const;

// Next.js (Cache Components) keeps previously visited pages mounted but hidden (React <Activity>),
// so after client-side navigation these tests address only the visible copy.
const visible = (page: Page, testId: string) => page.getByTestId(testId).filter({ visible: true });
const visibleSelect = (page: Page, id: string) => page.locator(`#${id}`).filter({ visible: true });

test.describe("navigation", () => {
  test("every page keeps the selected junction and the one shared live connection", async ({ page, request }) => {
    const id = uniqueJunctionId();
    await createJunction(request, id);
    let streams = 0;
    page.on("request", (r) => {
      if (r.url().includes(`/api/junctions/${id}/stream`)) streams++;
    });
    await openJunction(page, id);

    for (const { path, link, testIds } of [...PAGES.slice(1), PAGES[0]]) {
      await page.getByRole("link", { name: link, exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`${path === "/" ? "/" : path}\\?j=${id}$`));
      await expect(page.getByRole("link", { name: link, exact: true })).toHaveAttribute("aria-current", "page");
      await expect(page.getByLabel("Junction", { exact: true })).toHaveValue(id);
      await expect(page.getByTestId("stream-status")).toHaveAttribute("data-status", "live");
      for (const testId of testIds) await expect(visible(page, testId)).toBeVisible();
    }
    // Client-side navigation never reopened the SSE stream.
    expect(streams).toBe(1);
    await page.getByRole("link", { name: "Junction Management", exact: true }).click();
    await expect(visible(page, "junction-config")).toContainText("Read-only");
    await expect(visible(page, "junction-config")).toContainText("Minimum green");
  });

  test("confirmation dialogs: Cancel sends nothing, Confirm sends; audit shows recorded outcomes", async ({ page, request }) => {
    const id = uniqueJunctionId();
    await createJunction(request, id);
    await openJunction(page, id);

    await page.getByRole("button", { name: "Manual GREEN E–W" }).click();
    await expect(page.getByRole("dialog")).toContainText("Manual GREEN E–W?");
    await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
    await page.getByRole("radio", { name: /^EAST/ }).click();
    await page.getByRole("button", { name: /Emergency vehicle arrives EAST/ }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.waitForTimeout(1_500);
    const before = await api<{ items: Array<{ event_type: string }> }>(request, `/api/junctions/${id}/history?limit=100`);
    expect(before.items.map((e) => e.event_type)).not.toContain("OPERATOR_COMMAND_ACCEPTED");
    expect(before.items.map((e) => e.event_type)).not.toContain("TELEMETRY_APPLIED");
    await expect(page.getByTestId("mode-badge")).toHaveText("AUTOMATIC");

    await page.getByRole("button", { name: /Emergency vehicle arrives EAST/ }).click();
    await confirm(page);
    await expect(page.getByTestId("mode-badge")).toHaveText("EMERGENCY");

    // Result = the outcome recorded with the event; vehicle id = the recorded one; else a neutral dash.
    await page.getByRole("link", { name: "Audit History", exact: true }).click();
    await visibleSelect(page, "filter-eventType").selectOption("TELEMETRY_APPLIED");
    const row = visible(page, "audit-row").first();
    await expect(row).toHaveAttribute("data-event-type", "TELEMETRY_APPLIED");
    await expect(row.getByTestId("audit-result")).toHaveText("APPLIED");
    await expect(row).toContainText(/emergency-[0-9a-f]{8}/);
    await visibleSelect(page, "filter-eventType").selectOption("MODE_CHANGED");
    await expect(visible(page, "audit-row").first()).toHaveAttribute("data-event-type", "MODE_CHANGED");
    await expect(visible(page, "audit-row").first().getByTestId("audit-result")).toHaveText("—");
  });
});

test.describe("junction management", () => {
  test("creates a junction through the form; it synchronises with its controller", async ({ page, request, consoleErrors }) => {
    await createJunction(request, uniqueJunctionId()); // the selector view (not the empty state) is shown
    const id = uniqueJunctionId();
    await page.goto("/");
    await expect(page.getByTestId("stream-status")).toBeVisible();
    await page.getByRole("button", { name: "New junction" }).click();

    // Client-side validation blocks a malformed id.
    await page.getByLabel("Junction id").fill("x");
    await page.getByLabel("Name").fill("Bay");
    await expect(page.getByText("2–40 lowercase letters, digits or dashes")).toBeVisible();
    await expect(page.getByRole("button", { name: "Create junction" })).toBeDisabled();

    await page.getByLabel("Junction id").fill(id);
    await page.getByLabel("Name").fill(`Bay ${id}`);
    await page.getByLabel("Min green (s)").fill("8");
    await page.getByRole("button", { name: "Create junction" }).click();
    await expect(page.getByText(`Junction Bay ${id} created`)).toBeVisible();

    // Selected, live, and synchronised: actual ALL_RED confirmed by the (auto-acknowledging) PLC.
    await expect(page.getByLabel("Junction", { exact: true })).toHaveValue(id);
    await expect(page.getByTestId("controller-badge")).toHaveText(/ONLINE/);
    await expect(signal(page, "NORTH")).toHaveAttribute("data-actual", "RED");
    await expect(page.getByTestId("intersection")).toContainText("min green 8s");

    // The backend rejects a duplicate id and the form shows its error.
    await page.getByRole("button", { name: "New junction" }).click();
    await page.getByLabel("Junction id").fill(id);
    await page.getByLabel("Name").fill("Again");
    await page.getByRole("button", { name: "Create junction" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "JUNCTION_EXISTS" })).toBeVisible();
    expect(consoleErrors).toEqual([]);
  });
});

test.describe("traffic", () => {
  test("arrival is served through the safety sequence and clearance empties the queue", async ({ page, request }) => {
    const id = uniqueJunctionId();
    await createJunction(request, id);
    await openJunction(page, id);

    await page.getByRole("radio", { name: /^NORTH/ }).click();
    await page.getByLabel("Vehicle type").selectOption("TRUCK");
    await page.getByRole("button", { name: "Arrive", exact: true }).click();
    await expect(page.getByTestId("queue-NORTH")).toContainText("1");

    // Desired GREEN first; actual follows only after the controller ACK.
    await expect(signal(page, "NORTH")).toHaveAttribute("data-actual", "GREEN");
    await expect(signal(page, "SOUTH")).toHaveAttribute("data-actual", "GREEN");
    await expect(signal(page, "EAST")).toHaveAttribute("data-actual", "RED");

    await page.getByRole("button", { name: "Clear oldest" }).click();
    await expect(page.getByTestId("queue-NORTH")).toContainText("0");
    await expect(page.getByRole("button", { name: "Clear oldest" })).toBeDisabled();
  });

  test("an emergency pre-empts through YELLOW and ALL_RED, never with conflicting greens", async ({ page, request }) => {
    const id = uniqueJunctionId();
    await createJunction(request, id);
    await openJunction(page, id);

    await page.getByRole("radio", { name: /^NORTH/ }).click();
    await page.getByRole("button", { name: "Arrive", exact: true }).click();
    await expect(signal(page, "NORTH")).toHaveAttribute("data-actual", "GREEN");

    await page.getByRole("radio", { name: /^EAST/ }).click();
    await page.getByRole("button", { name: /Emergency vehicle arrives EAST/ }).click();
    await confirm(page);
    const served = (async () => {
      await expect(page.getByTestId("mode-badge")).toHaveText("EMERGENCY");
      // The clearance is visible: N–S desired YELLOW before E–W gets GREEN.
      await expect(signal(page, "NORTH")).toHaveAttribute("data-desired", "YELLOW");
      await expect(page.getByRole("button", { name: "Manual GREEN N–S" })).toBeDisabled();
      await expect(page.getByTestId("aspect")).toHaveAttribute("data-stage", "ALL_RED");
      await expect(signal(page, "EAST")).toHaveAttribute("data-actual", "GREEN");
    })();
    const { samples, conflicts } = await watchConflicts(page, served);
    expect(samples).toBeGreaterThan(5);
    expect(conflicts).toBe(0);
    expect(await signal(page, "NORTH").getAttribute("data-actual")).toBe("RED");
  });

  test("manual GREEN and return to automatic", async ({ page, request }) => {
    const id = uniqueJunctionId();
    await createJunction(request, id);
    await openJunction(page, id);

    await page.getByRole("button", { name: "Manual GREEN E–W" }).click();

    await confirm(page);
    await expect(page.getByText(/Manual GREEN for EAST_WEST until/)).toBeVisible();
    await expect(page.getByTestId("mode-badge")).toHaveText("MANUAL");
    await expect(signal(page, "EAST")).toHaveAttribute("data-actual", "GREEN");
    await expect(page.getByTestId("intersection")).toContainText(/Manual E–W · expires in \d+s/);

    await page.getByRole("button", { name: "Return to automatic" }).click();

    await confirm(page);
    await expect(page.getByTestId("mode-badge")).toHaveText("AUTOMATIC");
  });
});

test.describe("controller faults (simulated PLC in MANUAL)", () => {
  test("delayed ACK confirms; NACK fails safe; RETURN is refused until ALL_RED is confirmed", async ({ page, request }) => {
    const id = uniqueJunctionId();
    // 10 s window: reaction time + the 3 s delay must fit even with a remote database.
    await createJunction(request, id, { command_timeout_seconds: 10 });
    await openJunction(page, id);
    await page.getByRole("radio", { name: "MANUAL", exact: true }).click();
    await expect(page.getByText("Simulated PLC: MANUAL")).toBeVisible();

    // Delayed ACK: the GREEN command stays unconfirmed until the ACK arrives 3 s later.
    await page.getByRole("button", { name: "Manual GREEN N–S" }).click();
    await confirm(page);
    await expect(page.getByTestId("controller-pending")).toContainText("Pending");
    await page.getByRole("button", { name: "Delayed ACK 3s" }).click();
    await expect(page.getByText("Delayed ACK (3s)")).toBeVisible();
    await expect(signal(page, "NORTH")).toHaveAttribute("data-desired", "GREEN");
    await expect(signal(page, "NORTH")).toHaveAttribute("data-actual", "RED");
    await expect(signal(page, "NORTH")).toHaveAttribute("data-actual", "GREEN");

    // NACK on the next command: fail-safe.
    await page.getByRole("button", { name: "Return to automatic" }).click();
    await confirm(page);
    await page.getByRole("button", { name: "Manual GREEN E–W" }).click();
    await confirm(page);
    await expect(page.getByTestId("controller-pending")).toContainText("Pending");
    await page.getByRole("button", { name: "NACK" }).click();
    await expect(page.getByTestId("mode-badge")).toHaveText("DEGRADED");
    await expect(page.getByRole("alert").filter({ hasText: "CONTROLLER_NACK" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Manual GREEN E–W" })).toBeDisabled();

    // Not verified yet: the backend refuses RETURN_TO_AUTOMATIC and the UI shows its error code.
    await page.getByRole("button", { name: "Return to automatic" }).click();
    await confirm(page);
    await expect(page.getByText(/409 JUNCTION_DEGRADED/)).toBeVisible();

    // Answer the fail-safe commands until ALL_RED is confirmed, then RETURN is accepted.
    await expect
      .poll(
        async () => {
          if (await page.getByRole("button", { name: "ACK", exact: true }).isEnabled()) {
            await page.getByRole("button", { name: "ACK", exact: true }).click();
          }
          const actual = await Promise.all(["NORTH", "SOUTH", "EAST", "WEST"].map((d) => signal(page, d).getAttribute("data-actual")));
          const aspect = await page.getByTestId("aspect").getAttribute("data-stage");
          return aspect === "ALL_RED" && actual.every((a) => a === "RED") && !(await page.getByRole("button", { name: "ACK", exact: true }).isEnabled());
        },
        { intervals: [1_000], timeout: 120_000 },
      )
      .toBe(true);
    await page.getByRole("button", { name: "Return to automatic" }).click();
    await confirm(page);
    await expect(page.getByTestId("mode-badge")).toHaveText("AUTOMATIC");
    await expect(page.getByRole("alert").filter({ hasText: "Fail-safe" })).toHaveCount(0);
  });

  test("OFFLINE and an unanswered command (timeout) both fail safe", async ({ page, request }) => {
    const id = uniqueJunctionId();
    // 10 s window: the browser must see the pending command and answer it in time, even with a remote
    // database (with 3 s the OFFLINE click arrived 77 ms after the window and was rightly ignored).
    await createJunction(request, id, { command_timeout_seconds: 10 });
    await openJunction(page, id);
    await page.getByRole("radio", { name: "MANUAL", exact: true }).click();
    await expect(page.getByText("Simulated PLC: MANUAL")).toBeVisible();

    await page.getByRole("button", { name: "Manual GREEN N–S" }).click();

    await confirm(page);
    await expect(page.getByTestId("controller-pending")).toContainText("Pending");
    await page.getByRole("button", { name: "OFFLINE" }).click();
    await expect(page.getByTestId("controller-badge")).toHaveText(/OFFLINE/);
    await expect(page.getByRole("alert").filter({ hasText: "CONTROLLER_OFFLINE" })).toBeVisible();

    // The fail-safe command is never answered either: it times out and the controller is re-probed.
    await expect(page.getByTestId("controller-badge")).toHaveText(/UNKNOWN/);
    const history = await api<{ items: Array<{ event_type: string }> }>(request, `/api/junctions/${id}/history?event_type=CONTROLLER_TIMEOUT`);
    expect(history.items.length).toBeGreaterThan(0);
  });
});

test.describe("concurrency", () => {
  test("the stress test is serialised: duplicate not applied, no conflicting greens, consistent queues", async ({ page, request }) => {
    const id = uniqueJunctionId();
    await createJunction(request, id);
    await openJunction(page, id);

    await page.getByTestId("stress-test").click();
    const finished = expect(page.getByTestId("stress-test")).toHaveText(/Run stress test/, { timeout: 180_000 });
    const { samples, conflicts } = await watchConflicts(page, finished);
    expect(samples).toBeGreaterThan(5);
    expect(conflicts).toBe(0);

    const rows = await page.getByTestId("stress-results").locator("li").allInnerTexts();
    expect(rows).toHaveLength(5);
    // The original and its duplicate may be processed in either order: exactly one is a 200 duplicate.
    expect(rows.filter((r) => /duplicate \(already APPLIED\)/.test(r))).toHaveLength(1);
    expect(rows.filter((r) => /\b201\b/.test(r))).toHaveLength(3); // truck (or its twin), emergency, forklift

    // The persisted queues count each vehicle exactly once (the duplicate was not applied).
    const junction = await api<Junction>(request, `/api/junctions/${id}`);
    expect(junction.waiting_vehicles).toBe(3);
    expect(junction.waiting.filter((v) => v.vehicle_type === "TRUCK")).toHaveLength(1);
  });
});

test.describe("audit history", () => {
  test("filters by event type and direction, and pages through older entries", async ({ page, request }) => {
    const id = uniqueJunctionId();
    await createJunction(request, id);
    await openJunction(page, id);

    // 24 arrivals (6 per direction) through the API, so the expected counts are exact.
    const directions = ["NORTH", "SOUTH", "EAST", "WEST"];
    await Promise.all(
      Array.from({ length: 24 }, (_, i) =>
        request.post(`${E2E_API_URL}/api/telemetry/events`, {
          data: {
            event_id: `${id}-ev-${i}`,
            junction_id: id,
            vehicle_id: `${id}-v${i}`,
            vehicle_type: "FORKLIFT",
            direction: directions[i % 4],
            event_type: "VEHICLE_ARRIVED",
            sequence_no: 1,
            timestamp: new Date().toISOString(),
          },
        }),
      ),
    );
    await expect(page.getByTestId("queue-EAST")).toContainText("6");

    await page.locator("#filter-eventType").selectOption("TELEMETRY_APPLIED");
    await page.locator("#filter-direction").selectOption("EAST");
    await expect(page.getByTestId("audit-row")).toHaveCount(6);
    const types = await page.getByTestId("audit-row").evaluateAll((rows) => rows.map((r) => r.getAttribute("data-event-type")));
    expect(types.every((t) => t === "TELEMETRY_APPLIED")).toBe(true);

    // Unfiltered, the history has more than one page (25 rows) and pages backwards.
    await page.locator("#filter-eventType").selectOption("");
    await page.locator("#filter-direction").selectOption("");
    await expect(page.getByTestId("audit-row")).toHaveCount(25);
    await page.getByRole("button", { name: "Load older entries" }).click();
    await expect.poll(() => page.getByTestId("audit-row").count()).toBeGreaterThan(25);
  });
});

test.describe("error handling and layout", () => {
  test("shows a clear error when the backend is unreachable and recovers when it returns", async ({ page, request, consoleErrors }) => {
    const id = uniqueJunctionId();
    await createJunction(request, id);
    await page.route("**/api/**", (route) => route.abort());
    await page.addInitScript((junctionId) => localStorage.setItem("csi.selectedJunction", junctionId), id);
    await page.goto("/");
    await expect(page.getByRole("alert").filter({ hasText: "Backend unreachable" })).toBeVisible();
    await expect(page.getByRole("status").filter({ hasText: "Backend unreachable" })).toBeVisible();

    await page.unroute("**/api/**");
    await expect(page.getByTestId("stream-status")).toHaveAttribute("data-status", "live", { timeout: 30_000 });
    await expect(page.getByTestId("intersection")).toContainText(id);
    // Aborted requests are logged by Chrome as network failures; they are expected here.
    consoleErrors.splice(0, consoleErrors.length, ...consoleErrors.filter((e) => !/net::ERR_FAILED/.test(e)));
  });

  test("works at phone width without horizontal scrolling", async ({ page, request }) => {
    const id = uniqueJunctionId();
    await createJunction(request, id);
    await page.setViewportSize({ width: 390, height: 844 });
    await openJunction(page, id);
    await expect(page.getByTestId("stress-test")).toBeVisible();
    for (const path of PAGES.map((p) => p.path)) {
      await page.goto(`${path}?j=${id}`);
      await expect(page.getByTestId("stream-status")).toHaveAttribute("data-status", "live");
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `horizontal overflow on ${path}`).toBe(0);
    }
  });
});
