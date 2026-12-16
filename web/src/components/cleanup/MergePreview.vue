<script setup lang="ts">
import { onMounted, ref } from "vue";
import { GitMerge, ShieldCheck } from "lucide-vue-next";

import CleanupDialog from "./CleanupDialog.vue";
import { api } from "../../api";
import { CleanupScan, MergeBatchPreview, MergeBatchResult } from "../../../../interfaces/api";

// "Merge all likely" (issue #120): what the merge will do, before it does it.
const props = defineProps<{ groups: { groupId: string; keepId: string }[]; scan: CleanupScan }>();
const emit = defineEmits<{ close: []; merged: [result: MergeBatchResult]; failed: [error: unknown] }>();

const preview = ref<MergeBatchPreview>();
const loadFailed = ref(false);
const running = ref(false);

onMounted(async () => {
  try {
    preview.value = await api.mergePreview(props.groups);
  } catch {
    loadFailed.value = true;
  }
});

async function merge(): Promise<void> {
  running.value = true;
  try {
    emit("merged", await api.mergeBatch(props.groups));
  } catch (e) {
    emit("failed", e);
  }
  running.value = false;
}

const nameOf = (groupId: string) => {
  const keepId = props.groups.find((g) => g.groupId === groupId)?.keepId;
  return (keepId && props.scan.contacts[keepId]?.name) || "";
};
</script>

<template>
  <CleanupDialog labelledby="merge-preview-title" :locked="running" @close="emit('close')">
    <div data-testid="merge-preview">
      <h3 id="merge-preview-title" class="text-lg font-bold">{{ $t("cleanup.previewTitle", props.groups.length) }}</h3>
      <div v-if="!preview && !loadFailed" class="grid place-items-center py-8"><span class="loading loading-spinner"></span></div>
      <p v-else-if="loadFailed" class="mt-3 text-sm text-error" role="alert">{{ $t("cleanup.previewError") }}</p>
      <template v-else-if="preview">
        <p class="mt-3 text-base font-medium" data-testid="merge-preview-summary">
          {{ $t("cleanup.previewGroups", preview.groups) }}, {{ $t("cleanup.previewRemoved", preview.removed) }}, {{ $t("cleanup.previewLost", preview.fieldsLost) }}
        </p>
        <p class="mt-1 text-sm text-base-content/60">{{ $t("cleanup.previewLostHint") }}</p>
        <ul v-if="preview.lost.length" class="mt-3 max-h-40 space-y-1 overflow-y-auto rounded-box border border-base-300 p-3 text-sm" :aria-label="$t('cleanup.previewLostList')">
          <li v-for="item in preview.lost" :key="item.groupId" class="flex justify-between gap-3">
            <span class="truncate">{{ nameOf(item.groupId) || $t("cleanup.noName") }}</span>
            <span class="shrink-0 text-base-content/60">{{ $t("cleanup.previewFields", item.fields) }}</span>
          </li>
        </ul>
        <p class="mt-4 flex items-start gap-2 text-xs text-base-content/60"><ShieldCheck class="size-4 shrink-0 text-success" />{{ $t("cleanup.batchBackupNote") }}</p>
      </template>
      <div class="modal-action">
        <form method="dialog"><button class="btn btn-ghost" :disabled="running">{{ $t("common.cancel") }}</button></form>
        <button type="button" class="btn btn-primary" :disabled="!preview || running" @click="merge">
          <span v-if="running" class="loading loading-spinner loading-sm"></span><GitMerge v-else class="size-4" />
          {{ running ? $t("cleanup.mergingMany", props.groups.length) : $t("cleanup.mergeMany", props.groups.length) }}
        </button>
      </div>
    </div>
  </CleanupDialog>
</template>
