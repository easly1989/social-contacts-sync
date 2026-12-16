import {
  Client,
  Contact,
  LocalAuth,
  MessageMedia,
  RemoteWebCacheOptions,
} from "whatsapp-web.js";

import { sendEvent } from "./ws";
import { Base64 } from "./types";
import { EventType } from "../../interfaces/api";
import { deleteFromCache, getFromCache, setInCache } from "./cache";
import { desktopMode } from "./desktop";
import { hasSavedWhatsAppSession, resetWhatsAppSession, whatsappDataPath } from "./desktopSession";
import { verifyPurchaseWAId } from "./payments";
import { toE164Digits } from "./phone";

const wwebVersion = "2.2407.3";
const clientOptions = {
  puppeteer: {
    // CHROME_PATH lets the desktop app pick an installed Chrome/Edge/Chromium.
    executablePath:
      process.env.CHROME_PATH ||
      (process.env.RUNNING_IN_DOCKER === "true"
        ? "/usr/bin/chromium-browser"
        : undefined),
    args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-gpu"],
  },
  webVersionCache: {
    type: "remote",
    remotePath: `https://raw.githubusercontent.com/wppconnect-team/wa-version/main/html/${wwebVersion}.html`,
  } as RemoteWebCacheOptions,
};

/**
 * WhatsApp Web loaded but never reached a state: with a saved link this is what
 * a link the phone has dropped looks like (after a long pause, say), not a network error.
 */
export function isStartTimeout(e: unknown): boolean {
  return e === "auth timeout" || (e instanceof Error && e.name === "TimeoutError");
}

async function whatsappReachable(): Promise<boolean> {
  try {
    await fetch("https://web.whatsapp.com/", { method: "HEAD", signal: AbortSignal.timeout(5000) });
    return true;
  } catch {
    return false;
  }
}

/**
 * `attempt`: a saved link that times out is started again, and when that times
 * out too it is deleted and started once more, so the page gets a QR code
 * instead of waiting for ever.
 */
export function initWhatsApp(id: string, attempt = 0): Client {
  // The desktop app keeps the linked-device session between runs.
  const dataPath = whatsappDataPath();
  const client = new Client({ ...clientOptions, ...(dataPath ? { authStrategy: new LocalAuth({ dataPath }) } : {}) });

  client.on("qr", (qr: string) => {
    // Kept so a page opened later can show the current code.
    setInCache(id, "whatsapp_qr", qr);
    let ws = getFromCache(id, "ws");
    sendEvent(ws, EventType.WhatsAppQR, qr);
  });

  client.on("loading_screen", async () => {
    // Scanned: the code is spent, a page opened now must not show it.
    deleteFromCache(id, "whatsapp_qr");
    let ws = getFromCache(id, "ws");
    sendEvent(ws, EventType.WhatsAppConnecting);
  });

  client.on("ready", async () => {
    deleteFromCache(id, "whatsapp_qr");
    let ws = getFromCache(id, "ws");
    const email = getFromCache(id, "email");

    let verified: boolean;
    try {
      verified = await verifyPurchaseWAId(email, client.info.wid.user);
    } catch (e) {
      console.error("Purchase verification failed during WhatsApp authorization:",
        e instanceof Error ? e.message : "Unknown error");
      deleteFromCache(id, "whatsapp");
      deleteFromCache(id, "purchased");
      await client.destroy().catch(() => {});
      sendEvent(ws, EventType.Redirect, "/contribute?show_error=verification");
      return;
    }

    if (verified) {
      // The web flow moves on to Google. The desktop app's pages watch the
      // status themselves: a redirect would pull the window out of the app
      // each time a saved link reconnects at start.
      if (!desktopMode) sendEvent(ws, EventType.Redirect, "/gauth");
    } else {
      deleteFromCache(id, "whatsapp");
      deleteFromCache(id, "purchased");
      try {
        await client.destroy();
      } catch (e) { }
      sendEvent(ws, EventType.Redirect, "/contribute?show_error=true");
    }
  });

  client.on("auth_failure", (msg) => { });

  client.initialize().catch(async (e: unknown) => {
    // E.g. no usable browser: tell the page instead of leaving it waiting.
    console.error("WhatsApp Web failed to start:", e);
    // Offline is not a dropped link: keep the saved one then.
    if (attempt < 2 && isStartTimeout(e) && hasSavedWhatsAppSession() && getFromCache(id, "whatsapp") === client && (await whatsappReachable())) {
      // The browser must be gone before its profile folder can be deleted.
      await Promise.race([client.destroy().catch(() => undefined), new Promise((resolve) => setTimeout(resolve, 5000).unref?.())]);
      // Unlinked meanwhile: leave it unlinked.
      if (getFromCache(id, "whatsapp") === client) {
        try {
          // The first timeout may be a slow network: only the second one deletes the link.
          if (attempt === 1) resetWhatsAppSession();
          setInCache(id, "whatsapp", initWhatsApp(id, attempt + 1));
          return;
        } catch (resetError) {
          console.error("Could not delete the saved WhatsApp link:", resetError);
        }
      } else return;
    }
    if (getFromCache(id, "whatsapp") === client) deleteFromCache(id, "whatsapp");
    deleteFromCache(id, "whatsapp_qr");
    sendEvent(getFromCache(id, "ws"), EventType.WhatsAppError, e instanceof Error ? e.message : String(e));
  });
  return client;
}

export async function loadContacts(
  client: Client
): Promise<Map<string, string>> {
  const contacts: Contact[] = await client.getContacts();

  const contactsMap: Map<string, string> = new Map();
  contacts.forEach((contact) => {
    if (!contact.id.user || !contact.id._serialized) return;

    // Key by the raw WhatsApp user id (international digits, no `+`) and, when
    // parseable, its normalized E.164 form. Indexing both lets a legacy-format
    // WhatsApp number and a canonical Google number meet in the middle.
    contactsMap.set(contact.id.user, contact.id._serialized);
    const normalized = toE164Digits("+" + contact.id.user);
    if (normalized) contactsMap.set(normalized, contact.id._serialized);
    // A contact known by its private id (…@lid) can still carry its number.
    const number = contact.number && contact.number !== contact.id.user ? toE164Digits("+" + contact.number) : undefined;
    if (number && !contactsMap.has(number)) contactsMap.set(number, contact.id._serialized);
  });

  return contactsMap;
}

/**
 * Resolve a contact's profile-picture URL.
 *
 * whatsapp-web.js's `client.getProfilePicUrl()` passes an internal *chat* to
 * WhatsApp's `requestProfilePicFromServer`. For a contact you have no open chat
 * with — the majority of an address book — that chat is `null`, and the bridge
 * throws while reading it, so the vast majority of contacts fail to resolve.
 *
 * Instead we resolve a proper Contact model (which every address-book contact
 * has) and pass that, falling back to a chat and finally the raw wid. Returns
 * the URL, `null` when the contact has no picture (or it's hidden by privacy),
 * or `null` if none of the strategies could resolve it.
 */
async function resolveProfilePicUrl(
  client: Client,
  contactId: string
): Promise<string | null> {
  return await (client as any).pupPage.evaluate(async (contactId: string) => {
    const req = (globalThis as any).require;
    const bridge = req("WAWebContactProfilePicThumbBridge");
    const collections = req("WAWebCollections");
    const wid = req("WAWebWidFactory").createWid(contactId);

    // undefined => strategy unusable, try the next one.
    // null       => resolved, but there is no picture (stop).
    // string     => the picture URL (stop).
    const attempt = async (target: any): Promise<string | null | undefined> => {
      if (!target) return undefined;
      try {
        const pic = await bridge.requestProfilePicFromServer(target);
        return pic && pic.eurl ? pic.eurl : null;
      } catch (e: any) {
        if (e && e.name === "ServerStatusCodeError") return null; // no picture / hidden
        return undefined; // unusable target — fall through to the next strategy
      }
    };

    let result = await attempt(collections.Contact.get(wid));
    if (result === undefined) result = await attempt(collections.Chat.get(wid));
    if (result === undefined) result = await attempt(wid);
    return result ?? null;
  }, contactId);
}

export async function downloadFile(
  client: Client,
  whatsappId: string
): Promise<Base64 | null> {
  let photoUrl: string | null;
  try {
    photoUrl = await resolveProfilePicUrl(client, whatsappId);
  } catch (e) {
    console.error(`Failed to resolve profile picture for ${whatsappId}:`, (e as Error)?.message);
    return null;
  }
  if (!photoUrl) return null;

  // Guard the download: a single malformed/expired URL must not throw out of
  // the un-awaited initSync and abort the whole run.
  try {
    const image = await MessageMedia.fromUrl(photoUrl);
    return image.data;
  } catch (e) {
    console.error(`Failed to download profile picture for ${whatsappId}:`, (e as Error)?.message);
    return null;
  }
}
