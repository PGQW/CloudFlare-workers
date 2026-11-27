// Runs the Worker's fetch handler directly in Node (no wrangler needed).
import worker from "../src/index.js";
import assert from "node:assert/strict";

const env = { MCP_PASSWORD: "s3cret", TARGET_DEVICES: "enduro4" };
const post = (body, auth = "Bearer s3cret", path = "/mcp", e = env) =>
  worker.fetch(new Request(`https://x${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(auth ? { Authorization: auth } : {}) },
    body: JSON.stringify(body),
  }), e);

// Auth gate
assert.equal((await post({ jsonrpc: "2.0", id: 1, method: "ping" }, null)).status, 401);
assert.equal((await post({ jsonrpc: "2.0", id: 1, method: "ping" }, "Bearer wrong")).status, 401);
assert.equal((await post({ jsonrpc: "2.0", id: 1, method: "ping" }, null, "/mcp?key=s3cret")).status, 401);
assert.equal((await post({ jsonrpc: "2.0", id: 1, method: "ping" }, null, "/mcp?key=s3cret",
  { ...env, ALLOW_QUERY_TOKEN: "true" })).status, 200);
assert.equal((await post({ jsonrpc: "2.0", id: 1, method: "ping" }, "Bearer x", "/mcp", {})).status, 401);

// Handshake
let r = await (await post({ jsonrpc: "2.0", id: 1, method: "initialize",
  params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } })).json();
assert.equal(r.result.serverInfo.name, "garminion-mcp");
assert.equal((await post({ jsonrpc: "2.0", method: "notifications/initialized" })).status, 202);

// Tools
r = await (await post({ jsonrpc: "2.0", id: 2, method: "tools/list" })).json();
assert.deepEqual(r.result.tools.map((t) => t.name), ["target_devices", "create_app", "build_app"]);

for (const type of ["watch-app", "watchface", "datafield"]) {
  r = await (await post({ jsonrpc: "2.0", id: 3, method: "tools/call",
    params: { name: "create_app", arguments: { name: "Ski Lap Counter", type } } })).json();
  const { files } = r.result.structuredContent;
  assert.ok(files.find((f) => f.path === "source/SkiLapCounterApp.mc"));
  assert.match(files.find((f) => f.path === "manifest.xml").content, /<iq:product id="enduro4"\/>/);
}

r = await (await post({ jsonrpc: "2.0", id: 4, method: "tools/call",
  params: { name: "build_app", arguments: { files: [{ path: "a", content: "b" }] } } })).json();
assert.match(r.result.content[0].text, /No build backend/);

r = await (await post({ jsonrpc: "2.0", id: 5, method: "nope" })).json();
assert.equal(r.error.code, -32601);

console.log("All smoke tests passed.");
