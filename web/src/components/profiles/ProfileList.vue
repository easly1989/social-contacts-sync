<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Check, Search, Square } from "lucide-vue-next";

import ProfileCard from "./ProfileCard.vue";
import { api } from "../../api";
import { number } from "../../format";
import { confirmLoginSearch, loginSearchNetworks, signedIn } from "../../loginSearch";
import { hasChoice, linkRequest, ProfilePick } from "../../profilePick";
import { networkInfo } from "../../profileNetworks";
import { notifyError } from "../../toasts";
import { LoginSearchState, ProfileBulkState, ProfileSuggestion } from "../../../../interfaces/api";

// The contacts of one inbox group, one card each (issues #65, #81): select some, then
// confirm what each has ticked in one go, in the background at Google's pace.
// `mode` "search": the group of contacts with nothing found (issue #118).
// `keys` (issue #118): the keyboard works on one card at a time while focus is in the list (a click in it is enough): 1–9 pick a photo, Enter confirms, S skips, N is "None of these", ↓ and ↑ move.
const props = defineProps<{ queue: ProfileSuggestion[]; picks: Record<string, ProfilePick>; bulk?: ProfileBulkState; loginSearch?: LoginSearchState; mode?: "search"; keys?: boolean }>();
const emit = defineEmits<{ "update:pick": [contactId: string, pick: ProfilePick]; changed: [] }>();
const { t, locale } = useI18n();

const pageSize = 20;
const shown = ref(pageSize);
const visible = computed(() => props.queue.slice(0, shown.value));

const selected = ref(new Set<string>());
// Contacts that left the queue leave the selection too.
watch(
  () => props.queue.map((s) => s.contactId).join(),
  () => {
    const ids = new Set(props.queue.map((s) => s.contactId));
    selected.value = new Set([...selected.value].filter((id) => ids.has(id)));
  }
);
const allSelected = computed(() => props.queue.length > 0 && selected.value.size === props.queue.length);
function selectAll(on: boolean): void {
  selected.value = new Set(on ? props.queue.map((s) => s.contactId) : []);
}
function select(id: string, on: boolean): void {
  const next = new Set(selected.value);
  if (on) next.add(id);
  else next.delete(id);
  selected.value = next;
}

const searching = computed(() => Boolean(props.loginSearch?.running));
const running = computed(() => Boolean(props.bulk?.running) || searching.value);
const chosen = computed(() => props.queue.filter((s) => selected.value.has(s.contactId)));
const toLink = computed(() => (props.mode === "search" ? [] : chosen.value.filter((s) => props.picks[s.contactId] && hasChoice(props.picks[s.contactId]))));

async function linkSelected(): Promise<void> {
  try {
    await api.linkProfilesInBulk(toLink.value.map((s) => linkRequest(s, props.picks[s.contactId])));
    selected.value = new Set();
  } catch (e) {
    notifyError(t("profiles.errors.link"), e);
  }
  emit("changed");
}
// The selected cards' names searched with the login (issue #104): at most 25 per run, on the sites the app is signed in to.
const searchNetworks = computed(() => loginSearchNetworks.filter(signedIn));
async function searchSelected(): Promise<void> {
  if (!(await confirmLoginSearch(searchNetworks.value))) return;
  try {
    await api.loginSearchSelected(chosen.value.slice(0, 25).map((s) => s.contactId), searchNetworks.value);
  } catch (e) {
    notifyError(t("sync.search.stopped.error", { network: searchNetworks.value.map((n) => networkInfo[n].name).join(", ") }), e);
  }
  emit("changed");
}
async function stopSearch(): Promise<void> {
  await api.stopLoginSearch().catch(() => undefined);
  emit("changed");
}

async function stop(): Promise<void> {
  await api.stopBulkLink().catch(() => undefined);
  emit("changed");
}
// The card the keys act on: the one clicked or moved to; when it leaves the list, the next one takes its place.
const focus = ref(0);
const current = computed(() => Math.min(focus.value, visible.value.length - 1));
const cards = new Map<string, InstanceType<typeof ProfileCard>>();
const setCard = (id: string, card: unknown) => (card ? cards.set(id, card as InstanceType<typeof ProfileCard>) : cards.delete(id));

async function move(to: number): Promise<void> {
  focus.value = Math.max(0, Math.min(to, props.queue.length - 1));
  if (focus.value >= shown.value) shown.value = focus.value + 1;
  await nextTick();
  document.querySelector("[data-focused]")?.scrollIntoView({ block: "nearest" });
}
function onKey(event: KeyboardEvent): void {
  const target = event.target;
  // Typing in a field isn't a shortcut; the card's own checkboxes and photos are. A button or link keeps its Enter.
  if (target instanceof HTMLInputElement && !["checkbox", "radio"].includes(target.type)) return;
  if (target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement) return;
  if (target instanceof HTMLInputElement && target.type === "radio" && event.key.startsWith("Arrow")) return;
  if (event.ctrlKey || event.metaKey || event.altKey || document.querySelector("dialog[open]")) return;
  const card = cards.get(visible.value[current.value]?.contactId);
  if (event.key === "ArrowDown") void move(current.value + 1);
  else if (event.key === "ArrowUp") void move(current.value - 1);
  else if (!card) return;
  else if (event.key === "Enter" && !(target instanceof HTMLButtonElement || target instanceof HTMLAnchorElement || (target instanceof HTMLElement && target.tagName === "SUMMARY"))) void card.act("link");
  else if (event.key.toLowerCase() === "s") void card.act("skip");
  else if (event.key.toLowerCase() === "n") void card.act("none");
  else if (/^[1-9]$/.test(event.key)) card.pickAt(Number(event.key) - 1);
  else return;
  event.preventDefault();
}

async function noneSelected(): Promise<void> {
  try {
    for (const s of chosen.value) {
      // No candidates: "No photo" for each (issue #104).
      if (props.mode === "search") await api.leaveWithoutPhoto(s.contactId);
      if (s.candidates.length && props.mode !== "search") await api.rejectProfiles(s.contactId, s.candidates.map((c) => c.person.id));
      // A sync's photos: the contact keeps the one it has.
      if (s.queue && props.mode !== "search") await api.keepCurrentPhoto(s.contactId);
    }
    selected.value = new Set();
  } catch (e) {
    notifyError(t("profiles.errors.link"), e);
  }
  emit("changed");
}
</script>

<template>
  <div class="space-y-3 outline-none" data-testid="profile-list" :tabindex="keys ? -1 : undefined" @keydown="keys && onKey($event)">
    <div class="sticky top-0 z-10 flex flex-wrap items-center gap-3 rounded-box border border-base-300 bg-base-100 px-4 py-2.5 shadow-sm">
      <label class="flex items-center gap-2 text-sm font-medium">
        <input type="checkbox" class="checkbox checkbox-sm" :checked="allSelected" :disabled="running" @change="selectAll(($event.target as HTMLInputElement).checked)" />{{ $t("profiles.list.selectAll") }}
      </label>
      <span class="text-sm text-base-content/70">{{ $t("profiles.list.selected", { selected: number(selected.size, locale), total: number(queue.length, locale) }) }}</span>
      <span class="flex-1"></span>
      <template v-if="searching && loginSearch">
        <div class="w-72 max-w-full" data-testid="login-search-progress">
          <div class="text-xs text-base-content/70">{{ $t("sync.search.progress", { done: loginSearch.done, total: loginSearch.total }) }}</div>
          <progress class="progress progress-primary h-1.5 w-full" :value="loginSearch.done" :max="loginSearch.total || 1"></progress>
        </div>
        <button type="button" class="btn btn-sm max-sm:h-11" @click="stopSearch"><Square class="size-4" />{{ $t("profiles.sources.stop") }}</button>
      </template>
      <template v-else-if="running && bulk">
        <div class="w-72 max-w-full" data-testid="bulk-progress">
          <div class="text-xs text-base-content/70">{{ $t("profiles.list.linking", { done: bulk.done, total: bulk.total }) }}</div>
          <progress class="progress progress-primary h-1.5 w-full" :value="bulk.done" :max="bulk.total || 1"></progress>
        </div>
        <button type="button" class="btn btn-sm max-sm:h-11" @click="stop"><Square class="size-4" />{{ $t("profiles.sources.stop") }}</button>
      </template>
      <template v-else>
        <button v-if="searchNetworks.length" type="button" class="btn btn-ghost btn-sm max-sm:h-11" :title="$t('sync.search.selectedHint')" :disabled="!chosen.length" @click="searchSelected">
          <Search class="size-4" />{{ $t("sync.search.selected") }}
        </button>
        <button type="button" class="btn btn-ghost btn-sm max-sm:h-11" :disabled="!chosen.length" @click="noneSelected">{{ mode === "search" ? $t("sync.card.noPhoto") : $t("profiles.none") }}</button>
        <button v-if="mode !== 'search'" type="button" class="btn btn-sm max-sm:h-11" :disabled="!toLink.length" @click="linkSelected">
          <Check class="size-4" />{{ $t("sync.confirmSelected", { count: number(toLink.length, locale) }, toLink.length) }}
        </button>
      </template>
    </div>

    <ProfileCard
      v-for="(s, i) in visible"
      :key="s.contactId"
      :ref="(card) => setCard(s.contactId, card)"
      :suggestion="s"
      :pick="picks[s.contactId]"
      :mode="mode"
      selectable
      :focused="keys && i === current"
      :selected="selected.has(s.contactId)"
      :disabled="running"
      @click="focus = i"
      @update:pick="emit('update:pick', s.contactId, $event)"
      @update:selected="select(s.contactId, $event)"
      @done="emit('changed')"
    />
    <div v-if="queue.length > shown" class="text-center">
      <button type="button" class="btn btn-ghost btn-sm max-sm:h-11" @click="shown += pageSize">{{ $t("profiles.list.more", { count: Math.min(pageSize, queue.length - shown) }) }}</button>
    </div>
  </div>
</template>
