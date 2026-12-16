import fs from "fs";
import path from "path";

import { deleteFromCache, getFromCache, setInCache } from "./cache";
import { desktopMode } from "./desktop";
import { lacksContactsAccess, OAuth2Client, oauth2ClientFromTokens } from "./gapi";
import { deleteSecret, readSecret, secretStoreAvailable, writeSecret } from "./secretStore";

/*
  Keeps the desktop app's single user signed in across restarts: Google
  tokens are saved encrypted (secretStore) and WhatsApp keeps its linked-
  device session in the data folder (whatsapp-web.js LocalAuth).
*/

/** The desktop app has one user, so it uses one fixed session ID. */
export const desktopSessionId = "desktop";

const googleTokenFile = "google-token";

/** "Remember sign-ins" in Settings (REMEMBER_SIGN_INS in config.env), on by default. */
export function rememberSignIns(): boolean {
  return process.env.REMEMBER_SIGN_INS !== "false";
}

function canSave(): boolean {
  return desktopMode && secretStoreAvailable() && rememberSignIns();
}

/** Saves the tokens now and whenever Google refreshes them. */
export function persistGoogleAuth(client: OAuth2Client): void {
  if (!desktopMode) return;
  if (canSave()) writeSecret(googleTokenFile, client.credentials);
  client.on("tokens", (tokens) => {
    // Refreshes usually omit the refresh token: keep the saved one.
    if (canSave()) writeSecret(googleTokenFile, { ...readSecret<object>(googleTokenFile), ...client.credentials, ...tokens });
  });
}

/**
 * Applies a new "Remember sign-ins" choice: turning it off deletes the saved
 * Google sign-in (WhatsApp's session goes at the next start, as the running
 * client still uses it); turning it on saves the current Google sign-in.
 */
export function setRememberSignIns(sessionId: string, enabled: boolean): void {
  process.env.REMEMBER_SIGN_INS = String(enabled);
  if (!enabled) return deleteSecret(googleTokenFile);
  const client: OAuth2Client | undefined = getFromCache(sessionId, "gauth");
  if (client && canSave()) writeSecret(googleTokenFile, client.credentials);
}

export function restoreGoogleAuth(): OAuth2Client | undefined {
  const tokens = readSecret<{ refresh_token?: string; scope?: string }>(googleTokenFile);
  if (!tokens?.refresh_token) return undefined;
  if (lacksContactsAccess(tokens.scope)) {
    // Saved by a version that kept a sign-in without the Contacts permission: ask again.
    forgetSavedGoogleAuth();
    setInCache(desktopSessionId, "google_no_contacts", true);
    return undefined;
  }
  const client = oauth2ClientFromTokens(tokens);
  persistGoogleAuth(client);
  return client;
}

/** Deletes the saved Google sign-in (Google no longer accepts it). */
export function forgetSavedGoogleAuth(): void {
  if (desktopMode) deleteSecret(googleTokenFile);
}

export async function signOutGoogle(sessionId: string): Promise<void> {
  const client: OAuth2Client | undefined = getFromCache(sessionId, "gauth");
  deleteFromCache(sessionId, "gauth");
  deleteFromCache(sessionId, "google_no_contacts");
  deleteSecret(googleTokenFile);
  // Best effort: also invalidate the token at Google.
  await client?.revokeCredentials().catch(() => undefined);
}

/** Folder for whatsapp-web.js's LocalAuth, or undefined outside the desktop app. */
export function whatsappDataPath(): string | undefined {
  if (!desktopMode || !process.env.SCS_DATA_DIR) return undefined;
  return path.join(process.env.SCS_DATA_DIR, "whatsapp");
}

/** Deletes the saved WhatsApp link (the phone no longer accepts it, or the user unlinked). */
export function resetWhatsAppSession(): void {
  const dir = whatsappDataPath();
  // Chrome may take a moment to let go of its profile on Windows.
  if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

/** A linked-device session saved by a previous run. */
export function hasSavedWhatsAppSession(): boolean {
  const dir = whatsappDataPath();
  return Boolean(dir && fs.existsSync(path.join(dir, "session")));
}

function setupFile(): string | undefined {
  return desktopMode && process.env.SCS_DATA_DIR ? path.join(process.env.SCS_DATA_DIR, "setup-done") : undefined;
}

/**
 * The first-run wizard was finished: from then on signing in again and
 * linking sources happen inside the app. Earlier versions didn't record
 * it, so a Google project with a source linked counts as set up too.
 */
export function setupDone(state: { googleConfigured: boolean; sourceLinked: boolean }): boolean {
  const file = setupFile();
  if (!file) return false;
  if (fs.existsSync(file)) return true;
  if (!state.googleConfigured || !state.sourceLinked) return false;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, new Date().toISOString());
  return true;
}

/** "Delete all data": the next start is a first run again. */
export function forgetSetup(): void {
  const file = setupFile();
  if (file) fs.rmSync(file, { force: true });
}

/** Called once at startup in desktop mode. */
export function restoreDesktopSession(startWhatsApp: (sessionId: string) => unknown): void {
  if (!rememberSignIns()) {
    deleteSecret(googleTokenFile);
    const dir = whatsappDataPath();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    return;
  }
  const gAuth = restoreGoogleAuth();
  if (gAuth) setInCache(desktopSessionId, "gauth", gAuth);
  if (hasSavedWhatsAppSession()) setInCache(desktopSessionId, "whatsapp", startWhatsApp(desktopSessionId));
}
