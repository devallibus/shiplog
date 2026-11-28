#!/usr/bin/env node
// shiplog-trace.mjs - Aerospace-lite "Trace-by-Wiring" CLI (zero dependencies, Node 18+).
//
// Commands:
//   init  [--file actions.json] [--force]
//   gen   [--file actions.json] [--out-ts FILE] [--out-md FILE] [--out-overlay FILE]
//   check [--file actions.json] [--root DIR] [--stage STAGE] [--format table|md|json|html] [--out FILE] [--strict]
//   diff  [--file actions.json] [--base REF | --base-file FILE]

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ID_RE = /^([A-Z][A-Z0-9]{1,7})-(S|A|R)([0-9]{2,3})$/;
const VALID_STATUS = new Set(["active", "deferred", "retired"]);
const VALID_LAYERS = new Set(["wireframe", "ui", "code", "test"]);
const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  ".next",
  ".astro",
  ".svelte-kit",
  ".vercel",
  ".output",
  "coverage",
  "bin",
  "obj",
  "__pycache__",
  ".venv",
]);

function usage() {
  return `usage: node shiplog-trace.mjs <command> [options]

  init  [--file actions.json] [--force]
        Create a starter actions.json registry.

  gen   [--file actions.json] [--out-ts FILE] [--out-md FILE] [--out-overlay FILE]
        Validate actions.json and generate typed TS constants, Markdown catalogue,
        and the live ?codes=1 browser overlay script.

  check [--file actions.json] [--root DIR] [--stage STAGE]
        [--format table|md|json|html] [--out FILE] [--strict]
        Scan wireframes, UI, code, and tests to produce the coverage matrix and
        detect Potemkin UI stubs, unregistered IDs, and retired-ID leaks.

  diff  [--file actions.json] [--base origin/main | --base-file FILE]
        Enforce immutability: fail if published IDs were deleted or silently
        reassigned instead of marked status="retired".`;
}

function die(msg, code = 2) {
  process.stderr.write(`shiplog-trace: ${msg}\n`);
  process.exit(code);
}

const CMD_FLAGS = {
  init: { value: new Set(["file"]), bool: new Set(["force"]) },
  gen: { value: new Set(["file", "out-ts", "out-md", "out-overlay"]), bool: new Set() },
  check: { value: new Set(["file", "root", "stage", "format", "out"]), bool: new Set(["strict"]) },
  diff: { value: new Set(["file", "base", "base-file"]), bool: new Set() },
};

function parseFlags(cmd, args) {
  const spec = CMD_FLAGS[cmd];
  const flags = {};
  const rest = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      if (spec && spec.bool.has(key)) {
        flags[key] = true;
      } else if (spec && spec.value.has(key)) {
        if (i + 1 >= args.length || args[i + 1].startsWith("--")) {
          die(`missing value for --${key}`);
        }
        flags[key] = args[++i];
      } else {
        die(`unknown flag '--${key}' for '${cmd}'`);
      }
    } else {
      rest.push(a);
    }
  }
  if (rest.length) {
    die(`unexpected argument '${rest[0]}' for '${cmd}'`);
  }
  return { flags, rest };
}

function resolveRegistryFile(fileFlag) {
  if (fileFlag) return path.resolve(fileFlag);
  const candidates = ["actions.json", "docs/actions/actions.json"];
  for (const c of candidates) {
    if (fs.existsSync(c)) return path.resolve(c);
  }
  return path.resolve("actions.json");
}

function idToConstKey(id) {
  return id.replace(/-/g, "_");
}

function oneLine(s) {
  return String(s ?? "")
    .replace(/[\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function escapeMd(s) {
  return oneLine(s).replace(/\|/g, "\\|");
}

function escapeHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function loadJson(filePath) {
  if (!fs.existsSync(filePath)) die(`registry not found: ${filePath}`);
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch (err) {
    die(`invalid JSON in ${filePath}: ${err.message}`);
  }
}

export function validateRegistry(reg) {
  const errors = [];
  if (!reg || typeof reg !== "object" || Array.isArray(reg)) {
    return ["registry root must be a JSON object"];
  }
  for (const key of ["screens", "actions", "rules"]) {
    if (reg[key] !== undefined && !Array.isArray(reg[key])) {
      errors.push(`'${key}' must be an array when present`);
    }
  }
  if (errors.length) return errors;

  const screens = reg.screens || [];
  const actions = reg.actions || [];
  const rules = reg.rules || [];

  const seen = new Map();
  const screenIds = new Set();

  function checkItem(item, expectedKind, idx, label) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      errors.push(`${label}[${idx}]: must be an object`);
      return;
    }
    const id = String(item.id || "");
    const m = id.match(ID_RE);
    if (!m) {
      errors.push(`${label}[${idx}]: invalid ID '${id}' (expected AREA-${expectedKind}xx, e.g. CALC-${expectedKind}01)`);
    } else {
      if (m[2] !== expectedKind) {
        errors.push(`${label}[${idx}]: ID '${id}' has type '${m[2]}' but sits in '${label}' (expected '${expectedKind}')`);
      }
      if (item.area !== undefined && String(item.area) !== m[1]) {
        errors.push(`${id}: area '${item.area}' does not match ID prefix '${m[1]}'`);
      }
    }
    if (id) {
      if (seen.has(id)) errors.push(`duplicate ID '${id}' (also in ${seen.get(id)})`);
      else seen.set(id, label);
    }
    const status = item.status || "active";
    if (!VALID_STATUS.has(status)) {
      errors.push(`${id || label + "[" + idx + "]"}: invalid status '${status}'`);
    }
    if (Array.isArray(item.layers)) {
      for (const l of item.layers) {
        if (!VALID_LAYERS.has(l)) errors.push(`${id}: invalid layer '${l}'`);
      }
    }
    if (status === "active") {
      const desc = item.outcome || item.description || item.rule || item.title || "";
      if (!String(desc).trim()) {
        errors.push(`${id}: active item needs a non-empty description/outcome/rule`);
      }
    }
  }

  screens.forEach((s, i) => {
    checkItem(s, "S", i, "screens");
    if (s && s.id) screenIds.add(s.id);
  });

  actions.forEach((a, i) => {
    checkItem(a, "A", i, "actions");
    if (a && a.screen && a.screen !== "*") {
      const refs = Array.isArray(a.screen) ? a.screen : [a.screen];
      for (const sr of refs) {
        if (!screenIds.has(sr)) {
          errors.push(`${a.id}: references unknown screen '${sr}'`);
        }
      }
    }
  });

  rules.forEach((r, i) => {
    checkItem(r, "R", i, "rules");
  });

  return errors;
}

function generateTypeScript(reg) {
  const screens = reg.screens || [];
  const actions = reg.actions || [];
  const rules = reg.rules || [];

  const screenEntries = screens.map((s) => `  ${idToConstKey(s.id)}: ${JSON.stringify(s.id)},`).join("\n");
  const actionEntries = actions.map((a) => `  ${idToConstKey(a.id)}: ${JSON.stringify(a.id)},`).join("\n");
  const ruleEntries = rules.map((r) => `  ${idToConstKey(r.id)}: ${JSON.stringify(r.id)},`).join("\n");

  const meta = {};
  for (const s of screens) {
    meta[s.id] = {
      kind: "screen",
      area: s.area || s.id.split("-")[0],
      stage: s.stage || "default",
      status: s.status || "active",
      title: s.title || "",
      route: s.route || "",
      outcome: s.description || "",
    };
  }
  for (const a of actions) {
    meta[a.id] = {
      kind: "action",
      area: a.area || a.id.split("-")[0],
      screen: a.screen || "*",
      stage: a.stage || "default",
      status: a.status || "active",
      outcome: a.outcome || "",
    };
  }
  for (const r of rules) {
    meta[r.id] = {
      kind: "rule",
      area: r.area || r.id.split("-")[0],
      stage: r.stage || "default",
      status: r.status || "active",
      outcome: r.rule || "",
    };
  }

  return `// GENERATED BY shiplog-trace.mjs — DO NOT EDIT BY HAND.
// Source: actions.json (${oneLine(reg.project || "project")})

export const SCREENS = {
${screenEntries}
} as const;

export const ACTIONS = {
${actionEntries}
} as const;

export const RULES = {
${ruleEntries}
} as const;

export type ScreenId = (typeof SCREENS)[keyof typeof SCREENS];
export type ActionId = (typeof ACTIONS)[keyof typeof ACTIONS];
export type RuleId = (typeof RULES)[keyof typeof RULES];
export type TraceId = ScreenId | ActionId | RuleId;

export const TRACE_CATALOG: Record<
  TraceId,
  { kind: "screen" | "action" | "rule"; area: string; stage: string; status: string; screen?: string | string[]; title?: string; route?: string; outcome: string }
> = ${JSON.stringify(meta, null, 2)};

export function screenAttrs(id: ScreenId): { "data-screen": ScreenId } {
  return { "data-screen": id };
}

export function actionAttrs(id: ActionId): { "data-action": ActionId } {
  return { "data-action": id };
}
`;
}

function generateOverlayJs(reg) {
  const catalog = {};
  for (const s of reg.screens || []) {
    catalog[s.id] = {
      kind: "screen",
      stage: s.stage || "default",
      status: s.status || "active",
      title: s.title || "",
      route: s.route || "",
      outcome: s.description || "",
    };
  }
  for (const a of reg.actions || []) {
    catalog[a.id] = {
      kind: "action",
      screen: a.screen || "*",
      stage: a.stage || "default",
      status: a.status || "active",
      outcome: a.outcome || "",
    };
  }
  for (const r of reg.rules || []) {
    catalog[r.id] = {
      kind: "rule",
      stage: r.stage || "default",
      status: r.status || "active",
      outcome: r.rule || "",
    };
  }

  return `// GENERATED BY shiplog-trace.mjs — Live ?codes=1 / Alt+Shift+C visual overlay.
// Include in wireframes and dev/staging builds. Click any badge to inspect its
// spec and copy a surgical LLM change prompt to your clipboard.
(function () {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  const CATALOG = ${JSON.stringify(catalog)};
  const STYLE_ID = "shiplog-trace-overlay-style";
  const LAYER_ID = "shiplog-trace-overlay-layer";
  const DRAWER_ID = "shiplog-trace-overlay-drawer";

  let active = new URLSearchParams(window.location.search).get("codes") === "1";

  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = \`
      #\${LAYER_ID} { position: fixed; inset: 0; pointer-events: none; z-index: 2147483640; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
      .slt-badge { position: fixed; pointer-events: auto; cursor: pointer; font-size: 10px; font-weight: 700; line-height: 1; padding: 3px 6px; border-radius: 4px; border: 1px solid rgba(255,255,255,0.28); box-shadow: 0 2px 6px rgba(0,0,0,0.35); color: #fff; background: #0f62fe; transform: translateY(-50%); user-select: none; }
      .slt-badge[data-slt-kind="screen"] { background: #111827; border-color: #38bdf8; color: #7dd3fc; }
      .slt-badge[data-slt-unknown="1"] { background: #dc2626; border-color: #fecaca; }
      .slt-outline { position: fixed; pointer-events: none; border: 1.5px dashed rgba(15, 98, 254, 0.7); border-radius: 4px; }
      .slt-outline[data-slt-kind="screen"] { border-color: rgba(56, 189, 248, 0.65); }
      #\${DRAWER_ID} { position: fixed; right: 14px; bottom: 14px; width: min(360px, calc(100vw - 28px)); z-index: 2147483645; background: #0b1220; color: #f8fafc; border: 1px solid #334155; border-radius: 10px; padding: 12px 14px; box-shadow: 0 12px 32px rgba(0,0,0,0.45); font-family: system-ui, -apple-system, sans-serif; font-size: 12.5px; line-height: 1.45; }
      #\${DRAWER_ID} code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11.5px; background: #1e293b; padding: 1px 5px; border-radius: 4px; color: #7dd3fc; }
      #\${DRAWER_ID} button { cursor: pointer; font-size: 11.5px; font-weight: 600; border-radius: 6px; padding: 5px 9px; border: 1px solid #475569; background: #1e293b; color: #f8fafc; }
      #\${DRAWER_ID} button.primary { background: #0f62fe; border-color: #3b82f6; }
      .slt-pill-bar { position: fixed; left: 12px; bottom: 12px; z-index: 2147483644; pointer-events: auto; display: flex; gap: 8px; align-items: center; background: #0b1220; color: #e2e8f0; border: 1px solid #334155; border-radius: 999px; padding: 5px 11px; font-size: 11px; box-shadow: 0 6px 18px rgba(0,0,0,0.35); }
    \`;
    document.head.appendChild(style);
  }

  function el(tag, props, text) {
    const node = document.createElement(tag);
    if (props) {
      for (const [k, v] of Object.entries(props)) {
        if (k === "style" && typeof v === "object") Object.assign(node.style, v);
        else if (k === "className") node.className = v;
        else if (k === "id") node.id = v;
        else node.setAttribute(k, String(v));
      }
    }
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function showDrawer(id, kind) {
    let d = document.getElementById(DRAWER_ID);
    if (!d) {
      d = document.createElement("div");
      d.id = DRAWER_ID;
      document.body.appendChild(d);
    }
    d.replaceChildren();
    const hasOwn = Object.prototype.hasOwnProperty;
    const meta = hasOwn.call(CATALOG, id) ? CATALOG[id] : null;
    const screen = meta && meta.screen ? (Array.isArray(meta.screen) ? meta.screen.join(", ") : meta.screen) : "";
    const promptPrefix = screen && screen !== "*" ? \`On [\${screen}], modify [\${id}]: \` : \`Modify [\${id}]: \`;

    const header = el("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", marginBottom: "6px" } });
    const left = el("div");
    left.appendChild(el("code", null, id));
    left.appendChild(document.createTextNode(" "));
    left.appendChild(
      el(
        "span",
        { style: { opacity: "0.7", fontSize: "11px" } },
        meta ? \`\${meta.kind} · \${meta.stage} · \${meta.status}\` : \`UNREGISTERED \${kind}\`
      )
    );
    const closeBtn = el("button", { id: "slt-close", type: "button" }, "Close");
    closeBtn.onclick = () => d.remove();
    header.append(left, closeBtn);
    d.appendChild(header);

    if (meta && meta.title) {
      d.appendChild(el("div", { style: { fontWeight: "600", marginBottom: "4px" } }, meta.title));
    }
    if (meta && meta.route) {
      const routeRow = el("div", { style: { opacity: "0.8", marginBottom: "4px" } }, "Route: ");
      routeRow.appendChild(el("code", null, meta.route));
      d.appendChild(routeRow);
    }
    d.appendChild(
      el(
        "div",
        { style: { opacity: "0.92", marginBottom: "10px" } },
        meta ? meta.outcome : "This code is in the DOM but missing from actions.json."
      )
    );

    const actionsRow = el("div", { style: { display: "flex", gap: "8px", flexWrap: "wrap" } });
    const copyBtn = el("button", { id: "slt-copy", className: "primary", type: "button" }, "Copy LLM Prompt");
    copyBtn.onclick = () => {
      if (navigator.clipboard) navigator.clipboard.writeText(promptPrefix);
      copyBtn.textContent = "Copied: " + promptPrefix;
      setTimeout(() => { copyBtn.textContent = "Copy LLM Prompt"; }, 1800);
    };
    actionsRow.appendChild(copyBtn);
    d.appendChild(actionsRow);
  }

  function render() {
    let layer = document.getElementById(LAYER_ID);
    if (!active) {
      if (layer) layer.remove();
      const d = document.getElementById(DRAWER_ID);
      if (d) d.remove();
      return;
    }
    ensureStyle();
    if (!layer) {
      layer = document.createElement("div");
      layer.id = LAYER_ID;
      document.body.appendChild(layer);
    }
    layer.replaceChildren();
    const targets = document.querySelectorAll("[data-screen], [data-action]");
    let count = 0;
    let unknown = 0;
    targets.forEach((elNode) => {
      const rect = elNode.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) return;
      const sId = elNode.getAttribute("data-screen");
      const aId = elNode.getAttribute("data-action");
      const entries = [];
      if (sId) entries.push(["screen", sId]);
      if (aId) entries.push(["action", aId]);
      entries.forEach(([kind, id], idx) => {
        count++;
        const known = Object.prototype.hasOwnProperty.call(CATALOG, id);
        if (!known) unknown++;
        const outline = document.createElement("div");
        outline.className = "slt-outline";
        outline.dataset.sltKind = kind;
        outline.style.left = rect.left + "px";
        outline.style.top = rect.top + "px";
        outline.style.width = rect.width + "px";
        outline.style.height = rect.height + "px";
        layer.appendChild(outline);

        const badge = document.createElement("div");
        badge.className = "slt-badge";
        badge.dataset.sltKind = kind;
        if (!known) badge.dataset.sltUnknown = "1";
        badge.textContent = id;
        badge.style.left = Math.max(4, rect.left + idx * 78) + "px";
        badge.style.top = Math.max(12, rect.top) + "px";
        badge.onclick = (e) => { e.stopPropagation(); showDrawer(id, kind); };
        layer.appendChild(badge);
      });
    });

    const bar = el("div", { className: "slt-pill-bar" });
    const summary = el("span");
    summary.appendChild(el("strong", null, "TRACE"));
    summary.appendChild(document.createTextNode(\` · \${count} visible\`));
    if (unknown) {
      summary.appendChild(document.createTextNode(" · "));
      summary.appendChild(el("span", { style: { color: "#f87171" } }, \`\${unknown} unknown\`));
    }
    bar.append(summary, el("span", { style: { opacity: "0.65" } }, "Alt+Shift+C"));
    layer.appendChild(bar);
  }

  function toggle(next) {
    active = typeof next === "boolean" ? next : !active;
    render();
  }

  window.addEventListener("keydown", (e) => {
    if (e.altKey && e.shiftKey && e.key.toLowerCase() === "c") toggle();
  });
  window.addEventListener("scroll", () => { if (active) render(); }, true);
  window.addEventListener("resize", () => { if (active) render(); });
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => { if (active) render(); });
  } else if (active) {
    render();
  }
  window.__shiplogTrace = { toggle, render, catalog: CATALOG };
})();
`;
}

function generateMarkdown(reg) {
  const lines = [];
  lines.push(`<!-- GENERATED BY shiplog-trace.mjs from actions.json. Edit actions.json and re-run gen. -->`);
  lines.push(`# ${reg.project || "Project"} — Traceability Catalogue`);
  lines.push("");

  const stages = Array.isArray(reg.stages) && reg.stages.length
    ? reg.stages
    : [...new Set([
        ...(reg.screens || []).map((x) => x.stage || "default"),
        ...(reg.actions || []).map((x) => x.stage || "default"),
        ...(reg.rules || []).map((x) => x.stage || "default"),
      ])];

  for (const stage of stages) {
    lines.push(`## Stage: ${stage}`);
    lines.push("");
    const sc = (reg.screens || []).filter((x) => (x.stage || "default") === stage);
    if (sc.length) {
      lines.push("### Screens");
      lines.push("");
      lines.push("| ID | Status | Route | Title & Summary |");
      lines.push("|---|---|---|---|");
      for (const s of sc) {
        lines.push(`| \`${s.id}\` | ${s.status || "active"} | ${escapeMd(s.route || "—")} | **${escapeMd(s.title || "")}** — ${escapeMd(s.description || "")} |`);
      }
      lines.push("");
    }
    const ac = (reg.actions || []).filter((x) => (x.stage || "default") === stage);
    if (ac.length) {
      lines.push("### Actions");
      lines.push("");
      lines.push("| ID | Screen | Status | Layers | Observable Outcome |");
      lines.push("|---|---|---|---|---|");
      for (const a of ac) {
        const scr = Array.isArray(a.screen) ? a.screen.join(", ") : a.screen || "*";
        const layers = Array.isArray(a.layers) ? a.layers.join(", ") : "ui, code, test";
        lines.push(`| \`${a.id}\` | \`${escapeMd(scr)}\` | ${a.status || "active"} | ${layers} | ${escapeMd(a.outcome || "")} |`);
      }
      lines.push("");
    }
    const rl = (reg.rules || []).filter((x) => (x.stage || "default") === stage);
    if (rl.length) {
      lines.push("### Hard Rules / Invariants");
      lines.push("");
      lines.push("| ID | Status | Layers | Invariant |");
      lines.push("|---|---|---|---|");
      for (const r of rl) {
        const layers = Array.isArray(r.layers) ? r.layers.join(", ") : "code, test";
        lines.push(`| \`${r.id}\` | ${r.status || "active"} | ${layers} | ${escapeMd(r.rule || "")} |`);
      }
      lines.push("");
    }
  }
  return lines.join("\n");
}

function walkFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(ent.name)) continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walkFiles(full, out);
    else if (ent.isFile()) out.push(full);
  }
  return out;
}

function classifyFile(relPath, cfg) {
  const norm = relPath.replace(/\\/g, "/");
  const lower = norm.toLowerCase();
  const ext = path.extname(lower).slice(1);

  // Skip generated trace files & registry itself so definitions never self-count as wiring
  if (
    lower.endsWith("actions.json") ||
    lower.includes(".generated.") ||
    lower.endsWith("trace-overlay.js") ||
    lower.endsWith("trace-matrix.html") ||
    lower.endsWith(".md")
  ) {
    return null;
  }

  const testRe = new RegExp(cfg.testPattern || "(^|/)(tests?|__tests__|e2e|playwright)/|\\.(test|spec)\\.", "i");
  const wireframeRe = /(^|\/)(wireframes?|prototypes?|mockups?)\//i;
  const uiExts = new Set(cfg.uiGlobs || ["html", "htm", "astro", "tsx", "jsx", "vue", "svelte"]);
  const codeExts = new Set(cfg.codeGlobs || ["ts", "tsx", "js", "mjs", "cjs", "jsx", "py", "cs", "go", "rs", "rb", "php"]);

  if (testRe.test(norm) && (codeExts.has(ext) || ext === "sh")) return "test";
  if (wireframeRe.test(norm) && (uiExts.has(ext) || ext === "js")) return "wireframe";
  if (uiExts.has(ext)) return "ui";
  if (codeExts.has(ext)) return "code";
  return null;
}

function isGeneratedTraceFile(content) {
  const head = content.slice(0, 256);
  return (
    head.includes("GENERATED BY shiplog-trace.mjs") ||
    head.includes("Generated by <code>shiplog-trace</code>")
  );
}

function scanRepo(reg, rootDir, registryPath) {
  const cfg = reg.config || {};
  const scanDirs = Array.isArray(cfg.scanDirs) && cfg.scanDirs.length
    ? cfg.scanDirs
    : ["src", "apps", "packages", "docs/wireframes", "tests", "e2e"];

  const skipAbs = new Set();
  if (registryPath) {
    skipAbs.add(path.resolve(registryPath));
    const regDir = path.dirname(path.resolve(registryPath));
    const outCfg = cfg.outputs || {};
    for (const v of Object.values(outCfg)) {
      if (typeof v === "string" && v.trim()) {
        skipAbs.add(path.resolve(regDir, v));
      }
    }
  }

  const known = new Map();
  const constToId = new Map();
  for (const [list, kind] of [
    [reg.screens || [], "screen"],
    [reg.actions || [], "action"],
    [reg.rules || [], "rule"],
  ]) {
    for (const item of list) {
      known.set(item.id, { ...item, kind });
      constToId.set(idToConstKey(item.id), item.id);
    }
  }

  // hits[id] = { wireframe: Set<file>, ui: Set<file>, code: Set<file>, test: Set<file> }
  const hits = new Map();
  for (const id of known.keys()) {
    hits.set(id, { wireframe: new Set(), ui: new Set(), code: new Set(), test: new Set() });
  }
  const orphans = new Map(); // unknownId -> Set<file>

  const files = new Set();
  for (const d of scanDirs) {
    const abs = path.resolve(rootDir, d);
    for (const f of walkFiles(abs)) files.add(f);
  }

  const domAttrRe = /data-(?:action|screen|rule)\s*=\s*["']([A-Z][A-Z0-9]{1,7}-[SAR][0-9]{2,3})["']/g;
  const constRefRe = /\b(?:ACTIONS|SCREENS|RULES)\.([A-Z][A-Z0-9]{1,7}_[SAR][0-9]{2,3})\b/g;
  const tagCommentRe = /@(?:action|screen|rule)\s+([A-Z][A-Z0-9]{1,7}-[SAR][0-9]{2,3})\b/g;
  const quotedIdRe = /["'`]([A-Z][A-Z0-9]{1,7}-[SAR][0-9]{2,3})["'`]/g;

  function record(id, bucket, rel) {
    if (known.has(id)) {
      hits.get(id)[bucket].add(rel);
    } else {
      if (!orphans.has(id)) orphans.set(id, new Set());
      orphans.get(id).add(rel);
    }
  }

  for (const abs of files) {
    if (skipAbs.has(path.resolve(abs))) continue;
    const rel = path.relative(rootDir, abs).replace(/\\/g, "/");
    const kind = classifyFile(rel, cfg);
    if (!kind) continue;
    let content = "";
    try {
      content = fs.readFileSync(abs, "utf8");
    } catch {
      continue;
    }
    if (isGeneratedTraceFile(content)) continue;

    // Track explicit DOM wiring, typed constants, @action/@rule annotations, and structured code bindings
    const structuredWireRe = /\b(?:actionId|screenId|ruleId|traceId|action|screen|rule)\s*[:=]\s*["'`]([A-Z][A-Z0-9]{1,7}-[SAR][0-9]{2,3})["'`]/g;
    for (const m of content.matchAll(domAttrRe)) {
      record(m[1], kind === "wireframe" ? "wireframe" : kind === "test" ? "test" : "ui", rel);
    }
    for (const m of content.matchAll(constRefRe)) {
      const id = constToId.get(m[1]) || m[1].replace(/_/g, "-");
      record(id, kind === "ui" ? "ui" : kind === "test" ? "test" : kind === "wireframe" ? "wireframe" : "code", rel);
    }
    for (const m of content.matchAll(tagCommentRe)) {
      record(m[1], kind === "test" ? "test" : kind === "wireframe" ? "wireframe" : "code", rel);
    }
    if (kind === "code" || kind === "ui") {
      for (const m of content.matchAll(structuredWireRe)) {
        record(m[1], kind, rel);
      }
      // Still flag retired-ID literals anywhere in live UI/code so tombstones cannot silently linger
      for (const m of content.matchAll(quotedIdRe)) {
        const item = known.get(m[1]);
        if (item && item.status === "retired") {
          hits.get(m[1])[kind].add(rel);
        }
      }
    } else {
      // In tests and wireframes, quoted IDs (e.g. test('CALC-A01 works', ...), wireframe JS maps) count directly
      for (const m of content.matchAll(quotedIdRe)) {
        const id = m[1];
        if (known.has(id)) {
          hits.get(id)[kind].add(rel);
        }
      }
    }
  }

  return { known, hits, orphans };
}

function evaluateReport(reg, rootDir, stageFilter, registryPath) {
  const { known, hits, orphans } = scanRepo(reg, rootDir, registryPath);
  const rows = [];
  const retiredLeaks = [];

  for (const [id, item] of known.entries()) {
    const stage = item.stage || "default";
    if (stageFilter && stage !== stageFilter) continue;
    const h = hits.get(id);
    const status = item.status || "active";
    const required = Array.isArray(item.layers)
      ? item.layers
      : item.kind === "rule"
        ? ["code", "test"]
        : item.kind === "screen"
          ? ["ui"]
          : ["ui", "code", "test"];

    const has = {
      wireframe: h.wireframe.size > 0,
      ui: h.ui.size > 0,
      code: h.code.size > 0,
      test: h.test.size > 0,
    };

    if (status === "retired" && (has.ui || has.code)) {
      retiredLeaks.push({ id, files: [...new Set([...h.ui, ...h.code])] });
    }

    let state = "NOT_STARTED";
    if (status === "retired") state = has.ui || has.code ? "RETIRED_LEAK" : "RETIRED";
    else if (status === "deferred") state = has.ui || has.code ? "UNEXPECTED_DEFERRED" : "DEFERRED";
    else {
      const missing = required.filter((l) => !has[l]);
      if (missing.length === 0) {
        state = "VERIFIED";
      } else if (has.ui && required.includes("code") && !has.code) {
        state = "POTEMKIN_STUB";
      } else if ((has.ui || has.code) && required.includes("test") && !has.test) {
        state = "UNVERIFIED";
      } else if (has.wireframe && !has.ui && !has.code) {
        state = "WIREFRAME_ONLY";
      } else if (has.ui || has.code || has.test) {
        state = "PARTIAL";
      } else {
        state = "NOT_STARTED";
      }
    }

    rows.push({
      id,
      kind: item.kind,
      area: item.area || id.split("-")[0],
      screen: item.screen || (item.kind === "screen" ? id : "-"),
      stage,
      registryStatus: status,
      required,
      state,
      outcome: item.outcome || item.description || item.rule || "",
      files: {
        wireframe: [...h.wireframe].sort(),
        ui: [...h.ui].sort(),
        code: [...h.code].sort(),
        test: [...h.test].sort(),
      },
    });
  }

  const orphanList = [...orphans.entries()]
    .map(([id, files]) => ({ id, files: [...files].sort() }))
    .sort((a, b) => a.id.localeCompare(b.id));

  const counts = {};
  for (const r of rows) counts[r.state] = (counts[r.state] || 0) + 1;

  return {
    project: reg.project || path.basename(rootDir),
    stageFilter: stageFilter || "all",
    counts,
    rows,
    orphans: orphanList,
    retiredLeaks,
  };
}

function renderTable(rep) {
  const lines = [];
  lines.push(`Traceability check: ${rep.project} (stage: ${rep.stageFilter})`);
  lines.push("ID\tKIND\tSTAGE\tWF\tUI\tCODE\tTEST\tSTATE");
  for (const r of rep.rows) {
    lines.push(
      [
        r.id,
        r.kind,
        r.stage,
        r.files.wireframe.length ? "yes" : "-",
        r.files.ui.length ? "yes" : "-",
        r.files.code.length ? "yes" : "-",
        r.files.test.length ? "yes" : "-",
        r.state,
      ].join("\t")
    );
  }
  lines.push("");
  lines.push("Summary: " + Object.entries(rep.counts).map(([k, v]) => `${k}=${v}`).join(", "));
  if (rep.orphans.length) {
    lines.push("ORPHAN (unregistered) codes:");
    for (const o of rep.orphans) lines.push(`  ${o.id}: ${o.files.join(", ")}`);
  }
  if (rep.retiredLeaks.length) {
    lines.push("RETIRED codes still referenced in live UI/code:");
    for (const l of rep.retiredLeaks) lines.push(`  ${l.id}: ${l.files.join(", ")}`);
  }
  return lines.join("\n");
}

function renderMarkdownReport(rep) {
  const badge = (yes) => (yes ? "YES" : "—");
  const lines = [];
  lines.push(`### Traceability Matrix · ${rep.project} (stage: \`${rep.stageFilter}\`)`);
  lines.push("");
  lines.push(
    Object.entries(rep.counts)
      .map(([k, v]) => `**${k}:** ${v}`)
      .join(" · ")
  );
  lines.push("");
  lines.push("| Code | Kind | Screen | WF | UI | Code | Test | State |");
  lines.push("|---|---|---|:-:|:-:|:-:|:-:|---|");
  for (const r of rep.rows) {
    const scr = Array.isArray(r.screen) ? r.screen.join(", ") : r.screen;
    lines.push(
      `| \`${r.id}\` | ${r.kind} | \`${scr}\` | ${badge(r.files.wireframe.length)} | ${badge(r.files.ui.length)} | ${badge(r.files.code.length)} | ${badge(r.files.test.length)} | **${r.state}** |`
    );
  }
  if (rep.orphans.length) {
    lines.push("");
    lines.push("**Unregistered codes found in files:**");
    for (const o of rep.orphans) lines.push(`- \`${o.id}\`: ${o.files.map((f) => `\`${f}\``).join(", ")}`);
  }
  if (rep.retiredLeaks.length) {
    lines.push("");
    lines.push("**Retired codes still present in live UI/code:**");
    for (const l of rep.retiredLeaks) lines.push(`- \`${l.id}\`: ${l.files.map((f) => `\`${f}\``).join(", ")}`);
  }
  return lines.join("\n");
}

function renderHtmlReport(rep) {
  const pill = (state) => {
    const map = {
      VERIFIED: ["#16a34a", "rgba(22,163,74,.16)"],
      WIREFRAME_ONLY: ["#0284c7", "rgba(2,132,199,.16)"],
      UNVERIFIED: ["#ca8a04", "rgba(202,138,4,.16)"],
      PARTIAL: ["#ca8a04", "rgba(202,138,4,.16)"],
      POTEMKIN_STUB: ["#dc2626", "rgba(220,38,38,.18)"],
      RETIRED_LEAK: ["#dc2626", "rgba(220,38,38,.18)"],
      UNEXPECTED_DEFERRED: ["#ea580c", "rgba(234,88,12,.18)"],
      NOT_STARTED: ["#64748b", "rgba(100,116,139,.16)"],
      DEFERRED: ["#64748b", "rgba(100,116,139,.12)"],
      RETIRED: ["#64748b", "rgba(100,116,139,.12)"],
    };
    const [fg, bg] = map[state] || ["#64748b", "rgba(100,116,139,.16)"];
    return `<span style="display:inline-block;padding:2px 7px;border-radius:4px;font-family:ui-monospace,monospace;font-size:11px;font-weight:700;color:${fg};background:${bg};">${escapeHtml(state)}</span>`;
  };
  const cell = (arr) =>
    arr.length
      ? `<span title="${escapeHtml(arr.join("\n"))}" style="color:#16a34a;font-weight:700;">● ${arr.length}</span>`
      : `<span style="opacity:.35;">—</span>`;

  const stages = [...new Set(rep.rows.map((r) => r.stage))];
  const rowsHtml = rep.rows
    .map((r) => {
      const scr = Array.isArray(r.screen) ? r.screen.join(", ") : r.screen;
      return `<tr data-stage="${escapeHtml(r.stage)}" data-state="${escapeHtml(r.state)}">
        <td><code>${escapeHtml(r.id)}</code></td>
        <td>${escapeHtml(r.kind)}</td>
        <td><code>${escapeHtml(scr)}</code></td>
        <td>${escapeHtml(r.stage)}</td>
        <td style="text-align:center;">${cell(r.files.wireframe)}</td>
        <td style="text-align:center;">${cell(r.files.ui)}</td>
        <td style="text-align:center;">${cell(r.files.code)}</td>
        <td style="text-align:center;">${cell(r.files.test)}</td>
        <td>${pill(r.state)}</td>
        <td style="max-width:340px;opacity:.88;">${escapeHtml(r.outcome)}</td>
      </tr>`;
    })
    .join("\n");

  const alertHtml =
    rep.orphans.length || rep.retiredLeaks.length
      ? `<div style="margin:14px 0;padding:12px 14px;border-radius:8px;border:1px solid #dc2626;background:rgba(220,38,38,.1);">
          <strong style="color:#ef4444;">Integrity alerts:</strong>
          ${rep.orphans.map((o) => `<div>Unregistered <code>${escapeHtml(o.id)}</code> in ${escapeHtml(o.files.join(", "))}</div>`).join("")}
          ${rep.retiredLeaks.map((l) => `<div>Retired leak <code>${escapeHtml(l.id)}</code> in ${escapeHtml(l.files.join(", "))}</div>`).join("")}
        </div>`
      : "";

  return `<!DOCTYPE html>
<!-- GENERATED BY shiplog-trace.mjs -->
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Traceability Matrix — ${escapeHtml(rep.project)}</title>
<style>
  :root { color-scheme: light dark; --bg: #0b0f17; --card: #121826; --fg: #e2e8f0; --muted: #94a3b8; --border: #1e293b; }
  @media (prefers-color-scheme: light) { :root { --bg: #f8fafc; --card: #ffffff; --fg: #0f172a; --muted: #475569; --border: #e2e8f0; } }
  body { margin: 0; padding: 24px; background: var(--bg); color: var(--fg); font: 13.5px/1.45 system-ui, -apple-system, sans-serif; }
  .wrap { max-width: 1180px; margin: 0 auto; }
  .top { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: 12px; margin-bottom: 16px; }
  h1 { font-size: 20px; margin: 0; }
  .kpis { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 14px; }
  .kpi { background: var(--card); border: 1px solid var(--border); border-radius: 8px; padding: 8px 12px; font-family: ui-monospace, monospace; font-size: 12px; }
  .controls { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 12px; }
  select, input { background: var(--card); color: var(--fg); border: 1px solid var(--border); border-radius: 6px; padding: 6px 10px; font-size: 12.5px; }
  .tbl-wrap { overflow-x: auto; background: var(--card); border: 1px solid var(--border); border-radius: 10px; }
  table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
  th, td { padding: 8px 10px; border-bottom: 1px solid var(--border); text-align: left; vertical-align: top; }
  th { font-size: 11px; text-transform: uppercase; letter-spacing: .05em; color: var(--muted); white-space: nowrap; }
  code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11.5px; }
</style>
</head>
<body>
<div class="wrap">
  <div class="top">
    <h1>Traceability Matrix — ${escapeHtml(rep.project)}</h1>
    <div style="color:var(--muted);font-size:12px;">Generated by <code>shiplog-trace</code> · Stage: <code>${escapeHtml(rep.stageFilter)}</code></div>
  </div>
  <div class="kpis">
    ${Object.entries(rep.counts).map(([k, v]) => `<div class="kpi"><strong>${v}</strong> ${escapeHtml(k)}</div>`).join("")}
  </div>
  ${alertHtml}
  <div class="controls">
    <select id="fStage"><option value="">All stages</option>${stages.map((s) => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join("")}</select>
    <select id="fState"><option value="">All states</option>${Object.keys(rep.counts).map((s) => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join("")}</select>
    <input id="fQuery" placeholder="Filter code or outcome...">
  </div>
  <div class="tbl-wrap">
    <table>
      <thead><tr><th>Code</th><th>Kind</th><th>Screen</th><th>Stage</th><th>WF</th><th>UI</th><th>Code</th><th>Test</th><th>State</th><th>Observable Outcome</th></tr></thead>
      <tbody id="tbody">${rowsHtml}</tbody>
    </table>
  </div>
</div>
<script>
  const fStage = document.getElementById("fStage");
  const fState = document.getElementById("fState");
  const fQuery = document.getElementById("fQuery");
  function apply() {
    const st = fStage.value, sv = fState.value, q = fQuery.value.toLowerCase();
    document.querySelectorAll("#tbody tr").forEach((tr) => {
      const ok = (!st || tr.dataset.stage === st) && (!sv || tr.dataset.state === sv) && (!q || tr.textContent.toLowerCase().includes(q));
      tr.style.display = ok ? "" : "none";
    });
  }
  fStage.onchange = fState.onchange = fQuery.oninput = apply;
</script>
</body>
</html>`;
}

function cmdInit(flags) {
  const filePath = path.resolve(flags.file || "actions.json");
  if (fs.existsSync(filePath) && !flags.force) {
    die(`${filePath} already exists (pass --force to overwrite)`);
  }
  const starter = {
    version: "1",
    project: path.basename(process.cwd()),
    stages: ["mvp", "later"],
    config: {
      scanDirs: ["src", "apps", "packages", "docs/wireframes", "tests"],
      outputs: {
        ts: "src/actions.generated.ts",
        markdown: "docs/actions/CATALOGUE.md",
        overlay: "public/trace-overlay.js",
      },
    },
    screens: [
      {
        id: "HOME-S01",
        area: "HOME",
        stage: "mvp",
        title: "Landing screen",
        route: "/",
        description: "Primary entry screen shown to the visitor.",
        status: "active",
      },
    ],
    actions: [
      {
        id: "HOME-A01",
        screen: "HOME-S01",
        area: "HOME",
        stage: "mvp",
        outcome: "Submit the primary flow and display the verified result.",
        layers: ["ui", "code", "test"],
        status: "active",
      },
    ],
    rules: [
      {
        id: "CORE-R01",
        area: "CORE",
        stage: "mvp",
        rule: "Example hard invariant that automated checks must enforce.",
        layers: ["code", "test"],
        status: "active",
      },
    ],
  };
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(starter, null, 2) + "\n", "utf8");
  console.log(`Created ${filePath}`);
}

function cmdGen(flags) {
  const filePath = resolveRegistryFile(flags.file);
  const reg = loadJson(filePath);
  const errors = validateRegistry(reg);
  if (errors.length) {
    for (const e of errors) process.stderr.write(`ERROR: ${e}\n`);
    process.exit(1);
  }
  const baseDir = path.dirname(filePath);
  const outCfg = (reg.config && reg.config.outputs) || {};
  const tsOut = flags["out-ts"] || (outCfg.ts ? path.resolve(baseDir, outCfg.ts) : "");
  const mdOut = flags["out-md"] || (outCfg.markdown ? path.resolve(baseDir, outCfg.markdown) : "");
  const ovOut = flags["out-overlay"] || (outCfg.overlay ? path.resolve(baseDir, outCfg.overlay) : "");

  const written = [];
  if (tsOut) {
    fs.mkdirSync(path.dirname(tsOut), { recursive: true });
    fs.writeFileSync(tsOut, generateTypeScript(reg), "utf8");
    written.push(tsOut);
  }
  if (mdOut) {
    fs.mkdirSync(path.dirname(mdOut), { recursive: true });
    fs.writeFileSync(mdOut, generateMarkdown(reg), "utf8");
    written.push(mdOut);
  }
  if (ovOut) {
    fs.mkdirSync(path.dirname(ovOut), { recursive: true });
    fs.writeFileSync(ovOut, generateOverlayJs(reg), "utf8");
    written.push(ovOut);
  }
  console.log(
    `Validated ${(reg.screens || []).length} screens, ${(reg.actions || []).length} actions, ${(reg.rules || []).length} rules.`
  );
  for (const w of written) console.log(`Generated: ${w}`);
}

function cmdCheck(flags) {
  const filePath = resolveRegistryFile(flags.file);
  const reg = loadJson(filePath);
  const errors = validateRegistry(reg);
  if (errors.length) {
    for (const e of errors) process.stderr.write(`ERROR: ${e}\n`);
    process.exit(1);
  }
  const rootDir = path.resolve(flags.root || process.cwd());
  const format = flags.format || "table";
  const rep = evaluateReport(reg, rootDir, flags.stage || "", filePath);

  let output = "";
  if (format === "table") output = renderTable(rep);
  else if (format === "md") output = renderMarkdownReport(rep);
  else if (format === "json") output = JSON.stringify(rep, null, 2);
  else if (format === "html") output = renderHtmlReport(rep);
  else die(`unknown --format '${format}' (expected table, md, json, or html)`);

  if (flags.out) {
    const outPath = path.resolve(flags.out);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, output + "\n", "utf8");
    console.log(`Wrote ${format} report to ${outPath}`);
  } else {
    console.log(output);
  }

  const hasIntegrityFail = rep.orphans.length > 0 || rep.retiredLeaks.length > 0;
  const hasStrictFail =
    flags.strict &&
    rep.rows.some((r) => r.registryStatus === "active" && r.state !== "VERIFIED");

  if (hasIntegrityFail || hasStrictFail) {
    process.exit(1);
  }
}

function indexRegistry(reg) {
  const map = new Map();
  for (const [arr, kind] of [
    [reg.screens || [], "screen"],
    [reg.actions || [], "action"],
    [reg.rules || [], "rule"],
  ]) {
    for (const item of arr) {
      map.set(item.id, {
        kind,
        area: item.area || item.id.split("-")[0],
        screen: Array.isArray(item.screen) ? item.screen.join(",") : item.screen || "",
        status: item.status || "active",
        stage: item.stage || "default",
        text: String(item.outcome || item.description || item.rule || "").trim(),
      });
    }
  }
  return map;
}

function gitRun(args, cwd) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function gitRefExists(ref, cwd) {
  try {
    gitRun(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], cwd);
    return true;
  } catch {
    return false;
  }
}

function resolveDefaultBaseRef(cwd) {
  try {
    const sym = gitRun(["symbolic-ref", "--short", "refs/remotes/origin/HEAD"], cwd).trim();
    if (sym && gitRefExists(sym, cwd)) return sym;
  } catch {
    // Fallback below
  }
  for (const candidate of ["origin/main", "origin/master", "main", "master"]) {
    if (gitRefExists(candidate, cwd)) return candidate;
  }
  return "";
}

function cmdDiff(flags) {
  const filePath = resolveRegistryFile(flags.file);
  const headReg = loadJson(filePath);
  const headErrors = validateRegistry(headReg);
  if (headErrors.length) {
    for (const e of headErrors) process.stderr.write(`ERROR: ${e}\n`);
    process.exit(1);
  }

  let baseReg;
  if (flags["base-file"]) {
    baseReg = loadJson(path.resolve(flags["base-file"]));
  } else {
    const fileDir = path.dirname(filePath);
    let repoTop;
    try {
      repoTop = fs.realpathSync(gitRun(["rev-parse", "--show-toplevel"], fileDir).trim());
    } catch {
      die(`diff requires a git repository (or pass --base-file FILE)`);
    }
    const baseRef = flags.base || resolveDefaultBaseRef(repoTop);
    if (!baseRef) {
      die("could not detect a default base branch; pass --base REF or --base-file FILE");
    }
    if (!gitRefExists(baseRef, repoTop)) {
      die(`base ref '${baseRef}' does not resolve to a commit`);
    }
    const realFile = fs.realpathSync(filePath);
    const rel = path.relative(repoTop, realFile).replace(/\\/g, "/");
    if (rel.startsWith("../") || path.isAbsolute(rel)) {
      die(`registry file '${filePath}' is outside git repository '${repoTop}'`);
    }
    const listed = gitRun(["ls-tree", baseRef, "--", rel], repoTop).trim();
    if (!listed) {
      console.log(`PASS: ${rel} is new relative to ${baseRef} (if moved/renamed, pass --base-file to compare against the prior path).`);
      return;
    }
    let raw;
    try {
      raw = gitRun(["show", `${baseRef}:${rel}`], repoTop);
    } catch (err) {
      die(`failed to read '${baseRef}:${rel}': ${err.message}`);
    }
    try {
      baseReg = JSON.parse(raw);
    } catch (err) {
      die(`invalid JSON in '${baseRef}:${rel}': ${err.message}`);
    }
  }

  const baseMap = indexRegistry(baseReg);
  const headMap = indexRegistry(headReg);
  const violations = [];
  const added = [];
  const retired = [];
  const changed = [];

  for (const [id, b] of baseMap.entries()) {
    const h = headMap.get(id);
    if (!h) {
      violations.push(`DELETED ID '${id}': published IDs must never be deleted; set status="retired" instead.`);
      continue;
    }
    if (h.kind !== b.kind || h.area !== b.area) {
      violations.push(`REASSIGNED ID '${id}': kind/area changed (${b.kind}/${b.area} -> ${h.kind}/${h.area}).`);
    }
    if (b.status === "retired" && h.status !== "retired") {
      violations.push(`RESURRECTED ID '${id}': retired IDs must stay retired (${b.status} -> ${h.status}); allocate a new ID.`);
    }
    if (b.status !== "retired" && h.status === "retired") retired.push(id);
    else if (b.stage !== h.stage || b.screen !== h.screen || b.status !== h.status || b.text !== h.text) changed.push(id);
  }

  for (const id of headMap.keys()) {
    if (!baseMap.has(id)) added.push(id);
  }

  console.log(`Added: ${added.length ? added.join(", ") : "none"}`);
  console.log(`Retired: ${retired.length ? retired.join(", ") : "none"}`);
  console.log(`Updated: ${changed.length ? changed.join(", ") : "none"}`);

  if (violations.length) {
    for (const v of violations) console.error(`FAIL: ${v}`);
    process.exit(1);
  }
  console.log("PASS: Registry immutability preserved.");
}

const isMain =
  process.argv[1] &&
  fs.realpathSync(process.argv[1]) === fs.realpathSync(new URL(import.meta.url));

if (isMain) {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!cmd || cmd === "-h" || cmd === "--help" || cmd === "help") {
    console.log(usage());
    process.exit(cmd ? 0 : 2);
  }
  if (!CMD_FLAGS[cmd]) {
    process.stderr.write(usage() + "\n");
    die(`unknown command '${cmd}'`);
  }
  const { flags } = parseFlags(cmd, rest);
  switch (cmd) {
    case "init":
      cmdInit(flags);
      break;
    case "gen":
      cmdGen(flags);
      break;
    case "check":
      cmdCheck(flags);
      break;
    case "diff":
      cmdDiff(flags);
      break;
    default:
      process.stderr.write(usage() + "\n");
      die(`unknown command '${cmd}'`);
  }
}
