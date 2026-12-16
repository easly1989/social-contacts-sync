import { ref } from "vue";

import { api } from "./api";
import { i18n } from "./i18n";
import { announce, notifyDone } from "./notify";

/** A clean-up action being undone (issue #121): kept outside the pages, so History and Clean up show the same count. `total` 0: not known yet. */
export const cleanupUndo = ref<{ actionId: string; done: number; total: number; startedAt: number }>();

/**
 * Undoes a clean-up action. A big batch is undone a few groups a request: the count moves with each answer.
 * `groups`: how many the batch holds, when the page knows, so the count shows before the first answer.
 */
export async function undoCleanupAction(actionId: string, groups = 0): Promise<void> {
  if (cleanupUndo.value) return;
  const startedAt = Date.now();
  cleanupUndo.value = { actionId, done: 0, total: groups, startedAt };
  announce(i18n.global.t("wait.undoing"));
  try {
    await api.undoCleanup(actionId, (done, total) => (cleanupUndo.value = { actionId, done, total, startedAt }));
    void notifyDone(i18n.global.t("notify.cleanupUndone"), i18n.global.t("notify.cleanupBody"));
  } finally {
    cleanupUndo.value = undefined;
  }
}
