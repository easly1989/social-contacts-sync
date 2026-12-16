import { test, expect, Page } from "@playwright/test";

import { FakeBackend, screenshot } from "./backend";
import { sampleProfiles } from "./fixtures";
import { bulkLinkMax, EventType, ProfileSuggestion, SocialPerson } from "../../interfaces/api";

// Sync's review inbox (issues #61, #65, #81, #107, #118), with the backend mocked.
let backend: FakeBackend;

test.beforeEach(async ({ page }) => {
  backend = new FakeBackend(page);
  Object.assign(backend.status, { whatsappConnected: true, googleConnected: true, googleConfigured: true, desktop: true, setupDone: true });
  backend.profiles = sampleProfiles();
  await backend.install();
});

/** The preferred source is WhatsApp until chosen otherwise, so a card with a WhatsApp photo among several is safe; a test about cards to look at starts with none. */
const withoutPreferredSource = (page: Page) => page.addInitScript(() => localStorage.setItem("scs-preferred-source", "none"));
const step = (page: Page, name: string) => page.getByTestId("wizard-steps").getByTestId(`wizard-step-${name}`);

const readAt = "2026-10-15T09:00:00.000Z";
const person = (network: "instagram" | "bluesky", handle: string, i: number, extra: Partial<SocialPerson> = {}): SocialPerson => ({
  id: `${network}:${handle}`,
  network,
  url: `https://${network === "instagram" ? "instagram.com" : "bsky.app/profile"}/${handle}`,
  handle,
  photoUrl: `/api/e2e-photos/${i}`,
  source: "scan",
  ...extra,
});
/** A contact without a photo and one profile that matches well and alone on its network: safe. */
const safeCard = (id: string, name: string, i: number): ProfileSuggestion => ({
  contactId: `people/${id}`,
  name,
  hasPhoto: false,
  candidates: [{ person: person("instagram", `${id}.ig`, i, { name }), score: 1, reason: "sameName" }],
});
/** A contact with photos from the sync's sources: one is safe, several wait for a choice. */
const photoCard = (id: string, name: string, sources: ("whatsapp" | "telegram" | "gravatar")[], extra: Partial<ProfileSuggestion> = {}): ProfileSuggestion => ({
  contactId: `people/${id}`,
  name,
  hasPhoto: false,
  candidates: [],
  queue: { kind: "photo", photos: sources.map((source) => ({ id: `photo:${id}:${source}`, source, matchedBy: "+39 333 913 9471", readAt })), addedAt: readAt },
  ...extra,
});
/** A profile that only looks like the contact: a card to look at. */
const lowCard = (id: string, name: string, i: number): ProfileSuggestion => ({
  contactId: `people/${id}`,
  name,
  hasPhoto: false,
  candidates: [{ person: person("instagram", `${id}.low`, i, { name }), score: 0.6, reason: "handleMatchesName" }],
});
const nothing = (id: string, name: string): ProfileSuggestion => ({ contactId: `people/${id}`, name, hasPhoto: false, candidates: [] });

test("one inbox, three groups and one count: Safe, To look at, No candidates (issue #118)", async ({ page }) => {
  backend.profiles!.suggestions = [
    safeCard("ar", "Anna Rossi", 1),
    photoCard("mb", "Marco Bianchi", ["whatsapp"], { hasPhoto: true, placeholder: true, photoUrl: "/api/e2e-photos/7" }),
    photoCard("lv", "Luca Verdi", ["gravatar"]),
    photoCard("sg", "Sara Greco", ["telegram", "gravatar"]),
    lowCard("dg", "Davide Gallo", 3),
    nothing("gc", "Giulia Colombo"),
    nothing("pm", "Paolo Moretti"),
  ];
  await page.goto("/app");
  const nav = page.getByRole("navigation", { name: "Main navigation" }).first();
  await expect(nav.getByTestId("review-badge")).toHaveText("7");
  await nav.getByRole("link", { name: "Sync 7 contacts to review" }).click();
  // The stepper and the inbox say the same count.
  await expect(step(page, "run")).toHaveAttribute("aria-current", "step");
  await expect(step(page, "review")).toContainText("7");
  await page.getByTestId("wizard-next").click();
  await expect(page).toHaveURL(/\/app\/sync\?step=review$/);
  await expect(page.getByRole("heading", { name: "Review what was found" })).toBeVisible();
  await expect(page.getByTestId("inbox-count")).toHaveText("7 contacts to review");

  // Safe: a single candidate that matches well, or a single photo; the table says what changes. The count is on the button, once.
  const safe = page.getByTestId("group-safe");
  await expect(safe).toContainText("score 90% or more and a single candidate");
  await expect(safe.getByTestId("apply-safe")).toHaveText("Apply 3");
  const rows = safe.getByTestId("safe-rows").getByRole("row");
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toContainText("Anna Rossi");
  await expect(rows.nth(0)).toContainText("No photo");
  await expect(rows.nth(0)).toContainText("Instagram");
  await expect(rows.nth(0)).toContainText("instagram.com/ar.ig");
  await expect(rows.nth(1)).toContainText("Marco Bianchi");
  await expect(rows.nth(1)).toContainText("Placeholder");
  await expect(rows.nth(1)).toContainText("WhatsApp");
  await expect(rows.nth(2)).toContainText("Gravatar");
  // To look at: several photos, or a profile that only looks like the contact.
  const look = page.getByTestId("group-look");
  await expect(look).toContainText("2 contacts");
  await expect(look.getByTestId("profile-card").filter({ hasText: "Sara Greco" })).toBeVisible();
  await expect(look.getByTestId("profile-card").filter({ hasText: "Davide Gallo" })).toBeVisible();
  // No candidates: nothing found; the list opens on demand.
  const none = page.getByTestId("group-none");
  await expect(none).toContainText("2 contacts");
  await expect(none).toContainText("no photo or profile found");
  await expect(none.getByTestId("profile-card")).toHaveCount(0);
  await screenshot(page, "75-inbox");
  await screenshot(page, "75a-inbox-top", { fullPage: false });
  await page.emulateMedia({ colorScheme: "dark" });
  await screenshot(page, "75b-inbox-dark");
  await page.emulateMedia({ colorScheme: "light" });
  await none.getByTestId("none-list").click();
  await expect(none.getByTestId("profile-card")).toHaveCount(2);
});

test("Preferred source for all: WhatsApp unless chosen otherwise, the photos of that source are picked, and a card with one among several becomes safe (issue #118)", async ({ page }) => {
  backend.profiles!.suggestions = [photoCard("lv", "Luca Verdi", ["gravatar"]), photoCard("sg", "Sara Greco", ["whatsapp", "telegram", "gravatar"]), photoCard("ab", "Aldo Bini", ["telegram", "gravatar"]), lowCard("dg", "Davide Gallo", 3)];
  await page.goto("/app/sync?step=review");
  const safe = page.getByTestId("group-safe");
  const look = page.getByTestId("group-look");
  // The first of the source order is the default, with its rule in plain sight and nothing to reset.
  await expect(page.getByTestId("prefer-whatsapp")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("prefer-rule")).toContainText("A contact with several photos takes the one from WhatsApp when it has one.");
  await expect(page.getByTestId("prefer-reset")).toHaveCount(0);
  // Luca has one photo and Sara has WhatsApp's: safe. Aldo has none from WhatsApp, Davide only a weak profile.
  await expect(safe.getByTestId("apply-safe")).toHaveText("Apply 2");
  await expect(look).toContainText("2 contacts");
  const aldo = look.getByTestId("profile-card").filter({ hasText: "Aldo Bini" });
  await expect(aldo).toBeVisible();

  await page.getByTestId("prefer-telegram").click();
  await expect(page.getByTestId("prefer-telegram")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("prefer-rule")).toContainText("takes the one from Telegram");
  // Sara and Aldo have a Telegram photo: both are picked and safe; Luca and Davide stay as they were.
  await expect(safe.getByTestId("apply-safe")).toHaveText("Apply 3");
  await expect(look).toContainText("1 contact");
  const rows = safe.getByTestId("safe-rows").getByRole("row");
  await expect(rows.filter({ hasText: "Sara Greco" })).toContainText("Telegram");
  await expect(rows.filter({ hasText: "Aldo Bini" })).toContainText("Telegram");
  await expect(rows.filter({ hasText: "Luca Verdi" })).toContainText("Gravatar");
  await expect(page.getByTestId("prefer-reset")).toHaveText("Back to WhatsApp");
  await screenshot(page, "75c-inbox-preferred");
  // Remembered, and the whole queue goes with it.
  await page.reload();
  await expect(page.getByTestId("prefer-telegram")).toHaveAttribute("aria-pressed", "true");
  await page.getByTestId("group-safe").getByTestId("apply-safe").click();
  const items = backend.profileRequests.find((r) => r.route === "/link_many")!.body.items;
  expect(items.map((i: { contactId: string; photoFrom: string }) => [i.contactId, i.photoFrom])).toEqual([
    ["people/lv", "photo:lv:gravatar"],
    ["people/sg", "photo:sg:telegram"],
    ["people/ab", "photo:ab:telegram"],
  ]);
  backend.finishBulk();
  // Reset goes back to WhatsApp; choosing the one in use again leaves each card on its own default.
  await page.getByTestId("prefer-reset").click();
  await expect(page.getByTestId("prefer-whatsapp")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("prefer-reset")).toHaveCount(0);
  await page.getByTestId("prefer-whatsapp").click();
  await expect(page.getByTestId("prefer-whatsapp")).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByTestId("prefer-rule")).toContainText("waits in To look at, for you to choose");
});

test("Apply all safe: the whole queue, with progress, a summary and one Undo (issue #118)", async ({ page }) => {
  // More than a page of cards, and one of every kind of photo.
  backend.profiles!.suggestions = [...Array.from({ length: 120 }, (_, i) => safeCard(`s${i}`, `Contact ${i}`, i)), lowCard("dg", "Davide Gallo", 3)];
  await page.goto("/app/sync?step=review");
  const safe = page.getByTestId("group-safe");
  await expect(safe.getByTestId("apply-safe")).toHaveText("Apply 120");
  // Closed, three rows and how many more; open, a page of rows at a time.
  await expect(safe.getByTestId("safe-rows").getByRole("row")).toHaveCount(4);
  await expect(safe).toContainText("… 117 more");
  await safe.getByTestId("safe-list").click();
  await expect(safe.getByTestId("safe-rows").getByRole("row")).toHaveCount(51);
  await safe.getByRole("button", { name: "Show 50 more" }).click();
  await expect(safe.getByTestId("safe-rows").getByRole("row")).toHaveCount(101);

  await safe.getByTestId("apply-safe").click();
  const items = backend.profileRequests.find((r) => r.route === "/link_many")!.body.items;
  // Every safe contact, not only those shown, and nothing else.
  expect(items).toHaveLength(120);
  expect(items[0]).toEqual({ contactId: "people/s0", name: "Contact 0", personIds: ["instagram:s0.ig"], photoFrom: "instagram:s0.ig", rejectIds: [] });
  expect(items.some((i: { contactId: string }) => i.contactId === "people/dg")).toBe(false);
  await expect(safe.getByTestId("apply-progress")).toContainText("Linking 0 of 120 contacts…");
  // The button was replaced by the progress: the keyboard focus follows it, then goes to the Undo.
  await expect(safe.getByTestId("apply-progress")).toBeFocused();
  await expect(safe.getByTestId("apply-safe")).toHaveCount(0);

  backend.finishBulk();
  const text = page.getByTestId("undo-text");
  await expect(text).toHaveText("Applied 120 contacts: 120 photos, 120 profiles linked.", { timeout: 8000 });
  await expect(page.getByTestId("inbox-count")).toHaveText("1 contact to review");
  await expect(page.getByTestId("group-safe")).toHaveCount(0);
  await expect(page.getByTestId("undo-last")).toBeFocused();
  // The bar is in the page, not over it: the footer's buttons and the cards stay clear, and the toast does not say it twice.
  const bar = (await page.getByTestId("undo-bar").boundingBox())!;
  const footer = (await page.getByTestId("wizard-footer").boundingBox())!;
  const card = (await page.getByTestId("profile-card").first().boundingBox())!;
  expect(bar.y + bar.height).toBeLessThanOrEqual(card.y);
  expect(bar.y + bar.height).toBeLessThanOrEqual(footer.y);
  await expect(page.getByRole("status").filter({ hasText: "Confirmed" })).toHaveCount(0);
  await screenshot(page, "75d-inbox-applied", { fullPage: false });
  await page.emulateMedia({ colorScheme: "dark" });
  await screenshot(page, "75d-inbox-applied-dark", { fullPage: false });
  await page.emulateMedia({ colorScheme: "light" });

  // One Undo takes back the whole batch, in History's entry.
  await page.getByTestId("undo-last").click();
  await expect(page.getByRole("status").filter({ hasText: "Undone." })).toBeVisible();
  expect(backend.undoRequests).toEqual([{ id: "review-run", body: { indexes: Array.from({ length: 120 }, (_, i) => i) } }]);
  await expect(page.getByTestId("undo-bar")).toHaveCount(0);
});

test("Skip all takes the whole To look at group, and its Undo brings it back (issue #118)", async ({ page }) => {
  backend.profiles!.suggestions = [safeCard("ar", "Anna Rossi", 1), ...Array.from({ length: 30 }, (_, i) => lowCard(`l${i}`, `Look ${i}`, i))];
  await page.goto("/app/sync?step=review");
  const look = page.getByTestId("group-look");
  await expect(look).toContainText("30 contacts");
  // Twenty cards are shown, thirty are skipped.
  await expect(look.getByTestId("profile-card")).toHaveCount(20);
  await look.getByTestId("skip-all").click();
  const skipped = backend.profileRequests.find((r) => r.route === "/skip_many")!.body.contactIds;
  expect(skipped).toEqual(Array.from({ length: 30 }, (_, i) => `people/l${i}`));
  await expect(page.getByTestId("undo-text")).toHaveText("Skipped 30 contacts.");
  await expect(page.getByTestId("group-look")).toHaveCount(0);
  await expect(page.getByTestId("inbox-count")).toHaveText("1 contact to review");

  await page.getByTestId("undo-last").click();
  await expect.poll(() => backend.profileRequests.find((r) => r.route === "/unskip")?.body).toEqual({ contactIds: skipped });
  await expect(page.getByTestId("group-look")).toContainText("30 contacts");
  await expect(page.getByTestId("inbox-count")).toHaveText("31 contacts to review");
});

test("on a phone the undo bar is in the page, above the groups, and scrolls away with it (issue #118)", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  backend.profiles!.suggestions = [safeCard("ar", "Anna Rossi", 1), lowCard("dg", "Davide Gallo", 3), lowCard("lb", "Laura Bruno", 4)];
  await page.goto("/app/sync?step=review");
  await page.getByTestId("skip-all").click();
  const bar = page.getByTestId("undo-bar");
  await expect(bar).toContainText("Skipped 2 contacts.");
  const barBox = (await bar.boundingBox())!;
  const footerBox = (await page.getByTestId("wizard-footer").boundingBox())!;
  const groupBox = (await page.getByTestId("group-safe").boundingBox())!;
  expect(barBox.y + barBox.height).toBeLessThanOrEqual(groupBox.y);
  expect(barBox.y + barBox.height).toBeLessThanOrEqual(footerBox.y);
  await screenshot(page, "75f-inbox-undo-phone", { fullPage: false });
  await page.emulateMedia({ colorScheme: "dark" });
  await screenshot(page, "75f-inbox-undo-phone-dark", { fullPage: false });
});

test("on a phone the Safe rows are cards that show the photo's source, and the buttons are 44 px (issue #118)", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  backend.profiles!.suggestions = [safeCard("ar", "Anna Rossi", 1), photoCard("mb", "Marco Bianchi", ["whatsapp"], { hasPhoto: true, placeholder: true, photoUrl: "/api/e2e-photos/7" }), photoCard("lv", "Luca Verdi", ["gravatar"]), lowCard("dg", "Davide Gallo", 3)];
  await page.goto("/app/sync?step=review");
  const safe = page.getByTestId("group-safe");
  const row = safe.getByTestId("safe-rows").getByRole("row").first();
  // Every column of the row is on screen, with its name: nothing cut off on the right.
  await expect(row).toContainText("Instagram");
  await expect(row).toContainText("instagram.com/ar.ig");
  const labels = await row.locator("td[data-label]").evaluateAll((cells) => cells.map((c) => getComputedStyle(c, "::before").content));
  expect(labels).toEqual(['"Current photo"', '"New photo"', '"Profile"']);
  const fits = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  expect(fits).toBe(true);
  const tall = async (...ids: string[]) => {
    for (const id of ids) expect((await page.getByTestId(id).first().boundingBox())!.height, id).toBeGreaterThanOrEqual(44);
  };
  await tall("apply-safe", "safe-list", "prefer-whatsapp", "prefer-telegram", "prefer-gravatar", "skip-all", "wizard-next");
  await safe.evaluate((e) => e.scrollIntoView({ block: "start" }));
  await screenshot(page, "75i-inbox-safe-phone", { fullPage: false });
  await page.emulateMedia({ colorScheme: "dark" });
  await screenshot(page, "75i-inbox-safe-phone-dark", { fullPage: false });
});

test("the undo bar does not follow the page down: nothing of it covers the buttons at the bottom (issue #118)", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  backend.profiles!.suggestions = [...Array.from({ length: 30 }, (_, i) => safeCard(`s${i}`, `Contact ${i}`, i)), lowCard("dg", "Davide Gallo", 3)];
  await page.goto("/app/sync?step=review");
  await page.getByTestId("skip-all").click();
  await expect(page.getByTestId("undo-bar")).toContainText("Skipped 1 contact.");
  await page.getByTestId("safe-list").click();
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  // A bar that sticks to the viewport would still be on screen here, over the Skip and Summary buttons.
  const bar = (await page.getByTestId("undo-bar").boundingBox())!;
  expect(bar.y + bar.height).toBeLessThanOrEqual(0);
  await expect(page.getByTestId("wizard-next")).toBeInViewport();
});

const withSyncSetup = (page: Page, setup: { order: string[]; enabled: string[] }) => page.addInitScript((value) => localStorage.setItem("scs.syncSetup", JSON.stringify(value)), setup);

test("Preferred source: a profile network ranked first in the source order leaves each card on its own (issue #118)", async ({ page }) => {
  await withSyncSetup(page, { order: ["instagram", "whatsapp", "gravatar", "telegram"], enabled: ["instagram", "whatsapp", "gravatar", "telegram"] });
  backend.profiles!.suggestions = [photoCard("sg", "Sara Greco", ["whatsapp", "telegram", "gravatar"])];
  await page.goto("/app/sync?step=review");
  // Nothing is swapped to WhatsApp: the card still waits for a choice, and the rule says so.
  await expect(page.getByTestId("group-look").getByTestId("profile-card").filter({ hasText: "Sara Greco" })).toBeVisible();
  await expect(page.getByTestId("group-safe")).toHaveCount(0);
  for (const source of ["whatsapp", "telegram", "gravatar"]) await expect(page.getByTestId(`prefer-${source}`)).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByTestId("prefer-rule")).toContainText("waits in To look at, for you to choose");
  await expect(page.getByTestId("prefer-reset")).toHaveCount(0);
  // Choosing one is remembered and can be reset to that.
  await page.getByTestId("prefer-telegram").click();
  await expect(page.getByTestId("prefer-reset")).toHaveText("Back to each card on its own");
});

test("Preferred source: a source switched off is not the default (issue #118)", async ({ page }) => {
  await withSyncSetup(page, { order: ["whatsapp", "telegram", "gravatar"], enabled: ["gravatar", "telegram"] });
  backend.profiles!.suggestions = [photoCard("sg", "Sara Greco", ["whatsapp", "telegram", "gravatar"])];
  await page.goto("/app/sync?step=review");
  await expect(page.getByTestId("prefer-telegram")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("prefer-whatsapp")).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByTestId("prefer-rule")).toContainText("takes the one from Telegram");
  await expect(page.getByTestId("group-safe").getByTestId("safe-rows").getByRole("row")).toContainText("Telegram");
});

test("To look at, with the keyboard: 1–9 pick a photo, Enter confirms, S skips, ↓ goes on (issue #118)", async ({ page }) => {
  await withoutPreferredSource(page);
  backend.profiles!.suggestions = [
    photoCard("mr", "Marco Rossi", ["whatsapp", "gravatar"]),
    photoCard("sf", "Sofia Ferrari", ["whatsapp", "gravatar"]),
    photoCard("lb", "Laura Bruno", ["whatsapp", "gravatar"]),
    photoCard("fm", "Fabio Monti", ["whatsapp", "gravatar"]),
  ];
  await page.goto("/app/sync?step=review");
  const look = page.getByTestId("group-look");
  await expect(look).toContainText("Keys: 1–9 pick a photo, Enter confirms, S skips");
  const card = (name: string) => look.getByTestId("profile-card").filter({ hasText: name });
  // The first card is the one the keys work on, and shows them.
  await expect(card("Marco Rossi")).toHaveAttribute("data-focused", "true");
  await expect(card("Marco Rossi").locator("kbd").first()).toBeVisible();
  // The keys work while focus is in the list: a click in it, or Tab, is enough.
  await look.getByTestId("profile-list").focus();
  await expect(card("Sofia Ferrari").locator("kbd")).toHaveCount(0);
  await expect(card("Marco Rossi").getByRole("radio", { name: "WhatsApp · +39 333 913 9471" })).toBeChecked();
  await page.keyboard.press("2");
  await expect(card("Marco Rossi").getByRole("radio", { name: "Gravatar · +39 333 913 9471" })).toBeChecked();
  await screenshot(page, "75e-inbox-keys");
  await page.emulateMedia({ colorScheme: "dark" });
  await screenshot(page, "75e-inbox-keys-dark");
  await page.emulateMedia({ colorScheme: "light" });
  await page.keyboard.press("Enter");
  await expect(page.getByRole("status").filter({ hasText: "Linked to Marco Rossi." })).toBeVisible();
  expect(backend.profileRequests.find((r) => r.route === "/link")!.body).toMatchObject({ contactId: "people/mr", personIds: [], photoFrom: "photo:mr:gravatar" });

  // Marco left: Sofia is next. Down goes on without deciding, S skips the one it reaches.
  await expect(card("Sofia Ferrari")).toHaveAttribute("data-focused", "true");
  await page.keyboard.press("ArrowDown");
  await expect(card("Laura Bruno")).toHaveAttribute("data-focused", "true");
  await page.keyboard.press("s");
  await expect.poll(() => backend.profileRequests.find((r) => r.route === "/skip")?.body).toEqual({ contactId: "people/lb" });
  await expect(card("Laura Bruno")).toHaveCount(0);
  await page.keyboard.press("ArrowUp");
  await expect(card("Sofia Ferrari")).toHaveAttribute("data-focused", "true");
  await page.keyboard.press("n");
  await expect.poll(() => backend.profileRequests.find((r) => r.route === "/no-photo")?.body).toEqual({ contactId: "people/sf" });
});

test("To look at: Enter keeps a photo changed outside the app (issue #82)", async ({ page }) => {
  backend.profiles!.suggestions = [
    {
      contactId: "people/sf",
      name: "Sofia Ferrari",
      hasPhoto: true,
      photoUrl: "/api/e2e-photos/6",
      candidates: [],
      queue: { kind: "changed", photos: [], pinned: { source: "whatsapp" }, addedAt: readAt },
    },
  ];
  await page.goto("/app/sync?step=review");
  const card = page.getByTestId("profile-card");
  await expect(card).toContainText("no longer follows WhatsApp");
  // Without the source's photo, there is nothing to go back to.
  await expect(card.getByRole("button", { name: /Back to/ })).toHaveCount(0);
  await page.getByTestId("profile-list").focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => backend.profileRequests.find((r) => r.route === "/keep")?.body).toEqual({ contactId: "people/sf" });
});

test("a typed shortcut in a field is not a shortcut, and keys outside the list leave the page alone (issue #118)", async ({ page }) => {
  await withoutPreferredSource(page);
  backend.profiles!.suggestions = [photoCard("mr", "Marco Rossi", ["whatsapp", "gravatar"]), photoCard("sf", "Sofia Ferrari", ["whatsapp", "gravatar"])];
  await page.goto("/app/sync?step=review");
  await page.getByRole("searchbox", { name: "Search by name" }).pressSequentially("s2n");
  await expect(page.getByRole("searchbox", { name: "Search by name" })).toHaveValue("s2n");
  await page.getByRole("searchbox", { name: "Search by name" }).fill("");
  const card = page.getByTestId("profile-card").first();
  await card.getByTestId("card-link").locator("summary").click();
  await card.getByLabel("Profile link for Marco Rossi").pressSequentially("s2n");
  await expect(card.getByLabel("Profile link for Marco Rossi")).toHaveValue("s2n");
  expect(backend.profileRequests.filter((r) => ["/skip", "/no-photo", "/link"].includes(r.route))).toEqual([]);

  // Focus on the page, outside the list: arrows scroll, S, N and digits do nothing.
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
    (window as unknown as { keys: [string, boolean][] }).keys = [];
    window.addEventListener("keydown", (e) => (window as unknown as { keys: [string, boolean][] }).keys.push([e.key, e.defaultPrevented]));
  });
  for (const key of ["ArrowDown", "ArrowUp", "s", "n", "1", "Enter"]) await page.keyboard.press(key);
  expect(await page.evaluate(() => (window as unknown as { keys: [string, boolean][] }).keys)).toEqual(["ArrowDown", "ArrowUp", "s", "n", "1", "Enter"].map((key) => [key, false]));
  expect(backend.profileRequests.filter((r) => ["/skip", "/no-photo", "/link"].includes(r.route))).toEqual([]);
  // In the list, the same keys are taken.
  await page.getByTestId("profile-list").focus();
  await page.keyboard.press("ArrowDown");
  expect((await page.evaluate(() => (window as unknown as { keys: [string, boolean][] }).keys)).at(-1)).toEqual(["ArrowDown", true]);
});

test("Apply all safe, Skip all and Search wait while a sync runs (issue #118)", async ({ page }) => {
  backend.profiles!.suggestions = [safeCard("ar", "Anna Rossi", 1), lowCard("dg", "Davide Gallo", 3), nothing("gc", "Giulia Colombo")];
  await page.goto("/app/sync?step=run");
  await page.getByRole("button", { name: "Sync now" }).click();
  await expect.poll(() => backend.requested("/api/init_sync")).toBeTruthy();
  await backend.send(EventType.SyncProgress, { progress: 10, syncCount: 0, totalContacts: 10, checked: 1, phase: "photos", counters: { added: 0, replaced: 0, kept: 0, alreadyHadPhoto: 0, noMatch: 0, errors: 0 } });
  await page.getByTestId("wizard-step-review").click();
  await expect(page.getByTestId("apply-safe")).toBeDisabled();
  await expect(page.getByTestId("skip-all")).toBeDisabled();
  await expect(page.getByTestId("search-all")).toBeDisabled();
  await screenshot(page, "75g-inbox-sync-running", { fullPage: false });
  await backend.send(EventType.SyncProgress, { progress: 100, syncCount: 0, totalContacts: 10, checked: 10, counters: { added: 0, replaced: 0, kept: 0, alreadyHadPhoto: 0, noMatch: 0, errors: 0 }, runId: "run-9" });
  await expect(page.getByTestId("apply-safe")).toBeEnabled();
  await expect(page.getByTestId("skip-all")).toBeEnabled();
});

test("Start waits while Review applies contacts, and a sync the server holds back says so (issue #118)", async ({ page }) => {
  backend.profiles!.bulk = { running: true, done: 1, total: 5, contacts: 1, profiles: 1, photos: 1, failed: [] };
  await page.goto("/app/sync?step=run");
  await expect(page.getByTestId("run-blocked")).toContainText("An undo, or a bulk action in Review, is running.");
  await expect(page.getByTestId("run-start")).toBeDisabled();
  await screenshot(page, "75h-run-blocked", { fullPage: false });
  backend.profiles!.bulk = { running: false, done: 5, total: 5, contacts: 5, profiles: 5, photos: 5, failed: [], finishedAt: new Date().toISOString() };
  await expect(page.getByTestId("run-start")).toBeEnabled({ timeout: 8000 });
  await expect(page.getByTestId("run-blocked")).toHaveCount(0);

  // Another tab started a bulk apply meanwhile: the server answers 409 and the run says why.
  await page.route("**/api/init_sync*", (route) => route.fulfill({ status: 409, json: { error: "busy" } }));
  await page.getByTestId("run-start").click();
  await expect(page.getByRole("alert")).toContainText("A sync, an undo or another bulk action is still running.");
});

test("Skip all says why it failed, and takes a huge group in several requests (issue #118)", async ({ page }) => {
  // Ten thousand cards to build: slow when the other tests run beside it.
  test.setTimeout(90_000);
  backend.profiles!.suggestions = Array.from({ length: bulkLinkMax + 1 }, (_, i) => lowCard(`l${i}`, `Look ${i}`, i));
  await page.goto("/app/sync?step=review");
  await page.route("**/api/profiles/skip_many", (route) => route.fulfill({ status: 409, json: { error: "busy" } }));
  await page.getByTestId("skip-all").click();
  await expect(page.getByRole("alert").filter({ hasText: "A sync, an undo or another bulk action is still running." })).toBeVisible();
  await page.route("**/api/profiles/skip_many", (route) => route.fulfill({ status: 413, json: { error: "too_many", max: bulkLinkMax } }));
  await page.getByTestId("skip-all").click();
  await expect(page.getByRole("alert").filter({ hasText: "That is too many contacts for one go" })).toBeVisible();
  await page.unroute("**/api/profiles/skip_many");
  await page.getByTestId("skip-all").click();
  await expect(page.getByTestId("undo-text")).toHaveText("Skipped 10,001 contacts.");
  expect(backend.profileRequests.filter((r) => r.route === "/skip_many").map((r) => r.body.contactIds.length)).toEqual([bulkLinkMax, 1]);
});

test("the Undo is offered by the server's clock, not the page's (issue #118)", async ({ page }) => {
  await page.clock.setFixedTime(new Date(Date.now() + 86_400_000));
  backend.profiles!.suggestions = [safeCard("ar", "Anna Rossi", 1), lowCard("dg", "Davide Gallo", 3)];
  await page.goto("/app/sync?step=review");
  await page.getByTestId("apply-safe").click();
  backend.finishBulk();
  await expect(page.getByTestId("undo-text")).toHaveText("Applied 1 contact: 1 photo, 1 profile linked.", { timeout: 8000 });
});

test("the Undo is not offered on coming back from another step after the 30 seconds went by (issue #118)", async ({ page }) => {
  backend.profiles!.suggestions = [safeCard("ar", "Anna Rossi", 1), lowCard("dg", "Davide Gallo", 3)];
  await page.goto("/app/sync?step=review");
  await page.getByTestId("apply-safe").click();
  backend.finishBulk();
  await expect(page.getByTestId("undo-text")).toBeVisible({ timeout: 8000 });

  // Another step of the same page (the overview it holds is not read again), and 40 seconds later back.
  await page.getByTestId("wizard-step-run").click();
  await expect(page.getByTestId("run-start")).toBeVisible();
  backend.profiles!.bulk!.finishedAt = new Date(Date.now() - 40_000).toISOString();
  await page.getByTestId("wizard-step-review").click();
  await expect(page.getByTestId("inbox-count")).toBeVisible();
  await expect(page.getByTestId("undo-bar")).toHaveCount(0);
});

test("the Undo is offered again on coming back within 30 seconds, and not once undone or later (issue #118)", async ({ page }) => {
  backend.profiles!.suggestions = [safeCard("ar", "Anna Rossi", 1), safeCard("bb", "Bruno Bianchi", 2), lowCard("dg", "Davide Gallo", 3)];
  await page.goto("/app/sync?step=review");
  await page.getByTestId("apply-safe").click();
  backend.finishBulk();
  await expect(page.getByTestId("undo-text")).toHaveText("Applied 2 contacts: 2 photos, 2 profiles linked.", { timeout: 8000 });

  // Leave the step (and the page's own timer with it), then come back.
  const nav = page.getByRole("navigation", { name: "Main navigation" }).first();
  await nav.getByRole("link", { name: "History" }).click();
  await expect(page).toHaveURL(/\/app\/history$/);
  await nav.getByRole("link", { name: /^Sync/ }).click();
  await page.getByTestId("wizard-step-review").click();
  await expect(page.getByTestId("undo-text")).toHaveText("Applied 2 contacts: 2 photos, 2 profiles linked.");
  await page.getByTestId("undo-last").click();
  await expect(page.getByTestId("undo-bar")).toHaveCount(0);

  // Undone: not offered again. Older than 30 seconds: not either.
  await nav.getByRole("link", { name: "History" }).click();
  await nav.getByRole("link", { name: /^Sync/ }).click();
  await page.getByTestId("wizard-step-review").click();
  await expect(page.getByTestId("inbox-count")).toBeVisible();
  await expect(page.getByTestId("undo-bar")).toHaveCount(0);
  backend.runs[0].results.forEach((r) => delete r.undone);
  backend.profiles!.bulk!.finishedAt = new Date(Date.now() - 31_000).toISOString();
  await page.goto("/app/sync?step=review");
  await expect(page.getByTestId("inbox-count")).toBeVisible();
  await expect(page.getByTestId("undo-bar")).toHaveCount(0);
});

test("No candidates: search the names with the login, 25 at a time; what is found moves to Safe (issues #104, #118)", async ({ page }) => {
  backend.profiles!.suggestions = [nothing("gc", "Giulia Colombo"), nothing("pm", "Paolo Moretti"), safeCard("ar", "Anna Rossi", 1)];
  await page.goto("/app/sync?step=review");
  const none = page.getByTestId("group-none");
  // Signed in to Instagram only: the button names it. The first time, the notice about the risk.
  await expect(none.getByTestId("search-all")).toHaveText("Search Instagram…");
  await none.getByTestId("search-all").click();
  const notice = page.getByTestId("login-search-notice");
  await expect(notice).toContainText("doesn't allow automated access");
  await expect(notice.getByRole("button", { name: "Search" })).toBeDisabled();
  await notice.getByRole("checkbox").check();
  await notice.getByRole("button", { name: "Search" }).click();
  await expect.poll(() => backend.profileRequests.find((r) => r.route === "/login-search/bulk")?.body).toEqual({ contactIds: ["people/gc", "people/pm"], networks: ["instagram"] });
  await expect(none.getByRole("button", { name: "Stop" })).toBeVisible();
  await expect(none).toContainText("Searching: 1 of 2");
  await none.getByRole("button", { name: "Stop" }).click();
  await expect.poll(() => backend.profileRequests.some((r) => r.route === "/login-search/stop")).toBe(true);

  // One card on its own: what it finds becomes a profile with its photo, ticked, and the contact is safe.
  await none.getByTestId("none-list").click();
  const giulia = none.getByTestId("profile-card").filter({ hasText: "Giulia Colombo" });
  await expect(giulia.getByTestId("find-profile")).toContainText("Find a profile");
  await expect(giulia.getByText("Upload a photo")).toBeVisible();
  await expect(giulia.getByRole("button", { name: /^Confirm/ })).toHaveCount(0);
  await giulia.getByTestId("login-search").getByRole("button", { name: "Search Instagram" }).click();
  await expect.poll(() => backend.profileRequests.filter((r) => r.route === "/login-search").at(-1)?.body).toEqual({ contactId: "people/gc", network: "instagram" });
  await expect(page.getByTestId("group-safe").getByTestId("apply-safe")).toHaveText("Apply 2");
  await expect(page.getByTestId("safe-rows").getByRole("row").filter({ hasText: "Giulia Colombo" })).toContainText("instagram.com/giulia.colombo");
  await expect(none).toContainText("1 contact");
  // Leaving a contact without a photo: out of the inbox.
  const paolo = none.getByTestId("profile-card").filter({ hasText: "Paolo Moretti" });
  await paolo.getByRole("button", { name: "No photo" }).click();
  await expect.poll(() => backend.profileRequests.find((r) => r.route === "/no-photo")?.body).toEqual({ contactId: "people/pm" });
  await expect(page.getByTestId("group-none")).toHaveCount(0);
});

test("Review: one card per contact, profiles ticked and confirmed, bulk errors stay (issues #65, #81, #118)", async ({ page }) => {
  await page.goto("/app");
  const nav = page.getByRole("navigation", { name: "Main navigation" }).first();
  await expect(nav.getByTestId("review-badge")).toHaveText("2");
  await nav.getByRole("link", { name: "Sync 2 contacts to review" }).click();
  // Sync opens on the sync itself; the stepper says what waits in Review.
  await expect(page).toHaveURL(/\/app\/sync$/);
  await expect(step(page, "run")).toHaveAttribute("aria-current", "step");
  await expect(step(page, "review")).toContainText("2");
  await page.getByTestId("wizard-next").click();
  await expect(page).toHaveURL(/\/app\/sync\?step=review$/);

  const list = page.getByTestId("group-look").getByTestId("profile-list");
  const davide = list.getByTestId("profile-card").filter({ hasText: "Davide Gallo" }).first();
  // Each network's only match is ticked; Instagram has two Davides, so it's left to the user.
  await expect(davide.getByRole("checkbox", { name: "Davide Gallo · linkedin.com/in/davidegallo" })).toBeChecked();
  await expect(davide.getByRole("checkbox", { name: "Davide Gallo · @dgallo.bsky.social" })).toBeChecked();
  await expect(davide.getByRole("checkbox", { name: "Davide Gallo · @davide.gallo" })).not.toBeChecked();
  await expect(davide).toContainText("Connection · same name · Gallo Ceramiche");
  // He has no photo: the first ticked profile's is picked, and the others can be.
  await expect(davide.getByRole("radiogroup", { name: "Photo for Davide Gallo" }).getByRole("radio", { name: "LinkedIn · linkedin.com/in/davidegallo" })).toBeChecked();
  await davide.getByRole("checkbox", { name: "Davide Gallo · @davide.gallo" }).check();
  await screenshot(page, "71-sync-profiles");
  await davide.getByRole("button", { name: "Confirm: 3 profiles and the photo" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Linked to Davide Gallo." })).toBeVisible();
  expect(backend.profileRequests.find((r) => r.route === "/link")!.body).toEqual({
    contactId: "people/dg",
    name: "Davide Gallo",
    personIds: ["instagram:davide.gallo", "linkedin:davidegallo", "bluesky:dgallo.bsky.social"],
    photoFrom: "linkedin:davidegallo",
    rejectIds: ["instagram:davegalloni"],
  });
  // The confirmation leaves by itself.
  await expect(page.getByRole("status").filter({ hasText: "Linked to Davide Gallo." })).toHaveCount(0, { timeout: 4000 });

  // Elena, in bulk: selected, then confirmed in the background.
  await expect(list.getByTestId("profile-card")).toHaveCount(1);
  await list.getByRole("checkbox", { name: "Select all" }).check();
  await expect(list).toContainText("1 of 1 contacts");
  await list.getByRole("button", { name: "Confirm 1 contact" }).click();
  expect(backend.profileRequests.find((r) => r.route === "/link_many")!.body).toEqual({
    items: [{ contactId: "people/ec", name: "Elena Conti", personIds: ["instagram:elena_conti"], rejectIds: [] }],
  });
  await expect(list.getByTestId("bulk-progress")).toContainText("Linking 0 of 1 contacts…");
  backend.profiles!.bulk = { running: false, done: 1, total: 1, contacts: 0, profiles: 0, photos: 0, failed: [{ contactId: "people/ec", name: "Elena Conti", error: "Google had a temporary problem (503) and nothing was changed. Try again later." }] };
  // Errors stay, with their detail to copy.
  const failed = page.getByRole("alert").filter({ hasText: "1 contact couldn't be linked: Elena Conti." });
  await expect(failed).toBeVisible({ timeout: 6000 });
  await expect(failed).toContainText("Elena Conti: Google had a temporary problem (503)");
  await expect(failed.getByRole("button", { name: "Copy error" })).toBeVisible();
  await screenshot(page, "71b-sync-bulk-error", { fullPage: false });
  await page.waitForTimeout(2500);
  await expect(failed).toBeVisible();
  await failed.getByRole("button", { name: "Close" }).click();
  await expect(failed).toHaveCount(0);
});

test("a contact that already has a photo keeps it: links only unless another photo is picked (issue #65)", async ({ page }) => {
  const davide = backend.profiles!.suggestions[0];
  Object.assign(davide, { hasPhoto: true, photoUrl: "/api/e2e-photos/7" });
  backend.profiles!.suggestions = [davide];
  await page.goto("/app/sync?step=review");
  const card = page.getByTestId("profile-card");
  await expect(card.getByRole("radio").first()).toBeChecked();
  await card.getByRole("checkbox", { name: "Davide Gallo · @davide.gallo" }).check();
  await card.getByRole("checkbox", { name: "Davide Gallo · linkedin.com/in/davidegallo" }).uncheck();

  // In bulk too: links only.
  await page.getByRole("checkbox", { name: "Select all" }).check();
  await page.getByRole("button", { name: "Confirm 1 contact" }).click();
  expect(backend.profileRequests.find((r) => r.route === "/link_many")!.body.items[0]).toEqual({
    contactId: "people/dg",
    name: "Davide Gallo",
    personIds: ["instagram:davide.gallo", "bluesky:dgallo.bsky.social"],
    rejectIds: ["linkedin:davidegallo", "instagram:davegalloni"],
  });
});

test("a kept photo: only the links, no photo offered (issue #67)", async ({ page }) => {
  const davide = backend.profiles!.suggestions[0];
  Object.assign(davide, { hasPhoto: true, photoKept: true, photoUrl: "/api/e2e-photos/7" });
  backend.profiles!.suggestions = [davide];
  await page.goto("/app/sync?step=review");
  const card = page.getByTestId("profile-card");
  await expect(card).toContainText("This contact's photo is kept: only the links are added.");
  await expect(card.getByRole("radio")).toHaveCount(0);
  await screenshot(page, "71c-sync-kept-photo", { fullPage: false });
  await card.getByRole("button", { name: "Confirm: 2 profiles" }).click();
  expect(backend.profileRequests.find((r) => r.route === "/link")!.body).toEqual({
    contactId: "people/dg",
    name: "Davide Gallo",
    personIds: ["linkedin:davidegallo", "bluesky:dgallo.bsky.social"],
    rejectIds: ["instagram:davide.gallo", "instagram:davegalloni"],
  });
});

test("a kept photo is never part of Apply all safe's photo (issue #118)", async ({ page }) => {
  // A safe profile on a contact whose photo is kept: the links go, no photo with them.
  backend.profiles!.suggestions = [{ ...safeCard("kp", "Kira Pace", 4), hasPhoto: true, photoKept: true, photoUrl: "/api/e2e-photos/7" }];
  await page.goto("/app/sync?step=review");
  const safe = page.getByTestId("group-safe");
  await expect(safe.getByTestId("safe-rows").getByRole("row")).toContainText("Kira Pace");
  await safe.getByTestId("apply-safe").click();
  expect(backend.profileRequests.find((r) => r.route === "/link_many")!.body.items).toEqual([{ contactId: "people/kp", name: "Kira Pace", personIds: ["instagram:kp.ig"], rejectIds: [] }]);
});

test("a linked profile's photo is a choice, marked linked now, and applied without linking again (issues #81, #107)", async ({ page }) => {
  const davide = backend.profiles!.suggestions[0];
  const linked = (network: "instagram" | "bluesky", handle: string, i: number) => ({ ...person(network, handle, i), name: "Davide Gallo", source: "search" as const });
  Object.assign(davide, { candidates: [], linked: [linked("instagram", "davide.gallo", 1), linked("bluesky", "dgallo.bsky.social", 3)], linkedNow: ["instagram:davide.gallo", "bluesky:dgallo.bsky.social"] });
  backend.profiles!.suggestions = [davide];
  await page.goto("/app/sync?step=review");
  const photos = page.getByTestId("profile-card").getByRole("radiogroup", { name: "Photo for Davide Gallo" });
  await expect(photos.getByRole("radio")).toHaveCount(3);
  await expect(photos.getByText("linked now")).toHaveCount(2);
  await expect(photos.getByRole("radio", { name: "Instagram · @davide.gallo" })).toBeChecked();
  // Photos come through the app's server.
  await expect(photos.locator("img").first()).toHaveAttribute("src", "/api/profiles/photo?id=instagram%3Adavide.gallo");
  // No photo stays picked once chosen.
  await photos.locator("label").first().click();
  await expect(photos.getByRole("radio").first()).toBeChecked();
  await photos.locator("label", { has: page.getByRole("radio", { name: /^Bluesky/ }) }).click();
  await screenshot(page, "71d-sync-linked-photo", { fullPage: false });
  await page.getByTestId("profile-card").getByRole("button", { name: "Confirm: the photo" }).click();
  await expect.poll(() => backend.profileRequests.filter((r) => r.route === "/link").at(-1)?.body).toEqual({
    contactId: "people/dg",
    name: "Davide Gallo",
    personIds: [],
    photoFrom: "bluesky:dgallo.bsky.social",
    rejectIds: [],
  });
});

test("Review on a phone: the steps fold into a menu and the inbox fits", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  backend.profiles!.suggestions = [safeCard("ar", "Anna Rossi", 1), ...backend.profiles!.suggestions, nothing("gc", "Giulia Colombo")];
  await page.goto("/app/sync?step=review");
  const steps = page.getByTestId("wizard-steps");
  await expect(steps.getByRole("button", { name: /Step 3 of 4/ })).toBeVisible();
  await expect(page.getByTestId("group-safe")).toBeVisible();
  await expect(page.getByTestId("profile-card").first().getByRole("checkbox").first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await screenshot(page, "71e-sync-inbox-phone", { fullPage: false });
  await page.emulateMedia({ colorScheme: "dark" });
  await screenshot(page, "71e-sync-inbox-phone-dark", { fullPage: false });
  await page.emulateMedia({ colorScheme: "light" });
  await steps.getByRole("button", { name: /Step 3 of 4/ }).click();
  await steps.getByRole("button", { name: "2. Sync" }).click();
  await expect(page).toHaveURL(/step=run$/);
});

test("Sync opens on the sync; every step can be skipped; old addresses lead to Review (issues #81, #107, #118)", async ({ page }) => {
  await page.goto("/app/sync");
  await expect(page.getByRole("heading", { name: "Sync", exact: true })).toBeVisible();
  await expect(step(page, "run")).toHaveAttribute("aria-current", "step");
  await expect(page.getByText("Step 2 of 4").last()).toBeVisible();
  await expect(page.getByRole("heading", { name: "Sync photos", exact: true })).toBeVisible();
  // Sources can't be skipped, only left with Next; the others can.
  await step(page, "sources").click();
  await expect(page.getByRole("heading", { name: "Choose where photos come from", exact: true })).toBeVisible();
  await expect(page.getByText("Step 1 of 4").last()).toBeVisible();
  await expect(page.getByTestId("wizard-skip")).toHaveCount(0);
  await page.getByTestId("wizard-next").click();
  await expect(page).toHaveURL(/step=run$/);
  for (const [name, title] of [
    ["review", "Review what was found"],
    ["summary", "Summary"],
  ]) {
    await page.getByTestId("wizard-skip").click();
    await expect(page).toHaveURL(new RegExp(`step=${name}$`));
    await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
  }
  await expect(page.getByTestId("sync-summary")).toBeVisible();
  await expect(page.getByTestId("wizard-next")).toHaveCount(0);

  // The steps Profiles, Photos and To search are one step now.
  for (const old of ["/app/profiles", "/app/profiles?tab=sources", "/app/sync?tab=review", "/app/sync?step=profiles", "/app/sync?step=photos", "/app/sync?step=search"]) {
    await page.goto(old);
    await expect(step(page, "review")).toHaveAttribute("aria-current", "step");
  }
});

const findMore = async (page: Page) => {
  await page.goto("/app/profiles?tab=sources");
  await page.getByTestId("find-more").locator("summary").click();
};

test("Finding tools: import an export, run the public search, log in and scan with the risk accepted", async ({ page }) => {
  backend.profiles!.search = { running: false, networks: [], checked: 0, total: 0, found: {} };
  await findMore(page);
  await expect(page).toHaveURL(/\/app\/sync\?step=review$/);
  const sources = page.getByTestId("profile-sources");
  await sources.getByTestId("import-linkedin").setInputFiles({ name: "Connections.csv", mimeType: "text/csv", buffer: Buffer.from("First Name,Last Name,URL\nDavide,Gallo,https://www.linkedin.com/in/davidegallo") });
  await expect(page.getByRole("status").filter({ hasText: "Read 312." })).toBeVisible();
  await expect(sources.getByTestId("source-linkedin")).toContainText(/312 people · imported/);
  const imported = backend.profileRequests.find((r) => r.route === "/import")!;
  expect(imported.query).toBe("?network=linkedin&file=Connections.csv");
  expect(imported.body).toContain("Davide,Gallo");

  await sources.getByRole("checkbox", { name: "GitHub" }).check();
  await sources.getByRole("button", { name: "Search" }).click();
  expect(backend.profileRequests.find((r) => r.route === "/search")!.body).toEqual({ networks: ["bluesky", "mastodon", "github"] });
  await expect(sources.getByTestId("search-progress")).toContainText("Searching… 0 of 781 contacts");
  backend.profiles!.search = { running: true, networks: ["bluesky", "mastodon"], checked: 312, total: 781, found: { bluesky: 9, mastodon: 3 } };
  await expect(sources.getByTestId("search-progress")).toContainText("Searching… 312 of 781 contacts", { timeout: 6000 });
  await screenshot(page, "70-profiles-sources");

  // The login scan: log in, then scan only once the risk is accepted.
  const scan = page.getByTestId("profile-scan");
  await scan.getByRole("button", { name: "Log in" }).first().click();
  expect(backend.profileRequests.find((r) => r.route === "/scan/login")!.body).toEqual({ network: "facebook" });
  await scan.getByRole("button", { name: "Scan followers" }).click();
  const risk = page.getByTestId("scan-risk");
  await expect(risk).toContainText("Instagram doesn't allow automated access");
  await expect(risk.getByRole("button", { name: "Scan followers" })).toBeDisabled();
  await risk.getByRole("checkbox").check();
  await screenshot(page, "72-profiles-risk", { fullPage: false });
  await risk.getByRole("button", { name: "Scan followers" }).click();
  expect(backend.profileRequests.find((r) => r.route === "/scan/start")!.body).toEqual({ network: "instagram", acceptRisk: true });
  await expect(scan).toContainText("Reading… 0 people");
});

test("Finding tools: when each was last read, and why a scan stopped, to copy (issue #65)", async ({ page }) => {
  backend.profiles!.sources.find((s) => s.network === "bluesky")!.searched = "2026-10-14T16:02:00Z";
  backend.profiles!.search = { running: false, networks: [], checked: 0, total: 0, found: {} };
  backend.profiles!.scans = [
    { network: "instagram", loggedIn: true, read: 486, finishedAt: "2026-10-15T07:40:00Z" },
    { network: "facebook", loggedIn: true, read: 0, finishedAt: "2026-10-15T07:52:00Z", stopped: "error:ERR_ABORTED (-3) loading 'https://www.facebook.com/me/friends'" },
    { network: "linkedin", loggedIn: true, read: 512, finishedAt: "2026-10-15T08:05:00Z", stopped: "limited" },
  ];
  await findMore(page);
  const sources = page.getByTestId("profile-sources");
  await expect(sources.getByTestId("source-instagram")).toContainText(/1,204 people · imported .*2026/);
  await expect(sources.getByTestId("source-linkedin")).toContainText("Not imported yet");
  await expect(sources).toContainText(/9 found · searched .*2026/);
  await expect(sources).toContainText("Not searched yet");
  const facebook = sources.getByTestId("scan-facebook");
  await expect(facebook).toContainText(/Logged in · 0 people read · scanned .*2026/);
  await expect(facebook).toContainText("Stopped: the site's page wasn't what the app expected.");
  await expect(facebook).toContainText("ERR_ABORTED (-3) loading 'https://www.facebook.com/me/friends'");
  await expect(facebook.getByRole("button", { name: "Copy" })).toBeVisible();
  await expect(sources.getByTestId("scan-linkedin")).toContainText("the site started limiting requests");
  await expect(sources.getByTestId("scan-linkedin").getByRole("button", { name: "Copy" })).toHaveCount(0);
  await screenshot(page, "70b-profiles-sources-dates");
});

test("web version: no login scan", async ({ page }) => {
  backend.status.desktop = false;
  backend.profiles!.scans = undefined;
  await findMore(page);
  await expect(page.getByTestId("profile-scan")).toContainText("Available in the desktop app.");
});

test("a linked profile the sync just read is offered once, and every photo grows on hover", async ({ page }) => {
  const linked = (network: "facebook" | "instagram" | "linkedin", url: string, i: number) =>
    ({ id: `${network}:${i}`, network, url, handle: url.split("/").pop()!, name: "Alessandro Ciaschini", photoUrl: `/api/e2e-photos/${i}`, source: "scan" }) as const;
  backend.profiles!.suggestions.push({
    contactId: "people/ac",
    name: "Alessandro Ciaschini",
    hasPhoto: true,
    photoUrl: "/api/e2e-photos/5",
    candidates: [],
    linked: [linked("facebook", "https://facebook.com/theciascone", 1), linked("instagram", "https://www.instagram.com/alessandrociaschini/", 2), linked("linkedin", "https://linkedin.com/in/alessandro-ciaschini", 3)],
    queue: {
      kind: "photo",
      photos: [
        { id: "photo:wa", source: "whatsapp", matchedBy: "+39 333 913 9471", readAt },
        { id: "photo:fb", source: "links", network: "Facebook", matchedBy: "facebook.com/theciascone", readAt },
        { id: "photo:ig", source: "links", network: "Instagram", matchedBy: "instagram.com/alessandrociaschini", readAt },
      ],
      addedAt: readAt,
    },
  });
  await page.goto("/app/sync?step=review");
  const card = page.getByTestId("profile-card").filter({ hasText: "Alessandro Ciaschini" });
  // The current photo, the sync's three, and LinkedIn, which the sync didn't read: no second Facebook or Instagram.
  await expect(card.getByRole("radio")).toHaveCount(5);
  await expect(card.getByRole("radio", { name: "Facebook · facebook.com/theciascone" })).toHaveCount(1);
  await expect(card.getByRole("radio", { name: /^Instagram/ })).toHaveCount(1);
  await expect(card.getByRole("radio", { name: "LinkedIn · linkedin.com/in/alessandro-ciaschini" })).toHaveCount(1);
  await card.evaluate((e) => e.scrollIntoView({ block: "end" }));
  await screenshot(page, "71a-sync-review-once", { fullPage: false });

  await card.locator("img[src='/api/profiles/queue-photo?id=photo%3Afb']").hover();
  await expect(page.getByTestId("photo-zoom")).toBeVisible();
  await expect(page.getByTestId("photo-zoom")).toContainText("Facebook");
  await screenshot(page, "71b-sync-review-zoom", { fullPage: false });
  await card.locator("label", { has: page.getByRole("radio", { name: /^LinkedIn/ }) }).locator("img").hover();
  await expect(page.getByTestId("photo-zoom")).toContainText("Alessandro Ciaschini");
});

test("a sync's different photo, and a pinned photo changed outside the app (issue #82)", async ({ page }) => {
  backend.profiles!.suggestions.push(
    {
      contactId: "people/mr",
      name: "Marco Rossi",
      hasPhoto: true,
      photoUrl: "/api/e2e-photos/5",
      candidates: [],
      queue: { kind: "photo", photos: [{ id: "photo:aaa", source: "whatsapp", matchedBy: "+39 333 123 4567", readAt }], addedAt: readAt },
    },
    {
      contactId: "people/sf",
      name: "Sofia Ferrari",
      hasPhoto: true,
      photoUrl: "/api/e2e-photos/6",
      candidates: [],
      queue: {
        kind: "changed",
        photos: [{ id: "photo:bbb", source: "links", matchedBy: "instagram.com/sofia.ferrari", network: "Instagram", readAt }],
        pinned: { source: "links", network: "Instagram", matchedBy: "instagram.com/sofia.ferrari" },
        addedAt: readAt,
      },
    },
    {
      contactId: "people/lb",
      name: "Laura Bruno",
      hasPhoto: true,
      photoUrl: "/api/e2e-photos/7",
      candidates: [],
      queue: { kind: "photo", photos: [{ id: "photo:ccc", source: "gravatar", matchedBy: "laura@example.com", readAt }], addedAt: readAt },
    }
  );
  await page.goto("/app/sync?step=review");
  const card = (name: string) => page.getByTestId("profile-card").filter({ hasText: name });

  // A different photo replaces one the contact has: a card to look at, with where it came from; Use sends it.
  const marco = card("Marco Rossi");
  await expect(marco).toContainText("Different photo");
  await expect(marco.getByRole("radio", { name: "WhatsApp · +39 333 123 4567" })).toBeChecked();
  await expect(marco.locator("img[src^='/api/profiles/queue-photo']")).toHaveAttribute("src", "/api/profiles/queue-photo?id=photo%3Aaaa");
  // A changed photo: what Google has now, against the source's.
  const sofia = card("Sofia Ferrari");
  await expect(sofia).toContainText("Changed outside the app");
  await expect(sofia.getByTestId("changed-photo")).toContainText("In Google now");
  await expect(sofia.getByTestId("changed-photo")).toContainText("no longer follows Instagram");
  await sofia.evaluate((e) => e.scrollIntoView({ block: "center" }));
  await screenshot(page, "72-sync-review-queue", { fullPage: false });

  await marco.getByRole("button", { name: "Use WhatsApp" }).click();
  await expect.poll(() => backend.profileRequests.find((r) => r.route === "/link")?.body).toMatchObject({ contactId: "people/mr", photoFrom: "photo:aaa", personIds: [] });
  await sofia.getByRole("button", { name: "Back to Instagram" }).click();
  await expect.poll(() => backend.profileRequests.filter((r) => r.route === "/link").at(-1)?.body).toMatchObject({ contactId: "people/sf", photoFrom: "photo:bbb" });
  // Keep current: the photos found aren't offered again (the server remembers them).
  await card("Laura Bruno").getByRole("button", { name: "Keep current photo" }).click();
  await expect.poll(() => backend.profileRequests.find((r) => r.route === "/keep")?.body).toEqual({ contactId: "people/lb" });
});

test("search by name, and where the current photo comes from (issues #104, #118)", async ({ page }) => {
  backend.profiles!.suggestions.push(
    { contactId: "people/gc", name: "Giulia Colombo", hasPhoto: false, detail: "+39 347 000 1122 · giulia@example.com", candidates: [] },
    {
      contactId: "people/fr",
      name: "Francesca Ricci",
      hasPhoto: true,
      photoUrl: "/api/e2e-photos/6",
      candidates: [],
      currentFrom: { source: "whatsapp" },
      queue: { kind: "photo", photos: [{ id: "photo:ig", source: "links", network: "Instagram", matchedBy: "instagram.com/francesca.ricci", readAt, width: 640, height: 640 }], addedAt: readAt },
    },
    {
      contactId: "people/pm",
      name: "Paolo Moretti",
      hasPhoto: false,
      candidates: [],
      queue: { kind: "photo", photos: [{ id: "photo:li", source: "links", network: "LinkedIn", matchedBy: "linkedin.com/in/paolomoretti", readAt, width: 150, height: 150, small: true }], addedAt: readAt },
    }
  );
  await page.goto("/app/sync?step=review");
  // Davide and Elena (low scores) and Francesca (her photo already comes from a source) wait for a look; Paolo's only photo is safe; Giulia has nothing.
  await expect(page.getByTestId("inbox-count")).toHaveText("5 contacts to review");
  const safe = page.getByTestId("group-safe");
  await expect(safe.getByTestId("apply-safe")).toHaveText("Apply 1");
  // A small photo is better than none, and the table says what it is.
  await expect(safe.getByTestId("safe-rows").getByRole("row")).toContainText("Paolo Moretti");
  await expect(page.getByTestId("group-look")).toContainText("3 contacts");
  await expect(page.getByTestId("group-none")).toContainText("1 contact");

  // Search by name, accents or not.
  const search = page.getByRole("searchbox", { name: "Search by name" });
  await search.fill("francescà");
  const cards = page.getByTestId("group-look").getByTestId("profile-card");
  await expect(cards).toHaveCount(1);
  await search.fill("nobody");
  await expect(page.getByText("No contact here matches “nobody”.").first()).toBeVisible();
  await search.fill("");

  // The current photo comes from WhatsApp: keeping it is the default.
  const francesca = cards.filter({ hasText: "Francesca Ricci" });
  await expect(francesca).toContainText("Current · from WhatsApp");
  await expect(francesca).toContainText("The current photo comes from WhatsApp: keeping it changes nothing.");
  await expect(francesca.getByRole("radio").first()).toBeChecked();
  await page.getByTestId("group-look").getByRole("checkbox", { name: "Select all" }).check();
  await expect(page.getByTestId("group-look").getByTestId("profile-list")).toContainText("3 of 3");
  await francesca.evaluate((e) => e.scrollIntoView({ block: "center" }));
  await screenshot(page, "73c-review-current-from", { fullPage: false });
});

test("a photo found from a typed profile link can be used right on a card with nothing found (issue #82)", async ({ page }) => {
  backend.profiles!.suggestions = [{ contactId: "people/gc", name: "Giulia Colombo", hasPhoto: false, detail: "+39 347 000 1122 · giulia@example.com", candidates: [] }];
  await page.goto("/app/sync?step=review");
  const none = page.getByTestId("group-none");
  await none.getByTestId("none-list").click();
  const giulia = none.getByTestId("profile-card");
  await expect(giulia).toContainText("+39 347 000 1122 · giulia@example.com");
  await screenshot(page, "73b-review-no-photo", { fullPage: false });
  await giulia.getByLabel("Profile link for Giulia Colombo").fill("instagram.com/elena.conti.ph");
  await giulia.getByRole("button", { name: "Find photo" }).click();
  await expect(giulia.getByRole("radio", { name: "Instagram · instagram.com/elena.conti.ph" })).toBeChecked();
  await expect(giulia.getByRole("button", { name: "Use Instagram" })).toBeEnabled();
});

test("search a contact's name with the login: what it finds waits on the card, with its photo, and the selected cards in bulk (issues #104, #118)", async ({ page }) => {
  backend.profiles!.suggestions = [...backend.profiles!.suggestions, { contactId: "people/gc", name: "Giulia Colombo", hasPhoto: false, detail: "+39 347 000 1122", candidates: [] }];
  await page.goto("/app/sync?step=review");
  const davide = page.getByTestId("group-look").getByTestId("profile-card").filter({ hasText: "Davide Gallo" });
  // On a card with profiles, the search waits with the link box; Facebook needs a sign-in first.
  await davide.getByTestId("card-link").locator("summary").click();
  const search = davide.getByTestId("login-search");
  await expect(search.getByRole("button", { name: "Search Instagram" })).toBeVisible();
  await expect(search.getByRole("button", { name: "Sign in to LinkedIn" })).toBeVisible();
  await davide.evaluate((e) => e.scrollIntoView({ block: "center" }));
  await screenshot(page, "74-review-search-buttons", { fullPage: false });
  await search.getByRole("button", { name: "Sign in to Facebook" }).click();
  await expect.poll(() => backend.profileRequests.find((r) => r.route === "/scan/login")?.body).toEqual({ network: "facebook" });

  // The selected cards, on both sites now: the notice the first time, then progress and Stop.
  await page.getByTestId("group-look").getByRole("checkbox", { name: "Select all" }).check();
  await page.getByRole("button", { name: "Search the selected" }).click();
  const notice = page.getByTestId("login-search-notice");
  await expect(notice).toContainText("doesn't allow automated access");
  await screenshot(page, "74b-review-search-notice", { fullPage: false });
  await notice.getByRole("checkbox").check();
  await notice.getByRole("button", { name: "Search" }).click();
  await expect.poll(() => backend.profileRequests.find((r) => r.route === "/login-search/bulk")?.body).toEqual({ contactIds: ["people/dg", "people/ec"], networks: ["instagram", "facebook"] });
  await expect(page.getByTestId("login-search-progress")).toContainText("Searching: 1 of 4");
  await screenshot(page, "74c-review-search-progress", { fullPage: false });
  await page.getByTestId("login-search-progress").getByRole("button", { name: "Stop" }).or(page.getByTestId("group-look").getByRole("button", { name: "Stop" })).first().click();
  await expect.poll(() => backend.profileRequests.some((r) => r.route === "/login-search/stop")).toBe(true);
});
