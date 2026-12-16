<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Check, ChevronDown, ChevronUp, RotateCcw, Search, SkipForward, Square } from "lucide-vue-next";

import ContactAvatar from "../ContactAvatar.vue";
import ProfileList from "./ProfileList.vue";
import ProfileSources from "./ProfileSources.vue";
import { api, ApiError } from "../../api";
import { undoing } from "../../bulkState";
import { number } from "../../format";
import { confirmLoginSearch, loginSearchNetworks, signedIn } from "../../loginSearch";
import { initialPick, linkRequest, photoCandidates, preferSource, ProfilePick } from "../../profilePick";
import { networkInfo } from "../../profileNetworks";
import { groupOf, ReviewGroup, safeScore } from "../../reviewGroups";
import { running as syncRunning } from "../../runState";
import { sourceInfo } from "../../sources";
import { syncPrefs } from "../../syncPrefs";
import { notify, notifyError } from "../../toasts";
import { bulkLinkMax, ProfileBulkState, ProfilesOverview, ProfileSuggestion, SourceId } from "../../../../interfaces/api";

// Sync's review inbox (issue #118): every contact to look at in one list, by how sure the app is.
// Safe ones are applied in one go, with an Undo; the others get a card, with keys; the rest wait for a search.
const props = defineProps<{ overview: ProfilesOverview }>();
const emit = defineEmits<{ changed: [] }>();
const { t, locale } = useI18n();

const suggestions = computed(() => props.overview.suggestions);

// The source whose photo wins wherever a contact has one (WhatsApp, Telegram, Gravatar), kept between visits.
// Until chosen otherwise, the source the user ranks first among those switched on, when it is one of these (WhatsApp unless they moved it); a profile network first, or nothing on, leaves each card on its own.
// The stored value is a source, or "none" for each card on its own.
const preferSources: SourceId[] = ["whatsapp", "telegram", "gravatar"];
const preferKey = "scs-preferred-source";
const defaultSource = computed<SourceId | undefined>(() => {
  const first = syncPrefs.value.order.find((k) => syncPrefs.value.enabled.includes(k));
  return preferSources.find((s) => s === first);
});
const stored = ref<string | null>(null);
try {
  stored.value = localStorage.getItem(preferKey);
} catch {
  // Remembering the choice is a convenience.
}
const preferred = ref<SourceId | undefined>(stored.value === "none" ? undefined : (preferSources.find((s) => s === stored.value) ?? defaultSource.value));
// Something else than the default was chosen: it can be reset.
const customized = computed(() => stored.value !== null && stored.value !== (defaultSource.value ?? "none"));

// What each card has ticked, kept while the list is read again.
const picks = reactive<Record<string, ProfilePick>>({});
/** When each card's sync photos came, and which profiles it suggested: a card starts afresh when a later sync or a search (issue #104) changes them. */
const queuedAt: Record<string, string | undefined> = {};
const suggested: Record<string, string> = {};
watch(
  suggestions,
  (list) => {
    for (const s of list) {
      const ids = new Set(s.candidates.map((c) => c.person.id));
      const pick = picks[s.contactId];
      const key = [...ids].join();
      const grew = suggested[s.contactId] !== undefined && suggested[s.contactId] !== key && !pick?.ticked.length;
      if (!pick || grew || pick.ticked.some((id) => !ids.has(id)) || queuedAt[s.contactId] !== s.queue?.addedAt) picks[s.contactId] = initialPick(s, preferred.value);
      queuedAt[s.contactId] = s.queue?.addedAt;
      suggested[s.contactId] = key;
    }
  },
  { immediate: true }
);
const setPick = (contactId: string, pick: ProfilePick) => (picks[contactId] = pick);

/** "Preferred source for all": every card that has a photo from it takes that one; choosing it again goes back to each card's own default. */
function prefer(source: SourceId | undefined, reset = false): void {
  preferred.value = source;
  stored.value = reset ? null : (source ?? "none");
  try {
    if (stored.value) localStorage.setItem(preferKey, stored.value);
    else localStorage.removeItem(preferKey);
  } catch {
    // Remembering the choice is a convenience.
  }
  for (const s of suggestions.value) picks[s.contactId] = preferred.value ? preferSource(s, picks[s.contactId] ?? initialPick(s), preferred.value) : initialPick(s);
}
const togglePrefer = (source: SourceId) => prefer(preferred.value === source ? undefined : source);
const resetPrefer = () => prefer(defaultSource.value, true);

const search = ref("");
const fold = (text: string) => text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
const named = (list: ProfileSuggestion[]) => (search.value.trim() ? list.filter((s) => fold(s.name).includes(fold(search.value.trim()))) : list);

const groups = computed(() => {
  const out: Record<ReviewGroup, ProfileSuggestion[]> = { safe: [], look: [], none: [] };
  for (const s of suggestions.value) if (picks[s.contactId]) out[groupOf(s, picks[s.contactId], preferred.value)].push(s);
  return out;
});
const looking = computed(() => named(groups.value.look));
const empty = computed(() => named(groups.value.none));

const bulk = computed<ProfileBulkState | undefined>(() => props.overview.bulk);
const searching = computed(() => Boolean(props.overview.loginSearch?.running));
// A sync or an undo writes the same photos from an older snapshot: nothing is applied, skipped or searched in bulk meanwhile.
const working = computed(() => Boolean(bulk.value?.running) || searching.value || syncRunning.value || Boolean(undoing.value));

// Safe: a table, three rows until opened, then every row by pages.
const safeOpen = ref(false);
const safePage = 50;
const safeShown = ref(safePage);
const safeRows = computed(() => named(groups.value.safe).slice(0, safeOpen.value ? safeShown.value : 3));
const safeLeft = computed(() => named(groups.value.safe).length - safeRows.value.length);
const noneOpen = ref(false);
// On a phone each row of the Safe table is a small card: the cells stack, each with its column's name.
const cell = "max-sm:flex max-sm:gap-2 max-sm:border-0 max-sm:p-0 max-sm:before:w-24 max-sm:before:shrink-0 max-sm:before:text-base-content/70 max-sm:before:content-[attr(data-label)]";

const handleOf = (s: ProfileSuggestion) =>
  s.candidates
    .filter((c) => picks[s.contactId].ticked.includes(c.person.id))
    .map((c) => c.person.url.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/+$/, ""))
    .join(", ");
const currentOf = (s: ProfileSuggestion) => (s.placeholder ? t("contacts.placeholder") : s.hasPhoto ? t("profiles.hasPhoto") : t("contacts.noPhoto"));
function newPhotoOf(s: ProfileSuggestion): string {
  const o = photoCandidates(s, picks[s.contactId]).find((p) => p.id === picks[s.contactId].photoFrom);
  if (!o) return "";
  return o.person ? networkInfo[o.person.network].name : o.queued ? (o.queued.network ?? sourceInfo[o.queued.source].name) : o.lookup!.network;
}

// The last thing done in bulk, which an Undo takes back, for 30 seconds; after that History has it.
const undoWindow = 30_000;
const last = ref<{ text: string; undo: () => Promise<void> }>();
const undoButton = ref<HTMLButtonElement>();
const progress = ref<HTMLElement>();
let expire: number | undefined;
function announce(text: string, undo: () => Promise<void>, ms = undoWindow): void {
  last.value = { text, undo };
  window.clearTimeout(expire);
  expire = window.setTimeout(() => (last.value = undefined), ms);
  // The button that was pressed is gone by now: keyboard focus goes to the Undo.
  void nextTick(() => {
    if (!document.activeElement || document.activeElement === document.body) undoButton.value?.focus();
  });
}
onBeforeUnmount(() => window.clearTimeout(expire));

/** What went wrong with a bulk request: busy with something else, too many contacts, or the usual. */
function bulkError(e: unknown, fallback: string): string {
  const key = e instanceof ApiError && e.status === 409 ? "inbox.busy" : e instanceof ApiError && e.status === 413 ? "inbox.tooMany" : fallback;
  return t(key, { max: number(bulkLinkMax, locale.value) });
}

async function applySafe(): Promise<void> {
  const safe = groups.value.safe;
  try {
    await api.linkProfilesInBulk(safe.slice(0, bulkLinkMax).map((s) => linkRequest(s, picks[s.contactId])));
    if (safe.length > bulkLinkMax) notify(t("inbox.partial", { count: number(bulkLinkMax, locale.value) }));
  } catch (e) {
    notifyError(bulkError(e, "profiles.errors.link"), e);
  }
  emit("changed");
}
// The progress takes the place of the button that started it: keyboard focus goes to it.
watch(
  () => bulk.value?.running,
  async (running, was) => {
    if (!running || was) return;
    await nextTick();
    progress.value?.focus();
  }
);
// Whenever a bulk link ends, what it did can be undone, as one step. Watching its end time, not its running flag,
// also catches one that ended between two readings of the list.
watch(
  () => bulk.value?.finishedAt,
  (at, before) => {
    if (at && at !== before && bulk.value && !bulk.value.running) void offerUndo(bulk.value);
  }
);
// A bulk that ended less than 30 seconds ago can be undone, also when the page was somewhere else meanwhile. The list
// the page holds may be old by now (its "ended ago" was true when it was read): ask again.
onMounted(async () => {
  if (!bulk.value || bulk.value.running) return;
  const fresh = await api.profiles().catch(() => undefined);
  if (fresh?.bulk && !fresh.bulk.running) void offerUndo(fresh.bulk);
});

/** Offers one Undo for what a bulk link wrote, for what is left of the 30 seconds (by the server's clock); entries undone already are left out. */
async function offerUndo(done: ProfileBulkState): Promise<void> {
  if (!done.undo?.length || last.value || undoing.value) return;
  const ago = done.finishedAgo ?? 0;
  if (ago >= undoWindow) return;
  const read = Date.now();
  const runs = await Promise.all(done.undo.map((g) => api.run(g.runId).catch(() => undefined)));
  const entries = done.undo.map((g, i) => ({ runId: g.runId, indexes: g.indexes.filter((index) => !runs[i]?.results[index]?.undone) })).filter((g) => g.indexes.length);
  // The reads above took time: what is left of the window may be gone.
  const left = undoWindow - ago - (Date.now() - read);
  if (!entries.length || last.value || left <= 0) return;
  const text = t(
    "inbox.applied",
    { count: number(done.contacts, locale.value), photos: t("inbox.photosN", done.photos ?? 0), profiles: t("profiles.list.profilesN", done.profiles) },
    done.contacts
  );
  announce(text, () => undoApplied(entries), left);
}

/** Takes back every entry the bulk wrote, then follows the undo (it runs at Google's pace) until it ends. */
async function undoApplied(entries: NonNullable<ProfileBulkState["undo"]>): Promise<void> {
  const total = entries.reduce((n, g) => n + g.indexes.length, 0);
  undoing.value = { done: 0, total };
  let before = 0;
  try {
    // One Review entry at a time: the server runs one undo per session. Nothing is held between two entries, so a sync can
    // start in the gap; the next undo then answers 409 ("busy") and the rest stays in History, which is safe.
    for (const g of entries) {
      await api.undo(g.runId, g.indexes);
      let still = 0;
      for (let waited = 0; waited < 8; ) {
        const run = await api.run(g.runId);
        const done = g.indexes.filter((index) => run.results[index]?.undone).length;
        waited = done > still ? 0 : waited + 1;
        still = done;
        undoing.value = { done: before + done, total };
        if (done >= g.indexes.length) break;
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
      before += still;
    }
    notify(t("inbox.undone"));
  } catch (e) {
    notifyError(bulkError(e, "inbox.undoFailed"), e);
  }
  undoing.value = undefined;
  emit("changed");
}

// A request takes so many contacts at most: a bigger group goes in several.
async function inChunks(ids: string[], send: (chunk: string[]) => Promise<unknown>): Promise<void> {
  for (let i = 0; i < ids.length; i += bulkLinkMax) await send(ids.slice(i, i + bulkLinkMax));
}

async function skipAll(): Promise<void> {
  const ids = groups.value.look.map((s) => s.contactId);
  try {
    await inChunks(ids, api.skipProfilesInBulk);
    announce(t("inbox.skipped", { count: number(ids.length, locale.value) }, ids.length), async () => {
      try {
        await inChunks(ids, api.unskipProfiles);
      } catch (e) {
        notifyError(bulkError(e, "profiles.errors.link"), e);
      }
      emit("changed");
    });
  } catch (e) {
    notifyError(bulkError(e, "profiles.errors.link"), e);
  }
  emit("changed");
}

async function undoLast(): Promise<void> {
  const action = last.value;
  if (!action || undoing.value) return;
  window.clearTimeout(expire);
  await action.undo();
  last.value = undefined;
}

// Contacts with nothing found: the names searched on the sites the app is signed in to, 25 at a time.
const searchNetworks = computed(() => loginSearchNetworks.filter(signedIn));
async function searchAll(): Promise<void> {
  if (!(await confirmLoginSearch(searchNetworks.value))) return;
  try {
    await api.loginSearchSelected(groups.value.none.slice(0, 25).map((s) => s.contactId), searchNetworks.value);
  } catch (e) {
    notifyError(t("sync.search.stopped.error", { network: searchNetworks.value.map((n) => networkInfo[n].name).join(", ") }), e);
  }
  emit("changed");
}
async function stop(): Promise<void> {
  await (searching.value ? api.stopLoginSearch() : api.stopBulkLink()).catch(() => undefined);
  emit("changed");
}
</script>

<template>
  <div class="space-y-4" data-testid="review-inbox">
    <details class="rounded-box border border-base-300 bg-base-100 px-4 py-3" data-testid="find-more">
      <summary class="cursor-pointer text-sm font-semibold max-sm:py-3">{{ $t("sync.findNew") }}</summary>
      <p class="mt-1 text-sm text-base-content/70">{{ $t("sync.findNewLead") }}</p>
      <ProfileSources class="mt-3" :overview="overview" @changed="emit('changed')" />
    </details>

    <!-- Everything done in bulk can be undone. It sits in the page, above the groups: it never covers the buttons below. -->
    <div v-if="last || undoing" class="flex flex-wrap items-center gap-3 rounded-box border border-base-content/30 bg-base-100 px-4 py-2.5" data-testid="undo-bar">
      <template v-if="undoing">
        <span class="loading loading-spinner loading-sm"></span>
        <span class="text-sm" role="status">{{ $t("inbox.undoing", { done: number(undoing.done, locale), total: number(undoing.total, locale) }) }}</span>
      </template>
      <template v-else-if="last">
        <b class="text-sm" role="status" data-testid="undo-text">{{ last.text }}</b>
        <span class="text-sm text-base-content/70">{{ $t("inbox.undoLead") }}</span>
      </template>
      <span class="flex-1"></span>
      <button ref="undoButton" type="button" class="btn btn-sm max-sm:h-11" :disabled="Boolean(undoing)" data-testid="undo-last" @click="undoLast"><RotateCcw class="size-4" />{{ $t("inbox.undoLast") }}</button>
    </div>

    <section v-if="suggestions.length" class="rounded-box border border-base-300 bg-base-100 p-4 sm:p-5">
      <div class="flex flex-wrap items-center gap-x-4 gap-y-2">
        <h3 class="sr-only" data-testid="inbox-count">{{ $t("profiles.toReview", { count: number(suggestions.length, locale) }, suggestions.length) }}</h3>
        <label class="input input-sm w-full sm:w-52">
          <Search class="size-4 opacity-50" aria-hidden="true" /><input v-model="search" type="search" :placeholder="$t('sync.filters.search')" :aria-label="$t('sync.filters.search')" />
        </label>
        <span class="flex-1"></span>
        <div class="flex flex-wrap items-center gap-2" role="group" :aria-label="$t('inbox.preferred')" data-testid="preferred-source">
          <span class="text-sm text-base-content/70">{{ $t("inbox.preferred") }}</span>
          <button
            v-for="source in preferSources"
            :key="source"
            type="button"
            class="btn btn-sm rounded-full max-sm:h-11 max-sm:min-w-11"
            :class="source === preferred ? 'border-base-content bg-base-content text-base-100 hover:bg-base-content/90' : 'btn-ghost border-base-300'"
            :aria-pressed="source === preferred"
            :data-testid="`prefer-${source}`"
            @click="togglePrefer(source)"
          >
            {{ sourceInfo[source].name }}
          </button>
        </div>
        <p class="flex w-full flex-wrap items-center gap-x-3 text-sm text-base-content/70" data-testid="prefer-rule">
          <span>{{ preferred ? $t("inbox.rule", { source: sourceInfo[preferred].name }) : $t("inbox.ruleNone") }}</span>
          <button v-if="customized" type="button" class="btn btn-ghost btn-xs max-sm:h-11" data-testid="prefer-reset" @click="resetPrefer">
            {{ defaultSource ? $t("inbox.resetPreferred", { source: sourceInfo[defaultSource].name }) : $t("inbox.resetNone") }}
          </button>
        </p>
      </div>

      <!-- Safe -->
      <div v-if="groups.safe.length" class="mt-4 rounded-box border border-base-300" data-testid="group-safe">
        <div class="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-t-box bg-base-200 px-4 py-3">
          <span class="font-semibold">{{ $t("inbox.groups.safe") }}</span>
          <span class="text-sm text-base-content/70">{{ $t("inbox.hints.safe", { score: Math.round(safeScore * 100) }) }}</span>
          <span class="flex-1"></span>
          <template v-if="bulk?.running">
            <div ref="progress" class="w-60 max-w-full outline-none" tabindex="-1" role="status" data-testid="apply-progress">
              <div class="text-xs text-base-content/70">{{ $t("profiles.list.linking", { done: bulk.done, total: bulk.total }) }}</div>
              <progress class="progress progress-primary h-1.5 w-full" :value="bulk.done" :max="bulk.total || 1"></progress>
            </div>
            <button type="button" class="btn btn-sm max-sm:h-11" @click="stop"><Square class="size-4" />{{ $t("profiles.sources.stop") }}</button>
          </template>
          <template v-else>
            <button type="button" class="btn btn-ghost btn-sm max-sm:h-11" :aria-expanded="safeOpen" data-testid="safe-list" @click="safeOpen = !safeOpen">
              <component :is="safeOpen ? ChevronUp : ChevronDown" class="size-4" />{{ $t(safeOpen ? "inbox.hideList" : "inbox.showList") }}
            </button>
            <button type="button" class="btn btn-primary px-6 text-base max-sm:h-11" :disabled="working" data-testid="apply-safe" @click="applySafe">
              <Check class="size-5" />{{ $t("inbox.applyAll", { count: number(groups.safe.length, locale) }) }}
            </button>
          </template>
        </div>
        <div class="overflow-x-auto">
          <table class="table table-sm max-sm:block">
            <thead class="max-sm:hidden">
              <tr>
                <th class="w-12"></th>
                <th>{{ $t("inbox.columns.contact") }}</th>
                <th>{{ $t("inbox.columns.current") }}</th>
                <th>{{ $t("inbox.columns.next") }}</th>
                <th>{{ $t("inbox.columns.profile") }}</th>
              </tr>
            </thead>
            <tbody class="max-sm:block" data-testid="safe-rows">
              <tr v-for="s in safeRows" :key="s.contactId" class="max-sm:grid max-sm:grid-cols-[2.25rem_minmax(0,1fr)] max-sm:gap-x-3 max-sm:gap-y-1 max-sm:border-b max-sm:border-base-300 max-sm:p-3">
                <td class="max-sm:row-span-4 max-sm:border-0 max-sm:p-0"><ContactAvatar :name="s.name" :photo-url="s.photoUrl" size="size-9" /></td>
                <td class="font-medium max-sm:border-0 max-sm:p-0">{{ s.name || $t("cleanup.noName") }}</td>
                <td class="text-base-content/70" :class="cell" :data-label="$t('inbox.columns.current')">{{ currentOf(s) }}</td>
                <td :class="cell" :data-label="$t('inbox.columns.next')">{{ newPhotoOf(s) || "-" }}</td>
                <td class="max-w-[16rem] truncate text-base-content/70 max-sm:max-w-none" :class="cell" :data-label="$t('inbox.columns.profile')">
                  <span class="min-w-0 truncate">{{ handleOf(s) || "-" }}</span>
                </td>
              </tr>
              <tr v-if="safeLeft > 0" class="max-sm:block">
                <td colspan="5" class="text-base-content/70 max-sm:block max-sm:p-3">
                  {{ $t("inbox.more", { count: number(safeLeft, locale) }) }}
                  <button v-if="safeOpen" type="button" class="btn btn-ghost btn-xs ml-2 max-sm:h-11" @click="safeShown += safePage">{{ $t("profiles.list.more", { count: Math.min(safePage, safeLeft) }) }}</button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <!-- To look at -->
      <div v-if="groups.look.length" class="mt-4 rounded-box border border-base-300" data-testid="group-look">
        <div class="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-t-box bg-base-200 px-4 py-3">
          <span class="font-semibold">{{ $t("inbox.groups.look") }}</span>
          <b>{{ $t("profiles.list.contactsN", groups.look.length) }}</b>
          <span class="text-sm text-base-content/70">{{ $t("inbox.hints.look") }}</span>
          <span class="flex-1"></span>
          <button type="button" class="btn btn-sm max-sm:h-11" :disabled="working" data-testid="skip-all" @click="skipAll"><SkipForward class="size-4" />{{ $t("inbox.skipAll") }}</button>
        </div>
        <div class="space-y-3 p-3">
          <p class="text-sm text-base-content/70 max-sm:hidden">{{ $t("inbox.keys") }}</p>
          <ProfileList v-if="looking.length" :queue="looking" :picks="picks" :bulk="overview.bulk" :login-search="overview.loginSearch" keys @update:pick="setPick" @changed="emit('changed')" />
          <p v-else class="py-4 text-center text-sm text-base-content/70">{{ $t("sync.filters.empty", { query: search.trim() }) }}</p>
        </div>
      </div>

      <!-- No candidates -->
      <div v-if="groups.none.length" class="mt-4 rounded-box border border-base-300" data-testid="group-none">
        <div class="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-t-box bg-base-200 px-4 py-3">
          <span class="font-semibold">{{ $t("inbox.groups.none") }}</span>
          <b>{{ $t("profiles.list.contactsN", groups.none.length) }}</b>
          <span class="text-sm text-base-content/70">{{ $t("inbox.hints.none") }}</span>
          <span class="flex-1"></span>
          <template v-if="searching && overview.loginSearch">
            <span class="text-xs text-base-content/70">{{ $t("sync.search.progress", { done: overview.loginSearch.done, total: overview.loginSearch.total }) }}</span>
            <button type="button" class="btn btn-sm max-sm:h-11" @click="stop"><Square class="size-4" />{{ $t("profiles.sources.stop") }}</button>
          </template>
          <button v-else-if="searchNetworks.length" type="button" class="btn btn-sm max-sm:h-11" :disabled="working" :title="$t('sync.search.selectedHint')" data-testid="search-all" @click="searchAll">
            <Search class="size-4" />{{ $t("inbox.searchAll", { networks: searchNetworks.map((n) => networkInfo[n].name).join(", ") }) }}
          </button>
          <button type="button" class="btn btn-ghost btn-sm max-sm:h-11" :aria-expanded="noneOpen" data-testid="none-list" @click="noneOpen = !noneOpen">
            <component :is="noneOpen ? ChevronUp : ChevronDown" class="size-4" />{{ $t(noneOpen ? "inbox.hideList" : "inbox.showList") }}
          </button>
        </div>
        <div v-if="noneOpen" class="p-3">
          <ProfileList v-if="empty.length" :queue="empty" :picks="picks" :bulk="overview.bulk" :login-search="overview.loginSearch" mode="search" @update:pick="setPick" @changed="emit('changed')" />
          <p v-else class="py-4 text-center text-sm text-base-content/70">{{ $t("sync.filters.empty", { query: search.trim() }) }}</p>
        </div>
      </div>
    </section>
    <p v-else class="rounded-box border border-base-300 bg-base-100 p-8 text-center text-sm text-base-content/70" data-testid="step-empty">{{ $t("inbox.empty") }}</p>
  </div>
</template>
