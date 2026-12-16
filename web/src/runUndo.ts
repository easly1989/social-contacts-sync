import { ref } from "vue";

import { api, ApiError } from "./api";
import { i18n } from "./i18n";
import { announce, notifyDone } from "./notify";
import { ContactResult, RunRecord } from "../../interfaces/api";

/*
  Undoing a whole run (issue #121), kept outside the pages: the server goes on at Google's pace
  whatever page is open, and the Dashboard, the sync summary and the report all show the same count.
*/

/** What an undo of the whole run still puts back: the server skips a replaced photo it has no earlier photo for, and a photo marked as kept. */
export const undoable = (r: ContactResult): boolean =>
  (r.outcome === "added" || r.outcome === "replaced" || r.outcome === "linked") && !r.undone && !r.undoKept && (r.outcome !== "replaced" || Boolean(r.hasPrevious));

/** `record`: the run as the last poll read it, so the pages showing it don't ask again. */
export const runUndo = ref<{ runId: string; done: number; total: number; startedAt: number; record: RunRecord }>();

/** How many changes the last undo of a run left (it failed, or it stopped moving): the pages say so until the next try. */
export const runUndoShort = ref<{ runId: string; count: number }>();

const pollEvery = 1500;
/** Polls without a new entry undone before it gives up following: 30 seconds. */
const stallAfter = 20;

/** Starts the undo and follows it until every entry is undone or it stops moving. Resolves with what to tell the user when it didn't start. */
export async function undoWholeRun(record: RunRecord): Promise<string | undefined> {
  const total = record.results.filter(undoable).length;
  if (runUndo.value || !total) return undefined;
  try {
    await api.undo(record.id);
  } catch (e) {
    return i18n.global.t(e instanceof ApiError && e.status === 409 ? "inbox.busy" : "lastSync.undoFailed");
  }
  const startedAt = Date.now();
  runUndoShort.value = undefined;
  runUndo.value = { runId: record.id, done: 0, total, startedAt, record };
  announce(i18n.global.t("wait.undoing"));
  void follow(record.id, total, startedAt);
  return undefined;
}

async function follow(runId: string, total: number, startedAt: number): Promise<void> {
  let done = 0;
  let pending = total;
  let stalled = 0;
  // Entries the server marked as failed are handled for now: the loop ends when nothing else is left to try.
  while (pending > 0 && stalled < stallAfter) {
    await new Promise((resolve) => setTimeout(resolve, pollEvery));
    const fresh = await api.run(runId).catch(() => undefined);
    if (fresh) {
      const left = fresh.results.filter(undoable);
      pending = left.filter((r) => !r.undoFailed).length;
      const now = Math.max(0, total - left.length);
      stalled = now > done || pending === 0 ? 0 : stalled + 1;
      done = now;
      runUndo.value = { runId, done, total, startedAt, record: fresh };
    } else stalled++;
  }
  const short = total - done;
  if (short > 0) runUndoShort.value = { runId, count: short };
  runUndo.value = undefined;
  const t = i18n.global.t;
  void notifyDone(t(short > 0 ? "notify.undoIncomplete" : "notify.undoDone"), t("notify.undoBody", { done, total }));
}
