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

/** What an undo of the whole run will do, in the numbers the strip, the dialog, the button and the counter share. */
export function undoSummary(record: RunRecord): { count: number; added: number; restored: number; links: number; cant: number } {
  const left = record.results.filter(undoable);
  return {
    count: left.length,
    added: left.filter((r) => r.outcome === "added").length,
    restored: left.filter((r) => r.outcome === "replaced").length,
    links: left.reduce((n, r) => n + (r.addedLink ? 1 : 0) + (r.profiles ?? []).filter((x) => x.added).length, 0),
    // A replaced photo the run has no earlier photo of can't be put back.
    cant: record.results.filter((r) => r.outcome === "replaced" && !r.undone && !r.undoKept && !r.hasPrevious).length,
  };
}

/** "5 undone, 2 left as they are because you kept them or set them by hand after the sync": what an undo did when some photos are kept or were set by hand since. */
export function keptSummary(done: number, kept: number): string {
  const { t } = i18n.global;
  return `${t("lastSync.undoneN", { count: done }, done)}, ${t("lastSync.keptN", { count: kept }, kept)}`;
}

/** `record`: the run as the last poll read it, so the pages showing it don't ask again. */
export const runUndo = ref<{ runId: string; done: number; total: number; startedAt: number; record: RunRecord }>();

/** How many changes the last undo of a run left (it failed, or it stopped moving): the pages say so until the next try. */
export const runUndoShort = ref<{ runId: string; count: number; stalled?: { done: number; total: number } }>();

/** What the pages say when the last undo of a run left changes: some failed, or it stopped moving and may still be going. */
export function undoShortText(short: { count: number; stalled?: { done: number; total: number } }): string {
  const { t } = i18n.global;
  return short.stalled ? t("lastSync.undoStill", short.stalled) : t("lastSync.undoCouldNot", { count: short.count }, short.count);
}

const pollEvery = 1500;
/** Polls without a new entry undone before it gives up following: 30 seconds. */
const stallAfter = 20;

/** Starts the undo and follows it until every entry is undone or it stops moving. Resolves with what to tell the user when it didn't start (`busy`: something else is writing, not a failure). */
export async function undoWholeRun(record: RunRecord): Promise<{ message: string; busy: boolean } | undefined> {
  const total = record.results.filter(undoable).length;
  if (runUndo.value || !total) return undefined;
  try {
    await api.undo(record.id);
  } catch (e) {
    const busy = e instanceof ApiError && e.status === 409;
    return { message: i18n.global.t(busy ? "lastSync.blockedUnknown" : "lastSync.undoFailed"), busy };
  }
  const startedAt = Date.now();
  runUndoShort.value = undefined;
  runUndo.value = { runId: record.id, done: 0, total, startedAt, record };
  announce(i18n.global.t("wait.undoing"));
  void follow(record.id, total, startedAt, record.results.filter((r) => r.undoKept).length);
  return undefined;
}

async function follow(runId: string, total: number, startedAt: number, keptBefore: number): Promise<void> {
  let done = 0;
  let kept = 0;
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
      kept = fresh.results.filter((r) => r.undoKept).length - keptBefore;
      runUndo.value = { runId, done, total, startedAt, record: fresh };
    } else stalled++;
  }
  const short = total - done;
  // Nothing left to try but changes short: they failed. Still something to try after a stall: it may be going on.
  const unfinished = pending > 0;
  if (short > 0) runUndoShort.value = { runId, count: short, stalled: unfinished ? { done, total } : undefined };
  runUndo.value = undefined;
  const t = i18n.global.t;
  void notifyDone(t(unfinished ? "notify.undoStill" : short > 0 ? "notify.undoIncomplete" : "notify.undoDone"), kept > 0 ? keptSummary(done - kept, kept) : t("notify.undoBody", { done, total }));
}
