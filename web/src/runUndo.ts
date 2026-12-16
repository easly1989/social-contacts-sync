import { ref } from "vue";

import { api, ApiError } from "./api";
import { i18n } from "./i18n";
import { notifyDone } from "./notify";
import { ContactResult, RunRecord } from "../../interfaces/api";

/*
  Undoing a whole run (issue #121), kept outside the pages: the server goes on at Google's pace
  whatever page is open, and the Dashboard, the sync summary and the report all show the same count.
*/

/** What an undo of the whole run still puts back: the server skips a replaced photo it has no earlier photo for. */
export const undoable = (r: ContactResult): boolean => (r.outcome === "added" || r.outcome === "replaced" || r.outcome === "linked") && !r.undone && (r.outcome !== "replaced" || Boolean(r.hasPrevious));

/** `record`: the run as the last poll read it, so the pages showing it don't ask again. */
export const runUndo = ref<{ runId: string; done: number; total: number; startedAt: number; record: RunRecord }>();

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
  runUndo.value = { runId: record.id, done: 0, total, startedAt, record };
  void follow(record.id, total, startedAt);
  return undefined;
}

async function follow(runId: string, total: number, startedAt: number): Promise<void> {
  let done = 0;
  let stalled = 0;
  while (done < total && stalled < stallAfter) {
    await new Promise((resolve) => setTimeout(resolve, pollEvery));
    const fresh = await api.run(runId).catch(() => undefined);
    const now = fresh ? Math.max(0, total - fresh.results.filter(undoable).length) : done;
    stalled = now > done ? 0 : stalled + 1;
    done = now;
    if (fresh) runUndo.value = { runId, done, total, startedAt, record: fresh };
  }
  runUndo.value = undefined;
  void notifyDone(i18n.global.t("notify.undoDone"), i18n.global.t("notify.undoBody", { done, total }));
}
