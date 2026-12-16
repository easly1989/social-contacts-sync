<script setup lang="ts">
import { nextTick, onMounted, ref } from "vue";

// A modal that opens when it is mounted: the merge table of one group and the merge preview.
// `locked`: a change is running, so Escape and the backdrop don't close it.
defineProps<{ labelledby: string; wide?: boolean; locked?: boolean }>();
const emit = defineEmits<{ close: [] }>();
const dialog = ref<HTMLDialogElement>();
// What had the focus when it opened gets it back when it closes.
let opener: HTMLElement | null = null;
onMounted(() => {
  opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  dialog.value?.showModal();
});
function closed(): void {
  emit("close");
  void nextTick(() => opener?.isConnected && opener.focus());
}
</script>

<template>
  <dialog ref="dialog" class="modal" :aria-labelledby="labelledby" @cancel="locked && $event.preventDefault()" @close="closed">
    <div class="modal-box" :class="wide ? 'w-11/12 max-w-5xl' : 'max-w-lg'"><slot /></div>
    <form method="dialog" class="modal-backdrop"><button tabindex="-1" aria-hidden="true" :disabled="locked">{{ $t("common.cancel") }}</button></form>
  </dialog>
</template>
