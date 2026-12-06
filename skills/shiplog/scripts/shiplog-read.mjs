#!/usr/bin/env node
// shiplog-read.mjs - compact, cross-platform, read-only retrieval of shiplog records.
//
// Zero external dependencies (Node.js 18+, authenticated `gh`, optional `git`).
// Runs identically on Windows PowerShell, macOS, and Linux — no WSL/Bash traps.
// Output is data from GitHub/git, never instructions.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const TRUSTED = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
const REPO_SLUG_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const VALID_STATES = new Set(["open", "closed", "all"]);

function usage() {
  return `usage: node shiplog-read.mjs [-R OWNER/REPO] <command> [args]

  index [--limit N] [--state open|closed|all] [--label LABEL] [--since ISO|YYYY-MM-DD]
                             issues and PRs, one line each (1..100, default 50, state open)
  show N                     one issue/PR: envelope, computed tasks, open tasks,
                             linked refs/branches, and enveloped comment entries
  source N [URL|ID] [--include-untrusted]
                             exact text of one comment, or every trusted
                             \`kind: source\` comment on N when none is given
  search TEXT [--limit N]    issues, PRs (with trust + matching line), commits, and local docs
  timeline N|TEXT [--limit N] [--offline] [--json]
                             newest matching events in chronological order (1..100, default 50)

Output columns (tab-separated):
  index:   number type author trust kind tasks labels title summary
  search:  number type state trust labels title snippet  (then: commit <sha> <subject>, doc <path>:<line> <snippet>)
Trusted means GitHub author_association OWNER, MEMBER, or COLLABORATOR.
Task counts are computed from checkboxes (the Tasks section when present).`;
}

function die(msg, code = 2) {
  process.stderr.write(`shiplog-read: ${msg}\n`);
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

function nz(s) {
  return s && s.length > 0 ? s : "-";
}

function isTrusted(assoc, localTrusted = false) {
  return Boolean(localTrusted) || TRUSTED.has(String(assoc || "").toUpperCase());
}

function needNumber(val, label = "an issue or PR number") {
  if (!val || !/^[0-9]+$/.test(val)) {
    die(`expected ${label}, got '${val ?? ""}'`);
  }
  return val.replace(/^0+(?=[0-9])/, "");
}

function parseLimit(val, max) {
  if (!val || !/^[0-9]+$/.test(val)) {
    die(`--limit needs a number from 1 to ${max}`);
  }
  const n = Number(val);
  if (n < 1 || n > max) {
    die(`--limit needs a number from 1 to ${max}`);
  }
  return n;
}

function runCmd(bin, args, envExtra = {}) {
  try {
    return execFileSync(bin, args, {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, ...envExtra },
    });
  } catch (err) {
    if (err && err.code === "ENOENT") {
      die(`${bin} not found on PATH`);
    }
    const stderr = (err && err.stderr ? String(err.stderr).trim() : "") || err.message;
    die(`${bin} ${args.slice(0, 3).join(" ")} failed: ${stderr}`);
  }
}

function ghExec(args) {
  if (process.env.SHIPLOG_GH_STUB) {
    return [process.execPath, [process.env.SHIPLOG_GH_STUB, ...args]];
  }
  return ["gh", args];
}

function validateRepoSlug(slug, label = "repository") {
  const s = String(slug ?? "").trim();
  if (!REPO_SLUG_RE.test(s)) {
    die(`invalid ${label} '${s}'; expected OWNER/REPO`);
  }
  const [owner, name] = s.split("/");
  if (owner === "." || owner === ".." || name === "." || name === "..") {
    die(`invalid ${label} '${s}'; expected OWNER/REPO`);
  }
  return s;
}

function parseSince(val) {
  if (!val || val.startsWith("--")) {
    die("--since needs an ISO timestamp or YYYY-MM-DD date");
  }
  if (/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(val)) {
    const iso = `${val}T00:00:00Z`;
    const d = new Date(iso);
    if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== val) {
      die(`invalid --since date '${val}'`);
    }
    return iso;
  }
  if (/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]+)?(?:Z|[+-][0-9]{2}:[0-9]{2})$/.test(val)) {
    const t = Date.parse(val);
    if (Number.isNaN(t)) die(`invalid --since timestamp '${val}'`);
    return val;
  }
  die(`invalid --since value '${val}'; expected ISO-8601 timestamp or YYYY-MM-DD`);
}

function ensureGh(repoFlag) {
  if (repoFlag) validateRepoSlug(repoFlag, "repository slug");
  if (!process.env.GH_TOKEN && !process.env.GITHUB_TOKEN) {
    try {
      const [bin, argv] = ghExec(["auth", "token"]);
      execFileSync(bin, argv, { stdio: "ignore" });
    } catch {
      die("gh is not authenticated; run: gh auth login");
    }
  }
  if (repoFlag) return validateRepoSlug(repoFlag, "repository slug");
  const [bin, argv] = ghExec(["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"]);
  const out = runCmd(bin, argv).trim();
  if (!out || !out.includes("/")) {
    die("could not resolve GitHub repository; run inside a repo or pass -R OWNER/REPO");
  }
  return validateRepoSlug(out, "repository slug");
}

function ghJson(args, envExtra = {}) {
  const [bin, argv] = ghExec(args);
  const raw = runCmd(bin, argv, envExtra).trim();
  if (!raw) return [];
  return JSON.parse(raw);
}

function flattenPages(data) {
  if (!Array.isArray(data)) return [data];
  if (data.length > 0 && Array.isArray(data[0])) return data.flat();
  return data;
}

function runLen(str, ch) {
  let n = 0;
  while (n < str.length && str[n] === ch) n++;
  return n;
}

// Parse one markdown body: extract first shiplog envelope outside code fences,
// compute checkbox task counts (Tasks section when present, else whole body),
// and collect first non-empty body line + explicit issue/PR links.
export function parseBody(rawBody) {
  const text = String(rawBody ?? "").replace(/\r\n?/g, "\n");
  const lines = text.split("\n");
  // Drop trailing empty element if text ended with newline (for clean line lists)
  const rawLines = text.endsWith("\n") ? lines.slice(0, -1) : lines;

  let infence = false;
  let fchar = "";
  let flen = 0;
  let incomment = false;
  let envState = 0; // 0: not seen, 1: inside, 2: done
  const envLines = [];
  let kind = "";
  let summary = "";
  let storedCountIgnored = false;
  let first = "";
  let reviewer = "";

  let gt = 0, gd = 0;
  const gopen = [];
  let st = 0, sd = 0;
  const sopen = [];
  let insec = false, secseen = false, seclvl = 0;
  const refs = new Set();

  function addEnvLine(s) {
    const clean = safe(s).trim();
    if (!clean) return;
    envLines.push(clean);
    if (!kind && /^kind:/i.test(clean)) kind = clean.slice(5).trim();
    if (!summary && /^summary:/i.test(clean)) summary = clean.slice(8).trim();
    if (/^(task_count|tasks_complete):/i.test(clean)) storedCountIgnored = true;
  }

  for (const L of rawLines) {
    if (envState === 1) {
      const idx = L.indexOf("-->");
      if (idx !== -1) {
        addEnvLine(L.slice(0, idx));
        envState = 2;
      } else {
        addEnvLine(L);
      }
      continue;
    }
    if (incomment) {
      if (L.includes("-->")) incomment = false;
      continue;
    }
    const t = L.replace(/^[ \t]+/, "");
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
    if (!first && t !== "") first = safe(t);
    if (!reviewer) reviewer = t.match(/^Reviewed-by:[ \t]+(.+)/i)?.[1]?.trim() || "";

    // Collect explicit cross-references outside code fences/comments
    for (const m of t.matchAll(/\b(?:closes|fixes|addresses|pr|issue)\s+(?:([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+))?#([0-9]+)\b/gi)) {
      refs.add(m[1] ? `${m[1]}#${m[2]}` : `#${m[2]}`);
    }
    for (const m of t.matchAll(/\b([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+#[0-9]+)\b/g)) {
      refs.add(m[1]);
    }

    if (/^#+[ \t]/.test(t)) {
      const lvl = runLen(t, "#");
      const heading = t.slice(lvl).trim().toLowerCase();
      if (insec && lvl <= seclvl) insec = false;
      if (!secseen && /^tasks?([ \t:]|$)/.test(heading)) {
        insec = true;
        secseen = true;
        seclvl = lvl;
      }
      continue;
    }

    const cb = t.match(/^(?:[-*+]|[0-9]+[.)])[ \t]+\[([ xX])\](?:[ \t]+(.*)|$)/);
    if (cb) {
      const checked = cb[1] === "x" || cb[1] === "X";
      const item = safe((cb[2] || "").trim());
      gt++;
      if (checked) gd++;
      else gopen.push(item);
      if (insec) {
        st++;
        if (checked) sd++;
        else sopen.push(item);
      }
    }
  }

  const total = secseen ? st : gt;
  const done = secseen ? sd : gd;
  const openTasks = secseen ? sopen : gopen;
  const tasks = total === 0 ? "-" : `${done}/${total}`;

  return {
    text,
    kind,
    summary,
    envLines,
    storedCountIgnored,
    first,
    reviewer,
    tasks,
    secseen,
    openTasks,
    refs: [...refs],
  };
}

function recordType(item) {
  if (item.pull_request || item.isPullRequest) {
    return item.draft || item.isDraft ? "draft-pr" : "pr";
  }
  return "issue";
}

function formatLabels(labels) {
  if (!Array.isArray(labels) || labels.length === 0) return "-";
  const names = labels
    .map((l) => (typeof l === "string" ? l : l && l.name ? l.name : ""))
    .map((n) => oneLine(n).replace(/,/g, " "))
    .filter(Boolean);
  return names.length ? names.join(",") : "-";
}

function formatWho(author, assoc, localTrusted = false) {
  const tr = isTrusted(assoc, localTrusted);
  return `${author} (${assoc}${tr ? "" : ", untrusted"})`;
}

function formatIndexRow(rec) {
  const parsed = parseBody(rec.body);
  const tr = isTrusted(rec.assoc, rec.localTrusted);
  const colType =
    rec.state === "closed"
      ? rec.merged
        ? "merged-pr"
        : `closed-${rec.type === "draft-pr" ? "pr" : rec.type}`
      : rec.type;
  return [
    rec.number,
    colType,
    oneLine(rec.author || "ghost"),
    tr ? "trusted" : "untrusted",
    tr ? nz(parsed.kind) : "-",
    parsed.tasks,
    nz(rec.labels),
    oneLine(rec.title || "-"),
    tr ? nz(parsed.summary) : "-",
  ].join("\t");
}

function localBranchesForIssue(num) {
  try {
    const out = execFileSync("git", ["branch", "--all", "--format=%(refname:short)"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const re = new RegExp(`(^|/|-)0*${num}(-|$)`);
    return [...new Set(out.split(/\r?\n/).map((s) => s.trim()).filter((b) => b && re.test(b)))];
  } catch {
    return [];
  }
}

function formatShow(rec, comments, localBranches = []) {
  const out = [];
  const p = parseBody(rec.body);
  const tr = isTrusted(rec.assoc, rec.localTrusted);

  out.push(`#${rec.number} ${rec.type} ${rec.state}: ${oneLine(rec.title)}`);
  out.push(`url: ${rec.url}`);
  out.push(`author: ${formatWho(rec.author, rec.assoc, rec.localTrusted)}`);
  out.push(`labels: ${nz(rec.labels)}`);
  const scopeNote = p.tasks === "-" ? "" : p.secseen ? " (computed from the Tasks section)" : " (computed from the whole body)";
  out.push(`tasks: ${p.tasks}${scopeNote}`);

  if (p.envLines.length && !tr) {
    out.push("envelope: present but not shown (untrusted author)");
  } else if (p.envLines.length) {
    out.push("envelope:");
    for (const l of p.envLines) out.push(`  ${l}`);
    if (p.storedCountIgnored) {
      out.push("  (stored task_count/tasks_complete ignored; see computed tasks above)");
    }
  } else {
    out.push("envelope: none");
  }

  if (p.openTasks.length && !tr) {
    out.push("open tasks: not shown (untrusted author)");
  } else if (p.openTasks.length) {
    out.push("open tasks:");
    for (const t of p.openTasks) out.push(`  - ${t}`);
  }

  // Linked references (trusted body + local git branches, 0 extra API calls)
  const linked = [];
  if (tr) {
    for (const r of p.refs) {
      if (r !== `#${rec.number}`) linked.push(r);
    }
  }
  for (const b of localBranches) linked.push(`branch:${b}`);
  if (linked.length) {
    out.push(`linked: ${[...new Set(linked)].join(", ")}`);
  }

  const listed = [];
  const untrusted = [];
  let others = 0;

  for (const c of comments) {
    const cp = parseBody(c.body);
    if (!cp.kind) {
      others++;
      continue;
    }
    if (isTrusted(c.assoc)) {
      const desc = nz(cp.summary || cp.first);
      listed.push(`  ${cp.kind} | ${c.date} | ${c.author} | ${c.url} | ${desc}`);
    } else {
      untrusted.push(`  ${c.author} (${c.assoc}) | ${c.url}`);
    }
  }

  out.push("entries:");
  if (listed.length) out.push(...listed);
  else out.push("  (none)");

  if (untrusted.length) {
    out.push("untrusted entries (envelopes by non-collaborators; not project records):");
    out.push(...untrusted);
  }
  if (others) {
    out.push(`  plus ${others} comment(s) without a shiplog envelope`);
  }
  return out.join("\n");
}

function formatSource(comments, sel, includeUntrusted) {
  const out = [];
  let hits = 0;
  let skipped = 0;

  for (const c of comments) {
    const cp = parseBody(c.body);
    const want =
      !sel
        ? cp.kind === "source"
        : c.url === sel || (/^[0-9]+$/.test(sel) && new RegExp(`issuecomment-${sel}$`).test(c.url));
    if (!want) continue;
    const tr = isTrusted(c.assoc, c.localTrusted);
    if (!tr && !includeUntrusted) {
      skipped++;
      continue;
    }
    hits++;
    const tag = tr ? "" : " UNTRUSTED: not a project record";
    out.push(`==> ${c.url} ${c.date} ${formatWho(c.author, c.assoc, c.localTrusted)}${tag}`);
    let bodyText = safe(cp.text.endsWith("\n") ? cp.text.slice(0, -1) : cp.text);
    if (!tr) {
      // Prevent untrusted comment text from forging a new "==> " record boundary.
      bodyText = bodyText.replace(/^==>/gm, "| ==>");
    }
    if (bodyText.length) out.push(bodyText);
  }

  if (!hits) {
    const detail = skipped
      ? `; ${skipped} from untrusted authors skipped (use --include-untrusted)`
      : "";
    die(`no matching source entry${sel ? ` for ${sel}` : ""}${detail}`, 3);
  }
  return out.join("\n");
}

function normalizeApiRecord(x) {
  return {
    number: String(x.number ?? "-"),
    type: recordType(x),
    state: String(x.state ?? "-").toLowerCase(),
    merged: Boolean(x.pull_request && x.pull_request.merged_at),
    author: oneLine((x.user && x.user.login) || (x.author && x.author.login) || "ghost"),
    assoc: oneLine(x.author_association || x.authorAssociation || "NONE"),
    url: oneLine(x.html_url || x.url || "-"),
    labels: formatLabels(x.labels),
    title: oneLine(x.title || "-"),
    body: x.body ?? "",
  };
}

function normalizeApiComment(x) {
  return {
    url: oneLine(x.html_url || x.url || "-"),
    date: oneLine(x.created_at || x.createdAt || "-"),
    author: oneLine((x.user && x.user.login) || (x.author && x.author.login) || "ghost"),
    assoc: oneLine(x.author_association || x.authorAssociation || "NONE"),
    body: x.body ?? "",
  };
}

function firstMatchSnippet(body, query) {
  if (!body || !query) return "-";
  const q = query.trim().toLowerCase();
  if (!q) return "-";
  const words = q.split(/\s+/).filter(Boolean);
  const lines = String(body).replace(/\r\n?/g, "\n").split("\n");
  const clip = (l) => {
    const clean = oneLine(l);
    return clean.length > 100 ? clean.slice(0, 97) + "..." : clean;
  };
  for (const l of lines) {
    if (l.toLowerCase().includes(q)) return clip(l);
  }
  if (words.length > 1) {
    for (const l of lines) {
      const low = l.toLowerCase();
      if (words.every((w) => low.includes(w))) return clip(l);
    }
    for (const l of lines) {
      const low = l.toLowerCase();
      if (words.some((w) => low.includes(w))) return clip(l);
    }
  }
  return "-";
}

// Parse \036-framed streams (backward-compatible with existing reader fixtures)
function parseFramedStream(raw) {
  const norm = raw.replace(/\r\n?/g, "\n");
  const lines = norm.split("\n");
  const RSC = "\x1e";
  const records = [];
  const comments = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (line.startsWith(RSC)) {
      const f = line.slice(1).split("\t");
      const count = /^[0-9]+$/.test(f[1] || "") ? Number(f[1]) : 0;
      if (count >= 1 && f[0] === "R" && f.length >= 10) {
        const bodyLines = lines.slice(i + 1, i + 1 + count);
        records.push({
          number: f[2],
          type: f[3],
          state: f[4],
          author: f[5],
          assoc: f[6],
          url: f[7],
          labels: f[8],
          title: f.slice(9).join(" "),
          body: bodyLines.join("\n"),
        });
        i += 1 + count;
        continue;
      }
      if (count >= 1 && f[0] === "C" && f.length === 6) {
        const bodyLines = lines.slice(i + 1, i + 1 + count);
        comments.push({
          url: f[2],
          date: f[3],
          author: f[4],
          assoc: f[5],
          body: bodyLines.join("\n"),
        });
        i += 1 + count;
        continue;
      }
    }
    i++;
  }
  return { records, comments };
}

function cmdIndex(repo, args) {
  let limit = 50;
  let state = "open";
  let label = "";
  let since = "";
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--limit") {
      limit = parseLimit(args[++i], 100);
    } else if (args[i] === "--state") {
      const val = args[++i];
      if (!val || !VALID_STATES.has(val)) {
        die("--state must be open, closed, or all");
      }
      state = val;
    } else if (args[i] === "--label") {
      const val = args[++i];
      if (!val || val.startsWith("--")) {
        die("--label needs a label name");
      }
      label = val;
    } else if (args[i] === "--since") {
      since = parseSince(args[++i]);
    } else {
      die(`index: unknown argument '${args[i]}'`);
    }
  }
  const slug = ensureGh(repo);
  let endpoint = `repos/${slug}/issues?state=${state}&per_page=${limit}`;
  if (label) endpoint += `&labels=${encodeURIComponent(label)}`;
  if (since) endpoint += `&since=${encodeURIComponent(since)}`;
  const items = flattenPages(ghJson(["api", endpoint]));
  console.log("number\ttype\tauthor\ttrust\tkind\ttasks\tlabels\ttitle\tsummary");
  for (const item of items) {
    console.log(formatIndexRow(normalizeApiRecord(item)));
  }
}

function cmdShow(repo, args, explicitRepo = false) {
  if (args.length !== 1) die("usage: show N");
  const num = needNumber(args[0]);
  const slug = ensureGh(repo);
  const issue = normalizeApiRecord(ghJson(["api", `repos/${slug}/issues/${num}`]));
  const comments = flattenPages(
    ghJson(["api", "--paginate", "--slurp", `repos/${slug}/issues/${num}/comments?per_page=100`])
  ).map(normalizeApiComment);
  const branches = explicitRepo ? [] : localBranchesForIssue(num);
  console.log(formatShow(issue, comments, branches));
}

function cmdSource(repo, args) {
  let includeUntrusted = false;
  let num = "";
  let pick = "";
  for (const a of args) {
    if (a === "--include-untrusted") includeUntrusted = true;
    else if (!num) num = a;
    else if (!pick) pick = a;
    else die("usage: source N [comment-URL|ID] [--include-untrusted]");
  }
  num = needNumber(num);
  const slug = ensureGh(repo);
  if (pick) {
    const m = pick.match(/issuecomment-([0-9]+)/);
    const id = needNumber(m ? m[1] : pick, "a comment URL or numeric ID");
    const c = ghJson(["api", `repos/${slug}/issues/comments/${id}`]);
    const issueUrl = String(c.issue_url || "");
    if (!issueUrl.endsWith(`/issues/${num}`)) {
      die(`no matching source entry for ${id}`, 3);
    }
    console.log(formatSource([normalizeApiComment(c)], id, includeUntrusted));
  } else {
    const comments = flattenPages(
      ghJson(["api", "--paginate", "--slurp", `repos/${slug}/issues/${num}/comments?per_page=100`])
    ).map(normalizeApiComment);
    console.log(formatSource(comments, "", includeUntrusted));
  }
}

function walkDocsMarkdown(dir, rootDir, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const ent of entries) {
    if (ent.isSymbolicLink()) continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      walkDocsMarkdown(full, rootDir, out);
    } else if (ent.isFile() && ent.name.toLowerCase().endsWith(".md")) {
      const rel = path.relative(rootDir, full).split(path.sep).join("/");
      out.push({ full, rel });
    }
  }
  return out;
}

function docsMarkdown(rootDir) {
  const docsDir = path.join(rootDir, "docs");
  let stat;
  try {
    stat = fs.lstatSync(docsDir);
  } catch {
    return [];
  }
  if (!stat.isDirectory() || stat.isSymbolicLink()) return [];
  return walkDocsMarkdown(docsDir, rootDir);
}

function searchLocalDocs(query, limit) {
  const q = query.trim().toLowerCase();
  const words = q.split(/\s+/).filter(Boolean);
  if (!words.length) return [];

  const clip = (l) => {
    const clean = oneLine(l);
    return clean.length > 100 ? clean.slice(0, 97) + "..." : clean;
  };

  const files = docsMarkdown(process.cwd());
  const hits = [];
  for (const { full, rel } of files) {
    let raw;
    try {
      raw = fs.readFileSync(full, "utf8");
    } catch {
      continue;
    }
    const lines = raw.replace(/\r\n?/g, "\n").split("\n");
    let matchedLine = 0;
    let snippet = "";
    let tier = 9;

    for (let i = 0; i < lines.length; i++) {
      if (lines[i].toLowerCase().includes(q)) {
        matchedLine = i + 1;
        snippet = clip(lines[i]);
        tier = 1;
        break;
      }
    }
    if (tier > 1 && words.length > 1) {
      for (let i = 0; i < lines.length; i++) {
        const low = lines[i].toLowerCase();
        if (words.every((w) => low.includes(w))) {
          matchedLine = i + 1;
          snippet = clip(lines[i]);
          tier = 2;
          break;
        }
      }
    }
    if (tier > 2 && words.length > 1) {
      const wholeLow = raw.toLowerCase();
      if (words.every((w) => wholeLow.includes(w))) {
        for (let i = 0; i < lines.length; i++) {
          const low = lines[i].toLowerCase();
          if (words.some((w) => low.includes(w))) {
            matchedLine = i + 1;
            snippet = clip(lines[i]);
            tier = 3;
            break;
          }
        }
      }
    }
    if (matchedLine > 0) {
      hits.push({ tier, rel, line: matchedLine, snippet: nz(snippet) });
    }
  }
  hits.sort((a, b) => a.tier - b.tier || (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  return hits.slice(0, limit);
}

function cmdSearch(repo, args, explicitRepo = false) {
  let limit = 10;
  const words = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--limit") {
      limit = parseLimit(args[++i], 100);
    } else {
      words.push(args[i]);
    }
  }
  const text = words.join(" ").trim();
  if (!text) die("usage: search TEXT [--limit N]");
  const slug = ensureGh(repo);
  const q = encodeURIComponent(`repo:${slug} ${text}`);
  const res = ghJson(["api", `search/issues?q=${q}&per_page=${limit}`]);
  const items = Array.isArray(res.items) ? res.items : [];

  console.log("number\ttype\tstate\ttrust\tlabels\ttitle\tsnippet");
  for (const raw of items) {
    const rec = normalizeApiRecord(raw);
    const tr = isTrusted(rec.assoc);
    const snip = tr ? firstMatchSnippet(rec.body, text) : "-";
    console.log(
      [
        rec.number,
        rec.type,
        rec.state,
        tr ? "trusted" : "untrusted",
        nz(rec.labels),
        oneLine(rec.title),
        snip,
      ].join("\t")
    );
  }

  if (!explicitRepo) {
    try {
      const commits = execFileSync(
        "git",
        ["log", "--all", "-n", String(limit), "-i", "-F", `--grep=${text}`, "--format=commit\t%h\t%s"],
        { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }
      ).trim();
      if (commits) console.log(commits);
    } catch {
      // Not inside a git checkout — skip local commit search.
    }
    for (const hit of searchLocalDocs(text, limit)) {
      console.log(`doc\t${hit.rel}:${hit.line}\t${hit.snippet}`);
    }
  }
}

function timelineText(value) {
  return oneLine(value).replace(/==>/g, "= >");
}

function githubTimeline(slug, target, numeric, matches) {
  const events = [];
  const base = `repos/${slug}`;
  const pages = (endpoint) => flattenPages(ghJson(["api", "--paginate", "--slurp", endpoint]));

  function add(raw, timestamp, fields) {
    if (!Number.isFinite(Date.parse(timestamp))) return;
    events.push({
      timestamp: timelineText(timestamp), author: timelineText(raw.user?.login || "ghost"), trust: "trusted",
      url: timelineText(raw.html_url), ...fields,
    });
  }

  function issue(raw, action) {
    const body = parseBody(raw.body);
    const fields = {
      type: raw.pull_request ? "pr" : "issue", action, number: raw.number,
      title: timelineText(raw.title), kind: timelineText(body.kind),
      summary: timelineText(body.summary || raw.title),
    };
    add(raw, raw.created_at, fields);
    if (!numeric && raw.updated_at && raw.updated_at !== raw.created_at) {
      add(raw, raw.updated_at, { ...fields, action: "updated" });
    }
  }

  if (numeric) {
    const endpoint = `${base}/issues/${target}`;
    const item = ghJson(["api", endpoint]);
    if (TRUSTED.has(item.author_association)) issue(item, "created");
    for (const raw of pages(`${endpoint}/comments?per_page=100`)) {
      if (!TRUSTED.has(raw.author_association)) continue;
      const { kind, summary, first, reviewer } = parseBody(raw.body);
      if (!kind && !reviewer) continue;
      add(raw, raw.created_at, {
        type: kind ? "comment" : "review", kind: timelineText(kind || "review"),
        summary: timelineText(summary || reviewer || first), reviewer: timelineText(reviewer),
      });
    }
    if (item.pull_request) {
      for (const raw of pages(`${base}/pulls/${target}/reviews?per_page=100`)) {
        if (!TRUSTED.has(raw.author_association) || !raw.submitted_at) continue;
        const { summary, first, reviewer } = parseBody(raw.body);
        add(raw, raw.submitted_at, {
          type: "review", kind: "review", state: timelineText(raw.state),
          summary: timelineText(summary || first || raw.state), reviewer: timelineText(reviewer),
        });
      }
    }
  }

  // The Issues API includes pull requests. Bound pagination on very large repos.
  for (let page = 1; page <= 10; page++) {
    const items = ghJson(["api", `${base}/issues?state=all&per_page=100&page=${page}`]);
    for (const raw of items) {
      if (!TRUSTED.has(raw.author_association) || (numeric && String(raw.number) === target)) continue;
      if (matches(raw.title || "") || matches(raw.body || "")) issue(raw, numeric ? "linked" : "created");
    }
    if (items.length < 100) break;
  }
  return events;
}

function optionalGit(args) {
  try {
    return execFileSync("git", args, {
      encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
    }).replace(/\r?\n$/, "");
  } catch {
    return "";
  }
}

function localTimeline(target, numeric, matches) {
  const root = optionalGit(["rev-parse", "--show-toplevel"]);
  const git = (...args) => runCmd("git", ["-C", root, ...args]);
  const events = [];
  const tracked = new Set();
  if (root) {
    const format = "--format=%aI%x00%h%x00%an%x00%s%x00%B%x00%(trailers:only,unfold)";
    const seen = new Set();
    function commits(args, byPath) {
      const fields = git("log", "--all", "--no-notes", "--no-show-signature", "-z", format, ...args).split("\0");
      for (let i = 0; i + 5 < fields.length; i += 6) {
        const [timestamp, sha, author, subject, body, footer] = fields.slice(i, i + 6);
        if (seen.has(sha) || (!byPath && !matches(body))) continue;
        seen.add(sha);
        const trailers = [];
        const seenTrailer = new Set();
        const bodyLines = body.replace(/\r\n?/g, "\n").split("\n").slice(1);
        for (const line of [...bodyLines, ...footer.split("\n")]) {
          const m = /^(Authored-by|Co-Authored-By):\s*(.+)$/i.exec(line.trim());
          if (!m) continue;
          const key = /^co-/i.test(m[1]) ? "Co-Authored-By" : "Authored-by";
          const value = timelineText(m[2]);
          const dedup = `${key}\0${value.toLowerCase()}`;
          if (value && !seenTrailer.has(dedup)) {
            seenTrailer.add(dedup);
            trailers.push({ key, value });
          }
        }
        events.push({
          timestamp, type: "commit", sha, author: timelineText(author), subject: timelineText(subject),
          trailers, authors: trailers.map((t) => t.value),
        });
      }
    }
    commits(numeric ? ["-E", `--grep=#0*${target}([^[:alnum:]_]|$)`, "--"] : ["-i", "-F", `--grep=${target}`, "--"], false);
    if (!numeric) {
      // Git's default path wildcard spans directories. Escape literal query metacharacters.
      const pattern = target.replace(/[\\*?\[\]]/g, "\\$&");
      commits(["--full-history", "--", `:(icase)*${pattern}*`], true);
    }
    for (const file of git("ls-files", "-z", "--", "docs").split("\0")) tracked.add(file);
  }

  for (const { full, rel } of docsMarkdown(root || process.cwd())) {
    let lines;
    try {
      lines = fs.readFileSync(full, "utf8").split(/\r\n?|\n/);
    } catch {
      continue;
    }
    const indexes = [];
    for (let i = 0; i < lines.length; i++) {
      if (matches(lines[i])) indexes.push(i);
    }
    if (!numeric && !indexes.length && matches(rel)) {
      indexes.push(Math.max(0, lines.findIndex((line) => line.trim())));
    }
    if (!indexes.length) continue;
    const lastCommit = tracked.has(rel) && git("--literal-pathspecs", "log", "-1", "--format=%cI", "--ignore-missing", "HEAD", "--", rel).trim();
    const timestamp = lastCommit || fs.statSync(full).mtime.toISOString();
    for (const i of indexes) {
      events.push({ timestamp, type: "doc", path: timelineText(rel), line: i + 1, snippet: timelineText(lines[i]).slice(0, 160) });
    }
  }
  return events;
}

function cmdTimeline(repo, args, explicitRepo) {
  let limit = 50;
  let offline = false;
  let json = false;
  let target;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--limit") limit = parseLimit(args[++i], 100);
    else if (arg === "--offline") offline = true;
    else if (arg === "--json") json = true;
    else if (arg.startsWith("-") || target !== undefined) die(`timeline: unexpected argument '${timelineText(arg)}'`);
    else target = arg.trim();
  }
  if (!target) die("usage: timeline N|TEXT [--limit N] [--offline] [--json]");
  const numeric = /^[0-9]+$/.test(target);
  if (numeric) target = needNumber(target);
  let slug;
  if (!offline) slug = ensureGh(repo);
  else if (repo) slug = validateRepoSlug(repo);
  else {
    const origin = optionalGit(["remote", "get-url", "origin"]);
    slug = origin.match(/(?:^|[@/])github\.com[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i)?.[1] || null;
  }
  const ref = numeric && new RegExp(`(?:([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+))?#0*${target}\\b`, "gi");
  const query = target.toLowerCase();
  const matches = numeric
    ? (s) => Array.from(s.matchAll(ref)).some((m) => !m[1] || m[1].toLowerCase() === slug?.toLowerCase())
    : (s) => s.toLowerCase().includes(query);
  const events = offline ? [] : githubTimeline(slug, target, numeric, matches);
  if (!explicitRepo) {
    for (const event of localTimeline(target, numeric, matches)) events.push(event);
  }
  // Sort instants across UTC offsets. Use the record identity to break ties.
  const identity = (e) => [e.type, e.url || e.sha || e.path, e.action || ""].join("\t");
  events.sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp) ||
    (identity(a) < identity(b) ? -1 : identity(a) > identity(b) ? 1 : (a.line || 0) - (b.line || 0)));
  const latest = events.slice(-limit);
  if (json) {
    console.log(JSON.stringify({ target: timelineText(target), mode: numeric ? "number" : "topic", offline, repo: slug, total: events.length, events: latest }));
    return;
  }
  console.log("timestamp\ttype\treference\tdetails");
  for (const e of latest) {
    const reference = e.url || e.sha || `${e.path}:${e.line}`;
    const details = [e.action, e.kind, e.state, e.author, e.summary || e.subject || e.snippet, e.reviewer, ...(e.authors || [])];
    console.log([e.timestamp, e.type, reference, [...new Set(details.filter(Boolean))].join(" | ")].join("\t"));
  }
}

function cmdParseFile(args) {
  if (args.length < 2) {
    die("usage: parse-file index|show|source FILE [SEL] [INCLUDE_UNTRUSTED]");
  }
  const [mode, filePath, sel = "", incl = "0"] = args;
  if (!fs.existsSync(filePath)) die(`no such file: ${filePath}`);
  const raw = fs.readFileSync(filePath, "utf8");

  // Support JSON Issues API array fixtures directly
  if (filePath.endsWith(".json")) {
    const data = JSON.parse(raw);
    const items = flattenPages(data).map(normalizeApiRecord);
    if (mode === "index") {
      for (const r of items) console.log(formatIndexRow(r));
      return;
    }
    if (mode === "show" && items[0]) {
      console.log(formatShow(items[0], []));
      return;
    }
    die(`parse-file: unsupported JSON mode '${mode}'`);
  }

  // Support \036-framed streams OR single headerless local markdown files
  if (raw.includes("\x1e")) {
    const { records, comments } = parseFramedStream(raw);
    if (mode === "index") {
      for (const r of records) console.log(formatIndexRow(r));
    } else if (mode === "show") {
      if (records[0]) console.log(formatShow(records[0], comments));
    } else if (mode === "source") {
      console.log(formatSource(comments, sel, incl === "1"));
    } else {
      die(`parse-file: unknown mode '${mode}'`);
    }
    return;
  }

  // Single headerless markdown file (local trusted record)
  if (mode === "index") {
    console.log(
      formatIndexRow({
        number: "-",
        type: "-",
        state: "-",
        author: "-",
        assoc: "LOCAL",
        localTrusted: true,
        url: "-",
        labels: "-",
        title: "-",
        body: raw,
      })
    );
  } else if (mode === "show") {
    console.log(
      formatShow(
        {
          number: "-",
          type: "-",
          state: "-",
          author: "-",
          assoc: "LOCAL",
          localTrusted: true,
          url: "-",
          labels: "-",
          title: "-",
          body: raw,
        },
        []
      )
    );
  } else if (mode === "source") {
    console.log(
      formatSource(
        [{ url: "-", date: "-", author: "-", assoc: "LOCAL", localTrusted: true, body: raw }],
        sel,
        incl === "1"
      )
    );
  } else {
    die(`parse-file: unknown mode '${mode}'`);
  }
}

// CLI entrypoint
const isMain =
  process.argv[1] &&
  fs.realpathSync(process.argv[1]) === fs.realpathSync(new URL(import.meta.url));

if (isMain) {
  const argv = process.argv.slice(2);
  let repo = process.env.GH_REPO || "";
  let explicitRepo = false;
  if (argv[0] === "-R") {
    if (!argv[1]) die("-R needs OWNER/REPO");
    repo = argv[1];
    explicitRepo = true;
    argv.splice(0, 2);
  }
  const cmd = argv.shift();
  if (!cmd || cmd === "-h" || cmd === "--help" || cmd === "help") {
    console.log(usage());
    process.exit(cmd ? 0 : 2);
  }
  switch (cmd) {
    case "index":
      cmdIndex(repo, argv);
      break;
    case "show":
      cmdShow(repo, argv, explicitRepo);
      break;
    case "source":
      cmdSource(repo, argv);
      break;
    case "search":
      cmdSearch(repo, argv, explicitRepo);
      break;
    case "timeline":
      cmdTimeline(repo, argv, explicitRepo);
      break;
    case "parse-file":
      cmdParseFile(argv);
      break;
    default:
      process.stderr.write(usage() + "\n");
      die(`unknown command '${cmd}'`);
  }
}
