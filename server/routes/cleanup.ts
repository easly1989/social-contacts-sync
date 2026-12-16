import express, { Request, Response } from "express";
import { RateLimiter } from "limiter";
import { CountryCode } from "libphonenumber-js";

import { CleanupScan, CleanupSummary, DuplicateGroup, MergeBatchPreview, MergeBatchRequest, MergeBatchResult, MergeRequest, ScanProgress } from "../../interfaces/api";
import { hold, isHeld } from "../src/busy";
import { deleteFromCache, getFromCache, setInCache } from "../src/cache";
import { getKeptPhotos } from "../src/contacts/keptPhotos";
import { getPlaceholders, isPlaceholder } from "../src/contacts/placeholders";
import { OAuth2Client } from "../src/gapi";
import { inferRegion } from "../src/phone";
import { googleRateLimiter } from "../src/sync";
import { defaultMergeRequest, fieldsLost, sharedNumbersOf } from "../src/cleanup/batch";
import { editNumbers, undoEdits, withCountryCodes, withoutNumber } from "../src/cleanup/edits";
import { executeMerge, MergeBackup, MergeError, undoMerge } from "../src/cleanup/merge";
import { carryPhotoMarks, photoMarksOf, restorePhotoMarks } from "../src/cleanup/photoMarks";
import { ContactsApi, peopleContactsApi, toCleanupContact } from "../src/cleanup/people";
import { groupId, pairKey, scanContacts } from "../src/cleanup/scan";
import { CleanupAction, getAction, getPrefs, getScan, listActions, saveAction, savePrefs, setScan } from "../src/cleanup/store";

/** Contacts one merge_batch request may hold (a lone larger group goes alone): Google takes about 40 writes a minute from us, so a request lasts about a minute. */
export const maxBatchContacts = 40;
/** Contacts whose undo one request may take: an undo writes up to twice per contact (the contact, then its photo). */
export const maxUndoContacts = 20;

// Clean up: scan, merge duplicates, history of merges with undo (issue #28).
export function cleanupRouter(contactsApi: (auth: OAuth2Client) => ContactsApi = peopleContactsApi, newLimiter: () => RateLimiter = googleRateLimiter): express.Router {
  const router = express.Router();

  function google(req: Request, res: Response): ContactsApi | undefined {
    const gAuth: OAuth2Client | undefined = getFromCache(req.sessionID, "gauth");
    if (!gAuth) res.status(401).send({ error: "not_signed_in" });
    return gAuth && contactsApi(gAuth);
  }

  function jsonOnly(req: Request, res: Response): boolean {
    if (req.is("application/json")) return true;
    res.status(415).send({ error: "json_required" });
    return false;
  }

  /** The user's own country (from WhatsApp), else the browser's. */
  function region(req: Request): CountryCode | undefined {
    const own = inferRegion(getFromCache(req.sessionID, "whatsapp")?.info?.wid?.user);
    const asked = typeof req.body?.region === "string" && /^[A-Z]{2}$/.test(req.body.region) ? (req.body.region as CountryCode) : undefined;
    return own ?? asked;
  }

  /** Google's own words for a failed change, to show next to ours. */
  function googleDetail(e: unknown): string | undefined {
    const error = e as { response?: { data?: { error?: { message?: unknown } } }; message?: unknown };
    const message = error?.response?.data?.error?.message ?? error?.message;
    return typeof message === "string" && message ? message.slice(0, 300) : undefined;
  }

  function actionId(kind: string): string {
    return `${new Date().toISOString().replace(/[:.]/g, "-")}-${kind}`;
  }

  /** Re-reads contacts a fix changed and drops country-code findings that no longer apply. */
  async function refresh(api: ContactsApi, scan: CleanupScan, contactIds: string[]): Promise<void> {
    for (const id of contactIds) scan.contacts[id] = toCleanupContact(await api.get(id));
    scan.missingCountryCode = scan.missingCountryCode.filter((m) => !contactIds.includes(m.contactId) || scan.contacts[m.contactId].phones.some((p) => p.value === m.value));
  }

  function summary(scan: CleanupScan | undefined): CleanupSummary {
    return {
      scannedAt: scan?.scannedAt,
      totalContacts: scan?.totalContacts,
      duplicates: scan?.duplicates.length ?? 0,
      sharedNumbers: scan?.sharedNumbers.length ?? 0,
      missingCountryCode: scan?.missingCountryCode.length ?? 0,
    };
  }

  router.get("/cleanup", (req: Request, res: Response) => {
    res.send({ scan: getScan(req.sessionID) ?? null });
  });

  // Counts only, for the sidebar and the dashboard.
  router.get("/cleanup/summary", (req: Request, res: Response) => {
    res.send(summary(getScan(req.sessionID)));
  });

  // How far the running scan has read the address book, for the page's counter; none when no scan runs.
  router.get("/cleanup/scan/progress", (req: Request, res: Response) => {
    res.json(getFromCache(req.sessionID, "scan_progress") ?? null);
  });

  router.post("/cleanup/scan", async (req: Request, res: Response) => {
    if (!jsonOnly(req, res)) return;
    const api = google(req, res);
    if (!api) return;
    const sessionId = req.sessionID;
    // Two scans would share one counter.
    if (isHeld(sessionId, "scan")) return res.status(409).send({ error: "busy" });
    const release = hold(sessionId, "scan");
    try {
      const prefs = getPrefs(sessionId);
      setInCache(sessionId, "scan_progress", { read: 0 } satisfies ScanProgress);
      const contacts = (await api.list((read, total) => setInCache(sessionId, "scan_progress", { read, total } satisfies ScanProgress))).filter((p) => p.resourceName).map(toCleanupContact);
      const scan = scanContacts(contacts, {
        region: region(req),
        ignoredPairs: new Set(prefs.ignoredPairs),
        sharedNumbers: new Set(prefs.sharedNumbers),
      });
      scan.markedShared = prefs.sharedNumbers;
      setScan(req.sessionID, scan);
      res.send(scan);
    } catch (e) {
      console.error("Scanning contacts failed:", e);
      res.status(502).send({ error: "google_unavailable" });
    } finally {
      deleteFromCache(sessionId, "scan_progress");
      release();
    }
  });

  /** The scan's groups for `groupId` or a list of `groupIds`; none when one is unknown. */
  function groupsOf(scan: CleanupScan | undefined, body: { groupId?: unknown; groupIds?: unknown }): DuplicateGroup[] | undefined {
    const ids = Array.isArray(body?.groupIds) ? body.groupIds : [body?.groupId];
    const groups = [...new Set(ids)].map((id) => scan?.duplicates.find((g) => g.id === id));
    return scan && groups.length && groups.every(Boolean) ? (groups as DuplicateGroup[]) : undefined;
  }

  // "Not duplicates": remember every pair in the group (or in each group of `groupIds`).
  router.post("/cleanup/ignore", (req: Request, res: Response) => {
    if (!jsonOnly(req, res)) return;
    const scan = getScan(req.sessionID);
    const groups = groupsOf(scan, req.body);
    if (!scan || !groups) return res.status(404).send({ error: "not_found" });
    const prefs = getPrefs(req.sessionID);
    const pairs = new Set(prefs.ignoredPairs);
    for (const group of groups) group.contactIds.forEach((a, i) => group.contactIds.slice(i + 1).forEach((b) => pairs.add(pairKey(a, b))));
    savePrefs(req.sessionID, { ...prefs, ignoredPairs: [...pairs] });
    scan.duplicates = scan.duplicates.filter((g) => !groups.includes(g));
    res.send(summary(scan));
  });

  // "Mark as shared number" on duplicate groups: the numbers saved on several of their contacts
  // are marked as shared, and the groups that were only about a number are gone.
  router.post("/cleanup/mark_shared_groups", (req: Request, res: Response) => {
    if (!jsonOnly(req, res)) return;
    const scan = getScan(req.sessionID);
    const groups = groupsOf(scan, req.body);
    if (!scan || !groups) return res.status(404).send({ error: "not_found" });
    const marked = [...new Set(groups.flatMap((g) => sharedNumbersOf(g, scan.contacts)))];
    if (!marked.length) return res.status(400).send({ error: "no_shared_number" });
    const prefs = getPrefs(req.sessionID);
    const numbers = [...new Set([...prefs.sharedNumbers, ...marked])];
    savePrefs(req.sessionID, { ...prefs, sharedNumbers: numbers });
    scan.markedShared = numbers;
    scan.sharedNumbers = scan.sharedNumbers.filter((s) => !marked.includes(s.e164));
    const removed = groups.filter((g) => g.reasons.every((r) => r === "phone")).map((g) => g.id);
    scan.duplicates = scan.duplicates.filter((g) => !removed.includes(g.id));
    res.send({ marked, removed, summary: summary(scan) });
  });

  /** The scan without a merged group and the contacts it deleted; the photo marks follow the photo. */
  async function applyMerge(api: ContactsApi, sessionId: string, scan: CleanupScan, group: DuplicateGroup, request: MergeRequest, backup: MergeBackup): Promise<void> {
    const deleted = new Set(backup.steps.deleted);
    scan.duplicates = scan.duplicates.filter((g) => g !== group);
    scan.sharedNumbers = scan.sharedNumbers
      .map((s) => ({ ...s, contactIds: s.contactIds.filter((id) => !deleted.has(id)) }))
      .filter((s) => s.contactIds.length > 1);
    scan.missingCountryCode = scan.missingCountryCode.filter((m) => !deleted.has(m.contactId));
    deleted.forEach((id) => delete scan.contacts[id]);
    scan.contacts[backup.keptId] = toCleanupContact(await api.get(backup.keptId));
    carryPhotoMarks(sessionId, request, backup, scan.contacts[backup.keptId].photoUrl);
  }

  router.post("/cleanup/merge", async (req: Request, res: Response) => {
    if (!jsonOnly(req, res)) return;
    const api = google(req, res);
    if (!api) return;
    const request = req.body as MergeRequest;
    const scan = getScan(req.sessionID);
    const group = scan?.duplicates.find((g) => g.id === request?.groupId);
    if (!scan || !group) return res.status(404).send({ error: "not_found" });
    if (getFromCache(req.sessionID, "cleanup_busy")) return res.status(409).send({ error: "busy" });

    const sessionId = req.sessionID;
    const kept = scan.contacts[request.keepId];
    const action: CleanupAction & { kind: "merge" } = {
      id: actionId("merge"),
      kind: "merge",
      at: new Date().toISOString(),
      title: kept?.name ?? kept?.emails[0]?.value ?? kept?.phones[0]?.value ?? "",
      contacts: group.contactIds.length,
      backup: { people: [], photos: [], keptId: request.keepId, steps: { updated: false, photo: false, deleted: [] } },
    };
    const marks = photoMarksOf(sessionId, group.contactIds);
    const save = (backup: MergeBackup) => saveAction(sessionId, { ...action, backup: Object.assign(backup, { marks }) });
    setInCache(sessionId, "cleanup_busy", true);
    try {
      const backup = await executeMerge(api, group.contactIds, request, {
        region: (scan.region as CountryCode | undefined) ?? undefined,
        expectedUpdates: Object.fromEntries(group.contactIds.map((id) => [id, scan.contacts[id]?.updatedAt])),
        save,
      });
      action.backup = backup;
      await applyMerge(api, sessionId, scan, group, request, backup);
      res.send({ actionId: action.id, summary: summary(scan) });
    } catch (e) {
      if (e instanceof MergeError) return res.status(e.code === "changed_since_scan" ? 409 : 400).send({ error: e.code });
      console.error("Merging contacts failed:", e);
      if (action.backup.steps.updated) {
        action.incomplete = true;
        save(action.backup);
      }
      res.status(502).send({ error: "google_unavailable", detail: googleDetail(e), actionId: action.backup.steps.updated ? action.id : undefined });
    } finally {
      deleteFromCache(sessionId, "cleanup_busy");
    }
  });

  // Many groups at once (issue #120), each merged as MergePanel starts out. The web page sends them in
  // chunks of `maxBatchContacts` contacts at most, each adding to the same history entry (`actionId`).
  router.post("/cleanup/merge_batch", async (req: Request, res: Response) => {
    if (!jsonOnly(req, res)) return;
    const api = google(req, res);
    if (!api) return;
    const request = req.body as MergeBatchRequest;
    const scan = getScan(req.sessionID);
    const asked = Array.isArray(request?.groups) ? request.groups : [];
    const groups = groupsOf(scan, { groupIds: asked.map((g) => g?.groupId) });
    if (!scan || !groups) return res.status(404).send({ error: "not_found" });
    const keepOf = (group: DuplicateGroup) => String(asked.find((a) => a.groupId === group.id)?.keepId);
    if (groups.some((g) => !g.contactIds.includes(keepOf(g)))) return res.status(400).send({ error: "invalid_request" });
    if (!request.dryRun && groups.length > 1 && groups.reduce((n, g) => n + g.contactIds.length, 0) > maxBatchContacts) return res.status(400).send({ error: "too_many_contacts" });

    const sessionId = req.sessionID;
    const kept = getKeptPhotos(sessionId);
    const placeholders = getPlaceholders(sessionId);
    // A kept photo stays over any other; a photo uploaded by hand gives way to a real one.
    const photoRank = (id: string) => (kept.has(id) ? 0 : isPlaceholder(placeholders, id, scan.contacts[id]?.photoUrl) ? 2 : 1);
    const plans = groups.map((group) => ({ group, request: defaultMergeRequest(group, scan.contacts, keepOf(group), photoRank) }));

    if (request.dryRun) {
      const lost = plans.map((p) => ({ groupId: p.group.id, fields: fieldsLost(p.group, scan.contacts, p.request) })).filter((l) => l.fields > 0);
      const preview: MergeBatchPreview = {
        groups: plans.length,
        removed: plans.reduce((n, p) => n + p.group.contactIds.length - 1, 0),
        fieldsLost: lost.reduce((n, l) => n + l.fields, 0),
        lost,
      };
      return res.send(preview);
    }
    if (getFromCache(sessionId, "cleanup_busy")) return res.status(409).send({ error: "busy" });

    let action: CleanupAction & { kind: "mergeBatch" };
    if (request.actionId) {
      const earlier = getAction(sessionId, request.actionId);
      if (earlier?.kind !== "mergeBatch" || earlier.undone) return res.status(404).send({ error: "not_found" });
      action = earlier;
    } else {
      action = { id: actionId("merge-batch"), kind: "mergeBatch", at: new Date().toISOString(), title: "0", contacts: 0, backup: { merges: [] } };
    }
    // Shown as incomplete until the chunk is done: a dropped connection leaves it so.
    action.incomplete = true;
    const lastGroup = () => action.backup.merges.length - 1;
    const limiter = newLimiter();
    const skipped: MergeBatchResult["skipped"] = [];
    let merged = 0;
    let removed = 0;
    let current: { group: DuplicateGroup; backup?: MergeBackup } | undefined;
    setInCache(sessionId, "cleanup_busy", true);
    try {
      for (const { group, request: groupRequest } of plans) {
        current = { group };
        try {
          // About one write per contact of the group.
          for (let i = 0; i < group.contactIds.length; i++) await limiter.removeTokens(1);
          const marks = photoMarksOf(sessionId, group.contactIds);
          const done = await executeMerge(api, group.contactIds, groupRequest, {
            region: (scan.region as CountryCode | undefined) ?? undefined,
            expectedUpdates: Object.fromEntries(group.contactIds.map((id) => [id, scan.contacts[id]?.updatedAt])),
            save: (b) => {
              if (b !== current!.backup) {
                b.marks = marks;
                action.backup.merges.push((current!.backup = b));
              }
              saveAction(sessionId, action, lastGroup());
            },
          });
          await applyMerge(api, sessionId, scan, group, groupRequest, done);
          merged += 1;
          removed += done.steps.deleted.length;
          action.title = String(Number(action.title) + 1);
          action.contacts += group.contactIds.length;
          saveAction(sessionId, action, lastGroup());
          current = undefined;
        } catch (e) {
          if (!(e instanceof MergeError)) throw e;
          skipped.push({ groupId: group.id, error: e.code });
        }
      }
      delete action.incomplete;
      if (action.backup.merges.length) saveAction(sessionId, action, lastGroup());
      res.send({ actionId: action.backup.merges.length ? action.id : undefined, merged, removed, skipped, summary: summary(scan) } satisfies MergeBatchResult);
    } catch (e) {
      console.error("Merging contacts failed:", e);
      // The group that failed may be half merged: leave it out of the findings and say the scan is out of date.
      scan.stale = true;
      if (current?.backup?.steps.updated) scan.duplicates = scan.duplicates.filter((g) => g !== current!.group);
      const started = action.backup.merges.some((m) => m.steps.updated);
      if (started) saveAction(sessionId, action, lastGroup());
      res.status(502).send({ error: "google_unavailable", detail: googleDetail(e), actionId: started ? action.id : undefined });
    } finally {
      deleteFromCache(sessionId, "cleanup_busy");
    }
  });

  // Shared number → "Keep on selected": remove it from the other contacts.
  router.post("/cleanup/keep_number", async (req: Request, res: Response) => {
    if (!jsonOnly(req, res)) return;
    const api = google(req, res);
    if (!api) return;
    const scan = getScan(req.sessionID);
    const shared = scan?.sharedNumbers.find((s) => s.e164 === req.body?.e164);
    const keepId = String(req.body?.contactId);
    if (!scan || !shared || !shared.contactIds.includes(keepId)) return res.status(404).send({ error: "not_found" });
    if (getFromCache(req.sessionID, "cleanup_busy")) return res.status(409).send({ error: "busy" });

    const sessionId = req.sessionID;
    const others = shared.contactIds.filter((id) => id !== keepId);
    const action: CleanupAction & { kind: "keepNumber" } = {
      id: actionId("number"),
      kind: "keepNumber",
      at: new Date().toISOString(),
      title: scan.contacts[keepId]?.name ?? "",
      number: shared.e164,
      contacts: others.length,
      backup: { people: [], updated: [] },
    };
    setInCache(sessionId, "cleanup_busy", true);
    try {
      action.backup = await editNumbers(api, others, (p) => withoutNumber(p, shared.e164, scan.region as CountryCode | undefined), {
        save: (backup) => saveAction(sessionId, { ...action, backup }),
      });
      scan.sharedNumbers = scan.sharedNumbers.filter((s) => s !== shared);
      await refresh(api, scan, others);
      res.send({ actionId: action.id, summary: summary(scan) });
    } catch (e) {
      console.error("Removing a shared number failed:", e);
      if (action.backup.updated.length) saveAction(sessionId, { ...action, incomplete: true });
      res.status(502).send({ error: "google_unavailable", detail: googleDetail(e) });
    } finally {
      deleteFromCache(sessionId, "cleanup_busy");
    }
  });

  // Shared number → "Mark as shared" (or unmark): syncs skip it.
  router.post("/cleanup/mark_shared", (req: Request, res: Response) => {
    if (!jsonOnly(req, res)) return;
    const e164 = typeof req.body?.e164 === "string" && /^\+\d{6,15}$/.test(req.body.e164) ? (req.body.e164 as string) : undefined;
    if (!e164) return res.status(400).send({ error: "invalid_number" });
    const shared = req.body?.shared !== false;
    const prefs = getPrefs(req.sessionID);
    const numbers = new Set(prefs.sharedNumbers);
    if (shared) numbers.add(e164);
    else numbers.delete(e164);
    savePrefs(req.sessionID, { ...prefs, sharedNumbers: [...numbers] });
    const scan = getScan(req.sessionID);
    if (scan) {
      scan.markedShared = [...numbers];
      if (shared) scan.sharedNumbers = scan.sharedNumbers.filter((s) => s.e164 !== e164);
    }
    res.send(summary(scan));
  });

  // Shared number → "Merge": the contacts become a duplicate group.
  router.post("/cleanup/group", (req: Request, res: Response) => {
    if (!jsonOnly(req, res)) return;
    const scan = getScan(req.sessionID);
    const shared = scan?.sharedNumbers.find((s) => s.e164 === req.body?.e164);
    if (!scan || !shared) return res.status(404).send({ error: "not_found" });
    const contactIds = [...shared.contactIds].sort((a, b) => (scan.contacts[b]?.updatedAt ?? "").localeCompare(scan.contacts[a]?.updatedAt ?? ""));
    const group: DuplicateGroup = { id: groupId(contactIds), contactIds, reasons: ["phone"] };
    scan.duplicates = [group, ...scan.duplicates.filter((g) => g.id !== group.id)];
    scan.sharedNumbers = scan.sharedNumbers.filter((s) => s !== shared);
    res.send({ group, summary: summary(scan) });
  });

  // Missing country code → "Add country code to selected".
  router.post("/cleanup/fix_country_codes", async (req: Request, res: Response) => {
    if (!jsonOnly(req, res)) return;
    const api = google(req, res);
    if (!api) return;
    const scan = getScan(req.sessionID);
    const items: { contactId: string; value: string }[] = Array.isArray(req.body?.items) ? req.body.items : [];
    const chosen = scan?.missingCountryCode.filter((m) => m.suggestion && items.some((i) => i?.contactId === m.contactId && i?.value === m.value)) ?? [];
    if (!scan || !chosen.length) return res.status(400).send({ error: "nothing_to_fix" });
    if (getFromCache(req.sessionID, "cleanup_busy")) return res.status(409).send({ error: "busy" });

    const sessionId = req.sessionID;
    const contactIds = [...new Set(chosen.map((m) => m.contactId))];
    const action: CleanupAction & { kind: "countryCodes" } = {
      id: actionId("country-codes"),
      kind: "countryCodes",
      at: new Date().toISOString(),
      title: String(chosen.length),
      contacts: contactIds.length,
      backup: { people: [], updated: [] },
    };
    const limiter = newLimiter();
    setInCache(sessionId, "cleanup_busy", true);
    try {
      action.backup = await editNumbers(
        api,
        contactIds,
        (p) => withCountryCodes(p, new Set(chosen.filter((m) => m.contactId === p.resourceName).map((m) => m.value)), scan.region as CountryCode | undefined),
        { save: (backup) => saveAction(sessionId, { ...action, backup }), beforeWrite: async () => void (await limiter.removeTokens(1)) }
      );
      await refresh(api, scan, contactIds);
      res.send({ actionId: action.id, fixed: chosen.length, summary: summary(scan) });
    } catch (e) {
      console.error("Adding country codes failed:", e);
      if (action.backup.updated.length) saveAction(sessionId, { ...action, incomplete: true });
      res.status(502).send({ error: "google_unavailable", detail: googleDetail(e) });
    } finally {
      deleteFromCache(sessionId, "cleanup_busy");
    }
  });

  router.get("/cleanup/actions", (req: Request, res: Response) => {
    res.send(listActions(req.sessionID));
  });

  router.post("/cleanup/actions/:id/undo", async (req: Request, res: Response) => {
    if (!jsonOnly(req, res)) return;
    const api = google(req, res);
    if (!api) return;
    const action = getAction(req.sessionID, String(req.params.id));
    if (!action) return res.status(404).send({ error: "not_found" });
    if (action.undone) return res.send({ ok: true });
    // Two undos, or an undo and a merge, would write the same contacts at once.
    if (getFromCache(req.sessionID, "cleanup_busy")) return res.status(409).send({ error: "busy" });
    const sessionId = req.sessionID;
    let remaining = action.kind === "mergeBatch" ? action.backup.merges.filter((b) => b.steps.updated || b.steps.photo || b.steps.deleted.length).length : 0;
    // What this request started with: the page's counter reads "n of total" from the first answer.
    const total = remaining;
    setInCache(sessionId, "cleanup_busy", true);
    try {
      // A deletion is undone like the deleting half of a merge.
      if (action.kind === "merge" || action.kind === "delete") {
        await undoMerge(api, action.backup, (backup) => saveAction(sessionId, { ...action, backup }));
        await restorePhotoMarks(api, sessionId, action.backup);
      } else if (action.kind === "mergeBatch") {
        // Each backup remembers its own steps, so the next request carries on where this one stopped.
        // A request takes about a minute of writes at most; the page asks again while groups `remaining`.
        const limiter = newLimiter();
        const pending = [...action.backup.merges.entries()].filter(([, b]) => b.steps.updated || b.steps.photo || b.steps.deleted.length);
        let contacts = 0;
        for (const [g, backup] of pending) {
          if (contacts && contacts + backup.people.length > maxUndoContacts) break;
          contacts += backup.people.length;
          for (let i = 0; i < 2 * backup.people.length; i++) await limiter.removeTokens(1);
          await undoMerge(api, backup, () => saveAction(sessionId, action, g));
          await restorePhotoMarks(api, sessionId, backup);
          remaining -= 1;
        }
      } else {
        const limiter = newLimiter();
        await undoEdits(api, action.backup, {
          save: (backup) => saveAction(sessionId, { ...action, backup }),
          beforeWrite: async () => void (await limiter.removeTokens(1)),
        });
      }
      if (!remaining) action.undone = true;
      saveAction(sessionId, action);
      const scan = getScan(sessionId);
      if (scan) scan.stale = true;
      res.send(remaining ? { ok: true, remaining, total } : { ok: true });
    } catch (e) {
      console.error(`Undoing ${action.id} failed:`, e);
      res.status(502).send({ error: "google_unavailable", detail: googleDetail(e) });
    } finally {
      deleteFromCache(sessionId, "cleanup_busy");
    }
  });

  return router;
}

export default cleanupRouter();
