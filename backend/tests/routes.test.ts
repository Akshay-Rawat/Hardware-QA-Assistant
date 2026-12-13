import assert from "node:assert/strict";
import { AddressInfo } from "node:net";
import test from "node:test";
import { createApp } from "../src/server.js";

test("Express routes expose health, capabilities, and input validation", async () => {
  const app = createApp();
  const server = app.listen(0, "127.0.0.1");

  try {
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const port = (server.address() as AddressInfo).port;
    const base = `http://127.0.0.1:${port}/api`;

    const healthRes = await fetch(`${base}/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = (await healthRes.json()) as { ok: boolean };
    assert.equal(healthJson.ok, true);

    const rootRes = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(rootRes.status, 200);
    const rootHtml = await rootRes.text();
    assert.match(rootHtml, /<div id="root"><\/div>/);

    const capsRes = await fetch(`${base}/capabilities`);
    assert.equal(capsRes.status, 200);
    const capsJson = (await capsRes.json()) as {
      registeredTools: string[];
      capabilities: { demoMode: boolean };
    };
    assert.ok(capsJson.registeredTools.includes("get_memory_topology"));
    assert.ok(capsJson.registeredTools.includes("get_storage_devices"));

    const badChat = await fetch(`${base}/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "   " }),
    });
    assert.equal(badChat.status, 400);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  }
});
