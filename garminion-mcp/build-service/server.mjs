// Local Connect IQ build service. Runs on your Mac, next to the SDK.
//
// The Cloudflare Worker's build_app tool POSTs { files, device, release } here
// (through a Cloudflare Tunnel). This writes the files to a temp folder, runs
// monkeyc with your developer key, and returns the .prg as base64 plus the
// compiler log. A copy of each .prg is also saved to OUTPUT_DIR.
//
// No dependencies: Node 18+ only. Config comes from environment variables:
//   BUILD_TOKEN    required. Shared secret; the Worker sends it as a Bearer token.
//   DEVELOPER_KEY  required. Path to your developer key (DER). Only the path is used;
//                  the key never leaves this machine.
//   MONKEYC        path to monkeyc. Default: "monkeyc" on PATH.
//   OUTPUT_DIR     where finished .prg files are kept. Default: ./builds
//   PORT           default 8788. Binds to 127.0.0.1 only; the tunnel reaches it there.

import http from "node:http";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, writeFile, readFile, rm, copyFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import crypto from "node:crypto";

const {
  BUILD_TOKEN,
  DEVELOPER_KEY,
  MONKEYC = "monkeyc",
  OUTPUT_DIR = path.resolve("builds"),
  PORT = "8788",
} = process.env;

if (!BUILD_TOKEN) fail("Set BUILD_TOKEN.");
if (!DEVELOPER_KEY || !existsSync(DEVELOPER_KEY)) fail(`DEVELOPER_KEY not found: ${DEVELOPER_KEY}`);

const MAX_BODY = 5 * 1024 * 1024; // 5 MB of source is plenty
const DEVICE_RE = /^[a-z0-9_]{2,40}$/;

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === "GET" && req.url === "/health") return send(res, 200, { ok: true });
    if (req.method !== "POST" || req.url !== "/build") return send(res, 404, { error: "Not found" });
    if (!tokenOk(req.headers.authorization)) return send(res, 401, { error: "Unauthorized" });

    const body = JSON.parse(await readBody(req));
    const { files, device, release = false } = body;
    if (!Array.isArray(files) || files.length === 0) return send(res, 400, { error: "files required" });
    if (!DEVICE_RE.test(device || "")) return send(res, 400, { error: "invalid device id" });

    const result = await build(files, device, !!release);
    send(res, result.ok ? 200 : 422, result.body);
  } catch (err) {
    send(res, 500, { error: err.message });
  }
});

server.listen(Number(PORT), "127.0.0.1", () => {
  console.log(`Connect IQ build service on http://127.0.0.1:${PORT} (monkeyc: ${MONKEYC})`);
});

async function build(files, device, release) {
  const dir = await mkdtemp(path.join(tmpdir(), "ciq-build-"));
  try {
    for (const f of files) {
      const target = safeJoin(dir, f.path);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, String(f.content ?? ""));
    }
    if (!existsSync(path.join(dir, "monkey.jungle"))) {
      return { ok: false, body: { error: "monkey.jungle missing from files" } };
    }

    const out = path.join(dir, "app.prg");
    const args = ["-f", path.join(dir, "monkey.jungle"), "-d", device, "-o", out, "-y", DEVELOPER_KEY, "-w"];
    if (release) args.push("-r");

    const { code, log } = await run(MONKEYC, args, dir);
    if (code !== 0 || !existsSync(out)) {
      return { ok: false, body: { error: `monkeyc exited with ${code}`, log } };
    }

    const prg = await readFile(out);
    await mkdir(OUTPUT_DIR, { recursive: true });
    const name = `${appName(files)}-${device}-${stamp()}.prg`;
    const savedPath = path.join(OUTPUT_DIR, name);
    await copyFile(out, savedPath);

    return { ok: true, body: { prgBase64: prg.toString("base64"), log, savedPath, bytes: prg.length } };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function run(cmd, args, cwd) {
  return new Promise((resolve) => {
    // No shell: arguments are passed straight to monkeyc.
    const p = spawn(cmd, args, { cwd });
    let log = "";
    const timer = setTimeout(() => p.kill("SIGKILL"), 120_000);
    p.stdout.on("data", (d) => (log += d));
    p.stderr.on("data", (d) => (log += d));
    p.on("error", (e) => { clearTimeout(timer); resolve({ code: -1, log: log + e.message }); });
    p.on("close", (code) => { clearTimeout(timer); resolve({ code, log: log.slice(-20_000) }); });
  });
}

// Reject absolute paths and "..", so files can't be written outside the build folder.
function safeJoin(root, rel) {
  const p = path.resolve(root, String(rel));
  if (!p.startsWith(root + path.sep)) throw new Error(`Bad file path: ${rel}`);
  return p;
}

function tokenOk(header = "") {
  const supplied = header.startsWith("Bearer ") ? header.slice(7) : "";
  const a = crypto.createHash("sha256").update(supplied).digest();
  const b = crypto.createHash("sha256").update(BUILD_TOKEN).digest();
  return supplied.length > 0 && crypto.timingSafeEqual(a, b);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error("Body too large")); req.destroy(); }
      else chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function appName(files) {
  const src = files.find((f) => /^source\/.+App\.mc$/.test(f.path));
  return src ? path.basename(src.path, "App.mc") : "app";
}

const stamp = () => new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const send = (res, status, data) => {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(data));
};
function fail(msg) { console.error(msg); process.exit(1); }
