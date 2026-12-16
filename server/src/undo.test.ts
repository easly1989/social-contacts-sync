import test from "node:test";
import assert from "node:assert/strict";

import { RunRecord } from "../../interfaces/api";
import { setInCache } from "./cache";
import { photoKey } from "./contacts/model";
import { getPlaceholders, markPlaceholder, placeholderSetAfter } from "./contacts/placeholders";
import { undoRun } from "./undo";

function run(): RunRecord {
  return {
    id: "r1",
    startedAt: "2026-10-03T10:00:00.000Z",
    mode: "replace",
    sources: ["whatsapp"],
    totalContacts: 4,
    counters: { added: 1, replaced: 1, kept: 0, alreadyHadPhoto: 0, noMatch: 1, errors: 1 },
    results: [
      { contactId: "c/added", outcome: "added" },
      { contactId: "c/replaced", outcome: "replaced", hasPrevious: true },
      { contactId: "c/none", outcome: "noMatch" },
      { contactId: "c/error", outcome: "error" },
    ],
  };
}

function target() {
  const calls: string[] = [];
  return {
    calls,
    target: {
      setPhoto: async (id: string, photo: string) => void calls.push(`set ${id} ${photo}`),
      deletePhoto: async (id: string) => void calls.push(`delete ${id}`),
    },
  };
}

test("undoing a run removes added photos and restores replaced ones", async () => {
  const r = run();
  const { calls, target: t } = target();
  const undone = await undoRun(r, (i) => (i === 1 ? "old-photo" : undefined), t);
  assert.equal(undone, 2);
  assert.deepEqual(calls, ["delete c/added", "set c/replaced old-photo"]);
  assert.equal(r.results[0].undone, true);
  assert.equal(r.undone, true);
});

test("a single contact can be undone, and only once", async () => {
  const r = run();
  const { calls, target: t } = target();
  assert.equal(await undoRun(r, () => "old", t, { indexes: [1] }), 1);
  assert.equal(await undoRun(r, () => "old", t, { indexes: [1] }), 0);
  assert.deepEqual(calls, ["set c/replaced old"]);
  assert.equal(r.undone, undefined);
});

test("a replaced photo without a backup is left alone", async () => {
  const r = run();
  const { calls, target: t } = target();
  await undoRun(r, () => undefined, t, { indexes: [1] });
  assert.deepEqual(calls, []);
  assert.equal(r.results[1].undone, undefined);
});

test("writes wait for the rate limiter", async () => {
  let waits = 0;
  await undoRun(run(), () => "old", target().target, { beforeWrite: async () => void waits++ });
  assert.equal(waits, 2);
});

test("undo also removes a profile link the run saved", async () => {
  const r = run();
  r.results[0].addedLink = "https://instagram.com/ada";
  const { calls, target: t } = target();
  const removed: string[] = [];
  await undoRun(r, () => undefined, { ...t, removeLink: async (id, url) => void removed.push(`${id} ${url}`) }, { indexes: [0] });
  assert.deepEqual(calls, ["delete c/added"]);
  assert.deepEqual(removed, ["c/added https://instagram.com/ada"]);
});

test("a review session: links come off with the photo, and the previous pin comes back (issue #84)", async () => {
  const r = run();
  r.mode = "session";
  const pin = { source: "whatsapp" as const, readAt: "2026-10-01T00:00:00.000Z" };
  r.results = [
    { contactId: "c/photo", outcome: "replaced", previousPin: pin, profiles: [{ url: "https://instagram.com/ada", network: "Instagram", added: true }, { url: "https://x.com/ada", network: "X" }] },
    { contactId: "c/links", outcome: "linked", profiles: [{ url: "https://github.com/bea", network: "GitHub", added: true }] },
    { contactId: "c/old", outcome: "added" },
  ];
  const { calls, target: t } = target();
  const pins: string[] = [];
  const undone: string[] = [];
  await undoRun(r, () => "old", {
    ...t,
    removeLink: async (id, url) => void calls.push(`unlink ${id} ${url}`),
    restorePin: (id, p) => void pins.push(`${id} ${p === undefined ? "unknown" : p ? p.source : "none"}`),
    afterUndo: (result) => void undone.push(result.contactId),
  });
  assert.deepEqual(calls, ["set c/photo old", "unlink c/photo https://instagram.com/ada", "unlink c/links https://github.com/bea", "delete c/old"]);
  // A link only: the photo and its pin stay. A run from before issue #84: the pin is cleared, as it was.
  assert.deepEqual(pins, ["c/photo whatsapp", "c/old unknown"]);
  assert.deepEqual(undone, ["c/photo", "c/links", "c/old"]);
  assert.equal(r.undone, true);
});

test("a pin on the source that sent the undone photo isn't put back: the next sync would bring the photo back", async () => {
  const r = run();
  r.results = [{ contactId: "c/wa", outcome: "replaced", source: "whatsapp", matchedBy: "+39 1", previousPin: { source: "whatsapp", matchedBy: "+39 1", readAt: "2026-10-01T00:00:00.000Z" } }];
  const pins: unknown[] = [];
  await undoRun(r, () => "old", { ...target().target, restorePin: (_id, p) => void pins.push(p) });
  assert.deepEqual(pins, [null]);
});

test("a kept photo is left as it is, and counts as handled", async () => {
  const r = run();
  const { calls, target: t } = target();
  const undone = await undoRun(r, () => "old", t, { isKept: (id) => id === "c/added" });
  assert.equal(undone, 1);
  assert.deepEqual(calls, ["set c/replaced old"]);
  assert.equal(r.results[0].undoKept, true);
  assert.equal(r.results[0].undone, undefined);
  assert.equal(r.undone, true);
});

test("a kept contact still loses the profile link a run only linked", async () => {
  const r = run();
  r.results = [{ contactId: "c/links", outcome: "linked", profiles: [{ url: "https://github.com/bea", network: "GitHub", added: true }] }];
  const removed: string[] = [];
  await undoRun(r, () => undefined, { ...target().target, removeLink: async (id, url) => void removed.push(`${id} ${url}`) }, { isKept: () => true });
  assert.deepEqual(removed, ["c/links https://github.com/bea"]);
  assert.equal(r.results[0].undone, true);
});

test("a photo set by hand after the run stays, its links come off; one set before, or saved without a time, is undone (issue #127)", async () => {
  delete process.env.SCS_DESKTOP;
  const session = "undo-127";
  const url = (id: string) => `https://photos.example/${id}/v0=s100`;
  const r = run();
  r.finishedAt = "2026-10-03T10:30:00.000Z";
  r.results = [
    { contactId: "c/after", outcome: "added", addedLink: "https://instagram.com/ada" },
    { contactId: "c/before", outcome: "replaced", hasPrevious: true },
    { contactId: "c/old", outcome: "added" },
    { contactId: "c/review", outcome: "added", at: "2026-10-03T11:00:00.000Z" },
    // A long sync: written at 10:10 and 10:25, a hand upload at 10:20, the run finished at 10:30.
    { contactId: "c/early", outcome: "added", at: "2026-10-03T10:10:00.000Z" },
    { contactId: "c/late", outcome: "added", at: "2026-10-03T10:25:00.000Z" },
  ];
  markPlaceholder(session, "c/early", url("early"), "2026-10-03T10:20:00.000Z");
  markPlaceholder(session, "c/late", url("late"), "2026-10-03T10:20:00.000Z");
  markPlaceholder(session, "c/after", url("after"), "2026-10-04T08:00:00.000Z");
  markPlaceholder(session, "c/before", url("before"), "2026-10-03T09:00:00.000Z");
  setInCache(session, "placeholders", { ...getPlaceholders(session), "c/old": photoKey(url("old")) }); // a placeholder saved before the time was kept
  markPlaceholder(session, "c/review", url("review"), "2026-10-03T10:45:00.000Z"); // after the run finished, before this entry
  const { calls, target: t } = target();
  const removed: string[] = [];
  const undone = await undoRun(r, () => "old", { ...t, removeLink: async (id, u) => void removed.push(`${id} ${u}`) }, { changedSince: (id, since) => placeholderSetAfter(session, id, since) });
  assert.equal(undone, 4);
  assert.deepEqual(calls, ["set c/before old", "delete c/old", "delete c/review", "delete c/late"]);
  assert.deepEqual(removed, ["c/after https://instagram.com/ada"]);
  assert.deepEqual(r.results.map((x) => [x.undone, x.undoKept]), [[undefined, true], [true, undefined], [true, undefined], [true, undefined], [undefined, true], [true, undefined]]);
  assert.equal(r.undone, true);
});

test("an entry that fails is marked and the rest go on; asking again tries it again", async () => {
  const r = run();
  const { calls, target: t } = target();
  let fail = true;
  const flaky = { ...t, deletePhoto: async (id: string) => (fail ? Promise.reject(new Error("Google said no")) : void calls.push(`delete ${id}`)) };
  const silence = console.error;
  console.error = () => {};
  try {
    assert.equal(await undoRun(r, () => "old", flaky), 1);
  } finally {
    console.error = silence;
  }
  assert.deepEqual(calls, ["set c/replaced old"]);
  assert.equal(r.results[0].undoFailed, true);
  assert.equal(r.results[0].undone, undefined);
  assert.equal(r.undone, undefined);
  fail = false;
  assert.equal(await undoRun(r, () => "old", flaky), 1);
  assert.equal(r.results[0].undoFailed, undefined);
  assert.equal(r.results[0].undone, true);
  assert.equal(r.undone, true);
});

test("a kept contact's photo stays but the links its entry saved come off", async () => {
  const r = run();
  r.mode = "session";
  r.results = [{ contactId: "c/kept", outcome: "replaced", hasPrevious: true, addedLink: "https://github.com/ada", profiles: [{ url: "https://instagram.com/ada", network: "Instagram", added: true }, { url: "https://x.com/ada", network: "X" }] }];
  const { calls, target: t } = target();
  const unlinked: string[] = [];
  const pins: unknown[] = [];
  const reviewed: string[] = [];
  await undoRun(r, () => "old", { ...t, removeLink: async (id, url) => void unlinked.push(`${id} ${url}`), restorePin: (_id, p) => void pins.push(p), afterUndo: (x) => void reviewed.push(x.contactId) }, { isKept: () => true });
  assert.deepEqual(calls, []);
  assert.deepEqual(pins, []);
  assert.deepEqual(unlinked, ["c/kept https://github.com/ada", "c/kept https://instagram.com/ada"]);
  assert.equal(r.results[0].undoKept, true);
  assert.equal(r.results[0].undone, undefined);
  assert.deepEqual(reviewed, []);
});

test("a throw anywhere in an entry, the kept check and the review hook included, marks that entry and goes on", async () => {
  const silence = console.error;
  console.error = () => {};
  try {
    const r = run();
    const { calls, target: t } = target();
    await undoRun(r, () => "old", { ...t, afterUndo: (x) => { if (x.contactId === "c/added") throw new Error("review store broke"); } }, { isKept: (id) => { if (id === "c/replaced") throw new Error("kept store broke"); return false; } });
    assert.equal(r.results[0].undoFailed, true);
    assert.equal(r.results[0].undone, undefined);
    assert.equal(r.results[1].undoFailed, true);
    assert.deepEqual(calls, ["delete c/added"]);
  } finally {
    console.error = silence;
  }
});
