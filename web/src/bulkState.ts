import { ref } from "vue";

/** An undo of a bulk apply that is still running (issue #118): kept here so it survives leaving the Review step. */
export const undoing = ref<{ done: number; total: number }>();
