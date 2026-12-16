import { test, expect } from "@playwright/test";

import { EventType } from "../../interfaces/api";
import { FakeBackend, screenshot } from "./backend";
import { sampleProfiles, sampleRun } from "./fixtures";

// Sync now starts with the saved settings in one click (issue #119), with the backend mocked.
let backend: FakeBackend;

test.beforeEach(async ({ page }) => {
  backend = new FakeBackend(page);
  Object.assign(backend.status, { whatsappConnected: true, googleConnected: true });
  backend.runs = [sampleRun()];
  await backend.install();
});

const query = () => new URL(backend.requested("/api/init_sync")!.url()).searchParams;
const chips = (page: import("@playwright/test").Page) => page.getByTestId("sync-settings");
const counters = (c: Partial<Record<string, number>>) => ({ added: 0, replaced: 0, kept: 0, alreadyHadPhoto: 0, noMatch: 0, errors: 0, ...c });

test("Dashboard: one click starts the sync with the saved settings, then lands on the review inbox", async ({ page }) => {
  await page.goto("/app");
  await expect(chips(page).getByRole("button", { name: "WhatsApp", pressed: true })).toBeVisible();
  await screenshot(page, "30-dashboard-chips");
  await page.getByTestId("sync-now").click();

  await expect(page).toHaveURL(/\/app\/sync\?step=run$/);
  await expect.poll(() => backend.requested("/api/init_sync")).toBeTruthy();
  expect(query().get("sources")).toBe("whatsapp,gravatar,bluesky,github");
  expect(backend.count("/api/init_sync")).toBe(1);
  await expect(page.getByRole("heading", { name: "Syncing photos…" })).toBeVisible();

  await backend.send(EventType.SyncProgress, { progress: 100, syncCount: 3, totalContacts: 10, checked: 10, counters: counters({ added: 3, queued: 2 }), runId: "run-1" });
  await expect(page).toHaveURL(/step=review$/);
  await expect(page.getByText("3 photos applied · 2 in To review")).toBeVisible();
});

test("the Sync page starts in one click as well, and a sync with nothing to decide stays on its result", async ({ page }) => {
  await page.goto("/app/sync");
  await expect(page.getByTestId("wizard-step-run")).toHaveAttribute("aria-current", "step");
  await screenshot(page, "31-sync-chips");
  await page.getByRole("button", { name: "Sync now" }).click();
  await expect.poll(() => backend.requested("/api/init_sync")).toBeTruthy();
  await backend.send(EventType.SyncProgress, { progress: 100, syncCount: 3, totalContacts: 10, checked: 10, counters: counters({ added: 3 }), runId: "run-2" });
  await expect(page.getByRole("heading", { name: "Sync complete" })).toBeVisible();
  await expect(page).not.toHaveURL(/step=review/);
});

test("a chip changes the saved settings in place and the choice stays after a reload", async ({ page }) => {
  await page.goto("/app/sync");
  await chips(page).getByRole("button", { name: "Gravatar" }).click({ force: true });
  await chips(page).getByRole("button", { name: "I decide every contact" }).click();
  await chips(page).getByRole("button", { name: "Instagram" }).click();
  await page.reload();
  await expect(chips(page).getByRole("button", { name: "Gravatar", pressed: false })).toBeVisible();
  await expect(chips(page).getByRole("button", { name: /Instagram/, pressed: true })).toBeVisible();
  await expect(chips(page).getByRole("button", { name: "I decide every contact", pressed: true })).toBeVisible();

  await page.getByRole("button", { name: "Sync now" }).click();
  await expect.poll(() => backend.requested("/api/init_sync")).toBeTruthy();
  expect(query().get("sources")).toBe("whatsapp,instagram,bluesky,github");
  expect(query().get("decide_all")).toBe("true");
});

test("all off leaves nothing to sync and disables the button; all on brings it back", async ({ page }) => {
  await page.goto("/app");
  await chips(page).getByTestId("chips-all-off").click();
  await expect(page.getByTestId("no-sources")).toHaveText("Choose at least one source.");
  await expect(page.getByTestId("sync-now")).toBeDisabled();
  await screenshot(page, "32-dashboard-all-off");

  await page.getByTestId("sync-now").click({ force: true });
  await expect(page).toHaveURL(/\/app$/);

  await page.goto("/app/sync");
  await expect(page.getByRole("button", { name: "Sync now" })).toBeDisabled();
  await chips(page).getByTestId("chips-all-on").click();
  await expect(page.getByRole("button", { name: "Sync now" })).toBeEnabled();
  await expect(chips(page).getByRole("button", { name: "Gravatar", pressed: true })).toBeVisible();
});

test("a source not linked yet is a Connect chip and the sync leaves it out", async ({ page }) => {
  backend.status.whatsappConnected = false;
  await page.goto("/app/sync");
  await expect(chips(page).getByRole("link", { name: "Connect WhatsApp" })).toHaveAttribute("href", "/whatsapp");
  await screenshot(page, "33-sync-not-linked");
  // Saved as on, so it is said under the button, with its way to connect.
  const skipped = page.getByTestId("sync-skipped");
  await expect(skipped).toContainText("WhatsApp isn't connected: this sync skips it.");
  await expect(skipped.getByRole("link", { name: "Connect" })).toHaveAttribute("href", "/whatsapp");
  await page.getByRole("button", { name: "Sync now" }).click();
  await expect.poll(() => backend.requested("/api/init_sync")).toBeTruthy();
  expect(query().get("sources")).toBe("gravatar,bluesky,github");
  await page.goto("/app");
  await expect(page.getByTestId("sync-skipped")).toContainText("WhatsApp isn't connected");
});

test("a sync already running is shown, not started twice, and the server's busy answer says why", async ({ page }) => {
  await page.goto("/app");
  await page.getByTestId("sync-now").click();
  await expect.poll(() => backend.requested("/api/init_sync")).toBeTruthy();
  await backend.send(EventType.SyncProgress, { progress: 10, syncCount: 0, totalContacts: 10, checked: 1, phase: "photos", counters: counters({}) });
  await page.getByRole("link", { name: "Dashboard" }).first().click();
  await expect(page.getByTestId("sync-now")).toHaveText("Syncing 10%");
  // The settings it started with only show.
  await expect(page.getByTestId("sync-settings").getByRole("button", { name: "Gravatar" })).toHaveAttribute("aria-disabled", "true");
  await page.getByTestId("sync-settings").getByRole("button", { name: "Gravatar" }).click({ force: true });
  await expect(page.getByTestId("sync-settings").getByRole("button", { name: "Gravatar" })).toHaveAttribute("aria-pressed", "true");
  await page.getByTestId("sync-now").click();
  await expect(page).toHaveURL(/step=run$/);
  await expect(page.getByTestId("run-progress")).toBeVisible();
  expect(backend.count("/api/init_sync")).toBe(1);
});

test("the server's 409 shows a clear message and no second run starts", async ({ page }) => {
  await page.route("**/api/init_sync*", (route) => route.fulfill({ status: 409, json: { error: "busy" } }));
  await page.goto("/app");
  await page.getByTestId("sync-now").click();
  await expect(page.getByRole("alert")).toContainText("A sync, an undo or another bulk action is still running");
  // No run began: no failed card, and the button is there for another try.
  await expect(page.getByTestId("run-progress")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Sync didn't finish" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Sync now" })).toBeEnabled();
  await screenshot(page, "34-sync-busy");
});

test("a source is reordered with the keyboard on its grip, and by dragging it", async ({ page }) => {
  await page.goto("/app/sync?step=sources");
  const rows = page.getByRole("list", { name: "Sources" }).getByRole("listitem");
  await expect(rows.first()).toContainText("WhatsApp");

  // Space picks it up, an arrow moves it, Space drops it.
  await page.getByTestId("grip-gravatar").focus();
  await page.keyboard.press("Space");
  await expect(rows.nth(1)).toHaveAttribute("data-moving", "");
  await expect(page.getByText(/Picked up Gravatar, position 2 of \d+\./)).toBeAttached();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Space");
  await expect(page.getByText(/Dropped Gravatar, position 1 of \d+\./)).toBeAttached();
  await expect(rows.first()).toContainText("Gravatar");
  await expect(page.getByTestId("grip-gravatar")).toBeFocused();

  // The new order is what the chips number and the sync sends.
  await page.reload();
  await expect(rows.first()).toContainText("Gravatar");
  await page.getByTestId("wizard-step-run").click();
  await expect(chips(page).getByRole("button", { name: "Gravatar" })).toHaveAccessibleDescription("Position 1");

  // Dragging the grip of WhatsApp above Gravatar puts it first again.
  await page.getByTestId("wizard-step-sources").click();
  const grip = (await page.getByTestId("grip-whatsapp").boundingBox())!;
  const first = (await rows.first().boundingBox())!;
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2, first.y + 4, { steps: 8 });
  await page.mouse.up();
  await expect(rows.first()).toContainText("WhatsApp");
  await page.getByTestId("wizard-step-run").click();
  await page.getByRole("button", { name: "Sync now" }).click();
  await expect.poll(() => backend.requested("/api/init_sync")).toBeTruthy();
  expect(query().get("sources")).toBe("whatsapp,gravatar,bluesky,github");
});

test("desktop: a network the app is signed out of says so on its chip", async ({ page }) => {
  Object.assign(backend.status, { desktop: true, setupDone: true, googleConfigured: true });
  await page.goto("/app/sync");
  await expect(chips(page).getByRole("button", { name: "Facebook" })).toHaveAccessibleDescription(/Not signed in/);
  await expect(chips(page).getByRole("button", { name: "Instagram" })).not.toHaveAccessibleDescription(/Not signed in/);
});

test("a second sync from the Dashboard starts after the first one finished", async ({ page }) => {
  await page.goto("/app");
  await page.getByTestId("sync-now").click();
  await expect.poll(() => backend.count("/api/init_sync")).toBe(1);
  await backend.send(EventType.SyncProgress, { progress: 100, syncCount: 3, totalContacts: 10, checked: 10, counters: counters({ added: 3 }), runId: "run-1" });
  await expect(page.getByRole("heading", { name: "Sync complete" })).toBeVisible();

  await page.getByRole("link", { name: "Dashboard" }).first().click();
  await page.getByTestId("sync-now").click();
  await expect.poll(() => backend.count("/api/init_sync")).toBe(2);
  await expect(page.getByRole("heading", { name: "Syncing photos…" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Sync complete" })).toHaveCount(0);
});

test("the review inbox opens after its list is read, not before", async ({ page }) => {
  backend.profiles = sampleProfiles();
  const waiting = backend.profiles.suggestions;
  backend.profiles.suggestions = [];
  let hold = false;
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/profiles", async (route) => {
    if (hold) await gate;
    await route.fallback();
  });
  await page.goto("/app/sync");
  await page.getByRole("button", { name: "Sync now" }).click();
  await expect.poll(() => backend.requested("/api/init_sync")).toBeTruthy();
  backend.profiles.suggestions = waiting;
  hold = true;
  await backend.send(EventType.SyncProgress, { progress: 100, syncCount: 3, totalContacts: 10, checked: 10, counters: counters({ added: 3, queued: waiting.length }), runId: "run-1" });
  await page.waitForTimeout(500);
  await expect(page).not.toHaveURL(/step=review/);
  release();
  await expect(page).toHaveURL(/step=review$/);
  await expect(page.getByTestId("inbox-count")).toContainText(`${waiting.length} contacts to review`);
});
