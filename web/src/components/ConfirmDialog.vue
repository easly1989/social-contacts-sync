<script setup lang="ts">
import { Undo2 } from "lucide-vue-next";

import CleanupDialog from "./cleanup/CleanupDialog.vue";

// An undo asks here, inside the app, before it writes (issue #121). Cancel has the focus; the confirm button is a plain one, the accent stays for starting things.
defineProps<{ title: string; confirm: string }>();
const emit = defineEmits<{ close: []; confirm: [] }>();
</script>

<template>
  <CleanupDialog labelledby="undo-confirm-title" @close="emit('close')">
    <div data-testid="undo-confirm">
      <h3 id="undo-confirm-title" class="text-lg font-semibold">{{ title }}</h3>
      <div class="mt-2 space-y-2 text-sm text-base-content/70"><slot /></div>
      <div class="modal-action">
        <form method="dialog"><button class="btn btn-ghost min-h-11" autofocus>{{ $t("common.cancel") }}</button></form>
        <button type="button" class="btn min-h-11" @click="emit('confirm')"><Undo2 class="size-4" aria-hidden="true" />{{ confirm }}</button>
      </div>
    </div>
  </CleanupDialog>
</template>
