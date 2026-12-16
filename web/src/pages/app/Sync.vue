<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useI18n } from "vue-i18n";
import { ArrowLeft, ArrowRight, ChevronDown, RefreshCw } from "lucide-vue-next";

import AppShell from "../../components/AppShell.vue";
import LoginSearchNotice from "../../components/profiles/LoginSearchNotice.vue";
import ReviewInbox from "../../components/profiles/ReviewInbox.vue";
import RunTab from "../../components/sync/RunTab.vue";
import SourceOrder from "../../components/sync/SourceOrder.vue";
import SyncSummary from "../../components/sync/SyncSummary.vue";
import { api } from "../../api";
import { number } from "../../format";
import { socialLogins } from "../../loginSearch";
import { loadReviewCount, reviewCount } from "../../reviewState";
import { undoing } from "../../bulkState";
import { runUndo } from "../../runUndo";
import { run, running } from "../../runState";
import { signInAgainIfNeeded } from "../../signInAgain";
import { notify, notifyError } from "../../toasts";
import { networkInfo } from "../../profileNetworks";
import { ProfilesOverview, SocialNetwork } from "../../../../interfaces/api";

// Sync (issues #107, #118): four steps, each with its own address, all skippable and reachable from the stepper.
const route = useRoute();
const router = useRouter();
const { t, locale } = useI18n();

const steps = ["sources", "run", "review", "summary"] as const;
type Step = (typeof steps)[number];
// The tabs before issue #107, and the steps Profiles, Photos and To search before issue #118, lead to their step.
const legacy: Record<string, Step> = { profiles: "review", photos: "review", search: "review" };
const step = computed<Step>(() => {
  const asked = String(route.query.step ?? route.query.tab);
  const known = (steps as readonly string[]).includes(asked) ? (asked as Step) : legacy[asked];
  return known ?? "run";
});
const index = computed(() => steps.indexOf(step.value));
const go = (key: Step) => router.replace({ query: { step: key } });
const next = () => index.value < steps.length - 1 && go(steps[index.value + 1]);
const back = () => index.value > 0 && go(steps[index.value - 1]);

const overview = ref<ProfilesOverview>();
const loadError = ref(false);

async function load(): Promise<void> {
  try {
    overview.value = await api.profiles();
    // The sidebar's count: one for the whole inbox.
    reviewCount.value = overview.value.suggestions.length;
    socialLogins.value = overview.value.scans ?? socialLogins.value;
    loadError.value = false;
  } catch {
    loadError.value = !overview.value;
    await signInAgainIfNeeded(router);
  }
}
// The counts in the stepper come with the address book.
onMounted(() => void load());

// While a search, a scan, a bulk confirm or a sync runs, its progress (and what a sync queues) comes in.
let poll: number | undefined;
const busy = computed(
  () => running.value || overview.value?.search.running || overview.value?.bulk?.running || overview.value?.loginSearch?.running || overview.value?.scans?.some((s) => s.running)
);
onMounted(() => (poll = window.setInterval(() => busy.value && (step.value !== "run" || overview.value?.bulk?.running) && void load(), 2500)));
let leftPage = false;
onBeforeUnmount(() => {
  window.clearInterval(poll);
  leftPage = true;
});
// A finished sync leaves new cards.
watch(
  () => run.runId,
  async (runId) => {
    if (!runId) return;
    const watching = step.value === "run" && !run.cancelled && Boolean(run.counters.queued);
    void loadReviewCount(true);
    // The inbox opens on what this sync queued, so its list is read first (issue #119).
    await load();
    // Watching it end, the person lands on what is left to decide.
    // Not after the person left the page while the list was read.
    if (leftPage || !watching || step.value !== "run") return;
    notify(t("dashboard.syncResult", { applied: run.counters.added + run.counters.replaced, queued: run.counters.queued }), { label: t("profiles.open"), run: () => go("review") });
    go("review");
  }
);

// When a bulk confirm ends: how it went.
watch(
  () => overview.value?.bulk?.running,
  (running, was) => {
    const bulk = overview.value?.bulk;
    if (was !== true || running || !bulk) return;
    // What it did is told by Review's undo bar, with the Undo: no second message here.
    if (bulk.failed.length)
      notifyError(
        t("profiles.list.failed", { count: bulk.failed.length, names: bulk.failed.map((f) => f.name).join(", ") }, bulk.failed.length),
        undefined,
        bulk.failed.map((f) => `${f.name}: ${f.error}`).join("\n")
      );
  }
);
// When a search with the login ends: what it found, and which site said no.
watch(
  () => overview.value?.loginSearch?.running,
  (running, was) => {
    const search = overview.value?.loginSearch;
    if (was !== true || running || !search) return;
    notify(t("sync.search.done", search.suggested));
    for (const stop of search.stopped ?? []) {
      const [reason, network] = [stop.slice(0, stop.lastIndexOf(":")), stop.slice(stop.lastIndexOf(":") + 1)];
      const name = networkInfo[network as SocialNetwork]?.name ?? network;
      notifyError(t(`sync.search.stopped.${reason.startsWith("error") ? "error" : reason}`, { network: name }));
    }
  }
);

// Review writes the address book in bulk, or an undo of it runs: a sync would work from older photos (issue #118).
const blocked = computed(() => Boolean(overview.value?.bulk?.running) || Boolean(undoing.value) || Boolean(runUndo.value));
const count = (key: Step) => (key === "review" ? overview.value?.suggestions.length : undefined);
const runLabel = computed(() => (running.value ? `${Math.floor(run.progress)}%` : ""));
const menuOpen = ref(false);
</script>

<template>
  <AppShell :title="$t('sync.title')" :subtitle="$t('sync.subtitle')">
    <template #actions>
      <button type="button" class="btn btn-ghost btn-sm" @click="load"><RefreshCw class="size-4" />{{ $t("dashboard.refresh") }}</button>
    </template>

    <div class="flex flex-col gap-4">
      <!-- The stepper; on a phone, folded into "Step N of M" with the steps in a menu. -->
      <nav :aria-label="$t('wizard.label')" data-testid="wizard-steps">
        <ol class="hidden items-center gap-2 md:flex">
          <template v-for="(key, i) in steps" :key="key">
            <li v-if="i" class="h-px min-w-3 flex-1 bg-base-300" aria-hidden="true"></li>
            <li>
              <button
                type="button"
                class="flex items-center gap-2 rounded-full px-1 py-1 text-sm whitespace-nowrap"
                :class="key === step ? 'font-semibold text-base-content' : 'text-base-content/70 hover:text-base-content'"
                :aria-current="key === step ? 'step' : undefined"
                :data-testid="`wizard-step-${key}`"
                @click="go(key)"
              >
                <span
                  class="grid size-6 place-items-center rounded-full border text-xs font-semibold"
                  :class="key === step ? 'border-base-content bg-base-content text-base-100' : i < index ? 'border-base-content/40 text-base-content' : 'border-base-300'"
                  >{{ i + 1 }}</span
                >{{ $t(`wizard.steps.${key}`) }}<span v-if="count(key)" class="badge badge-sm border-0 bg-base-content text-base-100">{{ number(count(key)!, locale) }}</span
                ><span v-if="key === 'run' && runLabel" class="text-xs font-semibold">{{ runLabel }}</span>
              </button>
            </li>
          </template>
        </ol>
        <div class="md:hidden">
          <button type="button" class="flex w-full items-center gap-3 rounded-box border border-base-300 bg-base-100 px-3 py-2 text-left" :aria-expanded="menuOpen" @click="menuOpen = !menuOpen">
            <span class="radial-progress text-[10px] text-base-content" :style="{ '--value': ((index + 1) / steps.length) * 100, '--size': '2rem', '--thickness': '3px' }" aria-hidden="true">{{ index + 1 }}/{{ steps.length }}</span>
            <span class="flex-1"
              ><span class="block text-xs text-base-content/70">{{ $t("wizard.stepOf", { step: index + 1, total: steps.length }) }}</span><b>{{ $t(`wizard.steps.${step}`) }}</b></span
            ><ChevronDown class="size-4" aria-hidden="true" />
          </button>
          <ol v-if="menuOpen" class="menu mt-1 w-full rounded-box border border-base-300 bg-base-100">
            <li v-for="(key, i) in steps" :key="key">
              <button type="button" :class="{ 'menu-active': key === step }" :aria-current="key === step ? 'step' : undefined" @click="go(key), (menuOpen = false)">
                {{ i + 1 }}. {{ $t(`wizard.steps.${key}`) }}<span v-if="count(key)" class="badge badge-sm border-0 bg-base-content text-base-100">{{ number(count(key)!, locale) }}</span>
              </button>
            </li>
          </ol>
        </div>
      </nav>

      <header>
        <div class="hidden text-xs font-semibold text-base-content/70 md:block">{{ $t("wizard.stepOf", { step: index + 1, total: steps.length }) }}</div>
        <h2 class="text-xl font-bold">{{ $t(`wizard.titles.${step}`) }}</h2>
        <p class="text-sm text-base-content/70">{{ $t(`wizard.leads.${step}`) }}</p>
      </header>

      <SourceOrder v-if="step === 'sources'" />
      <RunTab v-else-if="step === 'run'" :blocked="blocked" :loaded="Boolean(overview) || loadError" @review="go('review')" />
      <SyncSummary v-else-if="step === 'summary'" :overview="overview" :blocked="blocked" @run="go('run')" />
      <ReviewInbox v-else-if="overview" :overview="overview" @changed="load" />
      <div v-else-if="loadError" class="flex flex-col items-center gap-3 py-12 text-sm text-base-content/70">
        {{ $t("contacts.errors.load") }}<button type="button" class="btn btn-sm" @click="load"><RefreshCw class="size-4" />{{ $t("contacts.retry") }}</button>
      </div>
      <div v-else class="grid place-items-center py-12"><span class="loading loading-spinner"></span></div>

      <!-- Back, Skip and Next on every step. -->
      <footer class="sticky bottom-16 z-10 lg:bottom-0 flex flex-wrap items-center gap-2 border-t border-base-300 bg-base-200/95 py-3 backdrop-blur" data-testid="wizard-footer">
        <button v-if="index > 0" type="button" class="btn btn-ghost btn-sm max-sm:h-11" @click="back"><ArrowLeft class="size-4" />{{ $t(`wizard.steps.${steps[index - 1]}`) }}</button>
        <span class="flex-1"></span>
        <button v-if="index > 0 && index < steps.length - 1" type="button" class="btn btn-ghost btn-sm max-sm:h-11" data-testid="wizard-skip" @click="next">{{ $t("wizard.skip") }}</button>
        <button v-if="index < steps.length - 1" type="button" class="btn btn-sm max-sm:h-11" :class="(step === 'review' && overview?.suggestions.length) || (step === 'run' && !run.started) ? '' : 'btn-primary'" data-testid="wizard-next" @click="next">
          {{ $t(`wizard.steps.${steps[index + 1]}`) }}<ArrowRight class="size-4" />
        </button>
      </footer>
    </div>
    <LoginSearchNotice />
  </AppShell>
</template>
