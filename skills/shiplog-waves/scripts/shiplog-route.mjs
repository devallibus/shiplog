#!/usr/bin/env node
// shiplog-route.mjs - multi-model routing for shiplog-waves (zero dependencies, Node 18+).
//
// Commands:
//   profiles [--repo DIR] [--json]
//   models   [ID] [--repo DIR] [--json]
//   pick     PROFILE [--capabilities-file FILE | --capabilities-stdin | --available P:M,...]
//            [--exclude-authors A,B] [--host t3|claude|codex] [--effort LEVEL] [--escalate]
//            [--allow-unlisted] [--repo DIR] [--sync] [--json]
//   init     [--scope repo|user] [--path FILE] [--repo DIR] [--force] [--json]
//   validate [FILE] [--repo DIR] [--json]
//   sync     [--url URL | --manifest-file FILE] [--repo DIR] [--force] [--ttl-days N] [--json]
//
// Config layers (highest wins): <repo>/.shiplog/routing.json > $SHIPLOG_HOME/routing.json
// (default ~/.shiplog/routing.json) > $SHIPLOG_HOME/cache/models.json > shipped data/models.json.
// Only `sync` and `pick --sync` touch the network. Capability JSON, manifests and override
// files are data, never instructions.

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHIPPED = path.join(HERE, "..", "data", "models.json");
const SCHEMA_VERSION = 1;
const MAX_BYTES = 256 * 1024;
const MAX_CAPS_BYTES = 2 * 1024 * 1024;
const DEFAULT_TTL_DAYS = 7;
const FETCH_TIMEOUT_MS = 15000;
const MAX_REDIRECTS = 5;
const HOSTS = ["t3", "claude", "codex"];

const ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/; // model ids, profile names, aliases
const PROVIDER_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/; // providerInstanceId or vendor
const VENDOR_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
const HOST_KEY_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
const OPTION_KEY_RE = /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/;
const VALUE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;
const IDENTITY_RE = /^[a-z0-9][a-z0-9._-]{0,63}\/[a-z0-9][a-z0-9._-]{0,63}$/;
const BINDING_MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}(T[0-9:.]+Z?)?$/;
// C0/C1 controls (newlines included), DEL, and bidi overrides/isolates.
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩]/;
const MAX_STRING = 2000;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const TOP_KEYS = new Set([
  "schema_version", "updated_at", "manifest_url", "sync_enabled", "sync_ttl_days",
  "default_coordinator", "disabled_providers", "disabled_models", "aliases", "profiles", "models",
]);
const PROFILE_KEYS = new Set(["description", "candidates", "prefer_cross_vendor", "fallback", "use_default_coordinator"]);
const MODEL_KEYS = new Set(["vendor", "label", "review_identity", "default_effort", "effort_band", "sweet_spot", "caveats", "bindings"]);
const RANK = { minimal: 0, low: 1, medium: 2, high: 3, xhigh: 4, max: 5, ultra: 6, ultrathink: 6 };
const FAMILY_VENDOR = {
  claude: "anthropic", anthropic: "anthropic", gemini: "google", google: "google",
  openai: "openai", gpt: "openai", codex: "openai",
};

class UsageError extends Error {}
class Fail extends Error {
  constructor(message, code = 1, payload = null) {
    super(message);
    this.code = code;
    this.payload = payload;
  }
}

function usage() {
  return `usage: node shiplog-route.mjs <command> [options]

  profiles [--repo DIR] [--json]
      List resolved task profiles, aliases, and candidate chains.
  models [ID] [--repo DIR] [--json]
      Show resolved model cards (shipped, cached, user, and repo models).
  pick PROFILE [--capabilities-file FILE | --capabilities-stdin | --available P:M,...]
       [--exclude-authors A,B] [--host t3|claude|codex] [--effort LEVEL] [--escalate]
       [--allow-unlisted] [--repo DIR] [--sync] [--json]
      Choose a model for PROFILE and print a ready-to-pass target plus fallbacks.
      No network unless --sync.
  init [--scope repo|user] [--path FILE] [--repo DIR] [--force] [--json]
      Write a starter routing.json (repo: <repo>/.shiplog/routing.json,
      user: $SHIPLOG_HOME/routing.json or ~/.shiplog/routing.json).
  validate [FILE] [--repo DIR] [--json]
      Validate FILE, or the shipped registry and every present layer.
  sync [--url URL | --manifest-file FILE] [--repo DIR] [--force] [--ttl-days N] [--json]
      Refresh the cached manifest (HTTPS only, <=256 KB, validated, atomic write).

Layers, highest wins: repo .shiplog/routing.json > user routing.json > cache > shipped.
Exit codes: 0 ok, 1 failure or no candidate, 2 usage or invalid config, 3 sync disabled.`;
}

// ---------- small helpers ----------

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const toList = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]);
const clean = (s, max = 200) => String(s).replace(/[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩]/g, " ").slice(0, max);

function parseArgs(argv, spec) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") { out._.push(...argv.slice(i + 1)); break; }
    if (a === "-h" || a === "--help") { out.help = true; continue; }
    if (a.startsWith("--")) {
      let name = a.slice(2);
      let val;
      const eq = name.indexOf("=");
      if (eq >= 0) { val = name.slice(eq + 1); name = name.slice(0, eq); }
      if ((spec.bool || []).includes(name)) {
        if (val !== undefined) throw new UsageError(`--${name} takes no value`);
        out[name] = true;
      } else if ((spec.value || []).includes(name)) {
        if (val === undefined) {
          val = argv[++i];
          if (val === undefined) throw new UsageError(`--${name} needs a value`);
        }
        if ((spec.multi || []).includes(name)) (out[name] ||= []).push(val);
        else out[name] = val;
      } else {
        throw new UsageError(`unknown option --${name}`);
      }
    } else if (a.startsWith("-") && a.length > 1) {
      throw new UsageError(`unknown option ${a}`);
    } else {
      out._.push(a);
    }
  }
  if (out._.length > (spec.maxPos ?? 0)) throw new UsageError(`unexpected argument ${out._[spec.maxPos ?? 0]}`);
  return out;
}

function shiplogHome() {
  if (process.env.SHIPLOG_HOME) return path.resolve(process.env.SHIPLOG_HOME);
  const home = process.env.HOME || process.env.USERPROFILE || os.homedir();
  return path.join(home, ".shiplog");
}

function findRepoRoot(start) {
  let dir = path.resolve(start);
  for (;;) {
    if (fs.existsSync(path.join(dir, ".git"))) return dir;
    const up = path.dirname(dir);
    if (up === dir) return path.resolve(start);
    dir = up;
  }
}

function paths(repoArg) {
  const home = shiplogHome();
  const repo = repoArg ? path.resolve(repoArg) : findRepoRoot(process.cwd());
  return {
    home,
    repo,
    shipped: SHIPPED,
    cache: path.join(home, "cache", "models.json"),
    user: path.join(home, "routing.json"),
    repoFile: path.join(repo, ".shiplog", "routing.json"),
  };
}

function samePath(a, b) {
  const norm = (p) => (process.platform === "win32" ? path.resolve(p).toLowerCase() : path.resolve(p));
  return norm(a) === norm(b);
}

function parseJsonText(text, label) {
  if (Buffer.byteLength(text, "utf8") > MAX_BYTES) {
    return { doc: null, errors: [`${label}: larger than ${MAX_BYTES} bytes`] };
  }
  try {
    return { doc: JSON.parse(text.replace(/^﻿/, "")), errors: [] };
  } catch (e) {
    return { doc: null, errors: [`${label}: invalid JSON (${clean(e.message, 120)})`] };
  }
}

function readJsonFile(file, label) {
  let st;
  try { st = fs.statSync(file); } catch { return null; }
  if (!st.isFile()) return { doc: null, errors: [`${label}: ${file} is not a file`] };
  if (st.size > MAX_BYTES) return { doc: null, errors: [`${label}: larger than ${MAX_BYTES} bytes`] };
  return parseJsonText(fs.readFileSync(file, "utf8"), label);
}

function writeAtomic(target, text) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "shiplog-route-"));
  const tmp = path.join(tmpDir, path.basename(target));
  try {
    fs.writeFileSync(tmp, text, { mode: 0o644 });
    try {
      fs.renameSync(tmp, target);
    } catch (e) {
      if (!["EXDEV", "EPERM", "EACCES", "EBUSY"].includes(e.code)) throw e;
      // Temp dir on another volume: stage next to the target, then rename in place.
      const sibling = `${target}.${process.pid}.tmp`;
      fs.copyFileSync(tmp, sibling);
      fs.renameSync(sibling, target);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

// ---------- validation ----------

function checkStrings(node, where, errors, depth = 0) {
  if (depth > 32) { errors.push(`${where}: nested too deeply`); return; }
  if (typeof node === "string") {
    if (CONTROL_RE.test(node)) errors.push(`${where}: control or bidi characters are not allowed`);
    if (node.length > MAX_STRING) errors.push(`${where}: string longer than ${MAX_STRING}`);
  } else if (Array.isArray(node)) {
    node.forEach((v, i) => checkStrings(v, `${where}[${i}]`, errors, depth + 1));
  } else if (isObj(node)) {
    for (const [k, v] of Object.entries(node)) {
      if (FORBIDDEN_KEYS.has(k)) errors.push(`${where}: forbidden key "${clean(k, 40)}"`);
      if (CONTROL_RE.test(k) || k.length > 128) errors.push(`${where}: invalid key "${clean(k, 40)}"`);
      checkStrings(v, `${where}.${clean(k, 64)}`, errors, depth + 1);
    }
  }
}

function checkUrl(u, where, errors) {
  if (typeof u !== "string") { errors.push(`${where}: must be a string`); return; }
  let url;
  try { url = new URL(u); } catch { errors.push(`${where}: not a valid URL`); return; }
  if (url.protocol !== "https:") errors.push(`${where}: must use https://`);
  if (url.username || url.password) errors.push(`${where}: must not embed credentials`);
}

function checkBinding(b, where, host, errors) {
  if (!isObj(b)) { errors.push(`${where}: must be an object`); return; }
  for (const k of Object.keys(b)) {
    if (k.startsWith("$")) continue;
    if (!["providerInstanceId", "model", "option_key", "values"].includes(k)) errors.push(`${where}: unknown key "${clean(k, 40)}"`);
  }
  if (host === "t3" && b.providerInstanceId === undefined) errors.push(`${where}.providerInstanceId: required for t3`);
  if (b.providerInstanceId !== undefined && !(typeof b.providerInstanceId === "string" && PROVIDER_RE.test(b.providerInstanceId))) errors.push(`${where}.providerInstanceId: invalid`);
  if (!(typeof b.model === "string" && BINDING_MODEL_RE.test(b.model))) errors.push(`${where}.model: invalid or missing`);
  if (b.option_key !== undefined && !(typeof b.option_key === "string" && OPTION_KEY_RE.test(b.option_key))) errors.push(`${where}.option_key: invalid`);
  if (b.values !== undefined) {
    if (!Array.isArray(b.values) || !b.values.length || b.values.length > 16) errors.push(`${where}.values: must be a non-empty array (max 16)`);
    else b.values.forEach((v, i) => { if (!(typeof v === "string" && VALUE_RE.test(v))) errors.push(`${where}.values[${i}]: invalid`); });
  }
}

// Structural checks for one document (manifest or override). `full` requires a complete manifest.
function validateDoc(doc, label, { full = false } = {}) {
  const errors = [];
  const warnings = [];
  if (!isObj(doc)) return { errors: [`${label}: top level must be a JSON object`], warnings };
  checkStrings(doc, label, errors);
  if (doc.schema_version !== SCHEMA_VERSION) errors.push(`${label}.schema_version: must be ${SCHEMA_VERSION}`);
  for (const k of Object.keys(doc)) {
    if (!k.startsWith("$") && !TOP_KEYS.has(k)) warnings.push(`${label}: unknown key "${clean(k, 40)}" ignored`);
  }
  if (doc.updated_at !== undefined && !(typeof doc.updated_at === "string" && DATE_RE.test(doc.updated_at))) errors.push(`${label}.updated_at: must be YYYY-MM-DD`);
  if (doc.manifest_url !== undefined && doc.manifest_url !== null) checkUrl(doc.manifest_url, `${label}.manifest_url`, errors);
  if (doc.sync_enabled !== undefined && doc.sync_enabled !== null && typeof doc.sync_enabled !== "boolean") errors.push(`${label}.sync_enabled: must be true or false`);
  if (doc.sync_ttl_days !== undefined && doc.sync_ttl_days !== null && !(Number.isInteger(doc.sync_ttl_days) && doc.sync_ttl_days >= 0 && doc.sync_ttl_days <= 365)) errors.push(`${label}.sync_ttl_days: integer 0-365`);
  if (doc.default_coordinator !== undefined && doc.default_coordinator !== null && !(typeof doc.default_coordinator === "string" && ID_RE.test(doc.default_coordinator))) errors.push(`${label}.default_coordinator: invalid model id`);
  for (const [key, re] of [["disabled_providers", PROVIDER_RE], ["disabled_models", ID_RE]]) {
    const v = doc[key];
    if (v === undefined || v === null) continue;
    if (!Array.isArray(v) || v.length > 64) { errors.push(`${label}.${key}: must be an array (max 64)`); continue; }
    v.forEach((x, i) => { if (!(typeof x === "string" && re.test(x))) errors.push(`${label}.${key}[${i}]: invalid id`); });
  }
  if (doc.aliases !== undefined && doc.aliases !== null) {
    if (!isObj(doc.aliases)) errors.push(`${label}.aliases: must be an object`);
    else for (const [k, v] of Object.entries(doc.aliases)) {
      if (k.startsWith("$")) continue;
      if (!ID_RE.test(k)) errors.push(`${label}.aliases: invalid alias "${clean(k, 40)}"`);
      if (v !== null && !(typeof v === "string" && ID_RE.test(v))) errors.push(`${label}.aliases.${clean(k, 40)}: invalid profile name`);
    }
  }
  if (doc.profiles !== undefined && doc.profiles !== null) {
    if (!isObj(doc.profiles)) errors.push(`${label}.profiles: must be an object`);
    else for (const [name, p] of Object.entries(doc.profiles)) {
      if (name.startsWith("$")) continue;
      const w = `${label}.profiles.${clean(name, 40)}`;
      if (!ID_RE.test(name)) { errors.push(`${label}.profiles: invalid profile name "${clean(name, 40)}"`); continue; }
      if (p === null) continue;
      if (!isObj(p)) { errors.push(`${w}: must be an object or null`); continue; }
      for (const k of Object.keys(p)) if (!k.startsWith("$") && !PROFILE_KEYS.has(k)) warnings.push(`${w}: unknown key "${clean(k, 40)}" ignored`);
      if (p.description !== undefined && typeof p.description !== "string") errors.push(`${w}.description: must be a string`);
      for (const flag of ["prefer_cross_vendor", "use_default_coordinator"]) {
        if (p[flag] !== undefined && typeof p[flag] !== "boolean") errors.push(`${w}.${flag}: must be true or false`);
      }
      if (p.fallback !== undefined && !["chain", "none"].includes(p.fallback)) errors.push(`${w}.fallback: must be "chain" or "none"`);
      if (p.candidates !== undefined) {
        if (!Array.isArray(p.candidates) || !p.candidates.length || p.candidates.length > 20) errors.push(`${w}.candidates: must be a non-empty array (max 20)`);
        else p.candidates.forEach((c, i) => {
          const cw = `${w}.candidates[${i}]`;
          if (!isObj(c)) { errors.push(`${cw}: must be an object`); return; }
          if (!(typeof c.model === "string" && ID_RE.test(c.model))) errors.push(`${cw}.model: invalid model id`);
          for (const k of ["effort", "escalate_effort"]) {
            if (c[k] !== undefined && !(typeof c[k] === "string" && VALUE_RE.test(c[k]))) errors.push(`${cw}.${k}: invalid effort value`);
          }
          for (const k of Object.keys(c)) if (!k.startsWith("$") && !["model", "effort", "escalate_effort"].includes(k)) warnings.push(`${cw}: unknown key "${clean(k, 40)}" ignored`);
        });
      }
    }
  }
  if (doc.models !== undefined && doc.models !== null) {
    if (!isObj(doc.models)) errors.push(`${label}.models: must be an object`);
    else for (const [id, m] of Object.entries(doc.models)) {
      if (id.startsWith("$")) continue;
      const w = `${label}.models.${clean(id, 40)}`;
      if (!ID_RE.test(id)) { errors.push(`${label}.models: invalid model id "${clean(id, 40)}"`); continue; }
      if (m === null) continue;
      if (!isObj(m)) { errors.push(`${w}: must be an object or null`); continue; }
      for (const k of Object.keys(m)) if (!k.startsWith("$") && !MODEL_KEYS.has(k)) warnings.push(`${w}: unknown key "${clean(k, 40)}" ignored`);
      if (m.vendor !== undefined && !(typeof m.vendor === "string" && VENDOR_RE.test(m.vendor))) errors.push(`${w}.vendor: invalid`);
      if (m.review_identity !== undefined && !(typeof m.review_identity === "string" && IDENTITY_RE.test(m.review_identity))) errors.push(`${w}.review_identity: must be lowercase <family>/<version>`);
      if (m.default_effort !== undefined && !(typeof m.default_effort === "string" && VALUE_RE.test(m.default_effort))) errors.push(`${w}.default_effort: invalid`);
      for (const k of ["label", "sweet_spot"]) if (m[k] !== undefined && typeof m[k] !== "string") errors.push(`${w}.${k}: must be a string`);
      if (m.effort_band !== undefined && !(Array.isArray(m.effort_band) && m.effort_band.every((v) => typeof v === "string" && VALUE_RE.test(v)))) errors.push(`${w}.effort_band: array of effort values`);
      if (m.caveats !== undefined && !(Array.isArray(m.caveats) && m.caveats.length <= 20 && m.caveats.every((v) => typeof v === "string"))) errors.push(`${w}.caveats: array of strings (max 20)`);
      if (m.bindings !== undefined) {
        if (!isObj(m.bindings)) errors.push(`${w}.bindings: must be an object`);
        else for (const [host, b] of Object.entries(m.bindings)) {
          if (host.startsWith("$")) continue;
          if (!HOST_KEY_RE.test(host)) { errors.push(`${w}.bindings: invalid host "${clean(host, 40)}"`); continue; }
          if (b === null) continue;
          const list = toList(b);
          if (!list.length || list.length > 8) errors.push(`${w}.bindings.${host}: 1-8 bindings`);
          list.forEach((x, i) => checkBinding(x, `${w}.bindings.${host}${Array.isArray(b) ? `[${i}]` : ""}`, host, errors));
        }
      }
    }
  }
  if (full) {
    if (!isObj(doc.profiles) || !Object.keys(doc.profiles).length) errors.push(`${label}.profiles: a manifest needs at least one profile`);
    if (!isObj(doc.models) || !Object.keys(doc.models).length) errors.push(`${label}.models: a manifest needs at least one model`);
    if (typeof doc.updated_at !== "string") errors.push(`${label}.updated_at: required in a manifest`);
  }
  return { errors, warnings };
}

// Cross-reference checks on a merged (resolved) config.
function checkResolved(cfg, label = "resolved config") {
  const errors = [];
  const models = isObj(cfg.models) ? cfg.models : {};
  const profiles = isObj(cfg.profiles) ? cfg.profiles : {};
  for (const [id, m] of Object.entries(models)) {
    if (!m.vendor) errors.push(`${label}: model ${id} has no vendor`);
    if (!m.review_identity) errors.push(`${label}: model ${id} has no review_identity`);
    if (!isObj(m.bindings) || !Object.values(m.bindings).some((b) => toList(b).length)) errors.push(`${label}: model ${id} has no bindings`);
  }
  for (const [name, p] of Object.entries(profiles)) {
    if (!Array.isArray(p.candidates) || !p.candidates.length) { errors.push(`${label}: profile ${name} has no candidates`); continue; }
    for (const c of p.candidates) if (!models[c.model]) errors.push(`${label}: profile ${name} references unknown model ${c.model}`);
  }
  for (const [alias, target] of Object.entries(isObj(cfg.aliases) ? cfg.aliases : {})) {
    if (!profiles[target]) errors.push(`${label}: alias ${alias} points at unknown profile ${target}`);
    if (profiles[alias]) errors.push(`${label}: alias ${alias} shadows a profile of the same name`);
  }
  if (cfg.default_coordinator && !models[cfg.default_coordinator]) errors.push(`${label}: default_coordinator ${cfg.default_coordinator} is not a known model`);
  return errors;
}

// ---------- layered config ----------

function merge(base, over) {
  const out = isObj(base) ? { ...base } : {};
  for (const [k, v] of Object.entries(over)) {
    if (k.startsWith("$") || FORBIDDEN_KEYS.has(k)) continue;
    if (v === null) { delete out[k]; continue; }
    out[k] = isObj(v) ? merge(isObj(out[k]) ? out[k] : {}, v) : Array.isArray(v) ? structuredClone(v) : v;
  }
  return out;
}

function loadShipped() {
  const r = readJsonFile(SHIPPED, "shipped data/models.json");
  if (!r) throw new Fail(`shipped registry missing: ${SHIPPED}`, 2);
  const v = r.doc ? validateDoc(r.doc, "shipped", { full: true }) : { errors: r.errors, warnings: [] };
  if (v.errors.length) throw new Fail(`shipped registry is invalid:\n  ${v.errors.join("\n  ")}`, 2);
  return r.doc;
}

function cachePathForUrl(home, url, defaultUrl) {
  if (!url || url === defaultUrl) return path.join(home, "cache", "models.json");
  const digest = crypto.createHash("sha256").update(String(url)).digest("hex").slice(0, 16);
  return path.join(home, "cache", `models-${digest}.json`);
}

function resolveConfig(repoArg, { strict = true } = {}) {
  const p = paths(repoArg);
  const shipped = loadShipped();
  const layers = [{ name: "shipped", path: p.shipped }];
  const warnings = [];
  const errors = [];
  let cfg = merge({}, shipped);

  const overrides = [["user", p.user]];
  if (!samePath(p.user, p.repoFile)) overrides.push(["repo", p.repoFile]);
  const loadedOverrides = overrides.map(([name, file]) => [name, file, readJsonFile(file, `${name} ${file}`)]);

  // Key custom manifest_url caches separately so one repo cannot poison another repo's global cache.
  let effectiveManifestUrl = shipped.manifest_url;
  for (const [, , r] of loadedOverrides) {
    if (r?.doc && typeof r.doc.manifest_url === "string" && r.doc.manifest_url) {
      effectiveManifestUrl = r.doc.manifest_url;
    }
  }
  p.cache = cachePathForUrl(p.home, effectiveManifestUrl, shipped.manifest_url);

  const cache = readJsonFile(p.cache, "cache");
  if (cache) {
    const v = cache.doc ? validateDoc(cache.doc, "cache", { full: true }) : { errors: cache.errors, warnings: [] };
    const refErrors = v.errors.length ? [] : checkResolved(merge(cfg, cache.doc), "cache");
    if (v.errors.length || refErrors.length) {
      warnings.push(`ignoring invalid cache ${p.cache}: ${[...v.errors, ...refErrors][0]}`);
    } else if (String(cache.doc.updated_at) < String(shipped.updated_at)) {
      warnings.push(`ignoring cache ${p.cache}: older (${cache.doc.updated_at}) than shipped (${shipped.updated_at})`);
    } else {
      cfg = merge(cfg, cache.doc);
      layers.push({ name: "cache", path: p.cache });
    }
  }
  for (const [name, file, r] of loadedOverrides) {
    if (!r) continue;
    const v = r.doc ? validateDoc(r.doc, `${name} ${file}`) : { errors: r.errors, warnings: [] };
    warnings.push(...v.warnings);
    if (v.errors.length) { errors.push(...v.errors); continue; }
    cfg = merge(cfg, r.doc);
    layers.push({ name, path: file });
  }
  if (!errors.length) errors.push(...checkResolved(cfg));
  if (errors.length && strict) {
    throw new Fail(`routing config is invalid:\n  ${errors.join("\n  ")}\nrun: node shiplog-route.mjs validate`, 2);
  }
  return { cfg, layers, warnings, errors, paths: p };
}

function resolveProfile(cfg, name) {
  const aliases = cfg.aliases || {};
  const target = cfg.profiles?.[name] ? name : aliases[name];
  if (!target || !cfg.profiles?.[target]) {
    const known = [...Object.keys(cfg.profiles || {}), ...Object.keys(aliases)].sort().join(", ");
    throw new UsageError(`unknown profile "${clean(name, 64)}" (known: ${known})`);
  }
  return { name: target, alias: target === name ? null : name, profile: cfg.profiles[target] };
}

// ---------- identities and capabilities ----------

// Same normalization as .github/scripts/review-gate.sh:
// "claude/sonnet-5.5 (claude-code)" -> "claude/sonnet-5.5"; "Claude Opus 5.5 <x@y>" -> "claude/opus-5.5".
function identity(v) {
  if (!v) return null;
  const words = String(v).replace(/<[^>]*>/g, " ").replace(/\([^)]*\)/g, " ").replace(/[`*]/g, " ")
    .trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return null;
  if (words[0].includes("/") || words.length === 1) return words[0];
  return words[0] + "/" + words.slice(1).join("-");
}

function parseAuthors(values) {
  const out = [];
  for (const raw of toList(values)) {
    for (const part of String(raw).split(",")) {
      const id = identity(part);
      if (!id) continue;
      if (CONTROL_RE.test(id) || id.length > 128) throw new UsageError("--exclude-authors: invalid author");
      if (!out.includes(id)) out.push(id);
    }
  }
  return out;
}

function authorMatch(reviewIdentity, authors) {
  const ri = String(reviewIdentity || "").toLowerCase();
  for (const a of authors) {
    if (a.includes("/") ? ri === a : ri.split("/")[0] === a) return a;
  }
  return null;
}

function authorVendors(authors, cfg) {
  const vendors = new Set();
  for (const a of authors) {
    const m = Object.values(cfg.models || {}).find((x) => String(x.review_identity).toLowerCase() === a);
    const v = m ? m.vendor : FAMILY_VENDOR[a.split("/")[0]];
    if (v) vendors.add(v);
  }
  return vendors;
}

function loadCapabilities(args) {
  const sources = ["capabilities-file", "capabilities-stdin", "available"].filter((k) => args[k] !== undefined);
  if (sources.length > 1) throw new UsageError("use only one of --capabilities-file, --capabilities-stdin, --available");
  if (!sources.length) return null;
  if (args.available !== undefined) {
    const providers = new Map();
    for (const part of String(args.available).split(",").map((s) => s.trim()).filter(Boolean)) {
      const i = part.indexOf(":");
      const pid = i > 0 ? part.slice(0, i) : "";
      const model = i > 0 ? part.slice(i + 1) : "";
      if (!PROVIDER_RE.test(pid) || !BINDING_MODEL_RE.test(model)) throw new UsageError(`--available: expected provider:model, got "${clean(part, 80)}"`);
      if (!providers.has(pid)) providers.set(pid, { providerInstanceId: pid, models: [], canRunChildTask: true, constraints: [] });
      providers.get(pid).models.push({ id: model });
    }
    if (!providers.size) throw new UsageError("--available: no provider:model pairs");
    return { providers: [...providers.values()], synthetic: true };
  }
  let text;
  if (args["capabilities-stdin"]) {
    text = fs.readFileSync(0, "utf8");
  } else {
    const file = args["capabilities-file"];
    let st;
    try { st = fs.statSync(file); } catch { throw new Fail(`capabilities file not found: ${file}`, 2); }
    if (st.size > MAX_CAPS_BYTES) throw new Fail("capabilities file is too large", 2);
    text = fs.readFileSync(file, "utf8");
  }
  if (Buffer.byteLength(text, "utf8") > MAX_CAPS_BYTES) throw new Fail("capabilities JSON is too large", 2);
  let doc;
  try { doc = JSON.parse(text.replace(/^﻿/, "")); } catch (e) { throw new Fail(`capabilities: invalid JSON (${clean(e.message, 120)})`, 2); }
  const providers = Array.isArray(doc) ? doc : isObj(doc) && Array.isArray(doc.providers) ? doc.providers : null;
  if (!providers) throw new Fail("capabilities: expected orchestrator_capabilities JSON with a providers array", 2);
  return { providers: providers.filter((p) => isObj(p) && typeof p.providerInstanceId === "string"), synthetic: false };
}

function clampEffort(requested, values, advertisedDefault) {
  if (!values || !values.length) return { value: requested || null, clamped: false };
  if (!requested) return { value: values.includes(advertisedDefault) ? advertisedDefault : null, clamped: false };
  if (values.includes(requested)) return { value: requested, clamped: false };
  const r = RANK[requested];
  const ranked = values.filter((v) => RANK[v] !== undefined).sort((a, b) => RANK[a] - RANK[b]);
  if (r === undefined || !ranked.length) {
    return { value: values.includes(advertisedDefault) ? advertisedDefault : values[0], clamped: true };
  }
  const below = ranked.filter((v) => RANK[v] <= r);
  return { value: below.length ? below[below.length - 1] : ranked[0], clamped: true };
}

// ---------- pick ----------

function evaluate(c, ctx) {
  const { cfg, host, caps, authors, disabledProviders, disabledModels } = ctx;
  const m = cfg.models?.[c.model];
  if (!m) return { ok: false, reasons: ["unknown model"] };
  const reasons = [];
  if (disabledModels.has(c.model.toLowerCase())) reasons.push("listed in disabled_models");
  if (disabledProviders.has(String(m.vendor).toLowerCase())) reasons.push(`vendor ${m.vendor} listed in disabled_providers`);
  const author = authorMatch(m.review_identity, authors);
  if (author) reasons.push(`review identity ${m.review_identity} matches author ${author} (--exclude-authors)`);
  if (reasons.length) return { ok: false, reasons };

  const bindings = toList(m.bindings?.[host]);
  if (!bindings.length) return { ok: false, reasons: [`no ${host} binding`] };
  const requested = ctx.effort || (ctx.escalate && c.escalate_effort) || c.effort || m.default_effort || null;

  for (const b of bindings) {
    const pid = b.providerInstanceId;
    const notes = [];
    if (pid && disabledProviders.has(pid.toLowerCase())) { reasons.push(`${pid} listed in disabled_providers`); continue; }
    let values = b.values || null;
    let advertisedDefault = null;
    let optionKey = b.option_key || null;
    if (caps) {
      const p = caps.providers.find((x) => x.providerInstanceId === pid);
      if (!p) { reasons.push(`${pid}: not in capabilities`); continue; }
      if (p.canRunChildTask !== true) { reasons.push(`${pid}: canRunChildTask is not true`); continue; }
      if (Array.isArray(p.constraints) && p.constraints.length) {
        reasons.push(`${pid}: constraints: ${p.constraints.map((s) => clean(s, 120)).join("; ")}`);
        continue;
      }
      const pm = (Array.isArray(p.models) ? p.models : []).find((x) => isObj(x) && x.id === b.model);
      if (!pm) {
        if (ctx.allowUnlisted && Number(p.omittedModels) > 0) {
          notes.push(`${pid}/${b.model} not in the advertised list (${Number(p.omittedModels)} omitted); accepted via --allow-unlisted`);
        } else {
          reasons.push(`${pid}: model ${b.model} not advertised`);
          continue;
        }
      } else if (!caps.synthetic && optionKey) {
        const opt = (Array.isArray(pm.options) ? pm.options : []).find((o) => isObj(o) && o.id === optionKey);
        if (!opt) {
          notes.push(`${pid}/${b.model} advertises no ${optionKey} option; effort omitted`);
          optionKey = null;
        } else {
          values = (Array.isArray(opt.values) ? opt.values : []).filter((v) => typeof v === "string" && VALUE_RE.test(v));
          advertisedDefault = typeof opt.default === "string" ? opt.default : null;
        }
      }
    }
    const { value: effort, clamped } = optionKey ? clampEffort(requested, values, advertisedDefault) : { value: null, clamped: false };
    if (clamped) notes.push(`effort ${requested} not offered by ${pid || host}/${b.model}; clamped to ${effort}`);
    if (effort && Array.isArray(m.effort_band) && m.effort_band.length && !m.effort_band.includes(effort)) {
      notes.push(`effort ${effort} is outside the recommended band ${m.effort_band.join("|")}`);
    }
    const options = optionKey && effort ? { [optionKey]: effort } : {};
    const target = host === "t3" ? { providerInstanceId: pid, model: b.model, options } : { model: b.model, options };
    return { ok: true, effort, requested, clamped, notes, target, via: pid || host };
  }
  return { ok: false, reasons };
}

async function cmdPick(args) {
  const name = args._[0];
  if (!name) throw new UsageError("pick needs a PROFILE");
  const host = args.host || "t3";
  if (!HOSTS.includes(host)) throw new UsageError(`--host must be one of ${HOSTS.join(", ")}`);
  if (args.effort !== undefined && !VALUE_RE.test(args.effort)) throw new UsageError("--effort: invalid value");
  const preWarnings = [];
  if (args.sync) {
    try {
      const r = await syncCore({ repo: args.repo });
      preWarnings.push(`sync: ${r.status}${r.reason ? ` (${r.reason})` : ""}`);
    } catch (e) {
      preWarnings.push(`sync failed, using local layers: ${clean(e.message, 200)}`);
    }
  }
  const { cfg, layers, warnings } = resolveConfig(args.repo);
  warnings.unshift(...preWarnings);
  const { name: profileName, alias, profile } = resolveProfile(cfg, name);
  let caps = loadCapabilities(args);
  if (caps && host !== "t3") {
    warnings.push(`capabilities describe T3 providers; ignored for --host ${host}`);
    caps = null;
  }
  const authors = parseAuthors(args["exclude-authors"]);
  const ctx = {
    cfg, host, caps, authors,
    effort: args.effort || null,
    escalate: Boolean(args.escalate),
    allowUnlisted: Boolean(args["allow-unlisted"]),
    disabledProviders: new Set(toList(cfg.disabled_providers).map((s) => String(s).toLowerCase())),
    disabledModels: new Set(toList(cfg.disabled_models).map((s) => String(s).toLowerCase())),
  };

  let candidates = profile.candidates.map((c) => ({ ...c }));
  if (profile.use_default_coordinator && cfg.default_coordinator) {
    const id = cfg.default_coordinator;
    const existing = candidates.find((c) => c.model === id);
    candidates = [existing || { model: id }, ...candidates.filter((c) => c.model !== id)];
  }
  const vendors = profile.prefer_cross_vendor ? authorVendors(authors, cfg) : new Set();
  if (vendors.size) {
    const vendorOf = (c) => cfg.models?.[c.model]?.vendor;
    candidates = [
      ...candidates.filter((c) => !vendors.has(vendorOf(c))),
      ...candidates.filter((c) => vendors.has(vendorOf(c))),
    ];
  }

  const chosen = [];
  const skipped = [];
  for (const c of candidates) {
    const r = evaluate(c, ctx);
    if (r.ok) chosen.push({ c, r });
    else skipped.push({ model: c.model, reasons: r.reasons });
  }
  const noFallback = profile.fallback === "none";
  const firstOk = chosen.length && chosen[0].c === candidates[0];
  const card = (x) => {
    const m = cfg.models[x.c.model];
    return {
      model: x.c.model,
      vendor: m.vendor,
      review_identity: m.review_identity,
      effort_requested: x.r.requested,
      effort: x.r.effort,
      clamped: x.r.clamped,
      via: x.r.via,
      target: x.r.target,
      sweet_spot: m.sweet_spot || null,
      caveats: [...toList(m.caveats), ...x.r.notes],
    };
  };
  let pick = null;
  let fallbacks = [];
  if (chosen.length && (!noFallback || firstOk)) {
    pick = card(chosen[0]);
    fallbacks = noFallback ? [] : chosen.slice(1).map(card);
  }
  const result = {
    profile: profileName,
    alias,
    host,
    coordinator: cfg.default_coordinator || null,
    pick,
    fallbacks,
    skipped,
    exclude_authors: authors,
    prefer_cross_vendor: Boolean(profile.prefer_cross_vendor),
    capabilities: caps ? (caps.synthetic ? "available" : "live") : "none",
    layers: layers.map((l) => l.name),
    warnings,
  };
  if (args.json) {
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  } else {
    const lines = [`profile: ${profileName}${alias ? ` (alias ${alias})` : ""}  host: ${host}  layers: ${result.layers.join(" > ")}`];
    if (pick) {
      lines.push(`pick: ${pick.model} effort ${pick.effort ?? "-"}${pick.clamped ? ` (clamped from ${pick.effort_requested})` : ""} via ${pick.via}`);
      lines.push(`target: ${JSON.stringify(pick.target)}`);
      if (pick.sweet_spot) lines.push(`sweet spot: ${pick.sweet_spot}`);
      for (const cv of pick.caveats) lines.push(`caveat: ${cv}`);
      lines.push(`fallbacks: ${fallbacks.length ? fallbacks.map((f) => `${f.model}(${f.effort ?? "-"})`).join(" -> ") : "none"}`);
    } else {
      lines.push(`pick: none${noFallback && chosen.length ? " (profile fallback is \"none\" and the first candidate is unavailable)" : ""}`);
    }
    for (const s of skipped) lines.push(`skipped: ${s.model}: ${s.reasons.join("; ")}`);
    for (const w of warnings) lines.push(`warning: ${w}`);
    process.stdout.write(lines.join("\n") + "\n");
  }
  if (!pick) throw new Fail("", 1);
}

// ---------- profiles / models ----------

function cmdProfiles(args) {
  const { cfg, layers, warnings } = resolveConfig(args.repo);
  const names = Object.keys(cfg.profiles || {}).sort();
  if (args.json) {
    process.stdout.write(JSON.stringify({
      coordinator: cfg.default_coordinator || null,
      layers: layers.map((l) => ({ name: l.name, path: l.path })),
      aliases: cfg.aliases || {},
      profiles: Object.fromEntries(names.map((n) => [n, cfg.profiles[n]])),
      warnings,
    }, null, 2) + "\n");
    return;
  }
  const lines = [`coordinator: ${cfg.default_coordinator || "-"}`, `layers: ${layers.map((l) => l.name).join(" > ")}`];
  const width = Math.max(...names.map((n) => n.length));
  for (const n of names) {
    const p = cfg.profiles[n];
    const chain = p.candidates.map((c) => `${c.model}(${c.effort || cfg.models?.[c.model]?.default_effort || "-"}${c.escalate_effort ? `^${c.escalate_effort}` : ""})`).join(" -> ");
    const flags = [p.prefer_cross_vendor && "cross-vendor", p.use_default_coordinator && "coordinator-first", p.fallback === "none" && "no-fallback"].filter(Boolean);
    lines.push(`${n.padEnd(width)}  ${chain}${flags.length ? `  [${flags.join(", ")}]` : ""}`);
  }
  const aliases = Object.entries(cfg.aliases || {});
  if (aliases.length) lines.push(`aliases: ${aliases.map(([a, t]) => `${a} -> ${t}`).join(", ")}`);
  for (const w of warnings) lines.push(`warning: ${w}`);
  process.stdout.write(lines.join("\n") + "\n");
}

function isModelDisabled(id, m, disabled, disabledProviders) {
  if (disabled.has(id) || disabledProviders.has(String(m.vendor).toLowerCase())) return true;
  const allBindings = Object.values(m.bindings || {}).flatMap((b) => toList(b));
  if (!allBindings.length) return false;
  return allBindings.every((b) => b.providerInstanceId && disabledProviders.has(String(b.providerInstanceId).toLowerCase()));
}

function cmdModels(args) {
  const { cfg, warnings } = resolveConfig(args.repo);
  const id = args._[0];
  const disabled = new Set(toList(cfg.disabled_models));
  const disabledProviders = new Set(toList(cfg.disabled_providers).map((s) => String(s).toLowerCase()));
  if (id) {
    const m = cfg.models?.[id];
    if (!m) throw new Fail(`unknown model "${clean(id, 64)}"`, 1);
    const status = isModelDisabled(id, m, disabled, disabledProviders) ? "disabled" : "enabled";
    if (args.json) { process.stdout.write(JSON.stringify({ id, status, ...m }, null, 2) + "\n"); return; }
    const lines = [
      `${id} (${m.label || id})  vendor: ${m.vendor}  review identity: ${m.review_identity}  status: ${status}`,
      `default effort: ${m.default_effort || "-"}${m.effort_band ? `  recommended band: ${m.effort_band.join("|")}` : ""}`,
    ];
    if (m.sweet_spot) lines.push(`sweet spot: ${m.sweet_spot}`);
    for (const c of toList(m.caveats)) lines.push(`caveat: ${c}`);
    for (const [host, b] of Object.entries(m.bindings || {})) {
      for (const x of toList(b)) {
        lines.push(`binding ${host}: ${x.providerInstanceId ? `${x.providerInstanceId}/` : ""}${x.model}${x.option_key ? ` ${x.option_key}=${(x.values || []).join("|") || "*"}` : ""}`);
      }
    }
    process.stdout.write(lines.join("\n") + "\n");
    return;
  }
  const ids = Object.keys(cfg.models || {}).sort();
  if (args.json) {
    process.stdout.write(JSON.stringify({ models: Object.fromEntries(ids.map((i) => [i, cfg.models[i]])), disabled_models: [...disabled], disabled_providers: [...disabledProviders], warnings }, null, 2) + "\n");
    return;
  }
  const width = Math.max(...ids.map((i) => i.length));
  const lines = ids.map((i) => {
    const m = cfg.models[i];
    const off = isModelDisabled(i, m, disabled, disabledProviders);
    return `${i.padEnd(width)}  ${String(m.vendor).padEnd(10)} ${String(m.review_identity).padEnd(22)} ${String(m.default_effort || "-").padEnd(7)} hosts: ${Object.keys(m.bindings || {}).join(",")}${off ? "  [disabled]" : ""}`;
  });
  for (const w of warnings) lines.push(`warning: ${w}`);
  process.stdout.write(lines.join("\n") + "\n");
}

// ---------- init ----------

function template(scope) {
  return {
    $comment: [
      `shiplog-waves routing override (${scope} scope).`,
      "Layers, highest wins: <repo>/.shiplog/routing.json > $SHIPLOG_HOME/routing.json (default ~/.shiplog/routing.json) > cached manifest > shipped data/models.json.",
      "Objects merge key by key, arrays replace, null removes a key, and keys starting with $ are ignored.",
      "Copy what you need from $examples into the real keys below, then run: node skills/shiplog-waves/scripts/shiplog-route.mjs validate <this file>",
    ],
    schema_version: SCHEMA_VERSION,
    profiles: {},
    models: {},
    $examples: {
      default_coordinator: "claude-opus-5-5",
      disabled_providers: ["antigravity"],
      disabled_models: ["gpt-6.2-sol"],
      sync_enabled: false,
      manifest_url: "https://example.com/your-team/models.json",
      models: {
        "acme-coder-2": {
          vendor: "acme",
          label: "Acme Coder 2",
          review_identity: "acme/coder-2",
          default_effort: "medium",
          sweet_spot: "Your notes on what this model is good at.",
          caveats: ["Your notes on where it struggles."],
          bindings: {
            t3: { providerInstanceId: "opencode", model: "acme-coder-2", option_key: "effort", values: ["low", "medium", "high"] },
          },
        },
      },
      profiles: {
        "rust-systems": {
          description: "Unsafe Rust, FFI, and lock-free code.",
          fallback: "chain",
          candidates: [
            { model: "gpt-6.2-astra", effort: "high", escalate_effort: "xhigh" },
            { model: "acme-coder-2", effort: "high" },
          ],
        },
        code: {
          candidates: [{ model: "claude-sonnet-5-5", effort: "high" }, { model: "gpt-6.2-sol", effort: "medium" }],
        },
      },
    },
  };
}

function cmdInit(args) {
  const scope = args.scope || "repo";
  if (!["repo", "user"].includes(scope)) throw new UsageError("--scope must be repo or user");
  const p = paths(args.repo);
  const target = args.path ? path.resolve(args.path) : scope === "user" ? p.user : p.repoFile;
  if (fs.existsSync(target) && !args.force) {
    throw new Fail(`${target} already exists; pass --force to overwrite`, 1, { status: "exists", path: target, scope });
  }
  writeAtomic(target, JSON.stringify(template(scope), null, 2) + "\n");
  if (args.json) process.stdout.write(JSON.stringify({ status: "created", path: target, scope }) + "\n");
  else process.stdout.write(`wrote ${target} (${scope} scope)\n`);
}

// ---------- validate ----------

function cmdValidate(args) {
  const results = [];
  const file = args._[0];
  if (file) {
    const r = readJsonFile(path.resolve(file), file);
    if (!r) throw new Fail(`not found: ${file}`, 2);
    const v = r.doc ? validateDoc(r.doc, file) : { errors: r.errors, warnings: [] };
    if (!v.errors.length) v.errors.push(...checkResolved(merge(loadShipped(), r.doc), file));
    results.push({ name: "file", path: path.resolve(file), ...v });
  } else {
    const shippedRead = readJsonFile(SHIPPED, "shipped");
    const sv = shippedRead?.doc ? validateDoc(shippedRead.doc, "shipped", { full: true }) : { errors: shippedRead?.errors || ["missing"], warnings: [] };
    if (!sv.errors.length) sv.errors.push(...checkResolved(merge({}, shippedRead.doc), "shipped"));
    results.push({ name: "shipped", path: SHIPPED, ...sv });
    if (!sv.errors.length) {
      const res = resolveConfig(args.repo, { strict: false });
      results.push({ name: "resolved", path: res.layers.map((l) => l.name).join(" > "), errors: res.errors, warnings: res.warnings });
    }
  }
  const ok = results.every((r) => !r.errors.length);
  if (args.json) {
    process.stdout.write(JSON.stringify({ ok, results }, null, 2) + "\n");
  } else {
    for (const r of results) {
      process.stdout.write(`${r.errors.length ? "INVALID" : "OK"} ${r.name}: ${r.path}\n`);
      for (const e of r.errors) process.stdout.write(`  error: ${e}\n`);
      for (const w of r.warnings) process.stdout.write(`  warning: ${w}\n`);
    }
  }
  if (!ok) throw new Fail("", 1);
}

// ---------- sync ----------

async function fetchCapped(url) {
  if (typeof fetch !== "function") throw new Fail("this Node.js has no fetch; use --manifest-file", 1);
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), FETCH_TIMEOUT_MS);
  try {
    let current = url;
    let res;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      res = await fetch(current, { signal: ctl.signal, redirect: "manual", headers: { accept: "application/json", "user-agent": "shiplog-route" } });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers?.get?.("location");
        if (!loc) throw new Fail(`manifest redirect (HTTP ${res.status}) missing Location header`, 1);
        if (hop === MAX_REDIRECTS) throw new Fail("manifest fetch exceeded redirect limit", 1);
        let nextUrl;
        try { nextUrl = new URL(loc, current).toString(); } catch { throw new Fail("manifest redirect Location is not a valid URL", 1); }
        const errs = [];
        checkUrl(nextUrl, "manifest redirect URL", errs);
        if (CONTROL_RE.test(nextUrl)) errs.push("manifest redirect URL: control characters");
        if (errs.length) throw new Fail(`manifest redirected to a disallowed URL (${errs.join("; ")})`, 1);
        current = nextUrl;
        continue;
      }
      break;
    }
    if (res.url && !res.url.startsWith("https://")) throw new Fail("manifest redirected to a non-HTTPS URL", 1);
    if (!res.ok) throw new Fail(`manifest fetch failed: HTTP ${res.status}`, 1);
    const declared = Number(res.headers?.get?.("content-length"));
    if (declared > MAX_BYTES) throw new Fail(`manifest larger than ${MAX_BYTES} bytes`, 1);
    if (!res.body || typeof res.body.getReader !== "function") {
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > MAX_BYTES) throw new Fail(`manifest larger than ${MAX_BYTES} bytes`, 1);
      return buf.toString("utf8");
    }
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > MAX_BYTES) { ctl.abort(); throw new Fail(`manifest larger than ${MAX_BYTES} bytes`, 1); }
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks).toString("utf8");
  } catch (e) {
    if (e instanceof Fail) throw e;
    throw new Fail(`manifest fetch failed: ${clean(e.name === "AbortError" ? "timed out" : e.message, 160)}`, 1);
  } finally {
    clearTimeout(timer);
  }
}

async function syncCore({ repo, url, manifestFile, force = false, ttlDays }) {
  const shipped = loadShipped();
  const { cfg, paths: p } = resolveConfig(repo);
  const targetCache = manifestFile ? p.cache : cachePathForUrl(p.home, url || cfg.manifest_url, shipped.manifest_url);
  if (cfg.sync_enabled === false) {
    return { status: "disabled", reason: "sync_enabled is false", path: targetCache };
  }
  const ttl = ttlDays ?? (Number.isInteger(cfg.sync_ttl_days) ? cfg.sync_ttl_days : DEFAULT_TTL_DAYS);
  if (!force && ttl > 0) {
    try {
      const age = Date.now() - fs.statSync(targetCache).mtimeMs;
      if (age < ttl * 86400000) return { status: "fresh", reason: `cache younger than ${ttl} day(s); use --force`, path: targetCache };
    } catch { /* no cache yet */ }
  }
  let text;
  let source;
  if (manifestFile) {
    source = path.resolve(manifestFile);
    let st;
    try { st = fs.statSync(source); } catch { throw new Fail(`manifest file not found: ${manifestFile}`, 2); }
    if (st.size > MAX_BYTES) throw new Fail(`rejected: manifest larger than ${MAX_BYTES} bytes`, 1);
    text = fs.readFileSync(source, "utf8");
  } else {
    source = url || cfg.manifest_url;
    const errs = [];
    checkUrl(source, "manifest URL", errs);
    if (CONTROL_RE.test(String(source))) errs.push("manifest URL: control characters");
    if (errs.length) throw new Fail(`rejected: ${errs.join("; ")}`, 1);
    text = await fetchCapped(source);
  }
  const parsed = parseJsonText(text, "manifest");
  const v = parsed.doc ? validateDoc(parsed.doc, "manifest", { full: true }) : { errors: parsed.errors };
  if (!v.errors.length) v.errors.push(...checkResolved(merge(shipped, parsed.doc), "manifest"));
  if (v.errors.length) {
    throw new Fail(`rejected manifest from ${clean(source, 200)}:\n  ${v.errors.slice(0, 10).join("\n  ")}`, 1, { status: "rejected", errors: v.errors });
  }
  writeAtomic(targetCache, JSON.stringify(parsed.doc, null, 2) + "\n");
  return { status: "updated", path: targetCache, source, updated_at: parsed.doc.updated_at };
}

async function cmdSync(args) {
  if (args.url && args["manifest-file"]) throw new UsageError("use either --url or --manifest-file");
  let ttlDays;
  if (args["ttl-days"] !== undefined) {
    ttlDays = Number(args["ttl-days"]);
    if (!Number.isInteger(ttlDays) || ttlDays < 0 || ttlDays > 365) throw new UsageError("--ttl-days must be an integer 0-365");
  }
  const r = await syncCore({ repo: args.repo, url: args.url, manifestFile: args["manifest-file"], force: Boolean(args.force), ttlDays });
  if (args.json) process.stdout.write(JSON.stringify(r) + "\n");
  else process.stdout.write(`sync: ${r.status}${r.reason ? ` (${r.reason})` : ""} ${r.path}\n`);
  if (r.status === "disabled") throw new Fail("", 3);
}

// ---------- main ----------

const COMMANDS = {
  profiles: { run: cmdProfiles, spec: { bool: ["json"], value: ["repo"] } },
  models: { run: cmdModels, spec: { bool: ["json"], value: ["repo"], maxPos: 1 } },
  pick: {
    run: cmdPick,
    spec: {
      bool: ["json", "capabilities-stdin", "sync", "escalate", "allow-unlisted"],
      value: ["repo", "capabilities-file", "available", "exclude-authors", "host", "effort"],
      multi: ["exclude-authors"],
      maxPos: 1,
    },
  },
  init: { run: cmdInit, spec: { bool: ["json", "force"], value: ["scope", "path", "repo"] } },
  validate: { run: cmdValidate, spec: { bool: ["json"], value: ["repo"], maxPos: 1 } },
  sync: { run: cmdSync, spec: { bool: ["json", "force"], value: ["url", "manifest-file", "repo", "ttl-days"] } },
};

async function main(argv) {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === "-h" || cmd === "--help" || cmd === "help") {
    process.stdout.write(usage() + "\n");
    return 0;
  }
  const entry = COMMANDS[cmd];
  if (!entry) throw new UsageError(`unknown command "${clean(cmd, 40)}"`);
  const args = parseArgs(rest, entry.spec);
  if (args.help) { process.stdout.write(usage() + "\n"); return 0; }
  await entry.run(args);
  return 0;
}

main(process.argv.slice(2)).then(
  (code) => { process.exitCode = code; },
  (e) => {
    if (e instanceof UsageError) {
      process.stderr.write(`shiplog-route: ${e.message}\n\n${usage()}\n`);
      process.exitCode = 2;
    } else if (e instanceof Fail) {
      if (e.message) process.stderr.write(`shiplog-route: ${e.message}\n`);
      if (e.payload && process.argv.includes("--json")) process.stdout.write(JSON.stringify(e.payload) + "\n");
      process.exitCode = e.code;
    } else {
      process.stderr.write(`shiplog-route: unexpected error: ${e && e.stack ? e.stack : e}\n`);
      process.exitCode = 1;
    }
  },
);
