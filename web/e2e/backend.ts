import { mkdirSync } from "fs";
import path from "path";
import { Page, Request, Route, WebSocketRoute, expect } from "@playwright/test";

import { Coverage, LinkedNetworks, PinnedProfiles, ProfileScanState, ProfilesOverview, ProfileSuggestion, Contact, ContactLabel, TelegramState, CleanupActionSummary, CleanupScan, DesktopInfo, EventType, MergeRequest, GoogleAccount, GoogleStats, RunRecord, ScanProgress, SessionStatus, UpdateCheck } from "../../interfaces/api";
import { avatars } from "./avatars";

/** Sync's address book as tests write it: what the review inbox reads (issues #61, #118). */
export type FakeProfiles = ProfilesOverview;

/**
 * A fake backend living in the browser: `/api/*` requests are answered from
 * `status` and the `/api/ws` WebSocket is mocked, so tests can push server
 * events and inspect what the page sends back.
 */
export class FakeBackend {
  status: SessionStatus = {
    whatsappConnected: false,
    googleConnected: false,
    enforcePayments: false,
    purchased: true,
  };
  requests: Request[] = [];
  /** Answer of the desktop credentials endpoint. */
  credentialsResult: { status: number; body: unknown } = { status: 200, body: { ok: true } };
  account: GoogleAccount = { email: "ada@example.com", name: "Ada Lovelace", totalContacts: 1248 };
  stats: GoogleStats = { totalContacts: 1248, withPhoto: 774, updatedAt: "2026-10-03T12:00:00.000Z" };
  /** The Dashboard (issue #85), shaped like its mockup. */
  coverage: Coverage = {
    total: 1248, withPhoto: 774, ready: 190, readySources: ["gravatar", "links", "whatsapp"], noSource: 284,
    toReview: 21, toReviewWithoutPhoto: 12, changed: 4, lastSearch: "2026-10-10T09:00:00.000Z",
    linkedProfiles: 257, linkedContacts: 233, whatsapp: 812,
  };
  runs: RunRecord[] = [];
  undoRequests: { id: string; body: unknown }[] = [];
  /** The server's 409 for an undo while a sync, another undo or a bulk apply runs. */
  undoBusy = false;
  undoPace?: number;
  /** The server accepts the undo and never gets anywhere (it died, Google is out). */
  undoStuck = false;
  /** Contacts whose photo is marked as kept: an undo leaves them as they are. Contacts an undo fails on (Google said no). */
  /** Contacts an undo leaves as they are: kept, or a photo set by hand since the run (issue #127). */
  undoKeptIds: string[] = [];
  undoFailIds: string[] = [];
  private undoQueue: { run: RunRecord; index: number }[] = [];
  desktopInfo: DesktopInfo = {
    version: "1.0.0",
    packageKind: "windows-portable",
    dataDir: "D:\\Apps\\SocialContactsSync\\social-contacts-sync-data",
    configFile: "D:\\Apps\\SocialContactsSync\\config.env",
    portable: true,
    updates: "notify",
    autoUpdates: true,
    lastUpdate: { status: "current", checkedAt: new Date(Date.now() - 5 * 60_000).toISOString() },
    rememberSignIns: true,
    history: { runs: 4, bytes: 3_355_443 },
  };
  /** The last clean-up scan, and the one "Scan" returns. */
  cleanupScan: CleanupScan | null = null;
  nextScan?: CleanupScan;
  cleanupActions: CleanupActionSummary[] = [];
  batchGate?: { after: number; promise: Promise<void> };
  cleanupUndoRequests = 1;
  cleanupUndoCalls: Record<string, number> = {};
  /** Holds the answer of a clean-up undo request (counted from 1) until it is released, to look at the page meanwhile. */
  cleanupUndoGate?: { after: number; promise: Promise<void> };
  /** The scan holds its answer until this resolves, and says how far it has read meanwhile. */
  scanGate?: Promise<void>;
  scanProgress: ScanProgress | null = null;
  mergeRequests: MergeRequest[] = [];
  /** Bodies of the shared-number and country-code actions, by route. */
  cleanupRequests: { route: string; body: any }[] = [];
  /** Bodies of the batch merges (not the previews), and the groups the next one skips as changed since the scan. */
  batchRequests: { groups: { groupId: string; keepId: string }[]; actionId?: string }[] = [];
  batchSkip: string[] = [];
  /** Error code the next merge fails with. */
  mergeError?: string;
  /** Makes clean-up's Google changes (merge, numbers) fail like the server does. */
  cleanupFailure?: { status: number; json: object };
  /** Telegram sign-in: the account state and what the next answers are. */
  telegram: TelegramState = { available: true, connected: false };
  telegramPassword?: string;
  telegramRequests: { route: string; body: any }[] = [];
  /** Answer of "Check for updates". */
  updateCheck: Omit<UpdateCheck, "checkedAt"> = { status: "current" };
  /** Bodies posted to /api/desktop/* Settings actions, by route. */
  desktopActions: { route: string; body: unknown }[] = [];
  /** Profile links (issue #51): lookups and saves sent, and lookups made to fail, by URL. */
  linkRequests: { route: string; body: any }[] = [];
  linkFailures: Record<string, { status: number; json: object }> = {};
  /** The Contacts page (issue #55): the address book, its labels and every change sent. */
  contacts: Contact[] = [];
  labels: ContactLabel[] = [];
  contactRequests: { method: string; route: string; body?: any; bytes?: number }[] = [];
  /** Sync's To review and Sources (issues #61, #81): what the page reads, and every request it sends. */
  profiles?: FakeProfiles;
  profileRequests: { route: string; body?: any; query?: string }[] = [];
  /** Contacts skipped in bulk (issue #118), back with Undo. */
  private skipped: ProfileSuggestion[] = [];
  /** What the running bulk link was asked to do, until `finishBulk`. */
  private bulkItems: { contactId: string; personIds: string[]; photoFrom?: string }[] = [];
  /** Sync › Sources (issue #83): profiles linked on contacts, per network. */
  linkedNetworks: LinkedNetworks = {
    contacts: 233,
    profiles: 257,
    networks: {
      instagram: { profiles: 142, oldestRead: new Date(Date.now() - 9 * 86_400_000).toISOString() },
      linkedin: { profiles: 61 },
      facebook: { profiles: 38 },
      bluesky: { profiles: 12 },
      github: { profiles: 4 },
    },
  };
  /** Desktop: pinned profiles each network could read again (issue #80). */
  pinnedProfiles: PinnedProfiles = {};
  /** Desktop: the sites the app is signed in to. */
  socialLogins: ProfileScanState[] = [
    { network: "instagram", loggedIn: true, account: "demo" },
    { network: "facebook", loggedIn: false },
    { network: "linkedin", loggedIn: true },
  ];
  /** /api/status waits for this, to show what the page looks like while it loads. */
  statusGate?: Promise<void>;
  /** When false, Google sign-in "opens in the system browser" and nothing happens here. */
  signInCompletes = true;
  received: { type: string; data: any }[] = [];
  private socket?: WebSocketRoute;

  constructor(private page: Page) {}

  async install(): Promise<void> {
    // Nothing leaves the machine: analytics, badges and donation buttons are
    // third-party and would make the tests slow and flaky.
    await this.page.route(
      (url) => !["localhost", "127.0.0.1"].includes(url.hostname),
      (route) => route.abort()
    );

    await this.page.route("**/api/**", async (route) => {
      const request = route.request();
      this.requests.push(request);
      const { pathname } = new URL(request.url());

      if (pathname === "/api/status") {
        await this.statusGate;
        return route.fulfill({ json: this.status });
      }
      // Stands in for the whole Google consent round trip, which ends with the
      // backend's callback redirecting to /options.
      if (pathname === "/api/google_auth_start") {
        if (!this.signInCompletes) return route.fulfill({ status: 204 });
        this.status.googleConnected = true;
        this.status.googleExpired = false;
        const back = new URL(request.url()).searchParams.get("return") ?? "/options";
        return route.fulfill({ status: 302, headers: { location: back } });
      }
      if (pathname === "/api/desktop/google_credentials") {
        if (this.credentialsResult.status === 200) this.status.googleConfigured = true;
        return route.fulfill({ status: this.credentialsResult.status, json: this.credentialsResult.body });
      }
      if (pathname === "/api/google_account") return route.fulfill({ json: this.account });
      if (pathname === "/api/google_stats") return route.fulfill({ json: this.stats });
      if (pathname === "/api/profiles/coverage") return route.fulfill({ json: this.coverage });
      if (pathname === "/api/runs") return route.fulfill({ json: this.runs.map(({ results: _r, ...summary }) => summary) });
      if (pathname === "/api/links/lookup") {
        const body = request.postDataJSON();
        this.linkRequests.push({ route: "lookup", body });
        const failure = this.linkFailures[body.url];
        if (failure) return route.fulfill(failure);
        return route.fulfill({ json: { token: `token-${this.linkRequests.length}`, photo: avatars[3], network: "Instagram", url: "https://instagram.com/elena.conti.ph" } });
      }
      const linkSave = /^\/api\/runs\/([^/]+)\/results\/(\d+)\/link$/.exec(pathname);
      if (linkSave) {
        const run = this.runs.find((r) => r.id === decodeURIComponent(linkSave[1]))!;
        const result = run.results[Number(linkSave[2])];
        this.linkRequests.push({ route: "save", body: { index: Number(linkSave[2]), ...request.postDataJSON() } });
        Object.assign(result, { outcome: "added", source: "links", matchedBy: "instagram.com/elena.conti.ph", hasPhoto: true, addedLink: "https://instagram.com/elena.conti.ph" });
        run.counters.noMatch--;
        run.counters.added++;
        return route.fulfill({ json: { result, counters: run.counters } });
      }
      const runMatch = /^\/api\/runs\/([^/]+)(?:\/(photos\/(\d+)\/(\w+)|undo))?$/.exec(pathname);
      if (runMatch) {
        const run = this.runs.find((r) => r.id === decodeURIComponent(runMatch[1]));
        if (!run) return route.fulfill({ status: 404, json: { error: "not_found" } });
        if (runMatch[2]?.startsWith("photos")) {
          const avatar = avatars[Number(runMatch[3]) % avatars.length];
          return route.fulfill({ contentType: "image/jpeg", body: Buffer.from(avatar, "base64") });
        }
        if (pathname.endsWith("/undo")) {
          const body = request.postDataJSON() ?? {};
          this.undoRequests.push({ id: run.id, body });
          // Like the server's own guard: a sync, an undo or a bulk apply is running.
          if (this.undoBusy) return route.fulfill({ status: 409, json: { error: "busy" } });
          const indexes: number[] = body.indexes ?? run.results.map((_r, i) => i);
          const todo = indexes.filter((i) => ["added", "replaced", "linked"].includes(run.results[i]?.outcome) && !run.results[i].undone);
          // A test sets `undoPace` to make the undo go on at Google's pace: this many entries each time the page reads the run.
          if (this.undoStuck) return route.fulfill({ status: 202, json: { ok: true } });
          if (this.undoPace) this.undoQueue.push(...todo.map((index) => ({ run, index })));
          else this.undoNow(run, todo);
          return route.fulfill({ status: 202, json: { ok: true } });
        }
        for (const { run: queued, index } of this.undoQueue.splice(0, this.undoPace ?? 0)) this.undoNow(queued, [index]);
        return route.fulfill({ json: run });
      }
      if (pathname === "/api/desktop/google_sign_out") {
        this.status.googleConnected = false;
        return route.fulfill({ json: { ok: true } });
      }
      if (pathname === "/api/desktop/whatsapp_unlink") {
        Object.assign(this.status, { whatsappConnected: false, whatsappSaved: false, whatsappStarting: false });
        return route.fulfill({ json: { ok: true } });
      }
      if (pathname === "/api/desktop/info") return route.fulfill({ json: this.desktopInfo });
      const action = /^\/api\/desktop\/(open|check_updates|install_update|auto_updates|remember_sign_ins|delete_all_data|restart)$/.exec(pathname);
      if (action) {
        const body = request.postDataJSON() ?? {};
        this.desktopActions.push({ route: action[1], body });
        if (action[1] === "check_updates") {
          this.desktopInfo.lastUpdate = { ...this.updateCheck, checkedAt: new Date().toISOString() };
          return route.fulfill({ json: this.desktopInfo.lastUpdate });
        }
        if (action[1] === "remember_sign_ins") this.desktopInfo.rememberSignIns = body.enabled;
        if (action[1] === "auto_updates") {
          this.desktopInfo.autoUpdates = body.enabled;
          return route.fulfill({ json: this.desktopInfo });
        }
        return route.fulfill({ json: { ok: true } });
      }
      if (pathname.startsWith("/api/e2e-photos/")) {
        const avatar = avatars[Number(pathname.split("/").pop()) % avatars.length];
        return route.fulfill({ contentType: "image/jpeg", body: Buffer.from(avatar, "base64") });
      }
      if (pathname.startsWith("/api/contacts")) return this.contactsRoute(route, pathname, request);
      if (pathname.startsWith("/api/profiles")) return this.profilesRoute(route, pathname, request);
      if (pathname.startsWith("/api/cleanup")) return this.cleanup(route, pathname, request);
      if (pathname.startsWith("/api/telegram")) return this.telegramRoute(route, pathname, request);
      if (pathname === "/api/check_purchase")
        return route.fulfill({ json: { purchased: this.status.purchased } });
      return route.fulfill({ json: {} });
    });

    await this.page.routeWebSocket("**/api/ws", (ws) => {
      this.socket = ws;
      ws.onMessage((message) => {
        this.received.push(JSON.parse(message.toString()));
      });
    });
  }

  /** Marks entries undone, and the run once nothing it changed is left. */
  private undoNow(run: RunRecord, indexes: number[]): void {
    for (const i of indexes) {
      const r = run.results[i];
      delete r.undoFailed;
      if (this.undoKeptIds.includes(r.contactId)) r.undoKept = true;
      else if (this.undoFailIds.includes(r.contactId)) r.undoFailed = true;
      else r.undone = true;
    }
    if (run.results.every((r) => r.undone || r.undoKept || !["added", "replaced", "linked"].includes(r.outcome))) run.undone = true;
  }

  private telegramRoute(route: Route, pathname: string, request: Request) {
    const body = request.method() === "POST" ? request.postDataJSON() ?? {} : {};
    const step = pathname.replace("/api/telegram", "").replace("/", "");
    if (step) this.telegramRequests.push({ route: step, body });
    const fail = (error: string) => route.fulfill({ status: 400, json: { error } });
    const t = this.telegram;
    if (step === "send_code") {
      if (body.phone.replace(/\D/g, "").length < 8) return fail("invalid_phone");
      Object.assign(t, { step: "code", phone: body.phone.replace(/[^\d+]/g, "") });
    } else if (step === "sign_in") {
      if (body.code !== "12345") return fail("invalid_code");
      if (this.telegramPassword) t.step = "password";
      else Object.assign(t, { step: undefined, connected: true });
    } else if (step === "password") {
      if (body.password !== this.telegramPassword) return fail("invalid_password");
      Object.assign(t, { step: undefined, connected: true });
    } else if (step === "sign_out") {
      Object.assign(t, { step: undefined, connected: false, phone: undefined });
    }
    this.status.telegramConnected = t.connected;
    this.status.telegramAvailable = t.available;
    return route.fulfill({ json: t });
  }

  private cleanupSummary() {
    const s = this.cleanupScan;
    return {
      scannedAt: s?.scannedAt,
      totalContacts: s?.totalContacts,
      duplicates: s?.duplicates.length ?? 0,
      sharedNumbers: s?.sharedNumbers.length ?? 0,
      missingCountryCode: s?.missingCountryCode.length ?? 0,
    };
  }

  private cleanup(route: Route, pathname: string, request: Request) {
    const body = request.method() === "POST" ? request.postDataJSON() ?? {} : {};
    if (pathname === "/api/cleanup") return route.fulfill({ json: { scan: this.cleanupScan } });
    if (pathname === "/api/cleanup/summary") return route.fulfill({ json: this.cleanupSummary() });
    if (pathname === "/api/cleanup/scan/progress") return route.fulfill({ json: this.scanProgress });
    if (pathname === "/api/cleanup/scan") {
      return Promise.resolve(this.scanGate).then(() => {
        this.cleanupScan = this.nextScan ?? this.cleanupScan;
        return route.fulfill({ json: this.cleanupScan });
      });
    }
    if (pathname === "/api/cleanup/ignore") {
      this.cleanupRequests.push({ route: "ignore", body });
      const ids: string[] = body.groupIds ?? [body.groupId];
      this.cleanupScan!.duplicates = this.cleanupScan!.duplicates.filter((g) => !ids.includes(g.id));
      return route.fulfill({ json: this.cleanupSummary() });
    }
    if (pathname === "/api/cleanup/mark_shared_groups") {
      this.cleanupRequests.push({ route: "mark_shared_groups", body });
      const scan = this.cleanupScan!;
      const groups = scan.duplicates.filter((g) => body.groupIds.includes(g.id));
      const marked = [...new Set(groups.flatMap((g) => g.contactIds.flatMap((id) => scan.contacts[id].phones.map((p) => p.e164!)).filter((e164, i, all) => all.indexOf(e164) !== i)))];
      const removed = groups.filter((g) => g.reasons.every((r) => r === "phone")).map((g) => g.id);
      scan.duplicates = scan.duplicates.filter((g) => !removed.includes(g.id));
      scan.markedShared = [...new Set([...(scan.markedShared ?? []), ...marked])];
      scan.sharedNumbers = scan.sharedNumbers.filter((n) => !marked.includes(n.e164));
      return route.fulfill({ json: { marked, removed, summary: this.cleanupSummary() } });
    }
    if (pathname === "/api/cleanup/merge_batch") {
      // Only names are compared here; the server's rule for lost fields is tested in server/.
      const scan = this.cleanupScan!;
      const chosen = scan.duplicates.filter((g) => body.groups.some((x: { groupId: string }) => x.groupId === g.id));
      if (body.dryRun) {
        const lost = chosen.map((g) => ({ groupId: g.id, fields: new Set(g.contactIds.map((id) => scan.contacts[id].name?.toLowerCase())).size - 1 })).filter((l) => l.fields > 0);
        return route.fulfill({ json: { groups: chosen.length, removed: chosen.reduce((n, g) => n + g.contactIds.length - 1, 0), fieldsLost: lost.reduce((n, l) => n + l.fields, 0), lost } });
      }
      this.batchRequests.push(body);
      if (this.cleanupFailure) return route.fulfill(this.cleanupFailure);
      const skipped = chosen.filter((g) => this.batchSkip.includes(g.id)).map((g) => ({ groupId: g.id, error: "changed_since_scan" }));
      const merged = chosen.filter((g) => !this.batchSkip.includes(g.id));
      scan.duplicates = scan.duplicates.filter((g) => !merged.includes(g));
      // A request with an actionId adds to that entry, as the server does.
      const earlier = this.cleanupActions.find((x) => x.id === body.actionId);
      const id = earlier?.id ?? `merge-batch-${this.cleanupActions.length + 1}`;
      const contacts = merged.reduce((n, g) => n + g.contactIds.length, 0);
      if (earlier) {
        earlier.title = String(Number(earlier.title) + merged.length);
        earlier.contacts += contacts;
      } else if (merged.length) this.cleanupActions.unshift({ id, kind: "mergeBatch", at: new Date().toISOString(), title: String(merged.length), contacts });
      const result = { actionId: merged.length || earlier ? id : undefined, merged: merged.length, removed: merged.reduce((n, g) => n + g.contactIds.length - 1, 0), skipped, summary: this.cleanupSummary() };
      // A test can hold one response back to look at the page while a later chunk is still running.
      const gate = this.batchGate?.after === this.batchRequests.length ? this.batchGate.promise : undefined;
      return gate ? gate.then(() => route.fulfill({ json: result })) : route.fulfill({ json: result });
    }
    if (pathname === "/api/cleanup/merge") {
      this.mergeRequests.push(body);
      if (this.mergeError) return route.fulfill({ status: 409, json: { error: this.mergeError } });
      if (this.cleanupFailure) return route.fulfill(this.cleanupFailure);
      const group = this.cleanupScan!.duplicates.find((g) => g.id === body.groupId)!;
      this.cleanupScan!.duplicates = this.cleanupScan!.duplicates.filter((g) => g !== group);
      const id = `merge-${this.cleanupActions.length + 1}`;
      this.cleanupActions.unshift({ id, kind: "merge", at: new Date().toISOString(), title: this.cleanupScan!.contacts[body.keepId].name ?? "", contacts: group.contactIds.length });
      return route.fulfill({ json: { actionId: id, summary: this.cleanupSummary() } });
    }
    const numbers = /^\/api\/cleanup\/(keep_number|mark_shared|group|fix_country_codes)$/.exec(pathname);
    if (numbers) {
      const scan = this.cleanupScan!;
      this.cleanupRequests.push({ route: numbers[1], body });
      if (this.cleanupFailure && numbers[1] !== "mark_shared" && numbers[1] !== "group") return route.fulfill(this.cleanupFailure);
      const shared = scan.sharedNumbers.find((n) => n.e164 === body.e164);
      scan.sharedNumbers = scan.sharedNumbers.filter((n) => n !== shared || numbers[1] === "fix_country_codes" || (numbers[1] === "mark_shared" && body.shared === false));
      if (numbers[1] === "mark_shared") {
        scan.markedShared = body.shared === false ? (scan.markedShared ?? []).filter((n) => n !== body.e164) : [...(scan.markedShared ?? []), body.e164];
        return route.fulfill({ json: this.cleanupSummary() });
      }
      if (numbers[1] === "group") {
        const group = { id: "g-shared", contactIds: shared!.contactIds, reasons: ["phone" as const] };
        scan.duplicates.unshift(group);
        return route.fulfill({ json: { group, summary: this.cleanupSummary() } });
      }
      const id = `${numbers[1]}-${this.cleanupActions.length + 1}`;
      if (numbers[1] === "keep_number") {
        this.cleanupActions.unshift({ id, kind: "keepNumber", at: new Date().toISOString(), title: scan.contacts[body.contactId].name ?? "", number: body.e164, contacts: shared!.contactIds.length - 1 });
        return route.fulfill({ json: { actionId: id, summary: this.cleanupSummary() } });
      }
      const fixed = body.items.length;
      scan.missingCountryCode = scan.missingCountryCode.filter((m) => !body.items.some((i: { contactId: string; value: string }) => i.contactId === m.contactId && i.value === m.value));
      this.cleanupActions.unshift({ id, kind: "countryCodes", at: new Date().toISOString(), title: String(fixed), contacts: fixed });
      return route.fulfill({ json: { actionId: id, fixed, summary: this.cleanupSummary() } });
    }
    if (pathname === "/api/cleanup/actions") return route.fulfill({ json: this.cleanupActions });
    const undo = /^\/api\/cleanup\/actions\/([^/]+)\/undo$/.exec(pathname);
    if (undo) {
      const action = this.cleanupActions.find((a) => a.id === decodeURIComponent(undo[1]));
      // A test sets `cleanupUndoRequests` to make a batch take several requests, as a big one does.
      this.cleanupUndoCalls[undo[1]] = (this.cleanupUndoCalls[undo[1]] ?? 0) + 1;
      const call = this.cleanupUndoCalls[undo[1]];
      const answer = call < this.cleanupUndoRequests ? { ok: true, remaining: this.cleanupUndoRequests - call, total: this.cleanupUndoRequests } : { ok: true };
      if (!("remaining" in answer) && action) action.undone = true;
      const gate = this.cleanupUndoGate?.after === call ? this.cleanupUndoGate.promise : undefined;
      return gate ? gate.then(() => route.fulfill({ json: answer })) : route.fulfill({ json: answer });
    }
    return route.fulfill({ status: 404, json: { error: "not_found" } });
  }

  private profilesRoute(route: Route, pathname: string, request: Request) {
    if (pathname === "/api/profiles/pinned") return route.fulfill({ json: this.pinnedProfiles });
    // Once To review has read the scans, signing in there shows here too.
    if (pathname === "/api/profiles/logins") return route.fulfill({ json: this.profiles?.scans ?? this.socialLogins });
    if (pathname === "/api/profiles/networks") return route.fulfill({ json: this.linkedNetworks });
    if (pathname === "/api/profiles/count") return route.fulfill({ json: { count: this.profiles?.suggestions.length ?? 0 } });
    const sub = pathname.replace("/api/profiles", "") || "/";
    // Sync reads the address book on every step (issue #107): nothing to review unless a test says so.
    if (!this.profiles && sub === "/") return route.fulfill({ json: { sources: [], search: { running: false, networks: [], checked: 0, total: 0, found: {} }, suggestions: [], linked: [] } satisfies ProfilesOverview });
    const data = this.profiles!;
    const body = request.headers()["content-type"]?.startsWith("application/json") ? request.postDataJSON() : request.postData() ?? undefined;
    if (sub !== "/") this.profileRequests.push({ route: sub, body, query: new URL(request.url()).search });
    const drop = (contactId: string) => (data.suggestions = data.suggestions.filter((s) => s.contactId !== contactId));
    // The server says how long ago a bulk ended, by its own clock (issue #118).
    if (sub === "/") return route.fulfill({ json: data.bulk?.finishedAt ? { ...data, bulk: { ...data.bulk, finishedAgo: Date.now() - Date.parse(data.bulk.finishedAt) } } : data });
    if (sub === "/import") {
      const network = new URL(request.url()).searchParams.get("network")!;
      const source = data.sources.find((s) => s.network === network)!;
      source.people += 312;
      source.imported = new Date().toISOString();
      return route.fulfill({ json: { read: 312, added: 312 } });
    }
    if (sub === "/search") {
      Object.assign(data.search, { running: true, networks: body.networks, checked: 0, total: 781, found: {} });
      return route.fulfill({ json: data.search });
    }
    if (sub === "/search/stop") {
      data.search.running = false;
      return route.fulfill({ json: data.search });
    }
    if (sub.startsWith("/photo") || sub === "/queue-photo") {
      const id = new URL(request.url()).searchParams.get("id") ?? "";
      return route.fulfill({ contentType: "image/jpeg", body: Buffer.from(avatars[id.length % avatars.length], "base64") });
    }
    if (sub === "/link") {
      const suggestion = data.suggestions.find((s) => s.contactId === body.contactId)!;
      const linked = suggestion.candidates
        .filter((c) => body.personIds.includes(c.person.id))
        .map((c) => ({ contactId: body.contactId, name: suggestion.name, person: c.person, at: new Date().toISOString(), photoSet: c.person.id === body.photoFrom }));
      data.linked.unshift(...linked);
      const photo = Boolean(body.photoFrom || body.link);
      // Like the server (issue #107): profiles linked on a contact that wants a photo wait in Photos with theirs, "linked now".
      const people = linked.map((l) => l.person).filter((p) => p.photoUrl);
      if (!photo && people.length && (!suggestion.hasPhoto || suggestion.placeholder) && !suggestion.photoKept)
        Object.assign(suggestion, { candidates: [], linked: [...(suggestion.linked ?? []), ...people], linkedNow: people.map((p) => p.id) });
      else drop(body.contactId);
      return route.fulfill({ json: { linked, photoWanted: photo, photoSet: photo } });
    }
    if (sub === "/link_many") {
      this.bulkItems = body.items;
      data.bulk = { running: true, done: 0, total: body.items.length, contacts: 0, profiles: 0, photos: 0, failed: [] };
      return route.fulfill({ json: data.bulk });
    }
    if (sub === "/skip_many" || sub === "/unskip") {
      const ids: string[] = body.contactIds;
      if (sub === "/skip_many") {
        this.skipped.push(...data.suggestions.filter((s) => ids.includes(s.contactId)));
        data.suggestions = data.suggestions.filter((s) => !ids.includes(s.contactId));
      } else {
        data.suggestions.push(...this.skipped.filter((s) => ids.includes(s.contactId)));
        this.skipped = this.skipped.filter((s) => !ids.includes(s.contactId));
      }
      return route.fulfill({ json: { ok: true, count: ids.length } });
    }
    if (sub === "/link_many/stop") {
      Object.assign(data.bulk!, { running: false, stopped: true });
      return route.fulfill({ json: data.bulk });
    }
    // A search with the login (issue #104): finds one profile that looks like the contact.
    if (sub === "/login-search") {
      const suggestion = data.suggestions.find((s) => s.contactId === body.contactId)!;
      const handle = suggestion.name.toLowerCase().replace(/\s+/g, ".");
      suggestion.candidates.push({
        person: { id: `${body.network}:${handle}`, network: body.network, url: `https://${body.network}.com/${handle}`, handle, name: suggestion.name, photoUrl: "/api/e2e-photos/3", source: "loginSearch" },
        score: 1,
        reason: "sameName",
      });
      suggestion.searched = [...(suggestion.searched ?? []).filter((s) => s.network !== body.network), { network: body.network, found: 2, toLink: 1 }];
      return route.fulfill({ json: { found: 2, suggested: 1 } });
    }
    if (sub === "/login-search/bulk") {
      data.loginSearch = { running: true, networks: body.networks, done: 1, total: body.contactIds.length * body.networks.length, found: 0, suggested: 0 };
      return route.fulfill({ json: data.loginSearch });
    }
    if (sub === "/login-search/stop") {
      data.loginSearch = { ...data.loginSearch!, running: false };
      return route.fulfill({ json: data.loginSearch });
    }
    if (sub === "/reject" || sub === "/skip" || sub === "/keep" || sub === "/no-photo") {
      drop(body.contactId);
      return route.fulfill({ json: { ok: true } });
    }
    const scan = /^\/scan\/(\w+)$/.exec(sub);
    if (scan) {
      const state = data.scans!.find((s) => s.network === body.network)!;
      if (scan[1] === "login") state.loggedIn = true;
      if (scan[1] === "logout") state.loggedIn = false;
      if (scan[1] === "start") Object.assign(state, { running: true, read: 0 });
      if (scan[1] === "stop") state.running = false;
      return route.fulfill({ json: { ok: true } });
    }
    return route.fulfill({ status: 404, json: { error: "not_found" } });
  }

  /**
   * Ends the bulk link the page asked for (issue #118), as the server does: the contacts leave the inbox, and
   * what was written is one Review entry in History, with its indexes in the bulk's state for Undo.
   */
  finishBulk(): void {
    const data = this.profiles!;
    const items = this.bulkItems;
    const done = new Set(items.map((i) => i.contactId));
    this.runs = [
      {
        id: "review-run",
        startedAt: "2026-10-15T09:00:00.000Z",
        mode: "session",
        sources: [],
        totalContacts: items.length,
        counters: { added: items.length, replaced: 0, linked: 0, kept: 0, alreadyHadPhoto: 0, noMatch: 0, errors: 0 },
        results: items.map((i) => ({ contactId: i.contactId, outcome: "added" as const, hasPhoto: Boolean(i.photoFrom) })),
      },
      ...this.runs,
    ];
    data.suggestions = data.suggestions.filter((s) => !done.has(s.contactId));
    data.bulk = {
      running: false,
      done: items.length,
      total: items.length,
      contacts: items.length,
      profiles: items.reduce((n, i) => n + i.personIds.length, 0),
      photos: items.filter((i) => i.photoFrom).length,
      failed: [],
      undo: [{ runId: "review-run", indexes: items.map((_i, n) => n) }],
      finishedAt: new Date().toISOString(),
    };
  }

  private contactsRoute(route: Route, pathname: string, request: Request) {
    const method = request.method();
    const json = () => (request.postData() ? request.postDataJSON() : undefined);
    const body = request.headers()["content-type"]?.startsWith("image/") ? undefined : json();
    const bytes = request.postDataBuffer()?.length;
    this.contactRequests.push({ method, route: pathname.replace("/api/contacts", "") || "/", body, ...(body === undefined && bytes ? { bytes } : {}) });
    const find = (id: string) => this.contacts.find((c) => c.id === `people/${id}`);
    const now = () => new Date(Date.UTC(2026, 9, 6, 12, 0, this.contactRequests.length)).toISOString();
    if (pathname === "/api/contacts" && method === "GET") return route.fulfill({ json: { contacts: this.contacts, labels: this.labels } });
    if (pathname === "/api/contacts" && method === "POST") {
      const c = body.contact;
      if (!(c.givenName || c.familyName || c.company || c.phones.length || c.emails.length)) return route.fulfill({ status: 400, json: { error: "empty_contact" } });
      const contact: Contact = { ...body.contact, id: `people/new${this.contactRequests.length}`, name: googleName(body.contact), hasPhoto: false, updatedAt: now() };
      this.contacts.push(contact);
      return route.fulfill({ json: contact });
    }
    if (pathname === "/api/contacts/delete") {
      const first = this.contacts.find((c) => c.id === body.contactIds[0]);
      this.contacts = this.contacts.filter((c) => !body.contactIds.includes(c.id));
      const id = `delete-${this.cleanupActions.length + 1}`;
      this.cleanupActions.unshift({ id, kind: "delete", at: new Date().toISOString(), title: body.contactIds.length === 1 ? (first?.name ?? "") : "", contacts: body.contactIds.length });
      return route.fulfill({ json: { actionId: id, deleted: body.contactIds } });
    }
    if (pathname === "/api/contacts/merge") {
      const kept = this.contacts.find((c) => c.id === body.request.keepId)!;
      const others = this.contacts.filter((c) => body.contactIds.includes(c.id) && c !== kept);
      kept.urls = [...kept.urls, ...others.flatMap((o) => o.urls)];
      this.contacts = this.contacts.filter((c) => !others.includes(c));
      const id = `merge-${this.cleanupActions.length + 1}`;
      this.cleanupActions.unshift({ id, kind: "merge", at: new Date().toISOString(), title: kept.name ?? "", contacts: body.contactIds.length });
      return route.fulfill({ json: { actionId: id, contact: kept, deleted: others.map((o) => o.id) } });
    }
    if (pathname === "/api/contacts/labels") {
      const label = { id: `contactGroups/new${this.labels.length}`, name: body.name };
      this.labels.push(label);
      return route.fulfill({ json: label });
    }
    if (pathname === "/api/contacts/labels/apply") {
      const changed = this.contacts.filter((c) => body.contactIds.includes(c.id));
      for (const c of changed) c.labels = body.add ? [...new Set([...c.labels, body.label])] : c.labels.filter((l) => l !== body.label);
      return route.fulfill({ json: { contacts: changed } });
    }
    const one = /^\/api\/contacts\/([\w-]+)(?:\/(duplicate|photo|photo_from_link|keep_photo|pin))?$/.exec(pathname);
    const contact = one && find(one[1]);
    if (!one || !contact) return route.fulfill({ status: 404, json: { error: "not_found" } });
    if (one[2] === "duplicate") {
      const copy = { ...structuredClone(contact), id: `people/copy${this.contactRequests.length}`, updatedAt: now() };
      this.contacts.push(copy);
      return route.fulfill({ json: copy });
    }
    const kept = new URL(request.url()).searchParams.get("as") === "kept";
    if (one[2] === "keep_photo") Object.assign(contact, { photoKept: body.kept || undefined, placeholder: body.kept ? undefined : contact.placeholder });
    else if (one[2] === "pin") contact.photoFrom = undefined;
    else if (one[2] === "photo" && method === "PUT")
      Object.assign(contact, { hasPhoto: true, placeholder: kept ? undefined : true, photoKept: kept || undefined, photoFrom: undefined, photoUrl: `/api/e2e-photos/${this.contactRequests.length}`, updatedAt: now() });
    else if (one[2] === "photo") Object.assign(contact, { hasPhoto: false, placeholder: undefined, photoKept: undefined, photoFrom: undefined, photoUrl: undefined, updatedAt: now() });
    else if (one[2] === "photo_from_link") {
      Object.assign(contact, {
        hasPhoto: true,
        placeholder: undefined,
        photoFrom: { source: "links", network: "Instagram", matchedBy: "instagram.com/elena.conti.ph" },
        photoUrl: "/api/e2e-photos/3",
        updatedAt: now(),
      });
      if (!contact.urls.some((u) => u.value === "https://instagram.com/elena.conti.ph")) contact.urls.push({ value: "https://instagram.com/elena.conti.ph", type: "profile" });
    } else if (method === "PUT") {
      if (body.updatedAt !== contact.updatedAt) return route.fulfill({ status: 409, json: { error: "changed", contact } });
      for (const key of ["honorificPrefix", "givenName", "middleName", "familyName", "honorificSuffix"] as const) contact[key] = body.contact[key];
      Object.assign(contact, body.contact, { name: googleName(body.contact), updatedAt: now() });
    }
    return route.fulfill({ json: contact });
  }

  /** Sends a server event to the page once its WebSocket is connected. */
  async send(type: EventType, data: any = null): Promise<void> {
    await expect.poll(() => this.socket !== undefined).toBe(true);
    this.socket!.send(JSON.stringify({ type, data }));
  }

  requested(pathname: string): Request | undefined {
    return this.requests.find((r) => new URL(r.url()).pathname === pathname);
  }

  count(pathname: string): number {
    return this.requests.filter((r) => new URL(r.url()).pathname === pathname).length;
  }
}

/** The display name Google makes from the parts: "(Volley) Matteo De Luca, Coach". */
function googleName(c: Partial<Contact>): string {
  const name = [c.honorificPrefix, c.givenName, c.middleName, c.familyName].filter(Boolean).join(" ");
  return c.honorificSuffix ? `${name}, ${c.honorificSuffix}` : name;
}

// Playwright runs from the web/ directory (see playwright.config.ts).
const screenshotDir = path.resolve("e2e/screenshots");

/** Saves a full-page screenshot for the PR preview (see CI workflow). */
export async function screenshot(page: Page, name: string, { fullPage = true } = {}): Promise<void> {
  mkdirSync(screenshotDir, { recursive: true });
  // Let fonts and images settle so screenshots are comparable between runs.
  await page.evaluate(() => document.fonts.ready);
  // "disabled" fast-forwards CSS transitions such as the progress bar.
  await page.screenshot({ path: path.join(screenshotDir, `${name}.png`), fullPage, animations: "disabled" });
}
