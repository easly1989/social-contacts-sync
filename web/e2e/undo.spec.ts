import { test, expect, Page } from "@playwright/test";

import { EventType } from "../../interfaces/api";
import { FakeBackend, screenshot } from "./backend";
import { sampleRun, sampleScan } from "./fixtures";

// One-click undo, counters on long waits and the notification of a finished task (issue #121), with the backend mocked.
let backend: FakeBackend;
let nativeDialogs = 0;

test.beforeEach(async ({ page }) => {
  backend = new FakeBackend(page);
  Object.assign(backend.status, { whatsappConnected: true, googleConnected: true });
  backend.runs = [sampleRun()];
  nativeDialogs = 0;
  // The browser's own confirm is what "Undo all" no longer uses.
  page.on("dialog", (dialog) => void (nativeDialogs++, dialog.dismiss()));
  await backend.install();
});

test.afterEach(() => expect(nativeDialogs).toBe(0));

const strip = (page: Page) => page.getByTestId("last-sync");
const confirmDialog = (page: Page) => page.getByRole("dialog", { name: "Undo this sync?" });
const counters = (c: Partial<Record<string, number>>) => ({ added: 0, replaced: 0, kept: 0, alreadyHadPhoto: 0, noMatch: 0, errors: 0, ...c });

test("Last sync strip: no sync yet", async ({ page }) => {
  backend.runs = [];
  await page.goto("/app");
  await expect(strip(page)).toHaveText(/No sync yet$/);
  await expect(strip(page).getByRole("button")).toHaveCount(0);
  await screenshot(page, "50-last-sync-none");
});

test("Last sync strip: Undo all asks inside the app, then undoes the whole sync in one request", async ({ page }) => {
  await page.goto("/app");
  await expect(strip(page)).toContainText("7 photos applied");
  await expect(strip(page)).toContainText("1 error");
  await expect(strip(page).getByRole("link", { name: "Details" })).toHaveAttribute("href", `/app/history/${backend.runs[0].id}`);
  await screenshot(page, "51-last-sync-available");
  await page.emulateMedia({ colorScheme: "dark" });
  await screenshot(page, "51-last-sync-available-dark");
  await page.emulateMedia({ colorScheme: "light" });
  // A touch target of 44 px.
  expect((await strip(page).getByRole("button", { name: "Undo all" }).boundingBox())!.height).toBeGreaterThanOrEqual(44);

  await strip(page).getByRole("button", { name: "Undo all" }).click();
  const dialog = confirmDialog(page);
  // What goes back, in the numbers of the button and the counter; Cancel has the focus, and the confirm button is a plain one.
  await expect(dialog).toContainText(/Sync of .*: 6 added photos removed, 1 replaced photo restored\./);
  await expect(dialog).toContainText("Photos you marked as kept, or set by hand after the sync, stay as they are. This can't be undone again. Nothing changes until you confirm.");
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await expect(dialog.getByRole("button", { name: "Undo 7 changes" })).not.toHaveClass(/btn-error|btn-primary/);
  await screenshot(page, "52-undo-confirm");
  await page.emulateMedia({ colorScheme: "dark" });
  await screenshot(page, "52-undo-confirm-dark");
  await page.emulateMedia({ colorScheme: "light" });
  // Cancel writes nothing.
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  expect(backend.undoRequests).toEqual([]);

  await strip(page).getByRole("button", { name: "Undo all" }).click();
  await dialog.getByRole("button", { name: "Undo 7 changes" }).click();
  await expect.poll(() => backend.undoRequests).toEqual([{ id: backend.runs[0].id, body: {} }]);
  // Undone: it says so and doesn't count the photos as applied any more, no button, and no card of recent photos.
  await expect(strip(page).getByTestId("last-sync-undone")).toHaveText("Undone: 7 changes put back");
  await expect(strip(page)).not.toContainText("applied");
  await expect(page.getByText("Recently added photos")).toHaveCount(0);
  await expect(strip(page).getByRole("button", { name: "Undo all" })).toHaveCount(0);
  await expect(page.getByTestId("wait-progress")).toHaveCount(0);
  await screenshot(page, "53-last-sync-undone");
  await page.emulateMedia({ colorScheme: "dark" });
  await screenshot(page, "53-last-sync-undone-dark");
});

test("Undo all shows one counter, n of N, and a time left only once it can be measured", async ({ page }) => {
  // The server undoes one entry each time the page reads the run: a slow undo to look at.
  backend.undoPace = 1;
  await page.clock.install();
  await page.goto("/app");
  await page.clock.pauseAt(new Date(Date.now() + 1000));
  const height = (await strip(page).boundingBox())!.height;
  await strip(page).getByRole("button", { name: "Undo all" }).click();
  await confirmDialog(page).getByRole("button", { name: "Undo 7 changes" }).click();
  const progress = strip(page).getByTestId("wait-progress");
  await expect(progress).toHaveText("Undoing: 0 of 7 changes");
  // The counter takes the place of the buttons: the strip keeps its height, and the headline says what is going on.
  await expect(strip(page)).toContainText("Undoing…");
  expect(Math.abs((await strip(page).boundingBox())!.height - height)).toBeLessThanOrEqual(2);
  await expect(progress).toBeFocused();
  await expect(page.getByTestId("wait-progress")).toHaveCount(1);
  await screenshot(page, "54-undo-counter");

  // One entry a poll; the first seconds say nothing about the time left.
  await page.clock.runFor(1500);
  await expect(progress).toHaveText("Undoing: 1 of 7 changes");
  await page.clock.runFor(1500);
  await expect(progress).toContainText("Undoing: 2 of 7 changes");
  // At 4.5 s, 3 done: 4 left.
  await page.clock.runFor(1500);
  await expect(progress).toHaveText("Undoing: 3 of 7 changes · about 6 sec left");
  await page.emulateMedia({ colorScheme: "dark" });
  await screenshot(page, "54-undo-counter-dark");
  // The rest, a poll at a time (each one waits for the page's answer).
  await expect
    .poll(async () => {
      await page.clock.runFor(1500);
      return strip(page).getByTestId("last-sync-undone").count();
    })
    .toBe(1);
  await expect(page.getByTestId("wait-progress")).toHaveCount(0);
});

test("Undo all while the server is busy says why, and the button stays", async ({ page }) => {
  backend.undoBusy = true;
  await page.goto("/app");
  await strip(page).getByRole("button", { name: "Undo all" }).click();
  await confirmDialog(page).getByRole("button", { name: "Undo 7 changes" }).click();
  // Not an alarm: a muted note, and the button stays.
  await expect(strip(page).getByRole("status")).toContainText("A sync, an undo or another bulk action is still running. Try again when it ends.");
  await expect(strip(page).getByRole("alert")).toHaveCount(0);
  await expect(strip(page).getByRole("button", { name: "Undo all" })).toBeEnabled();
  await expect(page.getByTestId("wait-progress")).toHaveCount(0);
  await screenshot(page, "55-last-sync-busy");
  await page.emulateMedia({ colorScheme: "dark" });
  await screenshot(page, "55-last-sync-busy-dark");
});

test("a sync running keeps Undo all from starting and says so", async ({ page }) => {
  await page.goto("/app");
  await page.getByTestId("sync-now").click();
  await expect.poll(() => backend.requested("/api/init_sync")).toBeTruthy();
  await backend.send(EventType.SyncProgress, { progress: 10, syncCount: 0, totalContacts: 10, checked: 1, phase: "photos", counters: counters({}) });
  // The sync page tells that closing it ends the sync.
  await expect(page.getByTestId("keep-open")).toHaveText("Closing this page stops the sync. You can use the rest of the app meanwhile.");
  await screenshot(page, "55b-sync-keep-open");
  await page.emulateMedia({ colorScheme: "dark" });
  await screenshot(page, "55b-sync-keep-open-dark");
  await page.emulateMedia({ colorScheme: "light" });
  await page.getByRole("link", { name: "Dashboard" }).first().click();
  await expect(strip(page).getByRole("button", { name: "Undo all" })).toBeDisabled();
  await expect(strip(page).getByTestId("undo-blocked")).toHaveText("A sync is running. Undo all turns on by itself when it ends.");
  await expect(strip(page).getByRole("alert")).toHaveCount(0);
  await screenshot(page, "55c-last-sync-blocked");
  await page.emulateMedia({ colorScheme: "dark" });
  await screenshot(page, "55c-last-sync-blocked-dark");
  expect(backend.undoRequests).toEqual([]);
});

test("the sync summary has the same strip, and Undo all there counts too", async ({ page }) => {
  backend.runs = [sampleRun("run-1")];
  await page.goto("/app/sync");
  await page.getByRole("button", { name: "Sync now" }).click();
  await expect.poll(() => backend.requested("/api/init_sync")).toBeTruthy();
  await backend.send(EventType.SyncProgress, { progress: 100, syncCount: 7, totalContacts: 10, checked: 10, counters: counters({ added: 6, replaced: 1, errors: 1 }), runId: "run-1" });
  await expect(page.getByRole("heading", { name: "Sync complete" })).toBeVisible();
  await page.getByTestId("wizard-step-summary").click();
  // Errors and "Everything finished" don't go together.
  await expect(page.getByTestId("sync-summary")).toContainText("Finished, 1 error");
  await expect(page.getByTestId("sync-summary")).not.toContainText("Everything finished");
  // Only the buttons: the tiles above have the numbers.
  await expect(strip(page).getByRole("link", { name: "Details" })).toBeVisible();
  await expect(strip(page)).not.toContainText("photos applied");
  await screenshot(page, "56-summary-strip");
  await page.emulateMedia({ colorScheme: "dark" });
  await screenshot(page, "56-summary-strip-dark");
  await page.emulateMedia({ colorScheme: "light" });
  await strip(page).getByRole("button", { name: "Undo all" }).click();
  await confirmDialog(page).getByRole("button", { name: "Undo 7 changes" }).click();
  await expect.poll(() => backend.undoRequests).toEqual([{ id: "run-1", body: {} }]);
  await expect(strip(page).getByTestId("last-sync-undone")).toBeVisible();
  // The old link to the report is the strip's Details.
  await expect(page.getByRole("link", { name: "Undo this sync" })).toHaveCount(0);
});

test("the duplicate scan counts the contacts read, n of N, and the time left once measured", async ({ page }) => {
  let finish!: () => void;
  backend.scanGate = new Promise<void>((resolve) => (finish = resolve));
  backend.nextScan = sampleScan();
  await page.goto("/app/cleanup");
  await page.getByRole("button", { name: "Scan my contacts" }).click();
  const progress = page.getByTestId("wait-progress");
  // Google hasn't answered with a total yet.
  await expect(progress).toHaveText("Reading your contacts…");
  await screenshot(page, "57-scan-starting");
  backend.scanProgress = { read: 1000, total: 5000 };
  await expect(progress).toContainText("Reading contacts: 1,000 of 5,000");
  await screenshot(page, "57-scan-counter");
  await page.emulateMedia({ colorScheme: "dark" });
  await screenshot(page, "57-scan-counter-dark");
  await page.emulateMedia({ colorScheme: "light" });
  // The pace is known from the second page on (and a few seconds in), not from the first.
  await page.waitForTimeout(3500);
  await expect(progress).not.toContainText("left");
  backend.scanProgress = { read: 2000, total: 5000 };
  await expect(progress).toContainText(/Reading contacts: 2,000 of 5,000 · about \d+ sec left/);
  // Everything is read: the duplicates are being looked for, not a full bar that looks stuck.
  backend.scanProgress = { read: 5000, total: 5000 };
  await expect(progress).toHaveText("Looking for duplicates…");
  await screenshot(page, "57-scan-finding");
  finish();
  await expect(progress).toHaveCount(0);
  await expect(page.getByTestId("duplicates-table")).toBeVisible();

  // Scanning again shows the same counter above the results.
  backend.scanGate = new Promise<void>((resolve) => (finish = resolve));
  backend.scanProgress = { read: 400, total: 1284 };
  await page.getByRole("button", { name: "Scan again" }).click();
  await expect(progress).toContainText("Reading contacts: 400 of 1,284");
  finish();
  await expect(progress).toHaveCount(0);
});

test("a clean-up batch is undone with a count, in History and on the Clean up page", async ({ page }) => {
  backend.cleanupActions = [{ id: "batch-1", kind: "mergeBatch", at: "2026-10-03T12:20:00.000Z", title: "3", contacts: 6 }];
  backend.cleanupUndoRequests = 3;
  let release!: () => void;
  backend.cleanupUndoGate = { after: 2, promise: new Promise<void>((resolve) => (release = resolve)) };
  await page.goto("/app/history");
  const row = page.getByTestId("cleanup-history").getByRole("row", { name: /Merged 3 groups/ });
  await row.getByRole("button", { name: "Undo" }).click();
  // Asked inside the app, with Cancel in focus.
  const asking = page.getByTestId("undo-confirm");
  await expect(asking).toContainText("Undo this whole batch?");
  await expect(asking.getByRole("button", { name: "Cancel" })).toBeFocused();
  await asking.getByRole("button", { name: "Undo", exact: true }).click();
  // The first request took one group; the second is still running. The count is plain text next to the disabled button.
  await expect(row.getByTestId("history-undo-count")).toHaveText("Undoing: 1 of 3 groups");
  await expect(row.getByRole("button", { name: "Undo", exact: true })).toBeDisabled();
  await screenshot(page, "58-history-undo-count", { fullPage: false });
  await page.emulateMedia({ colorScheme: "dark" });
  await screenshot(page, "58-history-undo-count-dark", { fullPage: false });
  await page.emulateMedia({ colorScheme: "light" });
  release();
  await expect(row.getByText("Undone")).toBeVisible();

  // The Clean up page: five groups merged, then undone five requests.
  backend.cleanupUndoRequests = 5;
  backend.cleanupActions = [];
  backend.cleanupUndoCalls = {};
  backend.cleanupScan = sampleScan();
  let releaseAgain!: () => void;
  backend.cleanupUndoGate = { after: 3, promise: new Promise<void>((resolve) => (releaseAgain = resolve)) };
  await page.goto("/app/cleanup");
  await page.getByTestId("duplicates-table").getByTestId("group-g-sara").getByRole("combobox").selectOption({ label: "Sara B." });
  await page.getByRole("button", { name: "Merge the 5 likely…" }).click();
  await page.getByTestId("merge-preview").getByRole("button", { name: "Merge 5 groups" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Merge done: 5 groups merged" })).toBeVisible();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  const progress = page.getByTestId("wait-progress");
  await expect(progress).toContainText("Undoing: 2 of 5 groups");
  // The count takes the place of the banner's text: no card of its own.
  await expect(page.getByRole("status").filter({ has: progress })).toHaveCount(1);
  await screenshot(page, "59-cleanup-undo-count");
  await page.emulateMedia({ colorScheme: "dark" });
  await screenshot(page, "59-cleanup-undo-count-dark");
  releaseAgain();
  await expect(page.getByText("Merges undone.")).toBeVisible();
  await expect(progress).toHaveCount(0);
});

test("desktop: a finished sync with the window out of focus sends a system notification; the web page doesn't", async ({ page }) => {
  await page.addInitScript(() => {
    const sent: { title: string; body?: string }[] = [];
    (window as unknown as { sent: typeof sent }).sent = sent;
    class FakeNotification {
      static permission = "granted";
      onclick: unknown;
      constructor(title: string, options?: { body?: string }) {
        sent.push({ title, body: options?.body });
      }
    }
    Object.assign(window, { Notification: FakeNotification });
    // The window is minimised or behind another one.
    document.hasFocus = () => false;
  });
  const sent = () => page.evaluate(() => (window as unknown as { sent: unknown[] }).sent);

  // The web page: nothing to notify, its page is the place to look.
  await page.goto("/app");
  await page.getByTestId("sync-now").click();
  await expect.poll(() => backend.requested("/api/init_sync")).toBeTruthy();
  await backend.send(EventType.SyncProgress, { progress: 100, syncCount: 3, totalContacts: 10, checked: 10, counters: counters({ added: 3, queued: 2 }), runId: "run-1" });
  await expect(page).toHaveURL(/step=review$/);
  expect(await sent()).toEqual([]);

  // The desktop app.
  Object.assign(backend.status, { desktop: true, setupDone: true, googleConfigured: true });
  await page.goto("/app");
  await page.getByTestId("sync-now").click();
  await expect.poll(() => backend.count("/api/init_sync")).toBe(2);
  await backend.send(EventType.SyncProgress, { progress: 10, syncCount: 0, totalContacts: 10, checked: 1, phase: "photos", counters: counters({}) });
  await expect(page.getByTestId("keep-open")).toHaveText("Closing the app stops the sync; minimising it doesn't. A notification tells you when it ends.");
  await backend.send(EventType.SyncProgress, { progress: 100, syncCount: 3, totalContacts: 10, checked: 10, counters: counters({ added: 3, queued: 2 }), runId: "run-2" });
  await expect.poll(sent).toEqual([{ title: "Sync finished", body: "3 photos applied · 2 in review" }]);
});

test("photos kept or set by hand after the sync stay: the undo skips them, the counter still ends at N and the strip says so", async ({ page }) => {
  backend.undoKeptIds = ["c/0", "c/1"];
  await page.goto("/app");
  await strip(page).getByRole("button", { name: "Undo all" }).click();
  await expect(confirmDialog(page)).toContainText("Photos you marked as kept, or set by hand after the sync, stay as they are.");
  await confirmDialog(page).getByRole("button", { name: "Undo 7 changes" }).click();
  await expect(strip(page)).toContainText("5 undone, 2 left as they are because you kept them or set them by hand after the sync");
  await expect(strip(page).getByTestId("last-sync-undone")).toBeVisible();
  await expect(strip(page).getByRole("alert")).toHaveCount(0);
  await expect(strip(page).getByRole("button", { name: "Undo all" })).toHaveCount(0);
  await expect(page.getByTestId("announcer")).toContainText("Undo finished. 5 undone, 2 left as they are because you kept them or set them by hand after the sync");
});

test("a change that couldn't be undone is said, not hidden, and Undo all tries it again", async ({ page }) => {
  backend.undoFailIds = ["c/3"];
  await page.goto("/app");
  await strip(page).getByRole("button", { name: "Undo all" }).click();
  await confirmDialog(page).getByRole("button", { name: "Undo 7 changes" }).click();
  await expect(strip(page).getByRole("alert")).toHaveText("1 change couldn't be undone. Undo all tries it again.");
  await expect(strip(page).getByTestId("last-sync-undone")).toHaveCount(0);
  await expect(page.getByTestId("announcer")).toContainText("Undo incomplete. 6 of 7 changes put back.");
  backend.undoFailIds = [];
  await strip(page).getByRole("button", { name: "Undo all" }).click();
  await confirmDialog(page).getByRole("button", { name: "Undo 1 change" }).click();
  await expect(strip(page).getByTestId("last-sync-undone")).toBeVisible();
  await expect(strip(page).getByRole("alert")).toHaveCount(0);
});

test("the strip says so when the last sync can't be read", async ({ page }) => {
  await page.route("**/api/runs/*", (route) => (route.request().url().includes("/photos/") ? route.fallback() : route.fulfill({ status: 500, json: { error: "boom" } })));
  await page.goto("/app");
  await expect(page.getByTestId("last-sync-error")).toContainText("The last sync couldn't be read");
});

test("Undo all is not offered when only replaced photos without a backup are left", async ({ page }) => {
  backend.runs = [sampleRun()];
  backend.runs[0].results = [{ contactId: "c/6", name: "Ada", outcome: "replaced", hasPrevious: false, hasPhoto: true }];
  await page.goto(`/app/history/${backend.runs[0].id}`);
  await expect(page.getByRole("button", { name: "Undo this sync" })).toBeDisabled();
});

test("two duplicate scans don't share a counter: the second is refused with the busy message", async ({ page }) => {
  await page.route("**/api/cleanup/scan", (route) => route.fulfill({ status: 409, json: { error: "busy" } }));
  await page.goto("/app/cleanup");
  await page.getByRole("button", { name: "Scan my contacts" }).click();
  await expect(page.getByText("A scan is already running.")).toBeVisible();
  // A note, not an alarm.
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("a single row undo the server fails on ends, says so, and frees the other Undo buttons", async ({ page }) => {
  backend.undoFailIds = ["c/3"];
  await page.goto(`/app/history/${backend.runs[0].id}`);
  const row = (name: RegExp) => page.getByRole("row", { name });
  await row(/Luca Romano/).getByRole("button", { name: "Undo" }).click();
  await expect(page.getByRole("alert")).toHaveText("1 change couldn't be undone. Undo all tries it again.");
  await expect(row(/Marco Rossi/).getByRole("button", { name: "Undo" })).toBeEnabled();
  await expect(row(/Luca Romano/).getByRole("button", { name: "Undo" })).toBeEnabled();
});

test("a single row undo while the server is busy says why, without an unhandled error", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  backend.undoBusy = true;
  await page.goto(`/app/history/${backend.runs[0].id}`);
  await page.getByRole("row", { name: /Marco Rossi/ }).getByRole("button", { name: "Undo" }).click();
  await expect(page.getByRole("status").filter({ hasText: "still running. Try again when it ends." })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.getByRole("row", { name: /Marco Rossi/ }).getByRole("button", { name: "Undo" })).toBeEnabled();
  expect(errors).toEqual([]);
});

test("closing the Undo question gives the focus back to the button that opened it", async ({ page }) => {
  backend.cleanupActions = [{ id: "batch-1", kind: "mergeBatch", at: "2026-10-03T12:20:00.000Z", title: "3", contacts: 6 }];
  await page.goto("/app/history");
  const trigger = page.getByTestId("cleanup-history").getByRole("button", { name: "Undo" });
  await trigger.click();
  await page.getByTestId("undo-confirm").getByRole("button", { name: "Cancel" }).click();
  await expect(trigger).toBeFocused();
});

test("an undo that stops moving says it is still going, not that it finished", async ({ page }) => {
  backend.undoStuck = true;
  await page.clock.install();
  await page.goto("/app");
  await page.clock.pauseAt(new Date(Date.now() + 1000));
  await strip(page).getByRole("button", { name: "Undo all" }).click();
  await confirmDialog(page).getByRole("button", { name: "Undo 7 changes" }).click();
  await expect
    .poll(async () => {
      await page.clock.runFor(1500);
      return strip(page).getByTestId("wait-progress").count();
    }, { intervals: [50], timeout: 30_000 })
    .toBe(0);
  await expect(strip(page).getByRole("alert")).toHaveText("Still undoing: 0 of 7 changes. Check again in a moment.");
  await expect(page.getByTestId("announcer")).toContainText("Undo still running.");
  await expect(strip(page).getByTestId("last-sync-undone")).toHaveCount(0);
});

test("the strip links the changes waiting in review, and the sync has one counter", async ({ page }) => {
  backend.runs[0].counters.queued = 3;
  await page.goto("/app");
  await expect(strip(page).getByRole("link", { name: "3 to review" })).toHaveAttribute("href", "/app/sync?step=review");
  await page.getByTestId("sync-now").click();
  await expect.poll(() => backend.requested("/api/init_sync")).toBeTruthy();
  await backend.send(EventType.SyncProgress, { progress: 10, syncCount: 0, totalContacts: 10, checked: 1, phase: "photos", counters: counters({}) });
  // One counter for the wait: the count of contacts checked, not a percentage in the stepper too.
  await expect(page.getByTestId("wizard-step-run")).toHaveText(/Syncing…/);
  await expect(page.getByText("10%")).toHaveCount(0);
});
