import fs from "fs";
import path from "path";

import { getFromCache, setInCache } from "../cache";
import { photoKey } from "./model";

/*
  Photos uploaded by hand on the Contacts page are placeholders (issue #55):
  a sync replaces them as soon as a source has a real photo. What's kept is
  the address Google gave the uploaded photo, so a photo changed since, in
  the app or anywhere else, is no longer taken for the placeholder.

  When each one was set is kept apart (issue #127), so an undo can tell a photo
  set by hand after a run from one that was there before it. A placeholder
  saved before that has no time.
*/

type Store = "placeholders" | "placeholder-times";

function file(store: Store): string | undefined {
  return process.env.SCS_DESKTOP === "1" && process.env.SCS_DATA_DIR ? path.join(process.env.SCS_DATA_DIR, `${store}.json`) : undefined;
}

function load(sessionId: string, store: Store): Record<string, string> {
  const f = file(store);
  if (!f) return { ...getFromCache(sessionId, store) };
  try {
    return JSON.parse(fs.readFileSync(f, "utf8"));
  } catch {
    return {};
  }
}

function save(sessionId: string, store: Store, data: Record<string, string>): void {
  const f = file(store);
  if (!f) return setInCache(sessionId, store, data);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(`${f}.tmp`, JSON.stringify(data, null, 2));
  fs.renameSync(`${f}.tmp`, f);
}

/** Contact → photo address of its placeholder. */
export function getPlaceholders(sessionId: string): Record<string, string> {
  return load(sessionId, "placeholders");
}

export function markPlaceholder(sessionId: string, contactId: string, photoUrl: string | undefined, at = new Date().toISOString()): void {
  const key = photoKey(photoUrl);
  const placeholders = getPlaceholders(sessionId);
  const times = load(sessionId, "placeholder-times");
  if (key) {
    placeholders[contactId] = key;
    times[contactId] = at;
  } else {
    delete placeholders[contactId];
    delete times[contactId];
  }
  save(sessionId, "placeholders", placeholders);
  save(sessionId, "placeholder-times", times);
}

export function clearPlaceholder(sessionId: string, contactId: string): void {
  const placeholders = getPlaceholders(sessionId);
  if (!(contactId in placeholders)) return;
  delete placeholders[contactId];
  save(sessionId, "placeholders", placeholders);
  const times = load(sessionId, "placeholder-times");
  if (delete times[contactId]) save(sessionId, "placeholder-times", times);
}

/** Whether the contact's placeholder was set after `since`. One saved without a time counts as set before. */
export function placeholderSetAfter(sessionId: string, contactId: string, since: string): boolean {
  const at = load(sessionId, "placeholder-times")[contactId];
  return Boolean(at && getPlaceholders(sessionId)[contactId] && Date.parse(at) > Date.parse(since));
}

export function isPlaceholder(placeholders: Record<string, string>, contactId: string, photoUrl: string | undefined): boolean {
  return Boolean(photoUrl && placeholders[contactId] && placeholders[contactId] === photoKey(photoUrl));
}

/** Forgets placeholders whose contact is gone or whose photo has changed. */
export function prunePlaceholders(sessionId: string, photos: Map<string, string | undefined>): void {
  const placeholders = getPlaceholders(sessionId);
  const kept = Object.fromEntries(Object.entries(placeholders).filter(([id, key]) => photos.has(id) && photoKey(photos.get(id)) === key));
  if (Object.keys(kept).length === Object.keys(placeholders).length) return;
  save(sessionId, "placeholders", kept);
  const times = load(sessionId, "placeholder-times");
  save(sessionId, "placeholder-times", Object.fromEntries(Object.entries(times).filter(([id]) => id in kept)));
}
