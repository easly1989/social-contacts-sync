import { isDesktop } from "./settings";

/**
 * Desktop: a system notification when something long ends while the window isn't in front (a sync, an undo).
 * Electron grants notifications to the page without asking; the web version never gets here: its page is the only place to look.
 */
export async function notifyDone(title: string, body: string): Promise<void> {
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
