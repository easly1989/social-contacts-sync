<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";
import { ArrowRight, Check, CircleAlert, ImagePlus, Info, ListChecks, Pin, RefreshCw, RotateCcw, Search, ShieldCheck, Square, TriangleAlert } from "lucide-vue-next";

import PhotoZoom from "../PhotoZoom.vue";
import SourceBadge from "../SourceBadge.vue";
import SourceMark from "../SourceMark.vue";
import StatTile from "../StatTile.vue";
import SyncSettings from "./SyncSettings.vue";
import SyncSkipped from "./SyncSkipped.vue";
import TelegramLink from "../TelegramLink.vue";
import WhatsAppLink from "../WhatsAppLink.vue";
import { api } from "../../api";
import { number } from "../../format";
import { isDesktop } from "../../settings";
import { loginOf, refreshLogins, signInTo } from "../../loginSearch";
import { linkedinNoticeSeen, linkedinRereads, linkNetworks, loginNetworks } from "../../profileLinks";
import { networkInfo } from "../../profileNetworks";
import { resetRun, run, running, skipNetwork, startError, startRun, stopRun } from "../../runState";
import { sourceInfo } from "../../sources";
import { isNetwork, selectedSources, syncPrefs } from "../../syncPrefs";
import { GoogleStats, LinkedNetworks, PinnedProfiles, RunOptions, SessionStatus, SocialNetwork, SourceId, SourceKey, SyncIssue, SyncProgress } from "../../../../interfaces/api";

// Sync › Run (issue #82, mockups in #76): what a sync does, then its progress.
// `loaded`: the page knows whether Review is writing, so a start from the Dashboard can wait for it.
const props = defineProps<{ blocked?: boolean; loaded?: boolean }>();
const emit = defineEmits<{ review: [] }>();
const route = useRoute();
const router = useRouter();
const { locale, t } = useI18n();

const status = ref<SessionStatus>();
const stats = ref<GoogleStats>();
const linked = ref<LinkedNetworks>();
const pinned = ref<PinnedProfiles>({});
// Start waits for it: the LinkedIn notice depends on it.
const pinnedLoaded = isDesktop.value ? api.pinnedProfiles().then((p) => void (pinned.value = p), () => undefined) : Promise.resolve();
let gone = false;
onBeforeUnmount(() => {
  gone = true;
  startError.value = undefined;
});
onMounted(async () => {
  void refreshLogins();
  [status.value, stats.value, linked.value] = await Promise.all([api.status(), api.stats().catch(() => undefined), api.linkedNetworks().catch(() => undefined)]);
  // "Sync now" on the Dashboard comes here and starts with the saved settings (issue #119).
  if (!route.query.start) return;
  await router.replace({ query: { step: "run" } });
  if (!props.loaded) await new Promise<void>((resolve) => watch(() => props.loaded, (ready) => ready && resolve(), { immediate: true }));
  if (gone || running.value || props.blocked || !selected.value.length) return;
  // The result of an earlier sync stays until it is closed: a new one starts from the options.
  if (run.started) resetRun();
  void start();
});

const options = computed(() => syncPrefs.value.options);
// Fill in missing photos and "I decide every contact" are chips (issue #119); the others wait under Advanced (issue #107).
const optionKeys: (keyof RunOptions)[] = ["updatePinned"];
const advancedKeys: (keyof RunOptions)[] = ["lookDifferent"];
// "I decide every contact" applies nothing: the two options that apply photos don't count then.
const optionDisabled = (key: keyof RunOptions) => options.value.decideAll && (key === "fillMissing" || key === "updatePinned");

const selected = computed(() => selectedSources(status.value, linked.value));
const nameOf = (key: SourceKey) => (isNetwork(key) ? linkNetworks[key].name : sourceInfo[key as SourceId].name);
// Desktop: a login network without a session isn't read with the login; said before starting, with the sign-in (issue #107).
const withoutLogin = computed(() => (isDesktop.value ? selected.value.filter((k) => loginNetworks.includes(k) && !loginOf(k)?.loggedIn) : []));
const signingIn = ref<string>();
async function signIn(network: string): Promise<void> {
  signingIn.value = network;
  await signInTo(network as SocialNetwork);
  signingIn.value = undefined;
}

const withoutPhoto = computed(() => (stats.value ? stats.value.totalContacts - stats.value.withPhoto : undefined));
// Desktop: pinned profiles read again with the login, per network up to the cap.
const toRead = computed(() =>
  Object.entries(pinned.value).reduce(
    (n, [network, count]) =>
      n + ((network === "linkedin" && !linkedinRereads.value) || !selected.value.includes(network as SourceKey) || (isDesktop.value && !loginOf(network)?.loggedIn) ? 0 : Math.min(count ?? 0, syncPrefs.value.readsCap)),
    0
  )
);
// Google takes about 40 photos a minute; a profile is read every 3–7 seconds.
const estimate = computed(() => {
  if (!stats.value) return undefined;
  const writes = options.value.decideAll ? 0 : options.value.fillMissing ? (withoutPhoto.value ?? 0) : 0;
  return Math.max(1, Math.ceil((writes * 1.5 + toRead.value * 5) / 60));
});

// The first sync that would read LinkedIn profiles with the login says so once (issue #80).
const linkedinNotice = ref<HTMLDialogElement>();
const starting = ref(false);
async function start(): Promise<void> {
  if (starting.value) return;
  starting.value = true;
  try {
    await pinnedLoaded;
    // A click and the start from the Dashboard can both get here: one run.
    if (gone || run.started) return;
    if (isDesktop.value && linkedinRereads.value && !linkedinNoticeSeen.value && selected.value.includes("linkedin") && pinned.value.linkedin) return linkedinNotice.value?.showModal();
    startRun(selected.value);
  } finally {
    starting.value = false;
  }
}
function answerNotice(keepReading: boolean): void {
  linkedinRereads.value = keepReading;
  linkedinNoticeSeen.value = true;
  linkedinNotice.value?.close();
  if (!run.started) startRun(selected.value);
}

// While it runs.
const done = computed(() => Boolean(run.runId));
const applied = computed(() => run.counters.added + run.counters.replaced);
const queued = computed(() => run.counters.queued ?? 0);
const readNetworks = computed(() => Object.entries(run.reads) as [keyof typeof networkInfo, NonNullable<NonNullable<SyncProgress["reads"]>["instagram"]>][]);
const title = computed(() => (run.error ? t("runTab.failed") : run.cancelled ? t("syncRun.stopped") : done.value ? t("syncRun.done") : t("syncRun.running")));
// A problem shows where it happens, with its fix; the sync goes on with the other sources (issue #107).
const signInStops = ["signin", "notSignedIn", "signedOut"];
const issueName = (issue: SyncIssue) => nameOf((issue.network ?? issue.source) as SourceKey);
const reconnecting = ref<SourceId>();
const eta = computed(() => {
  if (!run.total || run.checked < 5 || done.value) return undefined;
  const perContact = (Date.now() - run.startedAt) / run.checked;
  return Math.max(1, Math.round((perContact * (run.total - run.checked)) / 60000));
});
const counts = () => t("runTab.counts", { applied: number(applied.value, locale.value), queued: number(queued.value, locale.value), noMatch: number(run.counters.noMatch, locale.value), errors: number(run.counters.errors, locale.value) });
// One status message for screen readers, every few seconds rather than at each contact.
const announced = ref("");
let timer: number | undefined;
const disconnected = ref(false);
const restarting = ref(false);
// Desktop: a sync stuck on a call that never answers; the window reloads once the new server is up.
function restart(): void {
  restarting.value = true;
  void api.restartServer().catch(() => (restarting.value = false));
}
watch(
  () => run.started,
  (started) => {
    window.clearInterval(timer);
    if (!started) return;
    timer = window.setInterval(() => {
      announced.value = counts();
      disconnected.value = Boolean(run.lastEventAt) && running.value && Date.now() - run.lastEventAt! > 60_000;
    }, 4000);
  },
  { immediate: true }
);
watch(done, (finished) => finished && (announced.value = counts()));
onBeforeUnmount(() => window.clearInterval(timer));
const photo = (base64: string) => `data:image/jpeg;base64,${base64}`;
const stoppedReason = (network: keyof typeof networkInfo, stopped: string) => t(`report.profileReads.${stopped.startsWith("error") ? "error" : stopped}`, { network: networkInfo[network].name });
</script>

<template>
  <!-- Before starting -->
  <div v-if="!run.started" class="space-y-5">
    <!-- One click starts with what is saved (issue #119); the chips change it in place. -->
    <section class="rounded-box border border-base-300 bg-base-100 p-6" data-testid="sync-now">
      <div class="flex flex-wrap items-center gap-4">
        <p class="min-w-[14rem] flex-1 text-sm text-base-content/70">{{ $t("syncNow.lead") }}</p>
        <button type="button" class="btn btn-primary btn-lg max-sm:w-full" :disabled="!selected.length || blocked || starting" data-testid="run-start" @click="start"><RefreshCw class="size-5" />{{ $t("dashboard.syncNow") }}</button>
      </div>
      <SyncSkipped :status="status" :linked="linked" />
      <div v-if="startError" role="alert" class="alert alert-error alert-soft mt-3" data-testid="start-error"><CircleAlert class="size-5" /><span>{{ startError }}</span></div>
      <p v-if="blocked" class="mt-3 text-sm text-warning" data-testid="run-blocked">{{ $t("runTab.blocked") }}</p>
      <div class="mt-4 border-t border-base-300 pt-4"><SyncSettings v-if="status" :status="status" :linked="linked" /></div>
    </section>
    <div class="grid gap-5 xl:grid-cols-[1fr_320px]">
    <section class="rounded-box border border-base-300 bg-base-100 p-6" data-testid="run-options">
      <h2 class="font-semibold">{{ $t("runTab.optionsTitle") }}</h2>
      <p class="mt-0.5 text-sm text-base-content/60">{{ $t("runTab.optionsLead") }}</p>
      <div class="mt-4 space-y-2">
        <label
          v-for="key in optionKeys"
          :key="key"
          class="flex cursor-pointer gap-3 rounded-xl border px-4 py-3"
          :class="[options[key] && !optionDisabled(key) ? 'border-primary bg-primary/5' : 'border-base-300', { 'opacity-60': optionDisabled(key) }]"
        >
          <input v-model="syncPrefs.options[key]" type="checkbox" class="checkbox checkbox-primary checkbox-sm mt-0.5" :disabled="optionDisabled(key)" />
          <div class="flex-1">
            <div class="text-sm font-semibold">{{ $t(`runTab.options.${key}.title`) }}</div>
            <div class="mt-0.5 text-sm text-base-content/60">{{ $t(`runTab.options.${key}.text`) }}</div>
          </div>
        </label>
      </div>
      <details class="mt-4" data-testid="run-advanced">
        <summary class="cursor-pointer text-sm font-medium">{{ $t("runTab.advanced") }}</summary>
        <div class="mt-3 space-y-2">
          <label
            v-for="key in advancedKeys"
            :key="key"
            class="flex cursor-pointer gap-3 rounded-xl border px-4 py-3"
            :class="[options[key] && !optionDisabled(key) ? 'border-primary bg-primary/5' : 'border-base-300', { 'opacity-60': optionDisabled(key) }]"
          >
            <input v-model="syncPrefs.options[key]" type="checkbox" class="checkbox checkbox-primary checkbox-sm mt-0.5" :disabled="optionDisabled(key)" />
            <div class="flex-1">
              <div class="text-sm font-semibold">{{ $t(`runTab.options.${key}.title`) }}</div>
              <div class="mt-0.5 text-sm text-base-content/60">{{ $t(`runTab.options.${key}.text`) }}</div>
            </div>
          </label>
          <div v-if="isDesktop" class="flex flex-wrap items-center gap-3 rounded-xl bg-base-200/60 px-4 py-3 text-sm">
            <label for="reads-cap" class="flex-1">{{ $t("runTab.cap") }}</label>
            <input id="reads-cap" v-model.number="syncPrefs.readsCap" type="number" min="1" max="1000" class="input input-sm w-24" />
            <p class="w-full text-xs text-base-content/60">{{ $t("runTab.capHint") }}</p>
          </div>
        </div>
      </details>
      <p class="mt-3 text-sm text-base-content/60">{{ $t("runTab.restWaits") }}</p>
    </section>

    <div class="space-y-5">
      <section class="rounded-box border border-base-300 bg-base-100 p-6" data-testid="run-summary">
        <h2 class="font-semibold">{{ $t("syncSetup.summary") }}</h2>
        <dl class="mt-4 space-y-3 text-sm">
          <div class="flex justify-between"><dt class="text-base-content/60">{{ $t("syncSetup.contacts") }}</dt><dd class="font-semibold tabular-nums">{{ stats ? number(stats.totalContacts, locale) : "—" }}</dd></div>
          <div class="flex justify-between"><dt class="text-base-content/60">{{ $t("syncSetup.withoutPhoto") }}</dt><dd class="font-semibold tabular-nums">{{ withoutPhoto !== undefined ? number(withoutPhoto, locale) : "—" }}</dd></div>
          <div v-if="isDesktop" class="flex justify-between"><dt class="text-base-content/60">{{ $t("runTab.toRead") }}</dt><dd class="font-semibold tabular-nums">{{ number(toRead, locale) }}</dd></div>
          <div class="flex items-center justify-between gap-2">
            <dt class="text-base-content/60">{{ $t("syncSetup.sources") }}</dt>
            <dd class="flex flex-wrap justify-end gap-1"><span v-for="s in selected" :key="s" :title="nameOf(s)"><SourceMark :source="s" size="size-6" icon-size="size-3.5" /></span></dd>
          </div>
          <div class="flex justify-between"><dt class="text-base-content/60">{{ $t("syncSetup.estimate") }}</dt><dd class="font-semibold">{{ estimate ? $t("syncSetup.upTo", { minutes: estimate }) : "—" }}</dd></div>
        </dl>
        <p v-for="network in withoutLogin" :key="network" class="mt-3 flex flex-wrap items-center gap-2 rounded-lg bg-warning/10 px-3 py-2 text-xs" data-testid="run-no-login">
          <TriangleAlert class="size-4 shrink-0 text-warning" /><span class="flex-1">{{ $t("runTab.noLogin", { network: nameOf(network) }) }}</span>
          <button type="button" class="btn btn-xs" :disabled="signingIn === network" @click="signIn(network)">{{ $t("sources.signIn") }}</button>
        </p>
        <div class="mt-3 flex gap-2 rounded-lg bg-base-200 p-3 text-xs text-base-content/60">
          <ShieldCheck class="size-4 shrink-0 text-success" /><span>{{ $t("runTab.safeNote") }}</span>
        </div>
      </section>
      <p class="flex gap-2 px-1 text-xs text-base-content/50"><Info class="size-4 shrink-0" />{{ $t("syncSetup.rateNote") }}</p>
    </div>
    </div>
  </div>

  <!-- Running, or done -->
  <div v-else class="space-y-5" data-testid="run-progress">
    <p class="sr-only" role="status">{{ announced }}</p>
    <div v-if="run.error || disconnected" role="alert" class="alert alert-error alert-soft">
      <CircleAlert class="size-5" /><span>{{ run.error ?? $t("sync.disconnected") }}</span>
      <button v-if="run.error" type="button" class="btn btn-sm" data-testid="run-back" @click="resetRun">{{ $t("runTab.back") }}</button>
      <button v-if="disconnected && isDesktop" type="button" class="btn btn-sm" :disabled="restarting" data-testid="run-restart" @click="restart">
        <span v-if="restarting" class="loading loading-spinner loading-xs"></span><RotateCcw v-else class="size-4" />{{ $t("sync.restartServer") }}
      </button>
    </div>

    <section class="rounded-box border bg-base-100 p-6" :class="done ? 'border-success/40' : 'border-base-300'">
      <div class="flex flex-wrap items-center gap-3">
        <span v-if="done" class="grid size-10 place-items-center rounded-full bg-success text-success-content"><Check class="size-5" /></span>
        <div class="min-w-[14rem] flex-1">
          <h2 class="text-lg font-bold">{{ title }}</h2>
          <p class="text-sm text-base-content/60">{{ done ? $t("syncRun.checked", { checked: number(run.checked, locale), total: number(run.total ?? run.checked, locale) }) : eta ? $t("syncRun.eta", { minutes: eta }) : $t("runTab.keepOpen") }}</p>
        </div>
        <button v-if="queued" type="button" class="btn btn-primary btn-sm" @click="emit('review')"><ListChecks class="size-4" />{{ $t("runTab.startReviewing", queued) }}</button>
        <router-link v-if="done" :to="`/app/history/${run.runId}`" class="btn btn-sm">{{ $t("syncRun.openReport") }}<ArrowRight class="size-4" /></router-link>
        <button v-if="done" type="button" class="btn btn-ghost btn-sm" @click="resetRun">{{ $t("runTab.again") }}</button>
        <button v-else-if="running" type="button" class="btn btn-ghost btn-sm text-error" :disabled="run.stopping" @click="stopRun"><Square class="size-4" />{{ run.stopping ? $t("syncRun.stopping") : $t("syncRun.stop") }}</button>
      </div>

      <ol class="mt-5 space-y-4">
        <li v-if="readNetworks.length" data-testid="phase-profiles">
          <div class="flex items-center gap-2 text-sm font-semibold">
            <span class="grid size-5 place-items-center rounded-full text-[11px]" :class="run.phase === 'profiles' ? 'bg-primary text-primary-content' : 'bg-success text-success-content'">1</span>{{ $t("runTab.phaseProfiles") }}
          </div>
          <ul class="mt-2 space-y-1.5 pl-7 text-sm">
            <li v-for="[network, read] in readNetworks" :key="network" class="flex flex-wrap items-center gap-x-3">
              <span class="w-20 font-medium">{{ networkInfo[network].name }}</span>
              <progress class="progress progress-primary h-1.5 w-32" :value="read.read" :max="read.total || 1"></progress>
              <span class="text-base-content/60">{{ $t("runTab.readOf", { read: number(read.read, locale), total: number(read.total, locale) }) }}</span>
              <span v-if="read.stopped" class="text-xs text-warning">{{ stoppedReason(network, read.stopped) }}</span>
              <template v-if="read.stopped && signInStops.includes(read.stopped) && running">
                <button type="button" class="btn btn-warning btn-xs" :disabled="signingIn === network" data-testid="reads-sign-in" @click="signIn(network)">{{ $t("sources.signInAgain") }}</button>
                <button type="button" class="btn btn-ghost btn-xs" @click="skipNetwork(network)">{{ $t("runTab.skipNetwork", { network: networkInfo[network].name }) }}</button>
              </template>
              <span v-if="read.answer" class="w-full text-xs text-base-content/60" data-testid="reads-answer">
                {{ $t("report.profileReads.answer", { network: networkInfo[network].name }) }} <code class="select-all break-words">{{ read.answer }}</code>
              </span>
            </li>
          </ul>
        </li>
        <li data-testid="phase-photos">
          <div class="flex items-center gap-2 text-sm font-semibold">
            <span v-if="readNetworks.length" class="grid size-5 place-items-center rounded-full text-[11px]" :class="done ? 'bg-success text-success-content' : run.phase === 'photos' ? 'bg-primary text-primary-content' : 'bg-base-300'">2</span>{{ $t("runTab.phasePhotos") }}
          </div>
          <div class="mt-2" :class="{ 'pl-7': readNetworks.length }">
            <div class="flex items-end justify-between text-sm">
              <span class="text-base-content/70">{{ run.total === undefined ? $t("syncRun.loading") : $t("syncRun.checked", { checked: number(run.checked, locale), total: number(run.total, locale) }) }}</span>
              <span class="tabular-nums text-base-content/60">{{ Math.floor(run.progress) }}%</span>
            </div>
            <progress class="progress progress-primary mt-2 h-2.5 w-full" :value="run.progress" max="100"></progress>
            <div v-for="issue in run.issues" :key="issue.network ?? issue.source" class="mt-3 rounded-lg border border-error/30 bg-error/5 px-3 py-2 text-sm" data-testid="run-issue">
              <div class="flex flex-wrap items-center gap-3">
                <CircleAlert class="size-4 shrink-0 text-error" />
                <span class="min-w-[12rem] flex-1">{{ $t("runTab.issue", { source: issueName(issue), checked: number(issue.checked, locale) }) }}</span>
                <button v-if="(issue.source === 'whatsapp' || issue.source === 'telegram') && reconnecting !== issue.source" type="button" class="btn btn-sm" @click="reconnecting = issue.source">
                  {{ $t("runTab.reconnect", { source: issueName(issue) }) }}
                </button>
              </div>
              <p v-if="issue.message" class="mt-1 pl-7 text-xs text-base-content/60">{{ issue.message }}</p>
              <div v-if="reconnecting === issue.source" class="mt-3 pl-7">
                <WhatsAppLink v-if="issue.source === 'whatsapp'" :size="160" />
                <TelegramLink v-else class="max-w-sm" />
              </div>
            </div>
          </div>
        </li>
      </ol>
    </section>

    <div class="grid grid-cols-2 gap-4 lg:grid-cols-4">
      <StatTile :label="$t('runTab.applied')" :value="number(applied, locale)" :icon="ImagePlus" tone="text-success" data-testid="count-applied" />
      <StatTile :label="$t('runTab.toReview')" :value="number(queued, locale)" :icon="ListChecks" tone="text-primary" data-testid="count-queued" />
      <StatTile :label="$t('outcomes.noMatch')" :value="number(run.counters.noMatch, locale)" :icon="Search" data-testid="count-nomatch" />
      <StatTile :label="$t('outcomes.errors')" :value="number(run.counters.errors, locale)" :icon="CircleAlert" tone="text-error" data-testid="count-errors" />
    </div>

    <section v-if="run.latest.length" class="rounded-box border border-base-300 bg-base-100 p-6">
      <div class="flex items-center">
        <h2 class="flex-1 font-semibold">{{ $t("runTab.justApplied") }}</h2>
        <span class="text-xs text-base-content/50">{{ $t("syncRun.newestFirst") }}</span>
      </div>
      <ul class="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4" :aria-label="$t('runTab.justApplied')">
        <li v-for="item in run.latest" :key="item.key" class="flex items-center gap-3 rounded-xl bg-base-200/60 p-2.5">
          <PhotoZoom :src="photo(item.image)" :name="item.name"><img :src="photo(item.image)" alt="" class="size-10 rounded-full object-cover" /></PhotoZoom>
          <div class="min-w-0">
            <div class="truncate text-sm font-medium">{{ item.name ?? $t("sync.review.unknown") }}</div>
            <div class="flex flex-wrap items-center gap-1">
              <SourceBadge :source="item.source" :network="item.network" />
              <span v-if="item.pinned" class="flex items-center gap-0.5 text-[11px] text-primary"><Pin class="size-3" />{{ $t("runTab.updatedPinned") }}</span>
            </div>
          </div>
        </li>
      </ul>
    </section>
  </div>

  <dialog ref="linkedinNotice" class="modal" aria-labelledby="linkedin-notice-title" data-testid="linkedin-notice">
    <div class="modal-box">
      <h3 id="linkedin-notice-title" class="text-lg font-bold">{{ $t("links.linkedinNoticeTitle") }}</h3>
      <p class="mt-2 text-sm text-base-content/70">{{ $t("links.linkedinNoticeText", { count: pinned.linkedin ?? 0 }, pinned.linkedin ?? 0) }}</p>
      <p class="mt-2 text-xs text-base-content/60">{{ $t("links.linkedinNoticeHint") }}</p>
      <div class="modal-action flex-wrap">
        <button type="button" class="btn btn-ghost" @click="answerNotice(false)">{{ $t("links.linkedinTurnOff") }}</button>
        <button type="button" class="btn btn-primary" @click="answerNotice(true)">{{ $t("links.linkedinGotIt") }}</button>
      </div>
    </div>
    <form method="dialog" class="modal-backdrop"><button tabindex="-1" aria-hidden="true">{{ $t("common.cancel") }}</button></form>
  </dialog>
</template>
