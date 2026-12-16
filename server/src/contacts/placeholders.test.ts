import test from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";

import { clearPlaceholder, getPlaceholders, markPlaceholder, placeholderSetAfter, prunePlaceholders } from "./placeholders";

test("desktop: when a placeholder was set is kept in the data folder, and goes with the placeholder (issue #127)", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scs-placeholders-"));
  Object.assign(process.env, { SCS_DESKTOP: "1", SCS_DATA_DIR: dir });
  t.after(() => {
    delete process.env.SCS_DESKTOP;
    delete process.env.SCS_DATA_DIR;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const url = (id: string) => `https://photos.example/${id}/v0=s100`;
  markPlaceholder("s", "people/a", url("a"), "2026-10-04T08:00:00.000Z");
  markPlaceholder("s", "people/b", url("b"), "2026-10-04T09:00:00.000Z");
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "placeholder-times.json"), "utf8")), { "people/a": "2026-10-04T08:00:00.000Z", "people/b": "2026-10-04T09:00:00.000Z" });
  assert.equal(placeholderSetAfter("s", "people/a", "2026-10-03T10:00:00.000Z"), true);
  assert.equal(placeholderSetAfter("s", "people/a", "2026-10-04T08:00:00.000Z"), false);

  // Saved before the time was kept: no time, so set before any run.
  fs.rmSync(path.join(dir, "placeholder-times.json"));
  assert.equal(Object.keys(getPlaceholders("s")).length, 2);
  assert.equal(placeholderSetAfter("s", "people/a", "2026-10-03T10:00:00.000Z"), false);

  markPlaceholder("s", "people/a", url("a"), "2026-10-05T08:00:00.000Z");
  markPlaceholder("s", "people/b", url("b"), "2026-10-05T09:00:00.000Z");
  clearPlaceholder("s", "people/a");
  prunePlaceholders("s", new Map([["people/b", url("other")]]));
  assert.deepEqual(getPlaceholders("s"), {});
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "placeholder-times.json"), "utf8")), {});
  assert.equal(placeholderSetAfter("s", "people/b", "2026-10-03T10:00:00.000Z"), false);
});
