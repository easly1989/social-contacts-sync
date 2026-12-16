import test from "node:test";
import assert from "node:assert/strict";

import { isStartTimeout } from "./whatsapp";

test("only a WhatsApp Web start that times out counts as a dropped link", () => {
  const timeout = new Error("Waiting failed: 30000ms exceeded");
  timeout.name = "TimeoutError";
  assert.equal(isStartTimeout(timeout), true);
  assert.equal(isStartTimeout("auth timeout"), true);
  assert.equal(isStartTimeout(new Error("Failed to launch the browser process")), false);
});
