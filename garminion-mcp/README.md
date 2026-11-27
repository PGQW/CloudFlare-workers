# Garminion MCP server

A password-gated remote MCP server on Cloudflare Workers, with tools for creating Garmin Connect IQ apps for the Enduro 4.

## Why Cloudflare Workers (over AWS)

- One file plus one config, deployed with `wrangler deploy`. No API Gateway, IAM roles, or Lambda packaging.
- Free tier covers personal use (100k requests/day), with HTTPS and a `*.workers.dev` URL out of the box.
- Secrets are one command (`wrangler secret put`).

The catch applies to both platforms: **neither Workers nor a plain Lambda can run the Connect IQ compiler**. So the plan is a two-part system (see "Build backend" below), and the MCP front end lives on Workers either way.

## What's here

| File | Purpose |
|---|---|
| `src/index.js` | Worker: password check, MCP JSON-RPC over Streamable HTTP (stateless, JSON replies) |
| `src/tools.js` | Tools: `target_devices`, `create_app` (real scaffolding), `build_app` (stub / forwards to a backend) |
| `test/smoke.mjs` | Runs the handler in Node: auth, handshake, tool calls. `npm test` |
| `wrangler.toml` | Worker config and non-secret vars |

No runtime dependencies. `create_app` generates `manifest.xml`, `monkey.jungle`, strings, and `App`/`View` Monkey C sources for a watch app, watch face, or data field.

## Auth

The client sends `Authorization: Bearer <MCP_PASSWORD>`. Comparison is constant-time, and the server rejects everything if the secret is missing.

- **Claude Code** supports headers:
  `claude mcp add --transport http garminion https://garminion-mcp.<you>.workers.dev/mcp --header "Authorization: Bearer <password>"`
- **claude.ai custom connectors** can't set headers (they expect OAuth or no auth). Set `ALLOW_QUERY_TOKEN = "true"` and use `https://.../mcp?key=<password>`. This works but puts the password in a URL. The proper upgrade is OAuth via Cloudflare's `workers-oauth-provider` library.

## Run and deploy

```bash
npm install
npm test                                   # smoke tests, no Cloudflare account needed
cp .dev.vars.example .dev.vars             # set a local password
npm run dev                                # http://localhost:8787/mcp
npx wrangler login
npx wrangler secret put MCP_PASSWORD       # use a long random string
npm run deploy
```

## Build backend (what a real `build_app` needs)

Compiling needs:

1. **Connect IQ SDK** (`monkeyc`), installed via the SDK Manager, plus the **device files** for the Enduro 4. Device ids come from the downloaded devices folder; `enduro4` is the default here but **verify it** against your SDK and change `TARGET_DEVICES` if it differs.
2. **Java 17+**.
3. **A developer key** (`openssl genrsa` → DER, made once). Keep it secret: every update to an app must be signed with the same key. Store it as a secret on the build machine, never in the repo.
4. A place to run it. Options, simplest first:
   - **Your own computer** running a tiny HTTP service (exposed with Cloudflare Tunnel). Easiest, since the SDK Manager is a desktop app.
   - **Cloudflare Containers** or **AWS Fargate/Lambda container image** with the SDK baked into a Docker image. Fits "build on demand" best.
   - **GitHub Actions** job triggered per build, with the `.prg` uploaded as an artifact.

The Worker already forwards to `BUILD_BACKEND_URL` with `{ files, device, release }` and expects `{ prgBase64, log, downloadUrl? }` back. The backend runs:

```
monkeyc -f monkey.jungle -d enduro4 -o app.prg -y developer_key.der
```

**Getting it on the watch:** copy the `.prg` to `GARMIN/APPS/` over USB (sideloading). Publishing to the Connect IQ Store uses an `.iq` package (`monkeyc -e`) and a manual upload instead.

## Building on your Mac (chosen setup)

`build-service/server.mjs` is the build backend, meant to run on your Mac next to the SDK. It has no dependencies (Node 18+). It accepts a POST from the Worker, writes the project to a temp folder, runs `monkeyc` with your developer key, and sends the `.prg` back. It also keeps a copy in `OUTPUT_DIR`. Your key never leaves the Mac: the service only passes its path to `monkeyc`.

Safety: it listens on `127.0.0.1` only, requires its own `BUILD_TOKEN`, runs `monkeyc` without a shell, rejects file paths that escape the build folder, and kills a build after 2 minutes.

**1. Start the service**

```bash
cd build-service
cp start.example.sh start.sh     # edit BUILD_TOKEN (openssl rand -hex 32); paths are prefilled
sh start.sh                      # "Connect IQ build service on http://127.0.0.1:8788"
```

`start.example.sh` points `DEVELOPER_KEY` at `/Users/pwagner/code/GarminSDK/developer_key` and finds `monkeyc` under `~/Library/Application Support/Garmin/ConnectIQ/Sdks/`, where the SDK Manager installs it. If `which monkeyc` already works in your terminal, set `MONKEYC=monkeyc` instead.

**2. Expose it with Cloudflare Tunnel** (`brew install cloudflared`)

- Quick, for testing: `cloudflared tunnel --url http://127.0.0.1:8788` prints a `https://<random>.trycloudflare.com` URL. It changes every run.
- Permanent: a named tunnel (`cloudflared tunnel login`, `create`, `route dns`) gives a stable hostname, but needs a domain on your Cloudflare account.

**3. Point the Worker at it**

```bash
# wrangler.toml:  BUILD_BACKEND_URL = "https://<tunnel-host>/build"
npx wrangler secret put BUILD_BACKEND_TOKEN    # same value as BUILD_TOKEN
npm run deploy
```

Builds only work while the Mac is awake with the service and tunnel running. Finished `.prg` files land in `~/code/GarminSDK/builds`. Enduro watches connect over MTP on a Mac, so copy them to `GARMIN/APPS` with Garmin Express or OpenMTP rather than Finder.

Tested here with a stand-in compiler: success, compile error (returns the log), bad token (401), and a path-escape attempt (rejected). It has not been run against the real `monkeyc` yet.

## Next steps

- Store generated projects (R2 or KV) so tools can edit a project by id instead of passing every file around.
- Add `edit_file` / `add_feature` tools, and templates for SkiBro- or Garmory-style apps.
- Swap the password for OAuth if you want it as a claude.ai connector.
