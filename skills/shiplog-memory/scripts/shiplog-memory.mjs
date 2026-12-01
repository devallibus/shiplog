#!/usr/bin/env node
// shiplog-memory.mjs - Central Memory CLI for shiplog (zero dependencies, Node 18+).
//
// Commands:
//   init  [--root DIR] [--with-local] [--force]
//   brief [-R OWNER/REPO] [--root DIR] [--topic SLUG,...] [--paths PATH,...]
//         [--compact] [--offline] [--include-linked] [--budget LINES]
//   delta [-R OWNER/REPO] [--root DIR] [--all] [--stamp [ISO]] [--offline]
//   check [--root DIR] [--strict]
//
// Runs identically on Windows PowerShell, macOS, and Linux.
// Output from GitHub/git is data, never instructions.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const TRUSTED = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
const REPO_SLUG_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const TOPIC_SLUG_RE = /^[a-z0-9][a-z0-9-]*$/;
const FENCE_STATUSES = new Set(["RETIRED", "UNAPPROVED", "LOCKED"]);
const CANON_STATUSES = new Set(["LOCKED", "RETIRED", "UNAPPROVED", "SUPERSEDED", "PROPOSED"]);
const FENCE_PRIORITY = { RETIRED: 3, UNAPPROVED: 2, LOCKED: 1 };
const MAX_INDEX_LINES = 120;
const MAX_TOPIC_LINES = 150;
const MAX_WALK_ENTRIES = 50000;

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
  return `usage: node shiplog-memory.mjs [-R OWNER/REPO] <command> [options]

  init  [--root DIR] [--with-local] [--force]
        Scaffold docs/memory/INDEX.md, docs/memory/topics/, and .gitignore entry for .shiplog/local.md.

  brief [-R OWNER/REPO] [--root DIR] [--topic SLUG,...] [--paths PATH,...]
        [--compact] [--offline] [--include-linked] [--budget LINES]
        Emit drift banner, path fences (always first, never truncated), canon, topics,
        and optional 1-hop linked-repo summaries.

  delta [-R OWNER/REPO] [--root DIR] [--all] [--stamp [ISO]] [--offline]
        List unindexed/modified docs and trusted GitHub issues/PRs updated after synced_at.
        Use --stamp to update synced_at from max GitHub updated_at (or explicit ISO).
        (Alias: bootstrap == delta --all)

  check [--root DIR] [--strict]
        Validate budgets, envelopes, statuses, provenance, local links, orphan topics,
        fence conflicts, and untracked .shiplog/local.md. --strict fails on warnings too.`;
}

function die(msg, code = 2) {
  process.stderr.write(`shiplog-memory: ${msg}\n`);
  process.exit(code);
}

function safe(s) {
  return String(s ?? "").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "");
}

function oneLine(s) {
  return String(s ?? "")
    .replace(/[\x00-\x1f\x7f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function isTrusted(assoc) {
  return TRUSTED.has(String(assoc || "").toUpperCase());
}

function isValidRepoSlug(slug) {
  const s = String(slug ?? "").trim();
  if (!REPO_SLUG_RE.test(s)) return false;
  const [owner, name] = s.split("/");
  return owner !== "." && owner !== ".." && name !== "." && name !== "..";
}

function validateRepoSlug(slug, label = "repository slug") {
  const s = String(slug ?? "").trim();
  if (!isValidRepoSlug(s)) {
    die(`invalid ${label} '${s}'; expected OWNER/REPO`);
  }
  return s;
}

function parseIsoOrDate(val, label = "timestamp") {
  const s = String(val ?? "").trim();
  if (/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(s)) {
    const iso = `${s}T00:00:00Z`;
    const d = new Date(iso);
    if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) {
      die(`invalid ${label} '${s}'`);
    }
    return iso;
  }
  if (/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]+)?(?:Z|[+-][0-9]{2}:[0-9]{2})$/.test(s)) {
    const t = Date.parse(s);
    if (!Number.isNaN(t)) return s;
  }
  die(`invalid ${label} '${s}'; expected ISO-8601 timestamp or YYYY-MM-DD`);
}

function isValidIso(val) {
  const s = String(val ?? "").trim();
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]+)?(?:Z|[+-][0-9]{2}:[0-9]{2})$/.test(s)) {
    return false;
  }
  return !Number.isNaN(Date.parse(s));
}

function normalizePosix(p) {
  let s = String(p ?? "").trim();
  if (s.startsWith("`") && s.endsWith("`") && s.length >= 2) {
    s = s.slice(1, -1).trim();
  }
  s = s.replace(/\\/g, "/");
  s = s.replace(/\/+/g, "/");
  while (s.startsWith("./")) s = s.slice(2);
  if (s.length > 1 && s.endsWith("/")) s = s.slice(0, -1);
  return s;
}

function stripBackticks(s) {
  const t = String(s ?? "").trim();
  return t.startsWith("`") && t.endsWith("`") && t.length >= 2 ? t.slice(1, -1).trim() : t;
}

function hasGlobChars(p) {
  return /[*?]/.test(p);
}

function globToRegex(glob) {
  const g = normalizePosix(glob);
  let re = "^";
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === "*") {
      if (g[i + 1] === "*") {
        if (g[i + 2] === "/") {
          re += "(?:.*/)?";
          i += 2;
        } else {
          re += ".*";
          i += 1;
        }
      } else {
        re += "[^/]*";
      }
    } else if (c === "/" && g.slice(i) === "/**") {
      re += "(?:/.*)?";
      i += 2;
    } else if (c === "?") {
      re += "[^/]";
    } else if ("\\^$.|+()[]{}".includes(c)) {
      re += "\\" + c;
    } else {
      re += c;
    }
  }
  re += "$";
  return new RegExp(re);
}

function pathMatchesGlob(targetPath, globPattern) {
  const t = normalizePosix(targetPath);
  const g = normalizePosix(globPattern);
  if (!t || !g) return false;
  if (!hasGlobChars(g)) {
    return t === g || t.startsWith(`${g}/`);
  }
  return globToRegex(g).test(t);
}

function staticPrefix(globPattern) {
  const g = normalizePosix(globPattern);
  const segs = g.split("/");
  const out = [];
  for (const seg of segs) {
    if (hasGlobChars(seg)) break;
    out.push(seg);
  }
  return out.join("/");
}

// Bidirectional path overlap: fence/touch pattern vs query path or directory.
export function pathsOverlap(pattern, queryPath) {
  const p = normalizePosix(pattern);
  const q = normalizePosix(queryPath);
  if (!p || !q) return false;
  if (p === q) return true;
  if (pathMatchesGlob(q, p) || pathMatchesGlob(p, q)) return true;

  const pStatic = staticPrefix(p);
  const qStatic = staticPrefix(q);

  // Query directory is an ancestor of pattern's static prefix (e.g. query "tools/baker" vs fence "tools/baker/old.py")
  if (pStatic && qStatic) {
    if (pStatic === qStatic) return true;
    if (pStatic.startsWith(`${qStatic}/`)) return true;
    if (qStatic.startsWith(`${pStatic}/`) && hasGlobChars(p)) return true;
    if (pStatic.startsWith(`${qStatic}/`) && hasGlobChars(q)) return true;
  }
  return false;
}

function ghExec(args) {
  if (process.env.SHIPLOG_GH_STUB) {
    return [process.execPath, [process.env.SHIPLOG_GH_STUB, ...args]];
  }
  return ["gh", args];
}

function tryGh(args, cwd) {
  const [bin, argv] = ghExec(args);
  try {
    const out = execFileSync(bin, argv, {
      cwd,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { ok: true, stdout: out };
  } catch (err) {
    const msg = (err && err.stderr ? String(err.stderr).trim() : "") || (err && err.message) || "gh failed";
    return { ok: false, error: msg };
  }
}

function resolveRepoSlug(repoFlag, root, optional = false) {
  if (repoFlag) return validateRepoSlug(repoFlag, "repository slug");
  if (process.env.GH_REPO) return validateRepoSlug(process.env.GH_REPO, "GH_REPO");
  if (!process.env.GH_TOKEN && !process.env.GITHUB_TOKEN) {
    const auth = tryGh(["auth", "token"], root);
    if (!auth.ok) {
      if (optional) return null;
      die("gh is not authenticated; run: gh auth login");
    }
  }
  const view = tryGh(["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"], root);
  if (!view.ok) {
    if (optional) return null;
    die(`could not resolve GitHub repository: ${view.error}`);
  }
  const slug = view.stdout.trim();
  if (!isValidRepoSlug(slug)) {
    if (optional) return null;
    die(`could not resolve valid GitHub repository slug (got '${slug}')`);
  }
  return slug;
}

function flattenPages(data) {
  if (!Array.isArray(data)) return [data];
  if (data.length > 0 && Array.isArray(data[0])) return data.flat();
  return data;
}

function tryGit(args, cwd) {
  try {
    const out = execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { ok: true, stdout: out };
  } catch (err) {
    return { ok: false, error: (err && err.stderr ? String(err.stderr).trim() : "") || "" };
  }
}

function isLocalOverlayTracked(root) {
  const res = tryGit(["ls-files", "--error-unmatch", ".shiplog/local.md"], root);
  return res.ok;
}

function runLen(str, ch) {
  let n = 0;
  while (n < str.length && str[n] === ch) n++;
  return n;
}

function splitTableRow(line) {
  let s = line.trim();
  if (!s.startsWith("|")) return null;
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|")) s = s.slice(0, -1);
  return s.split("|").map((c) => c.trim());
}

function isSeparatorRow(cells) {
  return cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

function extractTrailingProvenance(text) {
  const trimmed = text.trim();
  const m = trimmed.match(/\(([^()]+)\)\.?$/);
  if (!m) return { body: trimmed, provenance: "" };
  return {
    body: trimmed.slice(0, m.index).trim(),
    provenance: m[1].trim(),
  };
}

function parseMemoryDoc(rawText) {
  const norm = String(rawText ?? "").replace(/\r\n?/g, "\n");
  const lines = norm.endsWith("\n") ? norm.slice(0, -1).split("\n") : norm.split("\n");
  const lineCount = norm.length === 0 ? 0 : lines.length;

  let infence = false;
  let fchar = "";
  let flen = 0;
  let incomment = false;
  let envState = 0;
  let envStartLine = 0;
  const envelope = {};
  let section = "";

  const fences = [];
  const canon = [];
  const topics = [];
  const siblingRepos = [];
  const contextLines = [];
  const docRefs = new Set();

  let tableKind = "";
  let sawTableHeader = false;
  let sawTableSep = false;

  function addEnvLine(s) {
    const clean = safe(s).trim();
    if (!clean) return;
    const idx = clean.indexOf(":");
    if (idx > 0) {
      const k = clean.slice(0, idx).trim().toLowerCase();
      const v = clean.slice(idx + 1).trim();
      if (!(k in envelope)) envelope[k] = v;
    }
  }

  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1;
    const raw = lines[i];

    if (envState === 1) {
      const closeIdx = raw.indexOf("-->");
      if (closeIdx !== -1) {
        addEnvLine(raw.slice(0, closeIdx));
        envState = 2;
      } else {
        addEnvLine(raw);
      }
      continue;
    }
    if (incomment) {
      if (raw.includes("-->")) incomment = false;
      continue;
    }
    const t = raw.replace(/^[ \t]+/, "");
    if (infence) {
      if (t[0] === fchar) {
        const rl = runLen(t, fchar);
        if (rl >= flen && t.slice(rl).trim() === "") infence = false;
      }
      continue;
    }
    if (/^(```|~~~)/.test(t)) {
      fchar = t[0];
      flen = runLen(t, fchar);
      infence = true;
      continue;
    }
    const envOpen = t.match(/^<!--[ \t]*shiplog:/);
    if (envState === 0 && envOpen) {
      envState = 1;
      envStartLine = lineNo;
      let rest = t.slice(envOpen[0].length);
      const closeIdx = rest.indexOf("-->");
      if (closeIdx !== -1) {
        rest = rest.slice(0, closeIdx);
        envState = 2;
      }
      addEnvLine(rest);
      continue;
    }
    if (t.startsWith("<!--")) {
      if (!t.slice(4).includes("-->")) incomment = true;
      continue;
    }

    // Collect any docs/... references outside code fences/comments
    for (const m of t.matchAll(/(?:^|[\s(`[,;>|])(docs\/[A-Za-z0-9_./-]+\.md)\b/g)) {
      docRefs.add(normalizePosix(m[1]));
    }

    if (/^##[ \t]+/.test(t)) {
      section = t.replace(/^##[ \t]+/, "").trim().toLowerCase();
      tableKind = "";
      sawTableHeader = false;
      sawTableSep = false;
      if (section === "path fences") tableKind = "fences";
      else if (section === "topics") tableKind = "topics";
      else if (section === "sibling repos") tableKind = "siblings";
      continue;
    }

    if (tableKind && t.startsWith("|")) {
      const cells = splitTableRow(t);
      if (!cells) continue;
      if (!sawTableHeader) {
        sawTableHeader = true;
        continue;
      }
      if (!sawTableSep && isSeparatorRow(cells)) {
        sawTableSep = true;
        continue;
      }
      if (tableKind === "fences") {
        fences.push({
          lineNo,
          rawPath: stripBackticks(cells[0] || ""),
          path: normalizePosix(cells[0] || ""),
          status: (cells[1] || "").trim(),
          provenance: (cells[2] || "").trim(),
          note: (cells[3] || "").trim(),
        });
      } else if (tableKind === "topics") {
        const touchesRaw = (cells[2] || "").trim();
        const touches =
          !touchesRaw || touchesRaw === "-"
            ? []
            : touchesRaw
                .split(",")
                .map((x) => normalizePosix(x))
                .filter(Boolean);
        topics.push({
          lineNo,
          topic: stripBackticks(cells[0] || "").trim(),
          file: normalizePosix(cells[1] || ""),
          touches,
          summary: (cells[3] || "").trim(),
        });
      } else if (tableKind === "siblings") {
        siblingRepos.push({
          lineNo,
          repo: stripBackticks(cells[0] || "").trim(),
          path: stripBackticks(cells[1] || "").trim(),
        });
      }
      continue;
    }

    if (section === "canon" || section === "local notes") {
      const bm = t.match(/^-[ \t]+(.+)$/);
      if (bm) {
        const rest = bm[1].trim();
        const sm = rest.match(/^\[([A-Za-z0-9_-]+)\][ \t]+(.*)$/);
        if (sm) {
          const status = sm[1];
          const { body, provenance } = extractTrailingProvenance(sm[2]);
          canon.push({
            lineNo,
            status,
            rawText: sm[2],
            body,
            provenance,
            malformed: false,
          });
        } else {
          canon.push({
            lineNo,
            status: "",
            rawText: rest,
            body: rest,
            provenance: "",
            malformed: true,
          });
        }
      }
      continue;
    }

    if (section === "context" && t !== "") {
      contextLines.push({ lineNo, text: safe(t) });
    }
  }

  return {
    lineCount,
    hasEnvelope: envState === 2,
    envStartLine,
    envelope,
    fences,
    canon,
    topics,
    siblingRepos,
    contextLines,
    docRefs: [...docRefs],
  };
}

function parseProvenanceTokens(prov) {
  const s = String(prov ?? "").trim();
  if (!s) return [];
  return s
    .split(/\s*(?:,|·|;|->)\s*/)
    .map((t) => stripBackticks(t).trim())
    .filter(Boolean);
}

function isValidProvToken(tok, allowLocal) {
  if (tok === "local") return Boolean(allowLocal);
  if (/^#[0-9]+(?:#issuecomment-[0-9]+)?$/.test(tok)) return true;
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+#[0-9]+(?:#issuecomment-[0-9]+)?$/.test(tok)) {
    const slug = tok.split("#")[0];
    return isValidRepoSlug(slug);
  }
  if (/^https?:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/(?:issues|pull)\/[0-9]+(?:#issuecomment-[0-9]+)?$/.test(tok)) {
    return true;
  }
  if (/^docs\/[A-Za-z0-9_./-]+$/.test(tok) && !tok.includes("..")) return true;
  if (/^commit:[0-9a-f]{7,40}$/i.test(tok)) return true;
  return false;
}

function validateProvenance(prov, { allowLocal = false } = {}) {
  const tokens = parseProvenanceTokens(prov);
  if (tokens.length === 0) {
    return { ok: false, reason: "missing provenance", docPaths: [], hasLocal: false };
  }
  const docPaths = [];
  let hasLocal = false;
  for (const tok of tokens) {
    if (tok === "local") hasLocal = true;
    if (!isValidProvToken(tok, allowLocal)) {
      if (tok === "local" && !allowLocal) {
        return { ok: false, reason: "'local' provenance is only allowed in .shiplog/local.md", docPaths, hasLocal };
      }
      return { ok: false, reason: `invalid provenance token '${tok}'`, docPaths, hasLocal };
    }
    if (tok.startsWith("docs/")) docPaths.push(normalizePosix(tok));
  }
  return { ok: true, docPaths, hasLocal };
}

function walkRepoTree(root) {
  const files = [];
  const dirs = [];
  let count = 0;

  function visit(dir, relPrefix) {
    if (count >= MAX_WALK_ENTRIES) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const ent of entries) {
      if (count >= MAX_WALK_ENTRIES) return;
      if (ent.isSymbolicLink()) continue;
      if (ent.isDirectory() && SKIP_DIRS.has(ent.name)) continue;
      const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
      count++;
      if (ent.isDirectory()) {
        dirs.push(rel);
        visit(path.join(dir, ent.name), rel);
      } else if (ent.isFile()) {
        files.push(rel);
      }
    }
  }

  visit(root, "");
  return { files, dirs };
}

function fenceExistsOnDisk(root, fenceGlob, tree) {
  const g = normalizePosix(fenceGlob);
  if (!g) return false;
  if (!hasGlobChars(g)) {
    const full = path.join(root, ...g.split("/"));
    return fs.existsSync(full);
  }
  const re = globToRegex(g);
  for (const f of tree.files) {
    if (re.test(f)) return true;
  }
  // If glob matches an explicit directory pattern (e.g. foo/bar/** with empty dir or non-empty)
  for (const d of tree.dirs) {
    if (re.test(d)) return true;
  }
  return false;
}

function walkDecisionDocs(root, subdirs = ["decisions", "design", "research"]) {
  const found = [];
  for (const sub of subdirs) {
    const dir = path.join(root, "docs", sub);
    let st;
    try {
      st = fs.lstatSync(dir);
    } catch {
      continue;
    }
    if (!st.isDirectory() || st.isSymbolicLink()) continue;
    function visit(cur) {
      let entries;
      try {
        entries = fs.readdirSync(cur, { withFileTypes: true });
      } catch {
        return;
      }
      entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      for (const ent of entries) {
        if (ent.isSymbolicLink()) continue;
        const full = path.join(cur, ent.name);
        if (ent.isDirectory()) visit(full);
        else if (ent.isFile() && ent.name.toLowerCase().endsWith(".md")) {
          const rel = path.relative(root, full).split(path.sep).join("/");
          found.push(rel);
        }
      }
    }
    visit(dir);
  }
  return found.sort();
}

function loadMemorySet(root) {
  const indexPath = path.join(root, "docs", "memory", "INDEX.md");
  if (!fs.existsSync(indexPath)) {
    die(`docs/memory/INDEX.md not found in ${root}; run 'init' first`, 3);
  }
  const indexRaw = fs.readFileSync(indexPath, "utf8");
  const indexDoc = parseMemoryDoc(indexRaw);
  const allDocRefs = new Set(indexDoc.docRefs);

  const loadedTopics = [];
  const memDir = path.join(root, "docs", "memory");
  for (const t of indexDoc.topics) {
    const relFromRoot = t.file.startsWith("docs/memory/") ? t.file : `docs/memory/${t.file}`;
    const full = path.resolve(memDir, t.file);
    let parsed = null;
    if (fs.existsSync(full) && fs.statSync(full).isFile()) {
      parsed = parseMemoryDoc(fs.readFileSync(full, "utf8"));
      for (const r of parsed.docRefs) allDocRefs.add(r);
    }
    loadedTopics.push({ ...t, relFromRoot, full, parsed });
  }

  let localDoc = null;
  const localPath = path.join(root, ".shiplog", "local.md");
  const localTracked = isLocalOverlayTracked(root);
  if (fs.existsSync(localPath) && fs.statSync(localPath).isFile()) {
    localDoc = parseMemoryDoc(fs.readFileSync(localPath, "utf8"));
  }

  return { indexPath, indexRaw, indexDoc, loadedTopics, localDoc, localTracked, allDocRefs };
}

function computeLocalDocDrift(root, allDocRefs) {
  const existingDocs = walkDecisionDocs(root, ["decisions", "design", "research"]);
  const unindexed = existingDocs.filter((p) => !allDocRefs.has(p));

  let modifiedAfterMemory = [];
  const lastMem = tryGit(["log", "-1", "--format=%H", "--", "docs/memory"], root);
  if (lastMem.ok && lastMem.stdout.trim()) {
    const sha = lastMem.stdout.trim();
    const diff = tryGit(
      ["log", `${sha}..HEAD`, "--name-only", "--pretty=format:", "--", "docs/decisions", "docs/design", "docs/research"],
      root
    );
    if (diff.ok) {
      const set = new Set();
      for (const line of diff.stdout.split(/\r?\n/)) {
        const p = normalizePosix(line);
        if (p && p.toLowerCase().endsWith(".md") && fs.existsSync(path.join(root, ...p.split("/")))) {
          set.add(p);
        }
      }
      modifiedAfterMemory = [...set].filter((p) => !unindexed.includes(p)).sort();
    }
  }

  return { unindexed, modifiedAfterMemory };
}

function fetchGitHubDelta(slug, syncedAt, { all = false, root }) {
  const wantAll = all || !syncedAt || syncedAt === "none";
  const endpoint = wantAll
    ? `repos/${slug}/issues?state=all&per_page=100`
    : `repos/${slug}/issues?state=all&since=${encodeURIComponent(syncedAt)}&per_page=100`;
  const args = wantAll ? ["api", "--paginate", "--slurp", endpoint] : ["api", endpoint];
  const res = tryGh(args, root);
  if (!res.ok) return { ok: false, error: res.error, items: [], maxUpdated: null };

  let raw;
  try {
    raw = res.stdout.trim() ? JSON.parse(res.stdout) : [];
  } catch (e) {
    return { ok: false, error: `invalid JSON from gh: ${e.message}`, items: [], maxUpdated: null };
  }
  const allItems = flattenPages(raw);
  const syncedMs = !wantAll && isValidIso(syncedAt) ? Date.parse(syncedAt) : null;

  let maxUpdated = null;
  let maxMs = -1;
  const filtered = [];

  for (const x of allItems) {
    if (!x || typeof x !== "object") continue;
    const assoc = x.author_association || x.authorAssociation || "NONE";
    if (!isTrusted(assoc)) continue;
    const upd = String(x.updated_at || x.updatedAt || "");
    const updMs = Date.parse(upd);
    if (!Number.isNaN(updMs) && updMs > maxMs) {
      maxMs = updMs;
      maxUpdated = upd;
    }
    if (syncedMs !== null && !Number.isNaN(updMs) && updMs <= syncedMs) {
      continue;
    }
    const isPr = Boolean(x.pull_request || x.isPullRequest);
    const state = String(x.state || "open").toLowerCase();
    const merged = Boolean(x.pull_request && x.pull_request.merged_at);
    const kindType =
      state === "closed"
        ? merged
          ? "merged-pr"
          : isPr
            ? "closed-pr"
            : "closed-issue"
        : isPr
          ? x.draft
            ? "draft-pr"
            : "pr"
          : "issue";
    const parsed = parseBodySummary(x.body || "");
    filtered.push({
      number: x.number,
      type: kindType,
      state,
      updatedAt: upd || "-",
      title: oneLine(x.title || "-"),
      summary: parsed.summary || "-",
    });
  }

  return { ok: true, items: filtered, maxUpdated };
}

function parseBodySummary(rawBody) {
  const norm = String(rawBody ?? "").replace(/\r\n?/g, "\n");
  const lines = norm.split("\n");
  let inEnv = false;
  let summary = "";
  for (const L of lines) {
    const t = L.trim();
    if (!inEnv) {
      if (t.startsWith("<!--") && t.includes("shiplog:")) {
        inEnv = true;
        if (t.includes("-->")) break;
      }
      continue;
    }
    const closeIdx = t.indexOf("-->");
    const chunk = closeIdx !== -1 ? t.slice(0, closeIdx).trim() : t;
    if (/^summary:/i.test(chunk)) {
      summary = oneLine(chunk.slice(8).trim());
    }
    if (closeIdx !== -1) break;
  }
  return { summary };
}

function parseFlags(cmd, args) {
  const specs = {
    init: { value: new Set(["root"]), bool: new Set(["with-local", "force"]) },
    brief: {
      value: new Set(["root", "topic", "paths", "budget", "R"]),
      bool: new Set(["compact", "offline", "include-linked"]),
    },
    delta: {
      value: new Set(["root", "R"]),
      bool: new Set(["all", "offline"]),
      optionalValue: new Set(["stamp"]),
    },
    check: { value: new Set(["root"]), bool: new Set(["strict"]) },
  };
  const spec = specs[cmd];
  const flags = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "-R") {
      if (!spec.value.has("R")) die(`unknown flag '-R' for '${cmd}'`);
      if (i + 1 >= args.length || args[i + 1].startsWith("-")) die("missing value for -R");
      flags.R = args[++i];
      continue;
    }
    if (a.startsWith("--")) {
      const key = a.slice(2);
      if (spec.bool.has(key)) {
        flags[key] = true;
      } else if (spec.optionalValue && spec.optionalValue.has(key)) {
        if (i + 1 < args.length && !args[i + 1].startsWith("-")) {
          flags[key] = args[++i];
        } else {
          flags[key] = true;
        }
      } else if (spec.value.has(key)) {
        if (i + 1 >= args.length || args[i + 1].startsWith("--")) {
          die(`missing value for --${key}`);
        }
        flags[key] = args[++i];
      } else {
        die(`unknown flag '--${key}' for '${cmd}'`);
      }
    } else {
      die(`unexpected argument '${a}' for '${cmd}'`);
    }
  }
  return flags;
}

function cmdInit(args) {
  const flags = parseFlags("init", args);
  const root = path.resolve(flags.root || process.cwd());
  const memDir = path.join(root, "docs", "memory");
  const topicsDir = path.join(memDir, "topics");
  const indexPath = path.join(memDir, "INDEX.md");

  if (fs.existsSync(indexPath) && !flags.force) {
    die(`docs/memory/INDEX.md already exists (use --force to overwrite)`);
  }

  fs.mkdirSync(topicsDir, { recursive: true });
  const starterIndex = [
    "<!-- shiplog:",
    "kind: memory",
    "summary: Project canon, path fences, and topic routing index.",
    "version: 1",
    "synced_at: none",
    "-->",
    "",
    "# Project Memory",
    "",
    "## Path Fences",
    "",
    "| Path | Status | Provenance | Note |",
    "|---|---|---|---|",
    "",
    "## Canon",
    "",
    "<!-- Add typed bullets: - [LOCKED] Rule text (#1, docs/decisions/001-example.md). -->",
    "",
    "## Topics",
    "",
    "| Topic | File | Touches | Summary |",
    "|---|---|---|---|",
    "",
  ].join("\n");
  fs.writeFileSync(indexPath, starterIndex, "utf8");

  // Ensure .shiplog/local.md is listed in .gitignore
  const gitignorePath = path.join(root, ".gitignore");
  let gi = "";
  if (fs.existsSync(gitignorePath)) {
    gi = fs.readFileSync(gitignorePath, "utf8").replace(/\r\n?/g, "\n");
  }
  const hasIgnore = gi
    .split("\n")
    .some((l) => l.trim() === ".shiplog/local.md" || l.trim() === "/.shiplog/local.md");
  if (!hasIgnore) {
    const prefix = gi.length > 0 && !gi.endsWith("\n") ? "\n" : "";
    const addition = `${prefix}# Machine-local shiplog memory overlay\n.shiplog/local.md\n`;
    fs.writeFileSync(gitignorePath, gi + addition, "utf8");
  }

  if (flags["with-local"]) {
    const shiplogDir = path.join(root, ".shiplog");
    const localPath = path.join(shiplogDir, "local.md");
    fs.mkdirSync(shiplogDir, { recursive: true });
    if (!fs.existsSync(localPath) || flags.force) {
      const starterLocal = [
        "# Machine-Local Memory Overlay",
        "",
        "## Sibling Repos",
        "",
        "| Repo | Path |",
        "|---|---|",
        "",
        "## Path Fences",
        "",
        "| Path | Status | Provenance | Note |",
        "|---|---|---|---|",
        "",
        "## Local Notes",
        "",
        "<!-- Add local-only notes: - [UNAPPROVED] Local staging experiment (local). -->",
        "",
      ].join("\n");
      fs.writeFileSync(localPath, starterLocal, "utf8");
    }
  }

  console.log(`Initialized ${path.relative(process.cwd(), indexPath).split(path.sep).join("/") || "docs/memory/INDEX.md"}`);
}

function fetchRemoteIndex(slug, root) {
  const res = tryGh(["api", `repos/${slug}/contents/docs/memory/INDEX.md`], root);
  if (!res.ok) return { ok: false, error: res.error };
  try {
    const obj = JSON.parse(res.stdout);
    if (obj && typeof obj.content === "string") {
      const raw =
        obj.encoding === "base64"
          ? Buffer.from(obj.content.replace(/\s+/g, ""), "base64").toString("utf8")
          : obj.content;
      return { ok: true, raw };
    }
    return { ok: false, error: "missing content field" };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

function formatFenceLine(f, onDisk, isLocal) {
  let tag = f.status;
  if (f.status === "RETIRED" && onDisk) tag = "RETIRED | STILL ON DISK — DO NOT USE";
  else if (f.status === "UNAPPROVED" && onDisk) tag = "UNAPPROVED | ON DISK — UNVETTED";
  const srcTag = isLocal ? " [LOCAL]" : "";
  return `- [${tag}]${srcTag} \`${f.path}\` — ${oneLine(f.note)} (${oneLine(f.provenance)})`;
}

function renderRemoteBrief(slug, flags, root) {
  const compact = Boolean(flags.compact);
  const budget = flags.budget ? parsePositiveInt(flags.budget, "--budget") : compact ? 80 : 200;
  if (flags.offline) die("cannot fetch remote -R brief with --offline");
  const fetched = fetchRemoteIndex(slug, root);
  if (!fetched.ok) die(`could not fetch ${slug}/docs/memory/INDEX.md: ${fetched.error}`, 3);

  const doc = parseMemoryDoc(fetched.raw);
  const syncedAt = doc.envelope.synced_at || "none";
  const head = [];
  head.push(`MEMORY: REMOTE (${slug}; watermark ${syncedAt})`);

  const pathFilters = parseCsvList(flags.paths).map(normalizePosix);
  const fences = doc.fences.filter((f) =>
    pathFilters.length === 0 ? true : pathFilters.some((q) => pathsOverlap(f.path, q))
  );

  head.push("## FENCES");
  if (fences.length === 0) head.push("(none)");
  else for (const f of fences) head.push(formatFenceLine(f, false, false));

  const body = [];
  body.push("## CANON");
  const canon = doc.canon.filter((c) => !c.malformed && (!compact || c.status !== "PROPOSED"));
  if (canon.length === 0) body.push("(none)");
  else for (const c of canon) body.push(`- [${c.status}] ${oneLine(c.rawText)}`);

  if (!compact && doc.topics.length > 0) {
    body.push("## TOPICS");
    for (const t of doc.topics) {
      const touches = t.touches.length ? ` [touches: ${t.touches.join(", ")}]` : "";
      body.push(`- ${t.topic} (${t.file})${touches}: ${oneLine(t.summary)}`);
    }
  }

  emitBudgeted(head, body, budget);
}

function parsePositiveInt(val, label) {
  if (!/^[0-9]+$/.test(String(val ?? "")) || Number(val) < 1) {
    die(`${label} must be a positive integer`);
  }
  return Number(val);
}

function parseCsvList(val) {
  if (!val) return [];
  return String(val)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function emitBudgeted(headLines, bodyLines, budget) {
  for (const l of headLines) console.log(l);
  const remaining = Math.max(0, budget - headLines.length);
  if (bodyLines.length <= remaining) {
    for (const l of bodyLines) console.log(l);
  } else {
    const keep = Math.max(0, remaining - 1);
    for (let i = 0; i < keep; i++) console.log(bodyLines[i]);
    console.log(`... (truncated at ${budget} lines; pass --budget to expand)`);
  }
}

function cmdBrief(globalRepo, args) {
  const flags = parseFlags("brief", args);
  const root = path.resolve(flags.root || process.cwd());
  const remoteSlug = flags.R || globalRepo || "";
  if (remoteSlug) {
    validateRepoSlug(remoteSlug, "repository slug");
    renderRemoteBrief(remoteSlug, flags, root);
    return;
  }

  const compact = Boolean(flags.compact);
  const budget = flags.budget ? parsePositiveInt(flags.budget, "--budget") : compact ? 80 : 200;
  const topicFilters = parseCsvList(flags.topic).map((s) => s.toLowerCase());
  const pathFilters = parseCsvList(flags.paths).map(normalizePosix);

  const { indexDoc, loadedTopics, localDoc, localTracked, allDocRefs } = loadMemorySet(root);
  const syncedAt = indexDoc.envelope.synced_at || "none";

  // 1. Compute drift (local + optional GitHub)
  const localDrift = computeLocalDocDrift(root, allDocRefs);
  let ghState = "skipped";
  let staleIssues = [];
  if (flags.offline) {
    ghState = "offline";
  } else if (syncedAt === "none") {
    ghState = "unsynced";
  } else {
    const slug = resolveRepoSlug("", root, true);
    if (!slug) {
      ghState = "offline";
    } else {
      const ghRes = fetchGitHubDelta(slug, syncedAt, { all: false, root });
      if (!ghRes.ok) {
        ghState = "offline";
      } else {
        ghState = "online";
        staleIssues = ghRes.items;
      }
    }
  }

  const staleParts = [];
  if (localDrift.unindexed.length > 0) {
    staleParts.push(`+${localDrift.unindexed.length} unindexed doc(s): ${localDrift.unindexed.join(", ")}`);
  }
  if (localDrift.modifiedAfterMemory.length > 0) {
    staleParts.push(`+${localDrift.modifiedAfterMemory.length} modified doc(s): ${localDrift.modifiedAfterMemory.join(", ")}`);
  }
  if (staleIssues.length > 0) {
    const list = staleIssues.slice(0, 8).map((i) => `#${i.number}`).join(", ");
    staleParts.push(`+${staleIssues.length} trusted issue(s)/PR(s): ${list}`);
  }

  let banner;
  if (staleParts.length > 0) {
    const offNote = ghState === "offline" ? "; github: offline" : "";
    banner = `MEMORY: STALE (${staleParts.join("; ")}${offNote})`;
  } else if (syncedAt === "none") {
    banner = `MEMORY: UNSYNCED (synced_at: none; run delta --stamp)`;
  } else if (ghState === "offline") {
    banner = `MEMORY: OFFLINE (local fresh; github unavailable; watermark ${syncedAt})`;
  } else {
    banner = `MEMORY: FRESH (watermark ${syncedAt})`;
  }

  const head = [banner];
  if (localTracked) {
    head.push("WARN: .shiplog/local.md is tracked in git — ignoring Sibling Repos");
  }

  // 2. Merge fences (INDEX.md + .shiplog/local.md), restrictive status wins on exact glob tie
  const fenceMap = new Map();
  for (const f of indexDoc.fences) {
    if (!f.path) continue;
    fenceMap.set(f.path, { ...f, isLocal: false });
  }
  if (localDoc) {
    for (const f of localDoc.fences) {
      if (!f.path) continue;
      const prev = fenceMap.get(f.path);
      if (!prev || (FENCE_PRIORITY[f.status] || 0) > (FENCE_PRIORITY[prev.status] || 0)) {
        fenceMap.set(f.path, { ...f, isLocal: true });
      }
    }
  }

  let fences = [...fenceMap.values()];
  if (pathFilters.length > 0) {
    fences = fences.filter((f) => pathFilters.some((q) => pathsOverlap(f.path, q)));
  }

  // Sort fences: RETIRED first, then UNAPPROVED, then LOCKED
  fences.sort((a, b) => (FENCE_PRIORITY[b.status] || 0) - (FENCE_PRIORITY[a.status] || 0));

  const tree = fences.some((f) => hasGlobChars(f.path)) ? walkRepoTree(root) : { files: [], dirs: [] };

  head.push("## FENCES");
  if (fences.length === 0) {
    head.push("(none)");
  } else {
    for (const f of fences) {
      const onDisk = fenceExistsOnDisk(root, f.path, tree);
      head.push(formatFenceLine(f, onDisk, f.isLocal));
    }
  }

  // 3. Canon (global + local + matched topics)
  const body = [];
  body.push("## CANON");
  let canonCount = 0;

  for (const c of indexDoc.canon) {
    if (c.malformed) continue;
    if (compact && c.status === "PROPOSED") continue;
    body.push(`- [${c.status}] ${oneLine(c.rawText)}`);
    canonCount++;
  }
  if (localDoc) {
    for (const c of localDoc.canon) {
      if (c.malformed) continue;
      if (compact && c.status === "PROPOSED") continue;
      body.push(`- [${c.status}] [LOCAL] ${oneLine(c.rawText)}`);
      canonCount++;
    }
  }

  // Match topics by --topic OR bidirectional --paths vs Touches
  const matchedTopics = loadedTopics.filter((t) => {
    const byTopic =
      topicFilters.length > 0 &&
      topicFilters.some(
        (q) =>
          t.topic.toLowerCase() === q ||
          t.topic.toLowerCase().includes(q) ||
          t.summary.toLowerCase().includes(q)
      );
    const byPath =
      pathFilters.length > 0 &&
      t.touches.some((touch) => pathFilters.some((qp) => pathsOverlap(touch, qp)));
    return byTopic || byPath;
  });

  for (const t of matchedTopics) {
    if (!t.parsed) continue;
    body.push(`### Topic: ${t.topic} (${t.relFromRoot})`);
    for (const c of t.parsed.canon) {
      if (c.malformed) continue;
      if (compact && c.status === "PROPOSED") continue;
      body.push(`- [${c.status}] ${oneLine(c.rawText)}`);
      canonCount++;
    }
    if (!compact && t.parsed.contextLines.length > 0) {
      for (const cl of t.parsed.contextLines) {
        body.push(`  ${cl.text}`);
      }
    }
  }

  if (canonCount === 0 && matchedTopics.length === 0) {
    body.push("(none)");
  }

  // 4. Topics directory (non-compact only)
  if (!compact && loadedTopics.length > 0) {
    body.push("## TOPICS");
    for (const t of loadedTopics) {
      const touches = t.touches.length ? ` [touches: ${t.touches.join(", ")}]` : "";
      body.push(`- ${t.topic} (${t.file})${touches}: ${oneLine(t.summary)}`);
    }
  }

  // 5. Linked repos (1-hop only, when --include-linked)
  if (flags["include-linked"]) {
    const linked = parseCsvList(indexDoc.envelope.linked_repos).filter(isValidRepoSlug);
    const siblingMap = new Map();
    if (localDoc && !localTracked) {
      for (const s of localDoc.siblingRepos) {
        if (isValidRepoSlug(s.repo) && s.path) {
          siblingMap.set(s.repo, s.path);
        }
      }
    }
    if (linked.length > 0) {
      body.push("## LINKED REPOS");
      for (const lslug of linked) {
        let raw = null;
        let sourceLabel = "";
        if (siblingMap.has(lslug)) {
          const sibRoot = path.resolve(root, siblingMap.get(lslug));
          const sibIdx = path.join(sibRoot, "docs", "memory", "INDEX.md");
          if (fs.existsSync(sibIdx) && fs.statSync(sibIdx).isFile()) {
            raw = fs.readFileSync(sibIdx, "utf8");
            sourceLabel = "sibling";
          }
        }
        if (raw === null && !flags.offline) {
          const fetched = fetchRemoteIndex(lslug, root);
          if (fetched.ok) {
            raw = fetched.raw;
            sourceLabel = "remote";
          }
        }
        if (raw === null) {
          body.push(`- ${lslug}: (unavailable)`);
          continue;
        }
        const ldoc = parseMemoryDoc(raw);
        body.push(`### ${lslug} (${sourceLabel}; watermark ${ldoc.envelope.synced_at || "none"})`);
        for (const f of ldoc.fences) {
          body.push(formatFenceLine(f, false, false));
        }
        for (const c of ldoc.canon) {
          if (c.malformed) continue;
          if (compact && c.status === "PROPOSED") continue;
          body.push(`- [${c.status}] ${oneLine(c.rawText)}`);
        }
      }
    }
  }

  emitBudgeted(head, body, budget);
}

function updateSyncedAtAtomic(indexPath, newIso) {
  const raw = fs.readFileSync(indexPath, "utf8").replace(/\r\n?/g, "\n");
  const lines = raw.split("\n");
  let inEnv = false;
  let replaced = false;
  let envEndIdx = -1;

  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (!inEnv) {
      if (/^<!--[ \t]*shiplog:/.test(t)) {
        inEnv = true;
        if (t.includes("-->")) {
          envEndIdx = i;
          break;
        }
      }
      continue;
    }
    if (/^synced_at:/i.test(t)) {
      lines[i] = `synced_at: ${newIso}`;
      replaced = true;
    }
    if (t.includes("-->")) {
      envEndIdx = i;
      break;
    }
  }

  if (!replaced && envEndIdx !== -1) {
    lines.splice(envEndIdx, 0, `synced_at: ${newIso}`);
    replaced = true;
  }
  if (!replaced) {
    die("could not locate shiplog envelope in docs/memory/INDEX.md to stamp synced_at");
  }

  const tmpPath = `${indexPath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmpPath, lines.join("\n"), "utf8");
  fs.renameSync(tmpPath, indexPath);
}

function cmdDelta(globalRepo, args, forceAll = false) {
  const flags = parseFlags("delta", args);
  const root = path.resolve(flags.root || process.cwd());
  const { indexPath, indexDoc, allDocRefs } = loadMemorySet(root);
  const syncedAt = indexDoc.envelope.synced_at || "none";
  const all = Boolean(forceAll || flags.all || syncedAt === "none");

  const localDrift = computeLocalDocDrift(root, allDocRefs);
  console.log(`DELTA (watermark: ${syncedAt}${all ? "; mode: all" : ""})`);

  console.log("## LOCAL DOCS");
  if (localDrift.unindexed.length === 0 && localDrift.modifiedAfterMemory.length === 0) {
    console.log("(none)");
  } else {
    for (const p of localDrift.unindexed) console.log(`unindexed\t${p}`);
    for (const p of localDrift.modifiedAfterMemory) console.log(`modified\t${p}`);
  }

  let maxUpdated = null;
  if (!flags.offline) {
    const slug = resolveRepoSlug(flags.R || globalRepo || "", root, false);
    const ghRes = fetchGitHubDelta(slug, syncedAt, { all, root });
    if (!ghRes.ok) die(`GitHub delta fetch failed: ${ghRes.error}`);
    maxUpdated = ghRes.maxUpdated;
    console.log("## GITHUB ISSUES/PRS (trusted)");
    if (ghRes.items.length === 0) {
      console.log("(none)");
    } else {
      for (const it of ghRes.items) {
        console.log(`#${it.number}\t${it.type}\t${it.updatedAt}\t${it.title}\t${it.summary}`);
      }
    }
  } else {
    console.log("## GITHUB ISSUES/PRS (offline; skipped)");
  }

  if (flags.stamp) {
    let targetIso;
    if (typeof flags.stamp === "string") {
      targetIso = parseIsoOrDate(flags.stamp, "--stamp");
    } else if (maxUpdated) {
      targetIso = maxUpdated;
    } else if (isValidIso(syncedAt)) {
      targetIso = syncedAt;
    } else {
      targetIso = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
    }
    updateSyncedAtAtomic(indexPath, targetIso);
    console.log(`STAMPED synced_at: ${targetIso}`);
  }
}

function cmdCheck(args) {
  const flags = parseFlags("check", args);
  const root = path.resolve(flags.root || process.cwd());
  const strict = Boolean(flags.strict);

  const errors = [];
  const warnings = [];
  const err = (file, line, msg) => errors.push(`ERROR: ${file}:${line}: ${msg}`);
  const warn = (file, line, msg) => warnings.push(`WARN: ${file}:${line}: ${msg}`);

  const indexRel = "docs/memory/INDEX.md";
  const indexPath = path.join(root, "docs", "memory", "INDEX.md");
  if (!fs.existsSync(indexPath)) {
    err(indexRel, 1, "missing docs/memory/INDEX.md");
    for (const e of errors) console.log(e);
    process.exit(1);
  }

  const indexRaw = fs.readFileSync(indexPath, "utf8");
  const indexDoc = parseMemoryDoc(indexRaw);
  const allDocRefs = new Set(indexDoc.docRefs);

  // 1. Line budget
  if (indexDoc.lineCount > MAX_INDEX_LINES) {
    err(indexRel, indexDoc.lineCount, `exceeds line budget (${indexDoc.lineCount} > ${MAX_INDEX_LINES} lines)`);
  }

  // 2. Envelope validation
  if (!indexDoc.hasEnvelope) {
    err(indexRel, 1, "missing shiplog envelope header");
  } else {
    const el = indexDoc.envStartLine || 1;
    if (indexDoc.envelope.kind !== "memory") {
      err(indexRel, el, `envelope kind must be 'memory' (got '${indexDoc.envelope.kind || ""}')`);
    }
    if (indexDoc.envelope.version !== "1") {
      err(indexRel, el, `envelope version must be '1' (got '${indexDoc.envelope.version || ""}')`);
    }
    const sa = indexDoc.envelope.synced_at || "";
    if (sa !== "none" && !isValidIso(sa)) {
      err(indexRel, el, `envelope synced_at must be 'none' or valid ISO-8601 (got '${sa}')`);
    }
    if (indexDoc.envelope.linked_repos) {
      for (const lr of parseCsvList(indexDoc.envelope.linked_repos)) {
        if (!isValidRepoSlug(lr)) {
          err(indexRel, el, `invalid linked_repos slug '${lr}'`);
        }
      }
    }
  }

  // 3. Git-tracked .shiplog/local.md hard error
  if (isLocalOverlayTracked(root)) {
    err(".shiplog/local.md", 1, "machine-local overlay must not be tracked in git");
  }

  // Helper to validate fences & canon in a memory file
  const checkFencesAndCanon = (rel, doc, allowLocal) => {
    const seenFences = new Map();
    const brokenDocs = new Set();
    for (const f of doc.fences) {
      if (!f.path) {
        err(rel, f.lineNo, "fence row missing path");
      } else if (seenFences.has(f.path)) {
        err(rel, f.lineNo, `duplicate/conflicting fence path '${f.path}' (first at line ${seenFences.get(f.path)})`);
      } else {
        seenFences.set(f.path, f.lineNo);
      }
      if (!FENCE_STATUSES.has(f.status)) {
        err(rel, f.lineNo, `invalid fence status '${f.status}' (expected RETIRED, UNAPPROVED, or LOCKED)`);
      }
      const pv = validateProvenance(f.provenance, { allowLocal });
      if (!pv.ok) {
        err(rel, f.lineNo, `fence '${f.path}': ${pv.reason}`);
      } else {
        for (const dp of pv.docPaths) {
          if (!fs.existsSync(path.join(root, ...dp.split("/")))) {
            err(rel, f.lineNo, `broken local doc link '${dp}'`);
            brokenDocs.add(dp);
          }
        }
      }
    }

    for (const c of doc.canon) {
      if (c.malformed) {
        err(rel, c.lineNo, "canon bullet must start with '- [STATUS] '");
        continue;
      }
      if (!CANON_STATUSES.has(c.status)) {
        err(rel, c.lineNo, `invalid canon status '${c.status}'`);
      }
      if (c.status === "SUPERSEDED" && !c.rawText.includes("->")) {
        err(rel, c.lineNo, "SUPERSEDED bullet must include '->' replacement");
      }
      const pv = validateProvenance(c.provenance, { allowLocal });
      if (!pv.ok) {
        err(rel, c.lineNo, `canon bullet: ${pv.reason}`);
      } else {
        for (const dp of pv.docPaths) {
          if (!fs.existsSync(path.join(root, ...dp.split("/")))) {
            err(rel, c.lineNo, `broken local doc link '${dp}'`);
            brokenDocs.add(dp);
          }
        }
      }
    }

    // Verify all docs/... references in the file exist
    for (const dp of doc.docRefs) {
      if (!brokenDocs.has(dp) && !fs.existsSync(path.join(root, ...dp.split("/")))) {
        err(rel, 1, `broken local doc reference '${dp}'`);
      }
    }
  };

  checkFencesAndCanon(indexRel, indexDoc, false);

  // 4. Validate Topics table and topic files + orphan detection
  const memDir = path.join(root, "docs", "memory");
  const topicsDir = path.resolve(memDir, "topics");
  const registeredTopics = new Set();

  for (const t of indexDoc.topics) {
    if (!TOPIC_SLUG_RE.test(t.topic)) {
      err(indexRel, t.lineNo, `invalid topic slug '${t.topic}' (expected lowercase kebab-case)`);
    }
    const targetFull = path.resolve(memDir, t.file);
    const relToTopics = path.relative(topicsDir, targetFull);
    if (!t.file || relToTopics.startsWith("..") || path.isAbsolute(relToTopics) || !targetFull.endsWith(".md")) {
      err(indexRel, t.lineNo, `topic file '${t.file}' must resolve to a .md file inside docs/memory/topics/`);
      continue;
    }
    if (!fs.existsSync(targetFull) || !fs.statSync(targetFull).isFile()) {
      err(indexRel, t.lineNo, `missing topic file '${t.file}'`);
      continue;
    }
    const topicRel = path.relative(root, targetFull).split(path.sep).join("/");
    registeredTopics.add(topicRel);
    const topicDoc = parseMemoryDoc(fs.readFileSync(targetFull, "utf8"));
    for (const r of topicDoc.docRefs) allDocRefs.add(r);
    if (topicDoc.lineCount > MAX_TOPIC_LINES) {
      err(topicRel, topicDoc.lineCount, `exceeds line budget (${topicDoc.lineCount} > ${MAX_TOPIC_LINES} lines)`);
    }
    checkFencesAndCanon(topicRel, topicDoc, false);
  }

  // Orphan topic files
  if (fs.existsSync(topicsDir) && fs.statSync(topicsDir).isDirectory()) {
    const entries = fs.readdirSync(topicsDir, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const ent of entries) {
      if (ent.isFile() && ent.name.toLowerCase().endsWith(".md")) {
        const rel = `docs/memory/topics/${ent.name}`;
        if (!registeredTopics.has(rel)) {
          err(rel, 1, "orphan topic file not listed in docs/memory/INDEX.md");
        }
      }
    }
  }

  // 5. Warnings: RETIRED paths still on disk + unindexed docs/decisions/*.md
  const retiredFences = indexDoc.fences.filter((f) => f.status === "RETIRED" && f.path);
  const tree = retiredFences.some((f) => hasGlobChars(f.path)) ? walkRepoTree(root) : { files: [], dirs: [] };
  for (const f of retiredFences) {
    if (fenceExistsOnDisk(root, f.path, tree)) {
      warn(indexRel, f.lineNo, `RETIRED path still on disk: ${f.path}`);
    }
  }

  const decisionDocs = walkDecisionDocs(root, ["decisions"]);
  for (const dp of decisionDocs) {
    if (!allDocRefs.has(dp)) {
      warn(dp, 1, `unindexed decision doc: ${dp}`);
    }
  }

  for (const e of errors) console.log(e);
  for (const w of warnings) console.log(w);

  if (errors.length === 0 && warnings.length === 0) {
    console.log("shiplog-memory check: OK (0 errors, 0 warnings)");
    process.exit(0);
  }
  console.log(`shiplog-memory check: ${errors.length} error(s), ${warnings.length} warning(s)${strict ? " [strict]" : ""}`);
  if (errors.length > 0 || (strict && warnings.length > 0)) {
    process.exit(1);
  }
  process.exit(0);
}

// CLI entrypoint
const isMain =
  process.argv[1] &&
  fs.realpathSync(process.argv[1]) === fs.realpathSync(new URL(import.meta.url));

if (isMain) {
  const argv = process.argv.slice(2);
  let globalRepo = "";
  if (argv[0] === "-R") {
    if (!argv[1] || argv[1].startsWith("-")) die("-R needs OWNER/REPO");
    globalRepo = validateRepoSlug(argv[1], "repository slug");
    argv.splice(0, 2);
  }
  const cmd = argv.shift();
  if (!cmd || cmd === "-h" || cmd === "--help" || cmd === "help") {
    console.log(usage());
    process.exit(cmd ? 0 : 2);
  }
  switch (cmd) {
    case "init":
      if (globalRepo) die("init does not accept -R");
      cmdInit(argv);
      break;
    case "brief":
      cmdBrief(globalRepo, argv);
      break;
    case "delta":
      cmdDelta(globalRepo, argv, false);
      break;
    case "bootstrap":
      cmdDelta(globalRepo, argv, true);
      break;
    case "check":
      if (globalRepo) die("check does not accept -R");
      cmdCheck(argv);
      break;
    default:
      process.stderr.write(usage() + "\n");
      die(`unknown command '${cmd}'`);
  }
}
