import express, { Request, Response } from "express";

import { hold, isHeld } from "../src/busy";
import { getFromCache, setInCache } from "../src/cache";
import { listContacts, OAuth2Client } from "../src/gapi";
import { removeContactLink } from "../src/contactLinks";
import { setPin } from "../src/contacts/photoPins";
import { ContactsApi, peopleContactsApi } from "../src/cleanup/people";
import { migrateReviewHistory, reviewUndone } from "../src/profiles/history";
import { GoogleStats } from "../../interfaces/api";
import { getRun, getRunPhoto, listRuns, saveUndone } from "../src/runs";
import { googleRateLimiter } from "../src/sync";
import { skipReads } from "../src/profiles/logins";
import { getKeptPhotos } from "../src/contacts/keptPhotos";
import { placeholderSetAfter } from "../src/contacts/placeholders";
import { undoRun } from "../src/undo";
import { answeredRevoked } from "../src/googleSignIn";

// Reports, history and undo of sync runs (issue #20) and Review entries (issue #84).
export function runsRouter(options: { contactsApi?: (auth: OAuth2Client) => ContactsApi } = {}) {
  const router = express.Router();

  const statsMaxAge = 5 * 60 * 1000;

  // Photo coverage of the address book, for the dashboard. Listing every
  // contact is slow for big address books, so it's cached for a few minutes.
  router.get("/google_stats", async (req: Request, res: Response) => {
    const gAuth: OAuth2Client | undefined = getFromCache(req.sessionID, "gauth");
    if (!gAuth) return res.status(401).send({ error: "not_signed_in" });
    const cached: GoogleStats | undefined = getFromCache(req.sessionID, "google_stats");
    if (cached && req.query.refresh === undefined && Date.now() - Date.parse(cached.updatedAt) < statsMaxAge) return res.send(cached);
    try {
      const contacts = await listContacts(gAuth);
      const stats: GoogleStats = {
        totalContacts: contacts.length,
        withPhoto: contacts.filter((c) => c.hasPhoto).length,
        updatedAt: new Date().toISOString(),
      };
      setInCache(req.sessionID, "google_stats", stats);
      res.send(stats);
    } catch (e) {
      if (answeredRevoked(req.sessionID, e, res)) return;
      console.error("Reading contact statistics failed:", e);
      res.status(502).send({ error: "google_unavailable" });
    }
  });

  // Asks the running sync to stop before its next contact.
  router.post("/sync/stop", (req: Request, res: Response) => {
    if (!req.is("application/json")) return res.status(415).send({ error: "json_required" });
    setInCache(req.sessionID, "sync_stop", true);
    res.send({ ok: true });
  });

  // Leaves a network's profile reads out of the running sync (issue #107).
  router.post("/sync/skip", (req: Request, res: Response) => {
    if (!req.is("application/json")) return res.status(415).send({ error: "json_required" });
    res.send({ ok: skipReads(req.sessionID, String(req.body?.network ?? "")) });
  });

  router.get("/runs", (req: Request, res: Response) => {
    migrateReviewHistory(req.sessionID);
    res.send(listRuns(req.sessionID));
  });

  router.get("/runs/:id", (req: Request, res: Response) => {
    const run = getRun(req.sessionID, String(req.params.id));
    if (!run) return res.status(404).send({ error: "not_found" });
    res.send(run);
  });

  router.get("/runs/:id/photos/:index/:kind", (req: Request, res: Response) => {
    const kind = req.params.kind === "previous" ? "previous" : req.params.kind === "photo" ? "photo" : undefined;
    const photo = kind && getRunPhoto(req.sessionID, String(req.params.id), Number(req.params.index), kind);
    if (!photo) return res.status(404).end();
    res.set("Cache-Control", "private, max-age=86400").type("image/jpeg").send(Buffer.from(photo, "base64"));
  });

  // Undoing writes to Google at its rate limit, so it continues in the
  // background; the run shows each entry as undone when done.
  router.post("/runs/:id/undo", (req: Request, res: Response) => {
    if (!req.is("application/json")) return res.status(415).send({ error: "json_required" });
    const gAuth: OAuth2Client | undefined = getFromCache(req.sessionID, "gauth");
    if (!gAuth) return res.status(401).send({ error: "not_signed_in" });
    const run = getRun(req.sessionID, String(req.params.id));
    if (!run) return res.status(404).send({ error: "not_found" });
    // Two undos would each work from the run they read, and a sync or a bulk apply works from an older snapshot (issue #118).
    if (isHeld(req.sessionID, "undo") || isHeld(req.sessionID, "sync") || isHeld(req.sessionID, "bulk")) return res.status(409).send({ error: "busy" });

    const indexes = Array.isArray(req.body?.indexes) ? req.body.indexes.filter(Number.isInteger) : undefined;
    const sessionId = req.sessionID;
    const limiter = googleRateLimiter();
    const api = (options.contactsApi ?? peopleContactsApi)(gAuth);
    // Review's bulk writes wait while an undo runs (issue #118).
    const release = hold(sessionId, "undo");
    undoRun(run, (index) => getRunPhoto(sessionId, run.id, index, "previous"), {
      setPhoto: async (contactId, photo) => void (await api.setPhoto(contactId, photo)),
      deletePhoto: (contactId) => api.deletePhoto(contactId),
      removeLink: (contactId, url) => removeContactLink(api, contactId, url),
      // The photo follows the source it followed before, or none (issues #78, #84).
      restorePin: (contactId, pin) => setPin(sessionId, contactId, pin ?? undefined),
      afterUndo: (result) => reviewUndone(sessionId, result),
    }, {
      indexes,
      // Photos marked as kept are never changed by the app, an undo included (CLAUDE.md, photo protection).
      isKept: (contactId) => getKeptPhotos(sessionId).has(contactId),
      // A photo uploaded by hand after the run is the user's choice, kept or not (issue #127).
      changedSince: (contactId, since) => placeholderSetAfter(sessionId, contactId, since),
      beforeWrite: async () => void (await limiter.removeTokens(1)),
      onUndone: () => saveUndone(run),
    })
      .then(() => saveUndone(run))
      .catch((e) => {
        console.error(`Undoing run ${run.id} failed:`, e);
        saveUndone(run);
      })
      .finally(release);
    res.status(202).send({ ok: true });
  });

  return router;
}

export default runsRouter();
