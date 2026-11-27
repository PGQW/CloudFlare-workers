// MCP tools for creating Garmin Connect IQ apps.
//
// create_app     : real. Scaffolds a minimal Monkey C project (manifest, jungle, source, strings).
// build_app      : stub. Forwards to an external build backend if BUILD_BACKEND_URL is set,
//                  because Workers cannot run the Connect IQ SDK (it needs Java + native binaries).
// target_devices : real but static. Reports the configured target product id(s).

const DEFAULT_DEVICE = "enduro4"; // verify against the SDK's device list (see README)
const APP_TYPES = ["watch-app", "watchface", "datafield"];

export const tools = [
  {
    name: "target_devices",
    title: "Target devices",
    description: "List the Garmin product ids this server builds for by default.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "create_app",
    title: "Create Connect IQ app",
    description:
      "Scaffold a minimal Connect IQ project in Monkey C (manifest.xml, monkey.jungle, source, " +
      "strings). Returns every file's path and content. Pass the result's files to build_app.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Human-readable app name, e.g. 'Ski Lap Counter'." },
        type: { type: "string", enum: APP_TYPES, default: "watch-app" },
        devices: {
          type: "array",
          items: { type: "string" },
          description: "Connect IQ product ids. Defaults to the server's target device.",
        },
        min_api_level: { type: "string", default: "5.0.0" },
      },
      required: ["name"],
    },
  },
  {
    name: "build_app",
    title: "Build Connect IQ app",
    description:
      "Compile a Connect IQ project into a .prg for sideloading onto the watch. " +
      "Requires a build backend (Connect IQ SDK + developer key); returns setup notes if none is configured.",
    inputSchema: {
      type: "object",
      properties: {
        files: {
          type: "array",
          description: "Project files as returned by create_app.",
          items: {
            type: "object",
            properties: { path: { type: "string" }, content: { type: "string" } },
            required: ["path", "content"],
          },
        },
        device: { type: "string", description: "Product id to build for." },
        release: { type: "boolean", default: false, description: "Release build (-r) instead of debug." },
      },
      required: ["files"],
    },
  },
];

export async function callTool(name, args, env) {
  switch (name) {
    case "target_devices":
      return text(JSON.stringify({ devices: defaultDevices(env) }, null, 2));
    case "create_app":
      return createApp(args, env);
    case "build_app":
      return buildApp(args, env);
    default:
      return { isError: true, content: [{ type: "text", text: `Unknown tool: ${name}` }] };
  }
}

// ---------- create_app ----------

function createApp(args, env) {
  const name = String(args.name || "").trim();
  if (!name) return error("name is required");
  const type = args.type || "watch-app";
  if (!APP_TYPES.includes(type)) return error(`type must be one of ${APP_TYPES.join(", ")}`);
  const devices = args.devices?.length ? args.devices : defaultDevices(env);
  const minApi = args.min_api_level || "5.0.0";

  const cls = toClassName(name);
  const appId = crypto.randomUUID().replace(/-/g, "");

  const files = [
    { path: "manifest.xml", content: manifest({ appId, type, cls, devices, minApi }) },
    { path: "monkey.jungle", content: "project.manifest = manifest.xml\n" },
    { path: "resources/strings/strings.xml", content: strings(name) },
    { path: `source/${cls}App.mc`, content: appSource(cls, type) },
    { path: `source/${cls}View.mc`, content: viewSource(cls, type, name) },
  ];

  return {
    content: [
      {
        type: "text",
        text:
          `Created ${type} "${name}" (${files.length} files) for ${devices.join(", ")}.\n` +
          `App id: ${appId}\n\n` +
          files.map((f) => `--- ${f.path} ---\n${f.content}`).join("\n"),
      },
    ],
    structuredContent: { appId, type, devices, files },
  };
}

function manifest({ appId, type, cls, devices, minApi }) {
  const products = devices.map((d) => `            <iq:product id="${xml(d)}"/>`).join("\n");
  return `<?xml version="1.0"?>
<iq:manifest version="3" xmlns:iq="http://www.garmin.com/xml/connectiq">
    <iq:application id="${appId}" type="${type}" name="@Strings.AppName" entry="${cls}App" minApiLevel="${xml(minApi)}">
        <iq:products>
${products}
        </iq:products>
        <iq:permissions/>
        <iq:languages>
            <iq:language>eng</iq:language>
        </iq:languages>
        <iq:barrels/>
    </iq:application>
</iq:manifest>
`;
}

function strings(name) {
  return `<strings>
    <string id="AppName">${xml(name)}</string>
</strings>
`;
}

function appSource(cls, type) {
  return `import Toybox.Application;
import Toybox.Lang;
import Toybox.WatchUi;

class ${cls}App extends Application.AppBase {

    function initialize() {
        AppBase.initialize();
    }

    function onStart(state as Dictionary?) as Void {
    }

    function onStop(state as Dictionary?) as Void {
    }

    // Return the initial ${type === "datafield" ? "data field" : "view"}.
    function getInitialView() {
        return [ new ${cls}View() ];
    }
}
`;
}

function viewSource(cls, type, name) {
  if (type === "datafield") {
    return `import Toybox.Activity;
import Toybox.Lang;
import Toybox.WatchUi;

class ${cls}View extends WatchUi.SimpleDataField {

    function initialize() {
        SimpleDataField.initialize();
        label = "${mcString(name)}";
    }

    // Called once a second during an activity. Return the value to display.
    function compute(info as Activity.Info) as Numeric or Duration or String or Null {
        if (info.currentHeartRate != null) {
            return info.currentHeartRate;
        }
        return "--";
    }
}
`;
  }

  const base = type === "watchface" ? "WatchFace" : "View";
  const body =
    type === "watchface"
      ? `        var t = System.getClockTime();
        var label = t.hour.format("%02d") + ":" + t.min.format("%02d");`
      : `        var label = "${mcString(name)}";`;

  return `import Toybox.Graphics;
import Toybox.Lang;
import Toybox.System;
import Toybox.WatchUi;

class ${cls}View extends WatchUi.${base} {

    function initialize() {
        ${base}.initialize();
    }

    function onUpdate(dc as Dc) as Void {
        dc.setColor(Graphics.COLOR_WHITE, Graphics.COLOR_BLACK);
        dc.clear();
${body}
        dc.drawText(dc.getWidth() / 2, dc.getHeight() / 2, Graphics.FONT_MEDIUM, label,
            Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER);
    }
}
`;
}

// ---------- build_app ----------

async function buildApp(args, env) {
  if (!Array.isArray(args.files) || args.files.length === 0) {
    return error("files is required (pass the files from create_app)");
  }
  const device = args.device || defaultDevices(env)[0];

  if (!env.BUILD_BACKEND_URL) {
    return text(
      "No build backend is configured, so nothing was compiled.\n\n" +
        "To compile, the project needs a machine with the Connect IQ SDK (monkeyc, Java 17+) and a " +
        "developer key, running:\n" +
        `  monkeyc -f monkey.jungle -d ${device} -o app.prg -y developer_key.der${args.release ? " -r" : ""}\n\n` +
        "Set BUILD_BACKEND_URL and BUILD_BACKEND_TOKEN on this Worker to forward builds there. " +
        "Copy the resulting .prg to GARMIN/APPS on the watch over USB."
    );
  }

  const res = await fetch(env.BUILD_BACKEND_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${env.BUILD_BACKEND_TOKEN ?? ""}`,
    },
    body: JSON.stringify({ files: args.files, device, release: !!args.release }),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) return error(`Build backend returned ${res.status}: ${out.log ?? out.error ?? "no details"}`);

  // Expected backend reply: { prgBase64, log, downloadUrl? }
  return {
    content: [
      {
        type: "text",
        text:
          `Built for ${device}` + (out.bytes ? ` (${out.bytes} bytes).` : ".") +
          (out.savedPath ? `\nSaved on the build machine: ${out.savedPath}` : "") +
          (out.downloadUrl ? `\nDownload: ${out.downloadUrl}` : "") +
          (out.log ? `\n\nCompiler log:\n${out.log}` : ""),
      },
    ],
    structuredContent: out,
  };
}

// ---------- helpers ----------

function defaultDevices(env) {
  return (env.TARGET_DEVICES || DEFAULT_DEVICE).split(",").map((s) => s.trim()).filter(Boolean);
}

function toClassName(name) {
  const words = name.replace(/[^A-Za-z0-9 ]+/g, " ").trim().split(/\s+/).filter(Boolean);
  let cls = words.map((w) => w[0].toUpperCase() + w.slice(1)).join("") || "My";
  if (/^[0-9]/.test(cls)) cls = "App" + cls;
  return cls;
}

const xml = (s) =>
  String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const mcString = (s) => String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
const text = (t) => ({ content: [{ type: "text", text: t }] });
const error = (t) => ({ isError: true, content: [{ type: "text", text: t }] });
