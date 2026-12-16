import { createChange, createReorder, definePrimitive, reorderMessage, type ChangeDetails, type ReorderDraft, type ReorderMessage } from "@ui-sdk/core";
import { createParts } from "@ui-sdk/vue/primitive";

// A list the person reorders by dragging a handle, or with the keyboard on it (issue #119): Space picks up, arrows move, Space drops, Escape puts back.
type Options = {
  value?: string[];
  onValueChange?: (value: string[], details: ChangeDetails<"drag" | "move-key" | "imperative">) => void;
  /** What a screen reader calls an item, and the sentence it hears at each step: the app's own words, in the person's language. */
  label?: (key: string) => string | undefined;
  message?: (message: ReorderMessage) => string;
};

const sortable = definePrimitive({
  name: "sortable",
  options: { value: "value", onValueChange: "callback", label: "action", message: "action" },
  controlled: ["value"],
  state: (options: Options) => ({ value: options.value ?? [], moving: null as ReorderDraft | null }),
  sync: (options) => (options.value === undefined ? {} : { value: options.value }),
  api: (context) => {
    const change = createChange(context);
    const reorder = createReorder(context, {
      slot: "item",
      key: "value",
      draft: "moving",
      set: (value, details) => change("value", value, details),
      label: (key) => context.options().label?.(key),
      message: (message) => context.options().message?.(message) ?? reorderMessage(message),
    });
    return { reorder, move: (key: string, index: number) => reorder.move(key, index) };
  },
  agent: { actions: ["move"] },
  slots: (slot) => ({
    root: slot<object, { order: string[] }>({
      role: "list",
      keys: { none: "The handles take the keys." },
      state: (state, { api }) => ({ order: api.reorder.order(state) }),
    }),
    item: slot<{ value: string }>({
      role: "listitem",
      props: { value: "string" },
      attrs: (state, part) => ({
        "data-dragging": part.api.reorder.dragging(state, part.key) ? "" : undefined,
        "data-moving": part.api.reorder.moving(state, part.key) ? "" : undefined,
      }),
      bind: (el, part) => part.api.reorder.bind(el, part),
    }),
    handle: slot<{ value: string }>({
      props: { value: "string" },
      attrs: () => ({ type: "button", style: "touch-action:none" }),
      press: { none: "Space and Enter pick the item up, in the key handler." },
      on: {
        keydown: (event, { api, key }) => void api.reorder.keydown(event, key),
        pointerdown: (event, { api, key }) => void api.reorder.pointerdown(event, key),
      },
    }),
  }),
});

export const { Root: SortableRoot, Item: SortableItem, Handle: SortableHandle } = createParts(sortable, { root: "ol", item: "li", handle: "button" });
