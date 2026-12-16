<script setup lang="ts">
import { onMounted, ref } from "vue";

// A modal that opens when it is mounted: the merge table of one group and the merge preview.
// `locked`: a change is running, so Escape and the backdrop don't close it.
defineProps<{ labelledby: string; wide?: boolean; locked?: boolean }>();
const emit = defineEmits<{ close: [] }>();
const dialog = ref<HTMLDialogElement>();
onMounted(() => dialog.value?.showModal());
</script>

<template>
  <dialog ref="dialog" class="modal" :aria-labelledby="labelledby" @cancel="locked && $event.preventDefault()" @close="emit('close')">
    <div class="modal-box" :class="wide ? 'w-11/12 max-w-5xl' : 'max-w-lg'"><slot /></div>
    <form method="dialog" class="modal-backdrop"><button tabindex="-1" aria-hidden="true" :disabled="locked">{{ $t("common.cancel") }}</button></form>
  </dialog>
</template>
