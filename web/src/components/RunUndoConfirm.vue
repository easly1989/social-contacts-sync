<script setup lang="ts">
import { Undo2 } from "lucide-vue-next";

import CleanupDialog from "./cleanup/CleanupDialog.vue";

// "Undo all" asks here, inside the app, before it writes (issue #121): what goes back, and how many changes.
defineProps<{ count: number; review?: boolean }>();
const emit = defineEmits<{ close: []; confirm: [] }>();
</script>

<template>
  <CleanupDialog labelledby="undo-run-title" @close="emit('close')">
    <div data-testid="undo-confirm">
      <h3 id="undo-run-title" class="text-lg font-bold">{{ $t(review ? "lastSync.confirmReviewTitle" : "lastSync.confirmTitle") }}</h3>
      <p class="mt-2 text-sm text-base-content/70">{{ $t(review ? "report.undoReviewConfirm" : "report.undoConfirm") }}</p>
      <div class="modal-action">
        <form method="dialog"><button class="btn btn-ghost min-h-11">{{ $t("common.cancel") }}</button></form>
        <button type="button" class="btn btn-error min-h-11" @click="emit('confirm')"><Undo2 class="size-4" />{{ $t("lastSync.confirm", count) }}</button>
      </div>
    </div>
  </CleanupDialog>
</template>
