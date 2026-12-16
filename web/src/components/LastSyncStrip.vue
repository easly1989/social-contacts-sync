<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { ArrowRight, CircleAlert, RefreshCw, Undo2 } from "lucide-vue-next";

import RunUndoConfirm from "./RunUndoConfirm.vue";
import WaitProgress from "./WaitProgress.vue";
import { api } from "../api";
import { undoing as bulkUndoing } from "../bulkState";
import { number, relativeTime } from "../format";
import { running } from "../runState";
import { runUndo, undoable, undoWholeRun } from "../runUndo";
import { RunRecord } from "../../../interfaces/api";

// The last sync, with its one-click "Undo all" (issue #121, mockup D): on the Dashboard and in the sync summary.
const props = defineProps<{ runId?: string }>();
const emit = defineEmits<{ loaded: [record: RunRecord | undefined] }>();
const { locale, t } = useI18n();

const record = ref<RunRecord>();
const loading = ref(Boolean(props.runId));
const confirming = ref(false);
const error = ref<string>();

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

const left = computed(() => record.value?.results.filter(undoable).length ?? 0);
const applied = computed(() => (record.value ? record.value.counters.added + record.value.counters.replaced : 0));
const details = computed(() => {
  const c = record.value?.counters;
  if (!c) return "";
  return [c.queued ? t("lastSync.toReview", { count: number(c.queued, locale.value) }) : "", c.errors ? t("lastSync.errors", { count: number(c.errors, locale.value) }, c.errors) : "", relativeTime(record.value!.startedAt, locale.value)]
    .filter(Boolean)
    .join(" · ");
});
// A sync, another undo or a bulk action in Review writes the same contacts: the server refuses a second one, so the button waits.
const blocked = computed(() => running.value || Boolean(bulkUndoing.value) || Boolean(runUndo.value));

async function undoAll(): Promise<void> {
  confirming.value = false;
  error.value = await undoWholeRun(record.value!);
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
      <div class="min-w-[14rem] flex-1">
        <div class="text-xs text-base-content/60">{{ $t("lastSync.title") }}</div>
        <div class="font-semibold">
          {{ $t("lastSync.applied", { count: number(applied, locale) }, applied) }}
          <span v-if="record.undone" class="badge badge-ghost badge-sm ml-1" data-testid="last-sync-undone">{{ $t("report.undone") }}</span>
        </div>
        <div class="text-xs text-base-content/60">{{ details }}</div>
      </div>
      <template v-if="!mine">
        <button v-if="left" type="button" class="btn h-11" :disabled="blocked" data-testid="undo-all" @click="confirming = true"><Undo2 class="size-4" aria-hidden="true" />{{ $t("lastSync.undoAll") }}</button>
        <router-link :to="`/app/history/${record.id}`" class="btn btn-ghost h-11">{{ $t("lastSync.details") }}<ArrowRight class="size-4" aria-hidden="true" /></router-link>
      </template>
      <WaitProgress
        v-if="mine"
        class="w-full"
        :done="mine.done"
        :total="mine.total"
        :started-at="mine.startedAt"
        :text="$t('lastSync.undoing', { done: number(mine.done, locale), total: number(mine.total, locale) })"
      />
      <p v-else-if="left && blocked" class="w-full text-xs text-base-content/60" data-testid="undo-blocked">{{ $t("inbox.busy") }}</p>
      <p v-if="error" class="flex w-full items-center gap-1.5 text-xs text-error" role="alert"><CircleAlert class="size-4 shrink-0" aria-hidden="true" />{{ error }}</p>
    </template>
    <RunUndoConfirm v-if="confirming" :count="left" @close="confirming = false" @confirm="undoAll" />
  </section>
</template>
