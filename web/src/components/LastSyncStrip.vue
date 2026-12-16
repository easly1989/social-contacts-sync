<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef, watch } from "vue";
import { useI18n } from "vue-i18n";
import { ArrowRight, CircleAlert, RefreshCw, Undo2 } from "lucide-vue-next";

import RunUndoConfirm from "./RunUndoConfirm.vue";
import WaitProgress from "./WaitProgress.vue";
import { api } from "../api";
import { undoing as bulkUndoing } from "../bulkState";
import { number, relativeTime } from "../format";
import { running } from "../runState";
import { keptSummary, runUndo, runUndoShort, undoable, undoShortText, undoWholeRun } from "../runUndo";
import { RunRecord } from "../../../interfaces/api";

// The last sync, with its one-click "Undo all" (issue #121, mockup D): on the Dashboard, and in the sync summary (`compact`: only the buttons, the tiles above have the numbers).
const props = defineProps<{ runId?: string; compact?: boolean }>();
const emit = defineEmits<{ loaded: [record: RunRecord | undefined] }>();
const { locale, t } = useI18n();

const record = ref<RunRecord>();
const loading = ref(Boolean(props.runId));
const confirming = ref(false);
const error = ref<{ message: string; busy: boolean }>();
const progress = useTemplateRef<{ focus: () => void }>("progress");

async function load(): Promise<void> {
  loading.value = Boolean(props.runId);
  record.value = props.runId ? await api.run(props.runId).catch(() => undefined) : undefined;
  loading.value = false;
  emit("loaded", record.value);
}
watch(() => props.runId, load, { immediate: true });

// The undo follows the run itself and hands each reading on; when it ends, the run is read once more.
const mine = computed(() => (runUndo.value?.runId === props.runId ? runUndo.value : undefined));
watch(
  () => mine.value?.record,
  (fresh) => {
    if (!fresh) return;
    record.value = fresh;
    emit("loaded", fresh);
  }
);
watch(runUndo, (now, before) => before?.runId === props.runId && !now && void load());

// The same entries the dialog, the button and the counter count.
const left = computed(() => record.value?.results.filter(undoable).length ?? 0);
const undoneCount = computed(() => record.value?.results.filter((r) => r.undone).length ?? 0);
const keptLeft = computed(() => record.value?.results.filter((r) => r.undoKept).length ?? 0);
const short = computed(() => (runUndoShort.value?.runId === props.runId && !mine.value ? runUndoShort.value : undefined));
const applied = computed(() => (record.value ? record.value.counters.added + record.value.counters.replaced : 0));
const details = computed(() => {
  const c = record.value?.counters;
  if (!c) return [];
  return [
    keptLeft.value ? { text: keptSummary(undoneCount.value, keptLeft.value) } : undefined,
    c.queued && !record.value!.undone ? { text: t("lastSync.toReview", { count: number(c.queued, locale.value) }), to: "/app/sync?step=review" } : undefined,
    c.errors ? { text: t("lastSync.errors", { count: number(c.errors, locale.value) }, c.errors) } : undefined,
    { text: relativeTime(record.value!.startedAt, locale.value) },
  ].filter((part): part is { text: string; to?: string } => Boolean(part));
});
// A sync, another undo or a bulk action in Review writes the same contacts: the server refuses a second one, so the button waits.
const blocked = computed(() => running.value || Boolean(bulkUndoing.value) || Boolean(runUndo.value));
// The server's "busy" note goes when what was running ends.
watch(blocked, (now, before) => before && !now && error.value?.busy && (error.value = undefined));
// Muted, never an alarm: it ends by itself, and the button turns on with it. Says what it waits for when that is known.
const hint = computed(() =>
  !mine.value && left.value && blocked.value ? `${t(running.value ? "lastSync.blockedSync" : "lastSync.blockedUndo")} ${t("lastSync.blockedAuto")}` : error.value?.busy ? error.value.message : ""
);

async function undoAll(): Promise<void> {
  confirming.value = false;
  error.value = await undoWholeRun(record.value!);
  await nextTick();
  progress.value?.focus();
}
</script>

<template>
  <section class="flex flex-wrap items-center gap-x-5 gap-y-3 rounded-box border border-base-300 bg-base-100 px-5 py-3" data-testid="last-sync">
    <span class="grid size-9 shrink-0 place-items-center rounded-lg bg-base-200 text-primary"><RefreshCw class="size-4" aria-hidden="true" /></span>
    <div v-if="!runId" class="min-w-[14rem] flex-1">
      <div class="text-xs text-base-content/60">{{ $t("lastSync.title") }}</div>
      <div class="text-sm text-base-content/70">{{ $t("lastSync.none") }}</div>
    </div>
    <div v-else-if="loading" class="skeleton h-11 min-w-[14rem] flex-1"></div>
    <template v-else-if="record">
      <div v-if="!compact" class="min-w-[14rem] flex-1">
        <div class="text-xs text-base-content/60">{{ $t("lastSync.title") }}</div>
        <div class="font-semibold">
          <template v-if="mine">{{ $t("wait.undoing") }}</template>
          <span v-else-if="record.undone" data-testid="last-sync-undone">{{ $t("lastSync.undone", { count: number(undoneCount, locale) }, undoneCount) }}</span>
          <template v-else>{{ $t("lastSync.applied", { count: number(applied, locale) }, applied) }}</template>
        </div>
        <div class="text-xs text-base-content/60">
          <template v-for="(part, i) in details" :key="i"
            >{{ i ? " · " : "" }}<router-link v-if="part.to" :to="part.to" class="link link-hover">{{ part.text }}</router-link
            ><template v-else>{{ part.text }}</template></template
          >
        </div>
      </div>
      <div v-else class="min-w-[4rem] flex-1">
        <span v-if="record.undone" class="badge badge-ghost badge-sm" data-testid="last-sync-undone">{{ $t("report.undone") }}</span>
      </div>
      <!-- The buttons and the counter take turns in the same place: the strip keeps its height. -->
      <div class="flex min-h-11 w-full items-center justify-end gap-2 sm:w-80">
        <WaitProgress
          v-if="mine"
          ref="progress"
          class="w-full"
          :done="mine.done"
          :total="mine.total"
          :started-at="mine.startedAt"
          :text="$t('lastSync.undoing', { done: number(mine.done, locale), total: number(mine.total, locale) })"
        />
        <template v-else>
          <button v-if="left" type="button" class="btn h-11" :disabled="blocked" :aria-describedby="blocked ? 'undo-blocked-note' : undefined" data-testid="undo-all" @click="confirming = true"><Undo2 class="size-4" aria-hidden="true" />{{ $t("lastSync.undoAll") }}</button>
          <router-link :to="`/app/history/${record.id}`" class="btn btn-ghost h-11">{{ $t("lastSync.details") }}<ArrowRight class="size-4" aria-hidden="true" /></router-link>
        </template>
      </div>
      <p v-if="hint" id="undo-blocked-note" class="w-full text-xs text-base-content/60" role="status" data-testid="undo-blocked">{{ hint }}</p>
      <p v-if="(error && !error.busy) || short" class="flex w-full items-center gap-1.5 text-xs text-error" role="alert"><CircleAlert class="size-4 shrink-0" aria-hidden="true" />{{ error?.message || undoShortText(short!) }}</p>
    </template>
    <div v-else class="min-w-[14rem] flex-1" data-testid="last-sync-error">
      <div class="text-xs text-base-content/60">{{ $t("lastSync.title") }}</div>
      <div class="text-sm text-error">{{ $t("lastSync.loadFailed") }}</div>
    </div>
    <RunUndoConfirm v-if="confirming && record" :record="record" @close="confirming = false" @confirm="undoAll" />
  </section>
</template>
