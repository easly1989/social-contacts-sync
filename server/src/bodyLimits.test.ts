import assert from "node:assert/strict";
import { createServer } from "node:http";
import { AddressInfo } from "node:net";
import test from "node:test";

import express from "express";

import { jsonBodies } from "./bodyLimits";

async function post(path: string, bytes: number): Promise<number> {
  const app = express();
  app.use(jsonBodies("/api"));
  app.post(/.*/, (_req, res) => res.sendStatus(204));
  const server = createServer(app).listen(0);
  try {
    const { port } = server.address() as AddressInfo;
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pad: "x".repeat(bytes) }),
    });
    return res.status;
  } finally {
    server.close();
  }
}

test("the bulk Review and Cleanup routes take 1 MB bodies; other routes stop at 100 kB", async () => {
  assert.equal(await post("/api/cleanup/merge_batch", 1_000_000), 204);
  assert.equal(await post("/api/profiles/link_many", 1_000_000), 204);
  assert.equal(await post("/api/cleanup/scan", 1_000_000), 413);
});
