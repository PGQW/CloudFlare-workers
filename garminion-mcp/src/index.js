// Garminion MCP server: a password-gated remote MCP server on Cloudflare Workers.
//
// Transport: MCP "Streamable HTTP" in its simplest stateless form. Every
// JSON-RPC request is a POST to /mcp and gets a plain application/json reply.
// No sessions, no SSE, no dependencies.
//
// Auth: the client must send the shared secret MCP_PASSWORD, either as
//   Authorization: Bearer <password>
// or, only if ALLOW_QUERY_TOKEN = "true", as /mcp?key=<password> (for clients
// such as claude.ai custom connectors that cannot set headers).

import { tools, callTool } from "./tools.js";

const PROTOCOL_VERSION = "2025-06-18";
const SERVER_INFO = { name: "garminion-mcp", version: "0.1.0" };

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/" || url.pathname === "/health") {
      return json({ ok: true, server: SERVER_INFO });
    }
    if (url.pathname !== "/mcp") {
      return new Response("Not found", { status: 404 });
    }

    if (!(await isAuthorized(request, url, env))) {
      return new Response("Unauthorized", {
        status: 401,
        headers: { "WWW-Authenticate": 'Bearer realm="garminion-mcp"' },
      });
    }

    if (request.method === "GET") {
      // Stateless server: no server-initiated SSE stream.
      return new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });
    }
    if (request.method === "DELETE") {
      return new Response(null, { status: 204 });
    }
    if (request.method !== "POST") {
      return new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return json(rpcError(null, -32700, "Parse error"), 400);
    }

    // A POST may carry one message or a batch.
    const messages = Array.isArray(body) ? body : [body];
    const replies = [];
    for (const msg of messages) {
      const reply = await handleMessage(msg, env);
      if (reply) replies.push(reply);
    }

    // Only notifications/responses were sent: acknowledge with 202, no body.
    if (replies.length === 0) return new Response(null, { status: 202 });
    return json(Array.isArray(body) ? replies : replies[0]);
  },
};

async function handleMessage(msg, env) {
  if (!msg || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    // Client responses (no method) need no reply; anything else is malformed.
    if (msg && msg.jsonrpc === "2.0" && msg.id !== undefined && !msg.method) return null;
    return rpcError(msg?.id ?? null, -32600, "Invalid request");
  }
  const isNotification = msg.id === undefined;
  const { id, method, params = {} } = msg;

  try {
    switch (method) {
      case "initialize":
        return rpcResult(id, {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: { listChanged: false } },
          serverInfo: SERVER_INFO,
          instructions:
            "Tools for creating Garmin Connect IQ apps (Monkey C) for the Enduro 4. " +
            "Use create_app to scaffold a project, then build_app to compile it into a .prg for sideloading.",
        });
      case "ping":
        return rpcResult(id, {});
      case "tools/list":
        return rpcResult(id, { tools });
      case "tools/call": {
        const result = await callTool(params.name, params.arguments ?? {}, env);
        return rpcResult(id, result);
      }
      default:
        if (isNotification) return null; // e.g. notifications/initialized
        return rpcError(id, -32601, `Method not found: ${method}`);
    }
  } catch (err) {
    if (isNotification) return null;
    return rpcError(id, -32603, err?.message ?? "Internal error");
  }
}

async function isAuthorized(request, url, env) {
  const expected = env.MCP_PASSWORD;
  if (!expected) return false; // fail closed if the secret was never set

  let supplied = null;
  const auth = request.headers.get("Authorization") || "";
  if (auth.startsWith("Bearer ")) supplied = auth.slice(7).trim();
  else if (env.ALLOW_QUERY_TOKEN === "true") supplied = url.searchParams.get("key");

  if (!supplied) return false;
  return timingSafeEqual(supplied, expected);
}

// Constant-time compare via SHA-256 digests (equal length regardless of input).
async function timingSafeEqual(a, b) {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  const va = new Uint8Array(ha);
  const vb = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < va.length; i++) diff |= va[i] ^ vb[i];
  return diff === 0;
}

const rpcResult = (id, result) => ({ jsonrpc: "2.0", id, result });
const rpcError = (id, code, message) => ({ jsonrpc: "2.0", id, error: { code, message } });
const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
