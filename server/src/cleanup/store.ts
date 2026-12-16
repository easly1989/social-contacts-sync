import fs from "fs";
import path from "path";

import { CleanupActionSummary, CleanupScan } from "../../../interfaces/api";
import { getFromCache, setInCache } from "../cache";
import { Base64 } from "../types";
import { MergeBatchBackup } from "./batch";
import { EditBackup } from "./edits";
import { MergeBackup } from "./merge";

/*
  What clean-up keeps between requests: the last scan, the user's choices
  ("Not duplicates", numbers marked as shared), and every merge with its
  backup for undo. The desktop app keeps choices and backups in its data
  folder (backups for 90 days, like sync runs); the web server per session.
*/

const retentionDays = 90;
const memoryActionsPerSession = 20;

export type CleanupAction =
  | (CleanupActionSummary & { kind: "merge"; backup: MergeBackup })
  | (CleanupActionSummary & { kind: "delete"; backup: MergeBackup })
  | (CleanupActionSummary & { kind: "mergeBatch"; backup: MergeBatchBackup })
  | (CleanupActionSummary & { kind: "keepNumber" | "countryCodes"; backup: EditBackup });

export interface CleanupPrefs {
  ignoredPairs: string[];
  sharedNumbers: string[];
}

function dataDir(): string | undefined {
  return process.env.SCS_DESKTOP === "1" && process.env.SCS_DATA_DIR ? process.env.SCS_DATA_DIR : undefined;
}

function actionsDir(): string | undefined {
  const dir = dataDir();
  return dir ? path.join(dir, "history", "cleanup") : undefined;
}

// The last scan, in memory for both: it is cheap to redo and goes stale.
export function getScan(sessionId: string): CleanupScan | undefined {
  return getFromCache(sessionId, "cleanup_scan");
}

export function setScan(sessionId: string, scan: CleanupScan): void {
  setInCache(sessionId, "cleanup_scan", scan);
}

export function getPrefs(sessionId: string): CleanupPrefs {
  const empty: CleanupPrefs = { ignoredPairs: [], sharedNumbers: [] };
  const dir = dataDir();
  if (!dir) return { ...empty, ...getFromCache(sessionId, "cleanup_prefs") };
  try {
    return { ...empty, ...JSON.parse(fs.readFileSync(path.join(dir, "cleanup.json"), "utf8")) };
  } catch {
    return empty;
  }
}

export function savePrefs(sessionId: string, prefs: CleanupPrefs): void {
  const dir = dataDir();
  if (!dir) return setInCache(sessionId, "cleanup_prefs", prefs);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "cleanup.json");
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(prefs, null, 2));
  fs.renameSync(`${file}.tmp`, file);
}

function summary(action: CleanupAction): CleanupActionSummary {
  const { backup: _backup, ...rest } = action;
  return rest;
}

/**
 * Saves an action; photos are files next to it in the desktop app. A batch keeps each group's
 * backup in its own file, so `group` (the index of the one that changed) saves only that one.
 */
export function saveAction(sessionId: string, action: CleanupAction, group?: number): void {
  const dir = actionsDir();
  if (!dir) {
    const actions = (getFromCache(sessionId, "cleanup_actions") as CleanupAction[] | undefined) ?? [];
    setInCache(sessionId, "cleanup_actions", [action, ...actions.filter((a) => a.id !== action.id)].slice(0, memoryActionsPerSession));
    return;
  }
  const actionDir = path.join(dir, action.id);
  fs.mkdirSync(actionDir, { recursive: true });
  // The photos of a merge backup are files next to the action; a batch has one backup per group.
  const withoutPhotos = (backup: MergeBackup, name: (i: number) => string): MergeBackup => {
    backup.photos.forEach((photo, i) => {
      const file = path.join(actionDir, name(i));
      if (photo && !fs.existsSync(file)) fs.writeFileSync(file, Buffer.from(photo, "base64"));
    });
    return { ...backup, photos: backup.photos.map((p) => (p ? true : null)) as unknown as MergeBackup["photos"] };
  };
  let stored: unknown = action;
  if (action.kind === "merge" || action.kind === "delete") stored = { ...action, backup: withoutPhotos(action.backup, (i) => `photo-${i}.jpg`) };
  else if (action.kind === "mergeBatch") {
    const { merges } = action.backup;
    for (const g of group === undefined ? merges.keys() : [group])
      fs.writeFileSync(path.join(actionDir, `group-${g}.json`), JSON.stringify(withoutPhotos(merges[g], (i) => `photo-${g}-${i}.jpg`)));
    stored = { ...action, backup: { groups: merges.length } };
  }
  fs.writeFileSync(path.join(actionDir, "action.json"), JSON.stringify(stored));
  prune(dir);
}

export function getAction(sessionId: string, id: string): CleanupAction | undefined {
  const dir = actionsDir();
  if (!dir) return ((getFromCache(sessionId, "cleanup_actions") as CleanupAction[] | undefined) ?? []).find((a) => a.id === id);
  if (!/^[\w.-]+$/.test(id)) return undefined;
  try {
    const stored = JSON.parse(fs.readFileSync(path.join(dir, id, "action.json"), "utf8"));
    const withPhotos = (backup: MergeBackup, name: (i: number) => string) => {
      backup.photos = backup.photos.map((has: unknown, i: number): Base64 | null => (has ? fs.readFileSync(path.join(dir, id, name(i))).toString("base64") : null));
    };
    if (stored.kind === "merge" || stored.kind === "delete") withPhotos(stored.backup, (i) => `photo-${i}.jpg`);
    else if (stored.kind === "mergeBatch")
      stored.backup = {
        merges: Array.from({ length: stored.backup.groups as number }, (_, g) => {
          const backup = JSON.parse(fs.readFileSync(path.join(dir, id, `group-${g}.json`), "utf8")) as MergeBackup;
          withPhotos(backup, (i) => `photo-${g}-${i}.jpg`);
          return backup;
        }),
      };
    return stored;
  } catch {
    return undefined;
  }
}

export function listActions(sessionId: string): CleanupActionSummary[] {
  const dir = actionsDir();
  if (!dir) return ((getFromCache(sessionId, "cleanup_actions") as CleanupAction[] | undefined) ?? []).map(summary);
  if (!fs.existsSync(dir)) return [];
  return readActions(dir).sort((a, b) => b.at.localeCompare(a.at));
}

// Pruning reads every action: once a minute is enough, however often a batch saves.
const lastPruned = new Map<string, number>();

function prune(dir: string, now = Date.now()): void {
  if (now - (lastPruned.get(dir) ?? 0) < 60_000) return;
  lastPruned.set(dir, now);
  for (const action of readActions(dir))
    if (now - Date.parse(action.at) > retentionDays * 86_400_000) fs.rmSync(path.join(dir, action.id), { recursive: true, force: true });
}

/** Summaries of the actions saved in `dir`, skipping anything unreadable. */
function readActions(dir: string): CleanupActionSummary[] {
  return fs.readdirSync(dir).flatMap((id) => {
    try {
      return [summary(JSON.parse(fs.readFileSync(path.join(dir, id, "action.json"), "utf8")))];
    } catch {
      return [];
    }
  });
}
