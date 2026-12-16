import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import fs from "fs";
import { AddressInfo } from "net";
import os from "os";
import path from "path";
import { RateLimiter } from "limiter";

import { cleanupRouter } from "../../routes/cleanup";
import { deleteFromCache, setInCache } from "../cache";
import { getKeptPhotos, setKeptPhoto } from "../contacts/keptPhotos";
import { getPins, setPin } from "../contacts/photoPins";
import { clearPlaceholder, getPlaceholders, markPlaceholder } from "../contacts/placeholders";
import { FakeContacts } from "./fakeContacts";
import { Person } from "./people";

const meta = (updateTime: string) => ({ sources: [{ type: "CONTACT", id: "x", updateTime }] });
const people: Person[] = [
  { resourceName: "people/a", metadata: meta("2026-09-30T10:00:00Z"), names: [{ displayName: "Marco Rossi" }], phoneNumbers: [{ value: "+39 333 812 5517" }] },
  { resourceName: "people/b", metadata: meta("2019-05-01T10:00:00Z"), names: [{ displayName: "Marco R." }], phoneNumbers: [{ value: "333 8125517" }] },
  { resourceName: "people/c", metadata: meta("2026-01-01T10:00:00Z"), names: [{ displayName: "Giulia Bianchi" }], emailAddresses: [{ value: "g@example.com" }] },
  { resourceName: "people/d", metadata: meta("2025-01-01T10:00:00Z"), names: [{ displayName: "Giulia Bianchi" }] },
  { resourceName: "people/m", metadata: meta("2025-01-01T10:00:00Z"), names: [{ displayName: "Mamma" }], phoneNumbers: [{ value: "+39 340 221 6527" }] },
  { resourceName: "people/e", metadata: meta("2025-01-01T10:00:00Z"), names: [{ displayName: "Maria Esposito" }], phoneNumbers: [{ value: "+39 340 221 6527" }] },
];

async function start(t: { after(fn: () => void): void }, sessionId: string, book: Person[] = people, google = new FakeContacts(book, { "people/b": "QkJC" })) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as unknown as { sessionID: string }).sessionID = sessionId;
    next();
  });
  app.use("/api", cleanupRouter(() => google, () => new RateLimiter({ tokensPerInterval: 1000, interval: "second" })));
  setInCache(sessionId, "gauth", {});
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const call = async (method: string, route: string, body?: unknown) => {
    const response = await fetch(`${base}${route}`, {
      method,
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, json: (await response.json()) as any };
  };
  return { google, call };
}

function withEnv(env: Record<string, string | undefined>, t: { after(fn: () => void): void }) {
  const previous = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(env)) (v === undefined ? delete process.env[k] : (process.env[k] = v));
  t.after(() => {
    for (const [k, v] of Object.entries(previous)) (v === undefined ? delete process.env[k] : (process.env[k] = v));
  });
}

test("web: scan, ignore, merge and undo", async (t) => {
  withEnv({ SCS_DESKTOP: undefined }, t);
  const { google, call } = await start(t, "web-1");

  assert.deepEqual((await call("GET", "/cleanup")).json, { scan: null });
  assert.equal((await call("POST", "/cleanup/scan", { region: "IT" })).status, 200);
  let scan = (await call("GET", "/cleanup")).json.scan;
  assert.equal(scan.totalContacts, 6);
  assert.deepEqual(scan.duplicates.map((g: { contactIds: string[] }) => g.contactIds), [["people/c", "people/d"], ["people/a", "people/b"]]);
  assert.deepEqual(scan.sharedNumbers, [{ e164: "+393402216527", contactIds: ["people/m", "people/e"] }]);
  assert.deepEqual((await call("GET", "/cleanup/summary")).json, { scannedAt: scan.scannedAt, totalContacts: 6, duplicates: 2, sharedNumbers: 1, missingCountryCode: 1 });

  // Not duplicates: gone now and after the next scan.
  assert.equal((await call("POST", "/cleanup/ignore", { groupId: scan.duplicates[0].id })).json.duplicates, 1);
  scan = (await call("POST", "/cleanup/scan", { region: "IT" })).json;
  assert.equal(scan.duplicates.length, 1);

  const group = scan.duplicates[0];
  assert.equal((await call("POST", "/cleanup/merge", { groupId: "nope", keepId: "people/a", phones: [], emails: [], addresses: [] })).status, 404);
  const merged = await call("POST", "/cleanup/merge", { groupId: group.id, keepId: "people/a", photo: "people/b", phones: ["people/a", "people/b"], emails: [], addresses: [] });
  assert.equal(merged.status, 200);
  assert.equal(merged.json.summary.duplicates, 0);
  assert.deepEqual(google.calls.slice(-3), ["update people/a", "setPhoto people/a", "delete people/b"]);

  const actions = (await call("GET", "/cleanup/actions")).json;
  assert.deepEqual(actions.map((a: { id: string; kind: string; title: string; contacts: number }) => [a.id, a.kind, a.title, a.contacts]), [[merged.json.actionId, "merge", "Marco Rossi", 2]]);
  assert.deepEqual((await call("POST", `/cleanup/actions/${merged.json.actionId}/undo`, {})).json, { ok: true });
  assert.equal(google.people.size, 6);
  assert.equal((await call("GET", "/cleanup/actions")).json[0].undone, true);
  assert.equal((await call("GET", "/cleanup")).json.scan.stale, true);
});

test("a contact edited after the scan stops the merge", async (t) => {
  withEnv({ SCS_DESKTOP: undefined }, t);
  const { google, call } = await start(t, "web-2");
  const scan = (await call("POST", "/cleanup/scan", { region: "IT" })).json;
  google.people.get("people/b")!.metadata = meta("2026-10-02T09:00:00Z");
  const group = scan.duplicates.find((g: { contactIds: string[] }) => g.contactIds.includes("people/b"));
  const response = await call("POST", "/cleanup/merge", { groupId: group.id, keepId: "people/a", phones: [], emails: [], addresses: [] });
  assert.deepEqual(response, { status: 409, json: { error: "changed_since_scan" } });
  assert.equal(google.people.size, 6);
});

test("desktop: choices and merge backups are files in the data folder", async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "scs-cleanup-"));
  withEnv({ SCS_DESKTOP: "1", SCS_DATA_DIR: dataDir }, t);
  const { google, call } = await start(t, "desktop");
  const scan = (await call("POST", "/cleanup/scan", { region: "IT" })).json;
  await call("POST", "/cleanup/ignore", { groupId: scan.duplicates[0].id });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dataDir, "cleanup.json"), "utf8")).ignoredPairs, ["people/c|people/d"]);

  const group = scan.duplicates[1];
  const { json } = await call("POST", "/cleanup/merge", { groupId: group.id, keepId: "people/a", phones: ["people/a"], emails: [], addresses: [] });
  const actionDir = path.join(dataDir, "history", "cleanup", json.actionId);
  assert.equal(fs.readFileSync(path.join(actionDir, "photo-1.jpg"), "utf8"), "BBB");
  assert.equal(JSON.parse(fs.readFileSync(path.join(actionDir, "action.json"), "utf8")).backup.people.length, 2);

  assert.equal((await call("POST", `/cleanup/actions/${json.actionId}/undo`, {})).status, 200);
  const restored = [...google.people.values()].find((p) => p.names?.[0].displayName === "Marco R.")!;
  assert.equal(google.photos.get(restored.resourceName!), "QkJC");
});

test("batch merge: preview, one history entry, one undo", async (t) => {
  withEnv({ SCS_DESKTOP: undefined }, t);
  const { google, call } = await start(t, "web-batch");
  const scan = (await call("POST", "/cleanup/scan", { region: "IT" })).json;
  const [giulia, marco] = scan.duplicates;
  const groups = [
    { groupId: giulia.id, keepId: "people/d" },
    { groupId: marco.id, keepId: "people/b" },
  ];

  // The preview changes nothing; keeping "Marco R." drops the name "Marco Rossi".
  const preview = await call("POST", "/cleanup/merge_batch", { groups, dryRun: true });
  assert.deepEqual(preview.json, { groups: 2, removed: 2, fieldsLost: 1, lost: [{ groupId: marco.id, fields: 1 }] });
  assert.equal(google.people.size, 6);

  const merged = await call("POST", "/cleanup/merge_batch", { groups });
  assert.equal(merged.status, 200);
  assert.deepEqual([merged.json.merged, merged.json.removed, merged.json.skipped, merged.json.summary.duplicates], [2, 2, [], 0]);
  assert.deepEqual([...google.people.keys()].sort(), ["people/b", "people/d", "people/e", "people/m"]);
  // The group's emails and phones are combined on the kept contact, and its photo stays.
  assert.deepEqual((await google.get("people/d")).emailAddresses?.map((e) => e.value), ["g@example.com"]);
  assert.deepEqual((await google.get("people/b")).names?.map((n) => n.displayName), ["Marco R."]);
  assert.equal(google.photos.get("people/b"), "QkJC");

  const actions = (await call("GET", "/cleanup/actions")).json;
  assert.deepEqual(actions.map((a: { kind: string; title: string; contacts: number; incomplete?: boolean }) => [a.kind, a.title, a.contacts, a.incomplete]), [["mergeBatch", "2", 4, undefined]]);

  assert.deepEqual((await call("POST", `/cleanup/actions/${actions[0].id}/undo`, {})).json, { ok: true });
  assert.equal(google.people.size, 6);
  assert.deepEqual((await google.get("people/b")).names?.map((n) => n.displayName), ["Marco R."]);
  assert.deepEqual([...google.people.values()].map((p) => p.names?.[0].displayName).sort(), ["Giulia Bianchi", "Giulia Bianchi", "Marco R.", "Marco Rossi", "Mamma", "Maria Esposito"].sort());
  assert.equal((await call("GET", "/cleanup/actions")).json[0].undone, true);
});

test("batch merge: a group that changed is skipped, bad requests are refused", async (t) => {
  withEnv({ SCS_DESKTOP: undefined }, t);
  const { google, call } = await start(t, "web-batch-skip");
  const scan = (await call("POST", "/cleanup/scan", { region: "IT" })).json;
  const [giulia, marco] = scan.duplicates;
  google.people.get("people/d")!.metadata = meta("2026-10-02T09:00:00Z");

  const none = await call("POST", "/cleanup/merge_batch", { groups: [{ groupId: giulia.id, keepId: "people/c" }] });
  assert.deepEqual([none.status, none.json.merged, none.json.actionId, none.json.skipped], [200, 0, undefined, [{ groupId: giulia.id, error: "changed_since_scan" }]]);
  assert.equal((await call("GET", "/cleanup/actions")).json.length, 0);

  assert.equal((await call("POST", "/cleanup/merge_batch", { groups: [{ groupId: "nope", keepId: "people/a" }] })).status, 404);
  assert.equal((await call("POST", "/cleanup/merge_batch", { groups: [] })).status, 404);
  assert.equal((await call("POST", "/cleanup/merge_batch", { groups: [{ groupId: marco.id, keepId: "people/c" }] })).status, 400);

  const both = await call("POST", "/cleanup/merge_batch", { groups: [{ groupId: giulia.id, keepId: "people/c" }, { groupId: marco.id, keepId: "people/a" }] });
  assert.deepEqual([both.json.merged, both.json.removed, both.json.skipped.length], [1, 1, 1]);
  assert.equal(google.people.size, 5);
  assert.equal((await call("GET", "/cleanup/actions")).json.length, 1);
});

test("a batch is capped per request; later requests add to the same entry, and undo is one at a time", async (t) => {
  withEnv({ SCS_DESKTOP: undefined }, t);
  const { google, call } = await start(t, "web-chunks");
  const scan = (await call("POST", "/cleanup/scan", { region: "IT" })).json;
  const [giulia, marco] = scan.duplicates;

  // A keep that is not in the group is refused before anything is planned.
  assert.equal((await call("POST", "/cleanup/merge_batch", { groups: [{ groupId: marco.id, keepId: "people/x" }], dryRun: true })).status, 400);

  const first = await call("POST", "/cleanup/merge_batch", { groups: [{ groupId: giulia.id, keepId: "people/c" }] });
  assert.equal((await call("POST", "/cleanup/merge_batch", { groups: [{ groupId: marco.id, keepId: "people/a" }], actionId: "nope" })).status, 404);
  const second = await call("POST", "/cleanup/merge_batch", { groups: [{ groupId: marco.id, keepId: "people/a" }], actionId: first.json.actionId });
  assert.equal(second.json.actionId, first.json.actionId);
  const actions = (await call("GET", "/cleanup/actions")).json;
  assert.deepEqual(actions.map((a: { title: string; contacts: number; incomplete?: boolean }) => [a.title, a.contacts, a.incomplete]), [["2", 4, undefined]]);

  // While something else changes contacts, an undo waits for its turn.
  setInCache("web-chunks", "cleanup_busy", true);
  assert.deepEqual(await call("POST", `/cleanup/actions/${first.json.actionId}/undo`, {}), { status: 409, json: { error: "busy" } });
  deleteFromCache("web-chunks", "cleanup_busy");
  assert.equal((await call("POST", `/cleanup/actions/${first.json.actionId}/undo`, {})).status, 200);
  assert.equal(google.people.size, 6);
});

/** Pairs of contacts sharing a phone number, `p<i>a` and `p<i>b`. */
const pairs = (n: number): Person[] =>
  Array.from({ length: n }, (_, i) =>
    ["a", "b"].map((side) => ({ resourceName: `people/p${i}${side}`, metadata: meta("2025-01-01T10:00:00Z"), names: [{ displayName: `Person ${i}` }], phoneNumbers: [{ value: `+39 333 000 ${1000 + i}` }] }))
  ).flat();

test("a request holds about 40 contacts; a big batch is undone a few groups a request", async (t) => {
  withEnv({ SCS_DESKTOP: undefined }, t);
  const { google, call } = await start(t, "web-cap", pairs(25));
  const scan = (await call("POST", "/cleanup/scan", { region: "IT" })).json;
  const asked = scan.duplicates.map((g: { id: string; contactIds: string[] }) => ({ groupId: g.id, keepId: g.contactIds[0] }));
  assert.equal(asked.length, 25);

  // 50 contacts: too many for one request, but the preview only reads.
  assert.deepEqual(await call("POST", "/cleanup/merge_batch", { groups: asked }), { status: 400, json: { error: "too_many_contacts" } });
  assert.equal((await call("POST", "/cleanup/merge_batch", { groups: asked, dryRun: true })).json.groups, 25);
  const first = await call("POST", "/cleanup/merge_batch", { groups: asked.slice(0, 20) });
  assert.equal(first.json.merged, 20);
  assert.equal(google.people.size, 30);

  // 20 contacts an undo request: 10 groups, then the other 10.
  const undo = `/cleanup/actions/${first.json.actionId}/undo`;
  assert.deepEqual(await call("POST", undo, {}), { status: 200, json: { ok: true, remaining: 10, total: 20 } });
  assert.equal(google.people.size, 40);
  assert.equal((await call("GET", "/cleanup/actions")).json[0].undone, undefined);
  assert.deepEqual(await call("POST", undo, {}), { status: 200, json: { ok: true } });
  assert.equal(google.people.size, 50);
  assert.equal((await call("GET", "/cleanup/actions")).json[0].undone, true);
});

test("a running scan reports how many contacts it has read", async (t) => {
  withEnv({ SCS_DESKTOP: undefined }, t);
  // Google answers in pages: the first one is in, the second is on its way.
  let reachSecondPage!: () => void;
  const secondPage = new Promise<void>((resolve) => (reachSecondPage = resolve));
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  class Paged extends FakeContacts {
    async list(onPage?: (read: number, total?: number) => void) {
      onPage?.(2, 6);
      reachSecondPage();
      await gate;
      const all = await super.list();
      onPage?.(all.length, 6);
      return all;
    }
  }
  const { call } = await start(t, "web-progress", people, new Paged(people));
  assert.equal((await call("GET", "/cleanup/scan/progress")).json, null);
  const scanning = call("POST", "/cleanup/scan", { region: "IT" });
  await secondPage;
  assert.deepEqual((await call("GET", "/cleanup/scan/progress")).json, { read: 2, total: 6 });
  // A second scan of the session would share the counter: it waits for the first.
  const second = await call("POST", "/cleanup/scan", { region: "IT" });
  assert.deepEqual([second.status, second.json], [409, { error: "busy" }]);
  release();
  assert.equal((await scanning).status, 200);
  assert.equal((await call("GET", "/cleanup/scan/progress")).json, null);
  assert.equal((await call("POST", "/cleanup/scan", { region: "IT" })).status, 200);
});

test("a group bigger than the cap is merged on its own", async (t) => {
  withEnv({ SCS_DESKTOP: undefined }, t);
  const big = Array.from({ length: 45 }, (_, i) => ({ resourceName: `people/big${i}`, metadata: meta("2025-01-01T10:00:00Z"), names: [{ displayName: "Big Group" }], phoneNumbers: [{ value: "+39 333 999 0000" }] }));
  const { google, call } = await start(t, "web-big", big);
  const scan = (await call("POST", "/cleanup/scan", { region: "IT" })).json;
  const merged = await call("POST", "/cleanup/merge_batch", { groups: [{ groupId: scan.duplicates[0].id, keepId: "people/big0" }] });
  assert.deepEqual([merged.status, merged.json.merged, google.people.size], [200, 1, 1]);
});

test("batch merge: Google failing in a later request keeps the entry, marks the scan stale and can be undone", async (t) => {
  withEnv({ SCS_DESKTOP: undefined }, t);
  const { google, call } = await start(t, "web-fail", pairs(3));
  const scan = (await call("POST", "/cleanup/scan", { region: "IT" })).json;
  const group = (id: string) => scan.duplicates.find((g: { contactIds: string[] }) => g.contactIds.includes(id));
  const ask = (i: number) => ({ groupId: group(`people/p${i}a`).id, keepId: `people/p${i}a` });

  const first = await call("POST", "/cleanup/merge_batch", { groups: [ask(0)] });
  assert.equal(first.status, 200);
  // The second request: one group merges, the next fails after its kept contact was changed.
  const remove = google.remove.bind(google);
  google.remove = async (id: string) => {
    if (id === "people/p2b") throw Object.assign(new Error("quota"), { code: 500, response: { status: 500 } });
    return remove(id);
  };
  const failed = await call("POST", "/cleanup/merge_batch", { groups: [ask(1), ask(2)], actionId: first.json.actionId });
  assert.deepEqual([failed.status, failed.json.error, failed.json.actionId], [502, "google_unavailable", first.json.actionId]);
  google.remove = remove;

  // Still in History as incomplete, with the two groups that were merged or half merged; the scan is out of date.
  const [entry] = (await call("GET", "/cleanup/actions")).json;
  assert.deepEqual([entry.id, entry.incomplete, entry.title], [first.json.actionId, true, "2"]);
  const state = (await call("GET", "/cleanup")).json.scan;
  assert.equal(state.stale, true);
  assert.deepEqual(state.duplicates, []);
  assert.equal(google.people.has("people/p2b"), true);

  assert.equal((await call("POST", `/cleanup/actions/${first.json.actionId}/undo`, {})).status, 200);
  assert.equal(google.people.size, 6);
  assert.deepEqual(google.people.get("people/p2a")!.phoneNumbers, [{ value: "+39 333 000 1002" }]);
  assert.equal((await call("GET", "/cleanup/actions")).json[0].undone, true);
});

test("batch merge: a contact deleted since the scan skips its group, not the batch", async (t) => {
  withEnv({ SCS_DESKTOP: undefined }, t);
  const { google, call } = await start(t, "web-deleted");
  const scan = (await call("POST", "/cleanup/scan", { region: "IT" })).json;
  const [giulia, marco] = scan.duplicates;
  google.people.delete("people/d");
  const response = await call("POST", "/cleanup/merge_batch", { groups: [{ groupId: giulia.id, keepId: "people/c" }, { groupId: marco.id, keepId: "people/a" }] });
  assert.deepEqual([response.status, response.json.merged, response.json.skipped], [200, 1, [{ groupId: giulia.id, error: "changed_since_scan" }]]);
  assert.deepEqual([...google.people.keys()].sort(), ["people/a", "people/c", "people/e", "people/m"]);
});

test("batch merge: a kept photo wins, its marks move to the kept contact and come back with an undo", async (t) => {
  withEnv({ SCS_DESKTOP: undefined }, t);
  const { google, call } = await start(t, "web-marks");
  google.photos.set("people/a", "QUFB");
  const pin = { source: "whatsapp" as const, hash: "h", readAt: "2026-12-16T09:00:00.000Z" };
  setKeptPhoto("web-marks", "people/b", true);
  setPin("web-marks", "people/b", pin);
  markPlaceholder("web-marks", "people/m", "https://photos.example/people/m/v0=s100");
  const scan = (await call("POST", "/cleanup/scan", { region: "IT" })).json;
  const marco = scan.duplicates[1];

  // "Marco Rossi" keeps his own photo unless the other contact's is kept: it is.
  const merged = await call("POST", "/cleanup/merge_batch", { groups: [{ groupId: marco.id, keepId: "people/a" }] });
  assert.equal(merged.status, 200);
  assert.equal(google.photos.get("people/a"), "QkJC");
  assert.deepEqual([getKeptPhotos("web-marks").has("people/a"), getKeptPhotos("web-marks").has("people/b"), getPins("web-marks")["people/a"], getPins("web-marks")["people/b"]], [true, false, pin, undefined]);

  assert.equal((await call("POST", `/cleanup/actions/${merged.json.actionId}/undo`, {})).status, 200);
  const restored = [...google.people.values()].find((p) => p.names?.[0].displayName === "Marco R.")!.resourceName!;
  assert.notEqual(restored, "people/b");
  assert.deepEqual([getKeptPhotos("web-marks").has(restored), getPins("web-marks")[restored], getKeptPhotos("web-marks").has("people/a"), getPins("web-marks")["people/a"]], [true, pin, false, undefined]);
  assert.equal(google.photos.get("people/a"), "QUFB");
  // Marks of contacts the batch never touched stay.
  assert.deepEqual(Object.keys(getPlaceholders("web-marks")), ["people/m"]);
  clearPlaceholder("web-marks", "people/m");
});

test("batch merge: nicknames and other entries a merge drops are counted, backed up and put back by an undo", async (t) => {
  withEnv({ SCS_DESKTOP: undefined }, t);
  const { google, call } = await start(t, "web-extras");
  google.people.get("people/b")!.nicknames = [{ value: "Marchino" }];
  google.people.get("people/b")!.relations = [{ person: "Anna", type: "spouse" }];
  const scan = (await call("POST", "/cleanup/scan", { region: "IT" })).json;
  const groups = [{ groupId: scan.duplicates[1].id, keepId: "people/a" }];
  // The other name, and the removed contact's extra entries.
  assert.deepEqual((await call("POST", "/cleanup/merge_batch", { groups, dryRun: true })).json.fieldsLost, 2);

  const merged = await call("POST", "/cleanup/merge_batch", { groups });
  assert.equal((await call("POST", `/cleanup/actions/${merged.json.actionId}/undo`, {})).status, 200);
  const restored = [...google.people.values()].find((p) => p.names?.[0].displayName === "Marco R.")!;
  assert.deepEqual([restored.nicknames?.map((n) => n.value), restored.relations?.map((r) => r.person)], [["Marchino"], ["Anna"]]);
});

test("a deleted contact leaves no placeholder behind", async (t) => {
  withEnv({ SCS_DESKTOP: undefined }, t);
  const { call } = await start(t, "web-placeholder");
  markPlaceholder("web-placeholder", "people/b", "https://photos.example/people/b/v0=s100");
  const scan = (await call("POST", "/cleanup/scan", { region: "IT" })).json;
  await call("POST", "/cleanup/merge_batch", { groups: [{ groupId: scan.duplicates[1].id, keepId: "people/a" }] });
  // The placeholder photo moved to the kept contact with the photo.
  assert.deepEqual(Object.keys(getPlaceholders("web-placeholder")), ["people/a"]);
});

test("desktop: a batch keeps its photos as files, per group", async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "scs-cleanup-"));
  withEnv({ SCS_DESKTOP: "1", SCS_DATA_DIR: dataDir }, t);
  const { google, call } = await start(t, "desktop-batch");
  const scan = (await call("POST", "/cleanup/scan", { region: "IT" })).json;
  const [giulia, marco] = scan.duplicates;
  const { json } = await call("POST", "/cleanup/merge_batch", { groups: [{ groupId: giulia.id, keepId: "people/c" }, { groupId: marco.id, keepId: "people/a" }] });
  const actionDir = path.join(dataDir, "history", "cleanup", json.actionId);
  assert.equal(fs.readFileSync(path.join(actionDir, "photo-1-1.jpg"), "utf8"), "BBB");
  const stored = JSON.parse(fs.readFileSync(path.join(actionDir, "action.json"), "utf8"));
  assert.deepEqual([stored.kind, stored.backup], ["mergeBatch", { groups: 2 }]);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(actionDir, "group-1.json"), "utf8")).photos, [null, true]);

  assert.equal((await call("POST", `/cleanup/actions/${json.actionId}/undo`, {})).status, 200);
  const restored = [...google.people.values()].find((p) => p.names?.[0].displayName === "Marco R.")!;
  assert.equal(google.photos.get(restored.resourceName!), "QkJC");
  assert.equal(google.people.size, 6);
});

test("bulk: not duplicates and shared number on many groups", async (t) => {
  withEnv({ SCS_DESKTOP: undefined }, t);
  const { call } = await start(t, "web-bulk");
  const scan = (await call("POST", "/cleanup/scan", { region: "IT" })).json;
  const [giulia, marco] = scan.duplicates;

  // Giulia's group has no number to mark; Marco's is only about a number.
  assert.equal((await call("POST", "/cleanup/mark_shared_groups", { groupIds: [giulia.id] })).json.error, "no_shared_number");
  const marked = await call("POST", "/cleanup/mark_shared_groups", { groupIds: [giulia.id, marco.id] });
  assert.deepEqual([marked.json.marked, marked.json.removed, marked.json.summary.duplicates], [["+393338125517"], [marco.id], 1]);
  assert.deepEqual((await call("POST", "/cleanup/scan", { region: "IT" })).json.markedShared, ["+393338125517"]);

  assert.equal((await call("POST", "/cleanup/ignore", { groupIds: [giulia.id, "nope"] })).status, 404);
  assert.equal((await call("POST", "/cleanup/ignore", { groupIds: [giulia.id] })).json.duplicates, 0);
  assert.equal((await call("POST", "/cleanup/scan", { region: "IT" })).json.duplicates.length, 0);
});

test("shared numbers: keep on one, mark as shared, merge; country codes; undo", async (t) => {
  withEnv({ SCS_DESKTOP: undefined }, t);
  const { google, call } = await start(t, "web-numbers");
  google.people.set("people/l", { resourceName: "people/l", etag: "e0", metadata: meta("2025-01-01T10:00:00Z"), names: [{ displayName: "Luca" }], phoneNumbers: [{ value: "+39 328 309 7537" }] });
  google.people.set("people/r", { resourceName: "people/r", etag: "e0", metadata: meta("2026-01-01T10:00:00Z"), names: [{ displayName: "Luca Romano" }], phoneNumbers: [{ value: "+39 328 309 7537" }, { value: "06 1234 5678" }] });
  google.people.set("people/s", { resourceName: "people/s", etag: "e0", metadata: meta("2025-01-01T10:00:00Z"), names: [{ displayName: "Studio" }], phoneNumbers: [{ value: "+39 02 8899 1100" }] });
  google.people.set("people/p", { resourceName: "people/p", etag: "e0", metadata: meta("2025-01-01T10:00:00Z"), names: [{ displayName: "Paolo Bianchi" }], phoneNumbers: [{ value: "+39 02 8899 1100" }] });

  let scan = (await call("POST", "/cleanup/scan", { region: "IT" })).json;
  assert.deepEqual(scan.sharedNumbers.map((s: { e164: string }) => s.e164), ["+390288991100", "+393283097537", "+393402216527"]);

  // Keep Mamma's number on Mamma only.
  const kept = await call("POST", "/cleanup/keep_number", { e164: "+393402216527", contactId: "people/m" });
  assert.equal(kept.status, 200);
  assert.deepEqual((await google.get("people/e")).phoneNumbers, []);
  assert.equal(kept.json.summary.sharedNumbers, 2);

  // The studio landline is shared by design.
  assert.equal((await call("POST", "/cleanup/mark_shared", { e164: "+390288991100" })).json.sharedNumbers, 1);
  scan = (await call("POST", "/cleanup/scan", { region: "IT" })).json;
  assert.deepEqual(scan.markedShared, ["+390288991100"]);
  assert.deepEqual(scan.sharedNumbers.map((s: { e164: string }) => s.e164), ["+393283097537"]);
  assert.equal((await call("POST", "/cleanup/mark_shared", { e164: "not a number" })).status, 400);

  // Luca and Luca Romano are the same person: they become a duplicate group.
  const grouped = await call("POST", "/cleanup/group", { e164: "+393283097537" });
  assert.deepEqual(grouped.json.group.contactIds, ["people/r", "people/l"]);
  assert.equal((await call("GET", "/cleanup")).json.scan.duplicates[0].id, grouped.json.group.id);

  // Country codes: only the chosen numbers change.
  const missing = (await call("GET", "/cleanup")).json.scan.missingCountryCode;
  assert.deepEqual(missing.map((m: { contactId: string; value: string }) => [m.contactId, m.value]), [["people/b", "333 8125517"], ["people/r", "06 1234 5678"]]);
  const fixed = await call("POST", "/cleanup/fix_country_codes", { items: [{ contactId: "people/r", value: "06 1234 5678" }] });
  assert.equal(fixed.json.fixed, 1);
  assert.deepEqual((await google.get("people/r")).phoneNumbers!.map((p) => p.value), ["+39 328 309 7537", "+39 06 1234 5678"]);
  assert.equal((await call("GET", "/cleanup")).json.scan.missingCountryCode.length, 1);
  assert.equal((await call("POST", "/cleanup/fix_country_codes", { items: [{ contactId: "people/x", value: "1" }] })).status, 400);

  const actions = (await call("GET", "/cleanup/actions")).json;
  assert.deepEqual(actions.map((a: { kind: string; title: string; number?: string }) => [a.kind, a.title, a.number]), [
    ["countryCodes", "1", undefined],
    ["keepNumber", "Mamma", "+393402216527"],
  ]);
  for (const action of actions) assert.equal((await call("POST", `/cleanup/actions/${action.id}/undo`, {})).status, 200);
  assert.deepEqual((await google.get("people/r")).phoneNumbers!.map((p) => p.value), ["+39 328 309 7537", "06 1234 5678"]);
  assert.deepEqual((await google.get("people/e")).phoneNumbers!.map((p) => p.value), ["+39 340 221 6527"]);
});
