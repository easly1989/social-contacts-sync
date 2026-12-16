import test from "node:test";
import assert from "node:assert/strict";
import { fork, ChildProcess } from "child_process";
import http from "http";
import crypto from "crypto";
import fs from "fs";
import { AddressInfo } from "net";
import os from "os";
import path from "path";

import { encrypt } from "./secretStore";

// Boots the real server in desktop mode in a child process.
async function startDesktopServer(env: NodeJS.ProcessEnv): Promise<{ base: string; child: ChildProcess }> {
  const child = fork(path.join(__dirname, "..", "main.ts"), [], {
    execArgv: ["--require", "ts-node/register/transpile-only"],
    env: { ...process.env, SCS_DESKTOP: "1", HOST: "127.0.0.1", PORT: "0", GOOGLE_CLIENT_ID: "", GOOGLE_CLIENT_SECRET: "", ...env },
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  const port = await new Promise<number>((resolve, reject) => {
    let output = "";
    child.stdout!.on("data", (chunk) => {
      output += chunk;
      const match = /Listening on 127\.0\.0\.1:(\d+)/.exec(output);
      if (match) resolve(Number(match[1]));
    });
    child.on("exit", (code) => reject(new Error(`server exited (${code}): ${output}`)));
  });
  return { base: `http://127.0.0.1:${port}/api`, child };
}

test("desktop mode", async (t) => {
  // Stands in for Google's token endpoint: accepts any client.
  const google = http.createServer((_req, res) => {
    res.writeHead(400, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "invalid_grant" }));
  });
  await new Promise<void>((resolve) => google.listen(0, "127.0.0.1", resolve));
  const tokenEndpoint = `http://127.0.0.1:${(google.address() as AddressInfo).port}/token`;

  const { base, child } = await startDesktopServer({ SCS_GOOGLE_TOKEN_ENDPOINT: tokenEndpoint });
  t.after(() => {
    child.kill();
    google.close();
  });

  await t.test("status reports desktop mode and missing credentials", async () => {
    const status = (await (await fetch(`${base}/status`)).json()) as { desktop: boolean; googleConfigured: boolean };
    assert.equal(status.desktop, true);
    assert.equal(status.googleConfigured, false);
  });

  await t.test("cross-site requests are refused", async () => {
    const response = await fetch(`${base}/status`, { headers: { "Sec-Fetch-Site": "cross-site" } });
    assert.equal(response.status, 403);
  });

  await t.test("the OAuth callback stays reachable from Google", async () => {
    const response = await fetch(`${base}/google_callback?state=unknown`, {
      headers: { "Sec-Fetch-Site": "cross-site" },
      redirect: "manual",
    });
    // The browser gets a page, never the app.
    assert.equal(response.status, 200);
    assert.match(await response.text(), /Google sign-in didn't complete/);
  });

  await t.test("credentials must be sent as JSON", async () => {
    const response = await fetch(`${base}/desktop/google_credentials`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "clientId=a",
    });
    assert.equal(response.status, 415);
  });

  await t.test("malformed credentials are explained", async () => {
    const response = await fetch(`${base}/desktop/google_credentials`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ json: JSON.stringify({ web: {} }) }),
    });
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error: "wrong_client_type" });
  });

  await t.test("verified credentials are handed to the desktop app to save", async () => {
    // Outside Electron there is no desktop app to save them.
    const response = await fetch(`${base}/desktop/google_credentials`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ clientId: "1-abc.apps.googleusercontent.com", clientSecret: "s" }),
    });
    assert.deepEqual(await response.json(), { error: "save_failed" });
  });

  await t.test("starting a sign-in with a return path redirects to Google", async () => {
    const response = await fetch(`${base}/google_auth_start?return=/setup/signin`, { redirect: "manual" });
    assert.equal(response.status, 302);
    assert.match(response.headers.get("location") ?? "", /^https:\/\/accounts\.google\.com\//);
  });
});

test("desktop mode keeps the Google sign-in across restarts", async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "scs-session-"));
  const key = crypto.randomBytes(32);
  fs.writeFileSync(
    path.join(dataDir, "google-token.enc"),
    encrypt({ refresh_token: "1//saved", access_token: "ya29.saved", expiry_date: Date.now() + 3600_000 }, key)
  );

  const { base, child } = await startDesktopServer({
    SCS_DATA_DIR: dataDir,
    SCS_DATA_KEY: key.toString("base64"),
    GOOGLE_CLIENT_ID: "1-abc.apps.googleusercontent.com",
    GOOGLE_CLIENT_SECRET: "s",
  });
  t.after(() => child.kill());
  const status = async () => (await (await fetch(`${base}/status`)).json()) as Record<string, unknown>;

  await t.test("a saved token signs the app in at start", async () => {
    const s = await status();
    assert.equal(s.googleConnected, true);
    assert.equal(s.whatsappSaved, false);
  });

  await t.test("signing out forgets the saved token", async () => {
    const response = await fetch(`${base}/desktop/google_sign_out`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    assert.deepEqual(await response.json(), { ok: true });
    assert.equal((await status()).googleConnected, false);
    assert.equal(fs.existsSync(path.join(dataDir, "google-token.enc")), false);
  });
});

test("desktop mode: a sign-in Google no longer accepts is forgotten, without going back to the wizard", async (t) => {
  // Google answers the refresh with invalid_grant, as after 7 days in Testing.
  const google = http.createServer((_req, res) => {
    res.writeHead(400, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "invalid_grant", error_description: "Token has been expired or revoked." }));
  });
  await new Promise<void>((resolve) => google.listen(0, "127.0.0.1", resolve));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "scs-expired-"));
  const key = crypto.randomBytes(32);
  fs.writeFileSync(path.join(dataDir, "google-token.enc"), encrypt({ refresh_token: "1//old", access_token: "ya29.old", expiry_date: Date.now() - 1000 }, key));
  // A previous version set the app up: a Google project and a linked source.
  fs.writeFileSync(path.join(dataDir, "setup-done"), "2026-10-01T10:00:00.000Z");

  const { base, child } = await startDesktopServer({
    SCS_DATA_DIR: dataDir,
    SCS_DATA_KEY: key.toString("base64"),
    GOOGLE_CLIENT_ID: "1-abc.apps.googleusercontent.com",
    GOOGLE_CLIENT_SECRET: "s",
    SCS_GOOGLE_TOKEN_ENDPOINT: `http://127.0.0.1:${(google.address() as AddressInfo).port}/token`,
  });
  t.after(() => {
    child.kill();
    google.close();
  });
  const status = (await (await fetch(`${base}/status`)).json()) as Record<string, unknown>;
  assert.equal(status.googleConnected, false);
  assert.equal(status.googleExpired, true);
  assert.equal(status.setupDone, true);
  assert.equal(fs.existsSync(path.join(dataDir, "google-token.enc")), false);
});

test("desktop mode: Settings talk to the desktop app", async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "scs-settings-"));
  const key = crypto.randomBytes(32);
  const tokenFile = path.join(dataDir, "google-token.enc");
  fs.writeFileSync(tokenFile, encrypt({ refresh_token: "1//saved", access_token: "ya29.saved", expiry_date: Date.now() + 3600_000 }, key));

  const { base, child } = await startDesktopServer({
    SCS_DESKTOP_IPC: "1",
    SCS_DATA_DIR: dataDir,
    SCS_DATA_KEY: key.toString("base64"),
    GOOGLE_CLIENT_ID: "1-abc.apps.googleusercontent.com",
    GOOGLE_CLIENT_SECRET: "s",
  });
  t.after(() => child.kill());

  // Plays the Electron main process.
  const requests: { request: string; payload: Record<string, unknown> }[] = [];
  child.on("message", (message: { type: string; id: number; request: string; payload: Record<string, unknown> }) => {
    if (message.type !== "request") return;
    requests.push({ request: message.request, payload: message.payload });
    const value = message.request === "info" ? { version: "1.2.3", packageKind: "appimage", dataDir } : undefined;
    child.send({ type: "reply", id: message.id, value });
  });
  const last = () => requests[requests.length - 1];
  const post = (route: string, body: unknown) =>
    fetch(`${base}/desktop/${route}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

  await t.test("info merges the app's details with this server's state", async () => {
    const info = await (await fetch(`${base}/desktop/info`)).json();
    assert.deepEqual(info, { version: "1.2.3", packageKind: "appimage", dataDir, rememberSignIns: true, history: { runs: 0, bytes: 0 } });
  });

  await t.test("turning Remember sign-ins off saves the choice and deletes the saved sign-in", async () => {
    assert.deepEqual(await (await post("remember_sign_ins", { enabled: false })).json(), { ok: true, rememberSignIns: false });
    assert.deepEqual(last(), { request: "save-config", payload: { values: { REMEMBER_SIGN_INS: "false" } } });
    assert.equal(fs.existsSync(tokenFile), false);
    // Still signed in until the app closes.
    assert.equal(((await (await fetch(`${base}/status`)).json()) as { googleConnected: boolean }).googleConnected, true);
  });

  await t.test("turning it back on saves the current sign-in", async () => {
    assert.deepEqual(await (await post("remember_sign_ins", { enabled: true })).json(), { ok: true, rememberSignIns: true });
    assert.equal(fs.existsSync(tokenFile), true);
    assert.equal((await post("remember_sign_ins", {})).status, 400);
  });

  await t.test("open only names the data folder or the settings file", async () => {
    await post("open", { target: "/etc" });
    assert.deepEqual(last(), { request: "open", payload: { target: "data" } });
    await post("open", { target: "config" });
    assert.deepEqual(last(), { request: "open", payload: { target: "config" } });
  });

  await t.test("deleting all data needs a confirmation, then signs out and asks the app", async () => {
    assert.equal((await post("delete_all_data", {})).status, 400);
    assert.deepEqual(await (await post("delete_all_data", { confirm: true })).json(), { ok: true });
    assert.equal(last().request, "delete-data");
    assert.equal(fs.existsSync(tokenFile), false);
    assert.equal(((await (await fetch(`${base}/status`)).json()) as { googleConnected: boolean }).googleConnected, false);
  });
});

test("desktop mode: with Remember sign-ins off nothing is restored", async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "scs-forget-"));
  const key = crypto.randomBytes(32);
  fs.writeFileSync(path.join(dataDir, "google-token.enc"), encrypt({ refresh_token: "1//saved" }, key));
  fs.mkdirSync(path.join(dataDir, "whatsapp", "session"), { recursive: true });

  const { base, child } = await startDesktopServer({
    SCS_DATA_DIR: dataDir,
    SCS_DATA_KEY: key.toString("base64"),
    REMEMBER_SIGN_INS: "false",
    GOOGLE_CLIENT_ID: "1-abc.apps.googleusercontent.com",
    GOOGLE_CLIENT_SECRET: "s",
  });
  t.after(() => child.kill());

  const status = (await (await fetch(`${base}/status`)).json()) as Record<string, unknown>;
  assert.equal(status.googleConnected, false);
  assert.equal(status.whatsappSaved, false);
  assert.equal(fs.existsSync(path.join(dataDir, "google-token.enc")), false);
  assert.equal(fs.existsSync(path.join(dataDir, "whatsapp")), false);
});

test("desktop sign-in finishes in the app window, not in the browser", async (t) => {
  // Google's token endpoint, answering the code exchange.
  const google = http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ access_token: "access", refresh_token: "refresh", expires_in: 3600, token_type: "Bearer" }));
  });
  await new Promise<void>((resolve) => google.listen(0, "127.0.0.1", resolve));
  const { base, child } = await startDesktopServer({
    GOOGLE_CLIENT_ID: "1-abc.apps.googleusercontent.com",
    GOOGLE_CLIENT_SECRET: "secret",
    SCS_GOOGLE_TOKEN_ENDPOINT: `http://127.0.0.1:${(google.address() as AddressInfo).port}/token`,
  });
  t.after(() => {
    child.kill();
    google.close();
  });

  const start = await fetch(`${base}/google_auth_start?return=${encodeURIComponent("/setup/signin?connected=1")}`, { redirect: "manual" });
  const state = new URL(start.headers.get("location")!).searchParams.get("state");
  // The system browser shares the app's only session, which used to send the
  // browser on to the setup wizard instead of the app window.
  const callback = await fetch(`${base}/google_callback?code=the-code&state=${state}`, { headers: { "Sec-Fetch-Site": "cross-site" }, redirect: "manual" });
  assert.equal(callback.status, 200);
  assert.match(await callback.text(), /Signed in to Google/);

  const status = (await (await fetch(`${base}/status`)).json()) as { googleConnected: boolean };
  assert.equal(status.googleConnected, true);
});

test("desktop sign-in without the Contacts permission is refused and not saved", async (t) => {
  // Google's consent screen let the user untick Contacts: the grant names only the profile scopes.
  const google = http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ access_token: "access", refresh_token: "refresh", expires_in: 3600, token_type: "Bearer", scope: "openid email profile" }));
  });
  await new Promise<void>((resolve) => google.listen(0, "127.0.0.1", resolve));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "scs-noscope-"));
  const { base, child } = await startDesktopServer({
    SCS_DATA_DIR: dataDir,
    SCS_DATA_KEY: crypto.randomBytes(32).toString("base64"),
    GOOGLE_CLIENT_ID: "1-abc.apps.googleusercontent.com",
    GOOGLE_CLIENT_SECRET: "secret",
    SCS_GOOGLE_TOKEN_ENDPOINT: `http://127.0.0.1:${(google.address() as AddressInfo).port}/token`,
  });
  t.after(() => {
    child.kill();
    google.close();
  });

  const start = await fetch(`${base}/google_auth_start`, { redirect: "manual" });
  const state = new URL(start.headers.get("location")!).searchParams.get("state");
  const callback = await fetch(`${base}/google_callback?code=the-code&state=${state}`, { headers: { "Sec-Fetch-Site": "cross-site" }, redirect: "manual" });
  assert.match(await callback.text(), /Contacts access wasn&#39;t granted|Contacts access wasn't granted/);

  const status = (await (await fetch(`${base}/status`)).json()) as Record<string, unknown>;
  assert.equal(status.googleConnected, false);
  assert.equal(status.googleNoContacts, true);
  assert.equal(fs.existsSync(path.join(dataDir, "google-token.enc")), false);
});

test("desktop mode: a saved sign-in without the Contacts permission is forgotten at start", async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "scs-savednoscope-"));
  const key = crypto.randomBytes(32);
  const tokenFile = path.join(dataDir, "google-token.enc");
  fs.writeFileSync(tokenFile, encrypt({ refresh_token: "1//saved", access_token: "ya29.saved", expiry_date: Date.now() + 3600_000, scope: "openid email profile" }, key));

  const { base, child } = await startDesktopServer({
    SCS_DATA_DIR: dataDir,
    SCS_DATA_KEY: key.toString("base64"),
    GOOGLE_CLIENT_ID: "1-abc.apps.googleusercontent.com",
    GOOGLE_CLIENT_SECRET: "s",
  });
  t.after(() => child.kill());

  const status = (await (await fetch(`${base}/status`)).json()) as Record<string, unknown>;
  assert.equal(status.googleConnected, false);
  assert.equal(status.googleNoContacts, true);
  assert.equal(fs.existsSync(tokenFile), false);
});
