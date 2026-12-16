import { test, expect } from "@playwright/test";

import { FakeBackend, screenshot } from "./backend";
import { sampleScan } from "./fixtures";

// Clean up (issue #28), with the backend mocked.
let backend: FakeBackend;

test.beforeEach(async ({ page }) => {
  backend = new FakeBackend(page);
  Object.assign(backend.status, { whatsappConnected: true, googleConnected: true });
  backend.nextScan = sampleScan();
  await backend.install();
});

test("first scan, then the duplicates and the merge table", async ({ page }) => {
  await page.goto("/app");
  await expect(page.getByTestId("cleanup-card")).toContainText("Find duplicate contacts");
  await page.getByTestId("cleanup-card").getByRole("link", { name: "Scan contacts" }).click();

  await expect(page.getByRole("heading", { name: "Find what needs tidying up" })).toBeVisible();
  await page.getByRole("button", { name: "Scan my contacts" }).click();
  await expect(page.getByText("Scanned 1,248 contacts 2 minutes ago.")).toBeVisible();
  await expect(page.getByRole("tab", { name: /Duplicates\s*6/ })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("tab", { name: /Shared numbers\s*3/ })).toBeVisible();
  await expect(page.getByRole("tab", { name: /Missing country code\s*4/ })).toBeVisible();
  await expect(page.getByTestId("cleanup-badge")).toHaveText("6");

  // The table shows phones and emails; the likely groups are selected.
  const table = page.getByTestId("duplicates-table");
  await expect(table.getByRole("heading", { name: "Duplicates: 6 groups" })).toBeVisible();
  const marco = table.getByTestId("group-g-marco");
  await expect(marco).toContainText("Marco Rossi + Marco R.");
  await expect(marco).toContainText("+39 333 812 5517");
  await expect(marco).toContainText("+39 02 4455 6677");
  await expect(marco).toContainText("marco.rossi@example.com");
  await expect(marco).toContainText("m.rossi@studio.example");
  await expect(marco.getByRole("combobox")).toHaveValue("people/a1");
  await expect(marco.getByRole("checkbox")).toBeChecked();
  await expect(table.getByTestId("group-g-luca").getByRole("checkbox")).not.toBeChecked();
  await expect(table.getByTestId("group-g-luca")).toContainText("possible");
  await expect(table.getByRole("button", { name: "Merge the 5 likely…" })).toBeVisible();
  await screenshot(page, "40-cleanup");
  await page.emulateMedia({ colorScheme: "dark" });
  await screenshot(page, "40-cleanup-dark");
  await page.emulateMedia({ colorScheme: "light" });

  // Compare opens the field-by-field table of one group.
  await marco.getByRole("button", { name: "Compare Marco Rossi + Marco R. field by field" }).click();
  const panel = page.getByTestId("merge-panel");
  await expect(panel.getByRole("heading", { name: "Marco Rossi" })).toBeVisible();
  await expect(panel).toContainText("2 contacts share +39 333 812 5517.");
  await expect(panel).toContainText("Likely duplicate");
  await expect(panel.getByRole("radio", { name: "Name · Marco Rossi" })).toBeChecked();
  await expect(panel.getByRole("radio", { name: "Company · Marco R." })).toBeChecked();
  await expect(panel.getByRole("checkbox", { name: "Phones · Marco R." })).toBeChecked();
  await screenshot(page, "40b-cleanup-compare");
});

test("the contact to keep is chosen in the table and used by the merge table", async ({ page }) => {
  backend.cleanupScan = sampleScan();
  await page.goto("/app/cleanup");
  const giulia = page.getByTestId("group-g-giulia");
  // Two contacts with the same name are told apart by their letter.
  await expect(giulia.getByRole("combobox").locator("option")).toHaveText(["Giulia Bianchi (A)", "Giulia Bianchi (B)"]);
  const marco = page.getByTestId("group-g-marco");
  await marco.getByRole("combobox").selectOption({ label: "Marco R." });
  await marco.getByRole("button", { name: /Compare/ }).click();
  const panel = page.getByTestId("merge-panel");
  await expect(panel.getByRole("heading", { name: "Marco R." })).toBeVisible();
  await expect(panel.getByRole("columnheader", { name: /Contact B.*kept/ })).toBeVisible();
  await expect(panel.getByRole("radio", { name: "Name · Marco R." })).toBeChecked();
  await panel.getByRole("button", { name: "Merge into one" }).click();
  expect(backend.mergeRequests[0]).toMatchObject({ groupId: "g-marco", keepId: "people/a2", name: "people/a2" });
});

test("merging sends the choices, then the merge can be undone", async ({ page }) => {
  backend.cleanupScan = sampleScan();
  await page.goto("/app/cleanup");
  await page.getByTestId("group-g-marco").getByRole("button", { name: /Compare/ }).click();
  const panel = page.getByTestId("merge-panel");
  await panel.getByRole("checkbox", { name: "Emails · Marco R." }).uncheck();
  await panel.getByRole("radio", { name: "Birthday · Marco R." }).check();
  await panel.getByRole("button", { name: "Merge into one" }).click();

  await expect(page.getByRole("status").filter({ hasText: "Merged into Marco Rossi." })).toBeVisible();
  expect(backend.mergeRequests).toEqual([
    {
      groupId: "g-marco",
      keepId: "people/a1",
      name: "people/a1",
      photo: "people/a1",
      company: "people/a2",
      birthday: null,
      phones: ["people/a1", "people/a2"],
      emails: ["people/a1"],
      addresses: [],
    },
  ]);
  // The table loses the group and the badge counts down.
  await expect(panel).toHaveCount(0);
  await expect(page.getByTestId("group-g-marco")).toHaveCount(0);
  await expect(page.getByTestId("cleanup-badge")).toHaveText("5");

  await page.getByRole("status").getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText("Merge of Marco Rossi undone.")).toBeVisible();
  expect(backend.cleanupActions[0].undone).toBe(true);
});

test("not duplicates, skip, and a contact that changed since the scan", async ({ page }) => {
  backend.cleanupScan = sampleScan();
  await page.goto("/app/cleanup");
  await page.getByTestId("group-g-marco").getByRole("button", { name: /Compare/ }).click();
  const panel = page.getByTestId("merge-panel");
  await panel.getByRole("button", { name: "Not duplicates" }).click();
  await expect(panel).toHaveCount(0);
  expect(backend.cleanupScan!.duplicates.map((g) => g.id)).not.toContain("g-marco");

  await page.getByTestId("group-g-giulia").getByRole("button", { name: /Compare/ }).click();
  await panel.getByRole("button", { name: "Cancel" }).click();
  await expect(panel).toHaveCount(0);
  await expect(page.getByTestId("group-g-giulia")).toBeVisible();

  await page.getByTestId("group-g-luca").getByRole("button", { name: /Compare/ }).click();
  await expect(panel.getByRole("heading", { name: "Luca Romano" })).toBeVisible();
  await expect(panel).toContainText("Possible duplicate");

  backend.mergeError = "changed_since_scan";
  await panel.getByRole("button", { name: "Merge into one" }).click();
  await expect(panel.getByRole("alert")).toHaveText("One of these contacts changed since the scan. Scan again before merging.");

  // Google refused the change: its own words are shown too.
  backend.mergeError = undefined;
  backend.cleanupFailure = { status: 502, json: { error: "google_unavailable", detail: "Request must set person.metadata.sources." } };
  await panel.getByRole("button", { name: "Merge into one" }).click();
  await expect(panel.getByRole("alert")).toHaveText(
    "The merge didn't complete. What changed can be undone from History. (Google: Request must set person.metadata.sources.)"
  );
});

test("shared numbers: keep on one, merge, mark as shared and unmark", async ({ page }) => {
  backend.cleanupScan = sampleScan();
  await page.goto("/app/cleanup");
  await page.getByRole("tab", { name: /Shared numbers/ }).click();
  const mamma = page.getByTestId("shared-+393402216527");
  await expect(mamma).toContainText("+39 340 221 6527");
  await expect(page.getByTestId("shared-+390288991100")).toContainText("Looks like a shared landline");
  await mamma.getByRole("radio", { name: "Maria Esposito" }).click();
  await screenshot(page, "41-cleanup-shared");

  await mamma.getByRole("button", { name: "Keep on selected" }).click();
  await expect(page.getByRole("status").filter({ hasText: "The number is now only on Maria Esposito." })).toBeVisible();
  await expect(mamma).toHaveCount(0);

  await page.getByTestId("shared-+390288991100").getByRole("button", { name: "Mark as shared" }).click();
  await expect(page.getByTestId("marked-shared")).toContainText("+390288991100");

  await page.getByTestId("shared-+393283097537").getByRole("button", { name: "Merge" }).click();
  await expect(page.getByRole("tab", { name: /Duplicates\s*7/ })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("merge-panel")).toContainText("Luca");
  await page.getByTestId("merge-panel").getByRole("button", { name: "Cancel" }).click();

  await page.getByRole("tab", { name: /Shared numbers/ }).click();
  await page.getByTestId("marked-shared").getByRole("button", { name: "Unmark" }).click();
  await expect(page.getByTestId("marked-shared")).toHaveCount(0);

  expect(backend.cleanupRequests).toEqual([
    { route: "keep_number", body: { e164: "+393402216527", contactId: "people/m2" } },
    { route: "mark_shared", body: { e164: "+390288991100", shared: true } },
    { route: "group", body: { e164: "+393283097537" } },
    { route: "mark_shared", body: { e164: "+390288991100", shared: false } },
  ]);
});

test("missing country codes: fix the selected numbers", async ({ page }) => {
  backend.cleanupScan = sampleScan();
  await page.goto("/app/cleanup");
  await page.getByRole("tab", { name: /Missing country code/ }).click();
  await expect(page.getByText("Country used: Italy")).toBeVisible();
  const row = page.getByRole("row", { name: /Francesco Greco/ });
  await expect(row).toContainText("+39 333 123 4567");
  await expect(page.getByRole("row", { name: /Not a valid number/ }).getByRole("checkbox")).toBeDisabled();
  await expect(page.getByRole("button", { name: "Add country code to 3 numbers" })).toBeEnabled();
  await row.getByRole("checkbox").uncheck();
  await screenshot(page, "42-cleanup-country-codes");

  await page.getByRole("button", { name: "Add country code to 2 numbers" }).click();
  await expect(page.getByText("Added the country code to 2 numbers.")).toBeVisible();
  expect(backend.cleanupRequests).toEqual([
    { route: "fix_country_codes", body: { items: [{ contactId: "people/d2", value: "347 100 2000" }, { contactId: "people/n2", value: "02 1234 5678" }] } },
  ]);
  await expect(page.getByRole("row", { name: /Elena Conti/ })).toHaveCount(0);
  // Francesco stays unselected until chosen again.
  await expect(page.getByRole("button", { name: "Nothing selected" })).toBeDisabled();
  await page.getByRole("checkbox", { name: "Select all" }).check();
  await expect(page.getByRole("button", { name: "Add country code to 1 number" })).toBeEnabled();

  backend.cleanupFailure = { status: 502, json: { error: "google_unavailable", detail: "Invalid phone number." } };
  await page.getByRole("button", { name: "Add country code to 1 number" }).click();
  await expect(page.getByRole("alert")).toHaveText("That didn't work. Please try again. (Google: Invalid phone number.)");
});

test("dashboard and history after a merge", async ({ page }) => {
  backend.cleanupScan = sampleScan();
  backend.cleanupActions = [
    { id: "batch-1", kind: "mergeBatch", at: "2026-10-03T12:20:00.000Z", title: "5", contacts: 11 },
    { id: "numbers-2", kind: "countryCodes", at: "2026-10-03T12:10:00.000Z", title: "3", contacts: 3 },
    { id: "number-1", kind: "keepNumber", at: "2026-10-03T12:05:00.000Z", title: "Maria Esposito", number: "+393402216527", contacts: 1 },
    { id: "merge-1", kind: "merge", at: "2026-10-03T12:00:00.000Z", title: "Elena Conti", contacts: 2 },
  ];
  await page.goto("/app");
  const card = page.getByTestId("cleanup-card");
  await expect(card.getByRole("listitem").filter({ hasText: "Duplicates" })).toContainText("6");
  await expect(card.getByRole("listitem").filter({ hasText: "Missing country code" })).toContainText("4");

  await page.goto("/app/history");
  const history = page.getByTestId("cleanup-history");
  await expect(history).toContainText("Added country codes to 3 numbers");
  await expect(history).toContainText("Kept +393402216527 on Maria Esposito");
  await expect(history).toContainText("Merged Elena Conti");
  // A batch is one entry, with one Undo.
  const batch = history.getByRole("row", { name: /Merged 5 groups/ });
  await expect(batch).toContainText("11 contacts");
  await expect(history.getByRole("row")).toHaveCount(4);
  await screenshot(page, "43-history-batch");
  await page.emulateMedia({ colorScheme: "dark" });
  await screenshot(page, "43-history-batch-dark");
  await page.emulateMedia({ colorScheme: "light" });
  const confirmUndo = () => page.getByTestId("undo-confirm").getByRole("button", { name: "Undo", exact: true }).click();
  await batch.getByRole("button", { name: "Undo" }).click();
  await confirmUndo();
  await expect(batch.getByText("Undone")).toBeVisible();
  expect(backend.cleanupActions[0].undone).toBe(true);
  await history.getByRole("row", { name: /Merged Elena Conti/ }).getByRole("button", { name: "Undo" }).click();
  await confirmUndo();
  await expect(history.getByRole("row", { name: /Merged Elena Conti/ }).getByText("Undone")).toBeVisible();
  expect(backend.cleanupActions[3].undone).toBe(true);
});

test("merge all likely: preview, one merge, one undo", async ({ page }) => {
  backend.cleanupScan = sampleScan();
  await page.goto("/app/cleanup");
  const table = page.getByTestId("duplicates-table");
  await table.getByTestId("group-g-sara").getByRole("combobox").selectOption({ label: "Sara B." });
  await table.getByRole("button", { name: "Merge the 5 likely…" }).click();

  // What will happen, before it does.
  const preview = page.getByTestId("merge-preview");
  await expect(preview.getByRole("heading", { name: "Merge 5 groups" })).toBeVisible();
  await expect(page.getByTestId("merge-preview-summary")).toHaveText("5 groups merged, 5 contacts removed, 2 fields lost");
  await expect(preview.getByRole("list", { name: "Groups that lose fields" })).toContainText("Marco Rossi");
  await expect(preview.getByRole("list", { name: "Groups that lose fields" })).toContainText("Sara B.");
  expect(backend.batchRequests).toEqual([]);
  await screenshot(page, "44-cleanup-preview");
  await page.emulateMedia({ colorScheme: "dark" });
  await screenshot(page, "44-cleanup-preview-dark");
  await page.emulateMedia({ colorScheme: "light" });

  await preview.getByRole("button", { name: "Merge 5 groups" }).click();
  const status = page.getByRole("status").filter({ hasText: "Merge done: 5 groups merged, 5 contacts removed." });
  await expect(status).toBeVisible();
  expect(backend.batchRequests).toEqual([
    {
      groups: [
        { groupId: "g-marco", keepId: "people/a1" },
        { groupId: "g-giulia", keepId: "people/b1" },
        { groupId: "g-elena", keepId: "people/d1" },
        { groupId: "g-andrea", keepId: "people/e1" },
        { groupId: "g-sara", keepId: "people/f2" },
      ],
    },
  ]);
  // Only the possible duplicate is left, and the badge follows.
  await expect(table.getByRole("heading", { name: "Duplicates: 1 group" })).toBeVisible();
  await expect(table.getByTestId("group-g-luca")).toBeVisible();
  await expect(page.getByTestId("cleanup-badge")).toHaveText("1");
  await screenshot(page, "45-cleanup-merged");
  await page.emulateMedia({ colorScheme: "dark" });
  await screenshot(page, "45-cleanup-merged-dark");
  await page.emulateMedia({ colorScheme: "light" });

  // One entry in History, one Undo.
  expect(backend.cleanupActions).toHaveLength(1);
  await status.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText("Merges undone.")).toBeVisible();
  expect(backend.cleanupActions[0]).toMatchObject({ kind: "mergeBatch", title: "5", undone: true });
});

test("merging the selection, with a group that changed and a failure", async ({ page }) => {
  backend.cleanupScan = sampleScan();
  await page.goto("/app/cleanup");
  const table = page.getByTestId("duplicates-table");
  await table.getByTestId("group-g-marco").getByRole("checkbox").uncheck();
  await table.getByTestId("group-g-luca").getByRole("checkbox").check();
  await expect(table.getByRole("button", { name: "Merge 5 selected…" })).toBeVisible();
  await table.getByRole("button", { name: "Select the 5 likely" }).click();
  await expect(table.getByRole("button", { name: "Merge the 5 likely…" })).toBeVisible();
  await table.getByTestId("group-g-marco").getByRole("checkbox").uncheck();
  await table.getByRole("checkbox", { name: "Select all" }).check();
  await table.getByRole("checkbox", { name: "Select all" }).uncheck();
  await expect(table.getByRole("button", { name: "Nothing selected" })).toBeDisabled();

  // Elena changed after the scan: the batch skips her and says so.
  await table.getByTestId("group-g-elena").getByRole("checkbox").check();
  await table.getByTestId("group-g-sara").getByRole("checkbox").check();
  backend.batchSkip = ["g-elena"];
  await table.getByRole("button", { name: "Merge 2 selected…" }).click();
  await page.getByTestId("merge-preview").getByRole("button", { name: "Merge 2 groups" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Merge done: 1 group merged, 1 contact removed." })).toBeVisible();
  await expect(page.getByRole("alert").filter({ hasText: "1 group was skipped" })).toBeVisible();
  await expect(table.getByTestId("group-g-elena")).toBeVisible();
  await expect(table.getByTestId("group-g-sara")).toHaveCount(0);

  // Google refuses: the batch says it stopped.
  backend.batchSkip = [];
  await table.getByTestId("group-g-elena").getByRole("checkbox").check();
  backend.cleanupFailure = { status: 502, json: { error: "google_unavailable", detail: "Quota exceeded." } };
  await table.getByRole("button", { name: "Merge 1 selected…" }).click();
  await page.getByTestId("merge-preview").getByRole("button", { name: "Merge 1 group" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "The merge stopped before the end." })).toContainText("(Google: Quota exceeded.)");
  await expect(table.getByTestId("group-g-elena")).toBeVisible();
});

test("not duplicates and shared number on the selection", async ({ page }) => {
  backend.cleanupScan = sampleScan();
  await page.goto("/app/cleanup");
  const table = page.getByTestId("duplicates-table");
  await table.getByRole("checkbox", { name: "Select all" }).check();
  await table.getByRole("checkbox", { name: "Select all" }).uncheck();
  await table.getByTestId("group-g-luca").getByRole("checkbox").check();
  // Luca's group is about a name: no number to mark.
  await expect(table.getByRole("button", { name: "Mark as shared number" })).toBeDisabled();
  await table.getByTestId("group-g-sara").getByRole("checkbox").check();
  await table.getByRole("button", { name: "Mark as shared number" }).click();
  await expect(table.getByTestId("group-g-sara")).toHaveCount(0);
  await expect(table.getByTestId("group-g-luca")).toBeVisible();

  await table.getByTestId("group-g-giulia").getByRole("checkbox").check();
  await table.getByRole("button", { name: "Not duplicates (2 selected)" }).click();
  await expect(table.getByTestId("group-g-luca")).toHaveCount(0);
  await expect(table.getByTestId("group-g-giulia")).toHaveCount(0);
  await expect(page.getByTestId("cleanup-badge")).toHaveText("3");
  expect(backend.cleanupRequests).toEqual([
    { route: "mark_shared_groups", body: { groupIds: ["g-sara"] } },
    { route: "ignore", body: { groupIds: ["g-giulia", "g-luca"] } },
  ]);

  await page.getByRole("tab", { name: /Shared numbers/ }).click();
  await expect(page.getByTestId("marked-shared")).toContainText("+393205550101");
});

test("a large batch is sent in chunks of about 40 contacts into one History entry, with a counter, and undone in several requests", async ({ page }) => {
  const scan = sampleScan();
  for (let i = 0; i < 25; i++) {
    const phone = { value: `+39 333 000 ${1000 + i}`, e164: `+39333000${1000 + i}` };
    for (const side of ["a", "b"]) scan.contacts[`people/x${i}${side}`] = { id: `people/x${i}${side}`, name: `Person ${i}`, phones: [phone], emails: [], addresses: [], hasPhoto: false };
    scan.duplicates.push({ id: `g-x${i}`, contactIds: [`people/x${i}a`, `people/x${i}b`], reasons: ["phone"] });
  }
  backend.cleanupScan = scan;
  let release!: () => void;
  backend.batchGate = { after: 2, promise: new Promise<void>((resolve) => (release = resolve)) };
  await page.goto("/app/cleanup");
  await page.getByRole("button", { name: "Merge the 30 likely…" }).click();
  const preview = page.getByTestId("merge-preview");
  await preview.getByRole("button", { name: "Merge 30 groups" }).click();
  // The first request took 20 groups (40 contacts); the second is still running.
  await expect(preview.getByRole("status")).toContainText("Merging: 20 of 30 groups");
  release();
  await expect(page.getByRole("status").filter({ hasText: "Merge done: 30 groups merged, 30 contacts removed." })).toBeVisible();

  // The later request joins the entry the first one started.
  expect(backend.batchRequests.map((r) => [r.groups.length, r.actionId])).toEqual([[20, undefined], [10, "merge-batch-1"]]);
  expect(backend.cleanupActions).toHaveLength(1);
  expect(backend.cleanupActions[0]).toMatchObject({ kind: "mergeBatch", title: "30", contacts: 60 });

  // The server undoes a few groups a request: the page asks again until it is done.
  backend.cleanupUndoRequests = 3;
  await page.goto("/app/history");
  await page.getByRole("button", { name: "Undo" }).first().click();
  await page.getByTestId("undo-confirm").getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.getByText("Undone").first()).toBeVisible();
  expect(backend.cleanupUndoCalls["merge-batch-1"]).toBe(3);
});
