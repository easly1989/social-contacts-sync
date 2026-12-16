import { nextTick, ref } from "vue";

import { isDesktop } from "./settings";

/** What the page's one live region says (AppShell): the start and the end of a long wait, never each step of it. */
export const announcement = ref("");
export function announce(text: string): void {
  announcement.value = "";
  void nextTick(() => (announcement.value = text));
}

/**
 * Desktop: a system notification when something long ends while the window isn't in front (a sync, an undo).
 * Electron grants notifications to the page without asking; the web version never gets here: its page is the only place to look.
 * Every browser gets the same words in the live region, unless the page already shows them as text (`speak` false).
 */
export async function notifyDone(title: string, body: string, speak = true): Promise<void> {
  if (speak) announce(`${title}. ${body}`);
  if (!isDesktop.value || typeof Notification === "undefined" || document.hasFocus()) return;
  try {
    const permission = Notification.permission === "default" ? await Notification.requestPermission() : Notification.permission;
    if (permission !== "granted") return;
    const notification = new Notification(title, { body });
    notification.onclick = () => window.focus();
  } catch {
    // No notifications here: the page shows the result when it is looked at.
  }
}
