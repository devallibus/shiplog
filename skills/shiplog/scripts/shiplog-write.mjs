#!/usr/bin/env node
// shiplog-write.mjs - atomic, cross-platform, shell-safe writer for shiplog records.
//
// Zero external dependencies (Node.js 18+, authenticated `gh`).
// Runs identically on Windows PowerShell, macOS, and Linux — writes payloads via
// OS temp JSON files so backticks, quotes, $vars, and multiline text stay literal.
//
// Commands:
//   source  N --speaker user|mixed --summary TEXT (--body-file FILE | --stdin)
//             [--source-ref TEXT] [--recorded-by TEXT] [--coverage TEXT] [--corrects URL] [--json]
//   decide  N --title TEXT --decision TEXT --source-url URL
//             [--status accepted|locked|proposed|retired|superseded] [--summary TEXT] [--json]
//   state   N --summary TEXT (--body-file FILE | --stdin) [--json]
//   capture N --speaker user|mixed --summary TEXT (--body-file FILE | --stdin)
//             [--title TEXT --decision TEXT [--status STATUS] [--state-summary TEXT]]
//             [--source-ref TEXT] [--recorded-by TEXT] [--coverage TEXT] [--corrects URL] [--json]
//   open    --title TEXT --summary TEXT [--goal TEXT] [--task TEXT ...] [--next-action TEXT] [--label L1,L2]
//             [--speaker user|mixed (--body-file FILE | --stdin) [--source-ref TEXT] [--recorded-by TEXT] [--coverage TEXT]]
//             [--decision-title TEXT --decision TEXT [--status STATUS]]
//             [--dedupe-query TEXT | --no-dedupe] [--json]       (exit 4 = trusted duplicate found)
//   note    N --kind decision|handoff --summary TEXT (--body-file FILE | --stdin) [--json]

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const REPO_SLUG_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const VALID_SPEAKERS = new Set(["user", "mixed"]);
const VALID_DECISION_STATUSES = new Set(["accepted", "locked", "proposed", "retired", "superseded"]);
const VALID_NOTE_KINDS = new Set(["decision", "handoff"]);
const TRUSTED_ASSOCIATIONS = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
const EXIT_DUPLICATE = 4;

function usage() {
  return `usage: node shiplog-write.mjs [-R OWNER/REPO] <command> [options]

  source N --speaker user|mixed --summary TEXT (--body-file FILE | --stdin)
         [--source-ref TEXT] [--recorded-by TEXT] [--coverage TEXT] [--corrects URL] [--json]
         Post a verbatim \`kind: source\` comment via temp file and return its html_url.

  decide N --title TEXT --decision TEXT --source-url URL
         [--status accepted|locked|proposed|retired|superseded] [--summary TEXT] [--json]
         Atomically update or create the Decisions table in issue #N's \`kind: state\` body.

  state N --summary TEXT (--body-file FILE | --stdin) [--json]
         Safely update issue #N's \`kind: state\` body while normalizing its envelope.

  capture N --speaker user|mixed --summary TEXT (--body-file FILE | --stdin)
         [--title TEXT --decision TEXT [--status STATUS] [--state-summary TEXT]]
         [--source-ref TEXT] [--recorded-by TEXT] [--coverage TEXT] [--corrects URL] [--json]
         Atomic combo: post \`kind: source\`, capture its html_url, and optionally record a decision.

  open --title TEXT --summary TEXT [--goal TEXT] [--task TEXT ...] [--next-action TEXT] [--label L1,L2]
         [--speaker user|mixed (--body-file FILE | --stdin) [--source-ref TEXT] [--recorded-by TEXT] [--coverage TEXT]]
         [--decision-title TEXT --decision TEXT [--status STATUS]]
         [--dedupe-query TEXT | --no-dedupe] [--json]
         File a new tracking issue with a \`kind: state\` body. Unless --no-dedupe, first look for an open
         issue by a trusted author (OWNER/MEMBER/COLLABORATOR; PRs ignored) and exit 4 with
         {matched_existing,repo,issue,html_url,title} instead of filing a duplicate. With --speaker and
         input, also posts the initial \`kind: source\` comment and links it (and the decision) in the body.

  note N --kind decision|handoff --summary TEXT (--body-file FILE | --stdin) [--json]
         Post an enveloped decision or handoff comment (any leading envelope in the input is replaced).`;
}

let dieHint = "";

function die(msg, code = 2) {
  process.stderr.write(`shiplog-write: ${msg}${dieHint}\n`);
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

function safeEnvValue(s) {
  return oneLine(s).replace(/-->/g, "-- >");
}

function escapeTableCell(s) {
  return oneLine(s).replace(/\|/g, "\\|");
}

function needNumber(val, label = "an issue number") {
  if (!val || !/^[0-9]+$/.test(val)) {
    die(`expected ${label}, got '${val ?? ""}'`);
  }
  return val.replace(/^0+(?=[0-9])/, "");
}

function validateRepoSlug(slug, label = "repository slug") {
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

function validateSourceUrl(url) {
  const s = String(url ?? "").trim();
  if (!s) die("missing --source-url");
  if (/^https?:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/(?:issues|pull)\/[0-9]+(?:#issuecomment-[0-9]+)?$/.test(s)) {
    return s;
  }
  if (/^#issuecomment-[0-9]+$/.test(s)) return s;
  if (/^docs\/[A-Za-z0-9_./-]+$/.test(s) && !s.includes("..")) return s;
  die(`invalid --source-url '${s}'; expected GitHub issue/comment URL, #issuecomment-ID, or docs/... path`);
}

function ghExec(args) {
  if (process.env.SHIPLOG_GH_STUB) {
    return [process.execPath, [process.env.SHIPLOG_GH_STUB, ...args]];
  }
  return ["gh", args];
}

function tryRunCmd(bin, args) {
  try {
    const stdout = execFileSync(bin, args, {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { ok: true, stdout };
  } catch (err) {
    if (err && err.code === "ENOENT") {
      return { ok: false, error: `${bin} not found on PATH` };
    }
    const stderr = (err && err.stderr ? String(err.stderr).trim() : "") || (err && err.message) || "command failed";
    return { ok: false, error: `${bin} ${args.slice(0, 4).join(" ")} failed: ${stderr}` };
  }
}

function runCmd(bin, args) {
  const res = tryRunCmd(bin, args);
  if (!res.ok) die(res.error);
  return res.stdout;
}

function ensureGh(repoFlag) {
  const candidate = repoFlag || process.env.GH_REPO || "";
  if (candidate) validateRepoSlug(candidate, "repository slug");
  if (!process.env.GH_TOKEN && !process.env.GITHUB_TOKEN) {
    try {
      const [bin, argv] = ghExec(["auth", "token"]);
      execFileSync(bin, argv, { stdio: "ignore" });
    } catch {
      die("gh is not authenticated; run: gh auth login");
    }
  }
  if (candidate) return validateRepoSlug(candidate, "repository slug");
  const [bin, argv] = ghExec(["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"]);
  const out = runCmd(bin, argv).trim();
  if (!out || !out.includes("/")) {
    die("could not resolve GitHub repository; run inside a repo or pass -R OWNER/REPO");
  }
  return validateRepoSlug(out, "repository slug");
}

function ghApiJson(method, endpoint, payloadObj = null) {
  if (payloadObj === null) {
    const [bin, argv] = ghExec(["api", endpoint]);
    const raw = runCmd(bin, argv).trim();
    return raw ? JSON.parse(raw) : {};
  }
  const tmpFile = path.join(os.tmpdir(), `shiplog-write-${crypto.randomBytes(8).toString("hex")}.json`);
  let res;
  try {
    fs.writeFileSync(tmpFile, JSON.stringify(payloadObj), { encoding: "utf8", mode: 0o600 });
    const [bin, argv] = ghExec(["api", "-X", method, endpoint, "--input", tmpFile]);
    res = tryRunCmd(bin, argv);
  } finally {
    try {
      fs.rmSync(tmpFile, { force: true });
    } catch {
      // ignore temp cleanup failure
    }
  }
  if (!res.ok) die(res.error);
  const raw = res.stdout.trim();
  return raw ? JSON.parse(raw) : {};
}

function readInputBody(flags) {
  const hasFile = Boolean(flags["body-file"]);
  const hasStdin = Boolean(flags.stdin);
  if (hasFile && hasStdin) die("pass either --body-file FILE or --stdin, not both");
  if (!hasFile && !hasStdin) die("missing input: pass --body-file FILE or --stdin");
  let raw;
  if (hasFile) {
    const p = flags["body-file"];
    if (!fs.existsSync(p)) die(`no such file: ${p}`);
    raw = fs.readFileSync(p, "utf8");
  } else {
    raw = fs.readFileSync(0, "utf8");
  }
  const normalized = safe(raw).replace(/\r\n?/g, "\n");
  if (!normalized.trim()) die("input body is empty");
  return normalized;
}

function fenceForText(text) {
  let maxRun = 0;
  for (const m of text.matchAll(/`+/g)) {
    if (m[0].length > maxRun) maxRun = m[0].length;
  }
  return "`".repeat(Math.max(3, maxRun + 1));
}

export function buildSourceBody({ speaker, summary, verbatimText, sourceRef, recordedBy, coverage, corrects }) {
  const norm = verbatimText.replace(/\r\n?/g, "\n");
  const trimmedStart = norm.replace(/^\s+/, "");
  // If caller already passed a complete shiplog source document, keep it verbatim.
  if (/^<!--[ \t]*shiplog:(?:(?!-->)[\s\S])*?\bkind:[ \t]*source\b/i.test(trimmedStart)) {
    return norm.endsWith("\n") ? norm : `${norm}\n`;
  }
  const fence = fenceForText(norm);
  const bodyContent = norm.endsWith("\n") ? norm.slice(0, -1) : norm;
  const lines = [
    "<!-- shiplog:",
    "kind: source",
    `summary: ${safeEnvValue(summary)}`,
    "-->",
    "",
    `Source: ${oneLine(sourceRef || "session capture via shiplog-write")}`,
    `Recorded by: ${oneLine(recordedBy || "assistant in current session")}`,
    `Coverage: ${oneLine(coverage || "verbatim capture of selected discussion")}`,
  ];
  if (corrects) {
    lines.push(`Corrects: ${oneLine(corrects)}`);
  }
  lines.push(
    "",
    "### Message 1",
    `Speaker: ${speaker}`,
    "",
    `${fence}text`,
    bodyContent,
    fence,
    ""
  );
  return lines.join("\n");
}

function runLen(str, ch) {
  let n = 0;
  while (n < str.length && str[n] === ch) n++;
  return n;
}

export function normalizeStateEnvelope(rawBody, summary) {
  const norm = String(rawBody ?? "").replace(/\r\n?/g, "\n");
  const lines = norm.endsWith("\n") ? norm.slice(0, -1).split("\n") : norm.split("\n");
  const cleanSummary = summary ? safeEnvValue(summary) : "";

  let infence = false;
  let fchar = "";
  let flen = 0;
  let incomment = false;
  let envStart = -1;
  let envEnd = -1;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    if (envStart !== -1 && envEnd === -1) {
      if (raw.includes("-->")) {
        envEnd = i;
        break;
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
    if (/^<!--[ \t]*shiplog:/.test(t)) {
      envStart = i;
      if (t.includes("-->")) {
        envEnd = i;
        break;
      }
      continue;
    }
    if (t.startsWith("<!--")) {
      if (!t.slice(4).includes("-->")) incomment = true;
      continue;
    }
    if (t !== "") break; // First body content reached before any envelope
  }

  if (envStart === -1 || envEnd === -1) {
    const envBlock = [
      "<!-- shiplog:",
      "kind: state",
      `summary: ${cleanSummary || "Current tracking summary."}`,
      "-->",
    ];
    const bodyRest = norm.trim().length > 0 ? `\n\n${norm.replace(/^\n+/, "")}` : "\n";
    const joined = `${envBlock.join("\n")}${bodyRest}`;
    return joined.endsWith("\n") ? joined : `${joined}\n`;
  }

  // Parse existing envelope key/values (handles both single-line and multiline envelopes)
  const envChunk = lines.slice(envStart, envEnd + 1).join("\n");
  const inner = envChunk
    .replace(/^[\s]*<!--[ \t]*shiplog:/, "")
    .replace(/-->[\s]*$/, "");
  const extraLines = [];
  let existingSummary = "";

  for (const part of inner.split("\n")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    if (/^kind:/i.test(trimmed)) continue;
    if (/^summary:/i.test(trimmed)) {
      existingSummary = trimmed.slice(8).trim();
      continue;
    }
    extraLines.push(trimmed);
  }

  const finalSummary = cleanSummary || existingSummary || "Current tracking summary.";
  const rebuilt = ["<!-- shiplog:", "kind: state", `summary: ${safeEnvValue(finalSummary)}`, ...extraLines, "-->"];
  const before = lines.slice(0, envStart);
  const after = lines.slice(envEnd + 1);
  const out = [...before, ...rebuilt, ...after].join("\n");
  return out.endsWith("\n") ? out : `${out}\n`;
}

export function upsertDecisionInStateBody(rawBody, { title, decision, sourceUrl, status = "accepted", summary = "" }) {
  const withEnv = normalizeStateEnvelope(rawBody, summary);
  const lines = withEnv.endsWith("\n") ? withEnv.slice(0, -1).split("\n") : withEnv.split("\n");

  const srcLink = sourceUrl.startsWith("docs/") ? `\`${sourceUrl}\`` : `[source](${sourceUrl})`;
  const newRow = `| ${escapeTableCell(title)} | ${escapeTableCell(decision)} | ${status} | ${srcLink} |`;

  // Scan top-level headings outside fences/comments
  let infence = false;
  let fchar = "";
  let flen = 0;
  let incomment = false;

  let decHeadingIdx = -1;
  let decSectionEnd = lines.length;
  let insertBeforeIdx = -1;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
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
    if (t.startsWith("<!--")) {
      if (!t.slice(4).includes("-->")) incomment = true;
      continue;
    }
    if (/^##[ \t]+/.test(t)) {
      const heading = t.replace(/^##[ \t]+/, "").trim().toLowerCase();
      if (decHeadingIdx !== -1 && decSectionEnd === lines.length) {
        decSectionEnd = i;
      }
      if (decHeadingIdx === -1 && (heading === "current decisions" || heading === "decisions")) {
        decHeadingIdx = i;
      }
      if (
        insertBeforeIdx === -1 &&
        (heading === "tasks" || heading === "checks and limits" || heading === "checks" || heading === "next action" || heading === "source")
      ) {
        insertBeforeIdx = i;
      }
    }
  }

  // Case 1: Decisions section already exists
  if (decHeadingIdx !== -1) {
    // Check for duplicate exact row inside section
    for (let i = decHeadingIdx + 1; i < decSectionEnd; i++) {
      if (lines[i].trim() === newRow) {
        return { body: `${lines.join("\n")}\n`, added: false, row: newRow };
      }
    }
    // Find existing Markdown table inside the Decisions section
    let lastTableRow = -1;
    let sawSep = false;
    for (let i = decHeadingIdx + 1; i < decSectionEnd; i++) {
      const tr = lines[i].trim();
      if (tr.startsWith("|")) {
        if (/^\|[\s:|-]+\|?$/.test(tr) && tr.includes("---")) sawSep = true;
        if (sawSep) lastTableRow = i;
      }
    }

    if (lastTableRow !== -1) {
      lines.splice(lastTableRow + 1, 0, newRow);
      return { body: `${lines.join("\n")}\n`, added: true, row: newRow };
    }

    // Section exists without a table yet (e.g. legacy bullets or empty) — preserve existing content and append table
    let insertAt = decSectionEnd;
    while (insertAt > decHeadingIdx + 1 && lines[insertAt - 1].trim() === "") {
      insertAt--;
    }
    const tableLines = [
      ...(insertAt > decHeadingIdx + 1 ? [""] : []),
      "| Title | Decision | Status | Source |",
      "|---|---|---|---|",
      newRow,
    ];
    lines.splice(insertAt, 0, ...tableLines);
    return { body: `${lines.join("\n")}\n`, added: true, row: newRow };
  }

  // Case 2: No Decisions section yet — create `## Current decisions` cleanly
  const sectionBlock = [
    "## Current decisions",
    "",
    "| Title | Decision | Status | Source |",
    "|---|---|---|---|",
    newRow,
    "",
  ];
  if (insertBeforeIdx !== -1) {
    lines.splice(insertBeforeIdx, 0, ...sectionBlock);
  } else {
    while (lines.length > 0 && lines[lines.length - 1].trim() === "") lines.pop();
    if (lines.length > 0) lines.push("");
    lines.push(...sectionBlock.slice(0, -1));
  }
  return { body: `${lines.join("\n")}\n`, added: true, row: newRow };
}

function parseFlags(cmd, args) {
  const sourceValues = ["speaker", "summary", "body-file", "source-ref", "recorded-by", "coverage"];
  const specs = {
    source: {
      value: new Set(["R", ...sourceValues, "corrects"]),
      bool: new Set(["stdin", "json"]),
    },
    decide: {
      value: new Set(["R", "title", "decision", "source-url", "status", "summary"]),
      bool: new Set(["json"]),
    },
    state: {
      value: new Set(["R", "summary", "body-file"]),
      bool: new Set(["stdin", "json"]),
    },
    capture: {
      value: new Set(["R", ...sourceValues, "corrects", "title", "decision", "status", "state-summary"]),
      bool: new Set(["stdin", "json"]),
    },
    open: {
      value: new Set([
        "R",
        ...sourceValues,
        "title",
        "goal",
        "next-action",
        "decision-title",
        "decision",
        "status",
        "dedupe-query",
      ]),
      multi: new Set(["task", "label"]),
      bool: new Set(["stdin", "json", "no-dedupe"]),
      positional: 0,
    },
    note: {
      value: new Set(["R", "kind", "summary", "body-file"]),
      bool: new Set(["stdin", "json"]),
    },
  };
  const spec = specs[cmd];
  const multi = spec.multi || new Set();
  const flags = {};
  const positional = [];

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "-R") {
      if (i + 1 >= args.length || args[i + 1].startsWith("-")) die("missing value for -R");
      flags.R = args[++i];
      continue;
    }
    if (a.startsWith("--")) {
      const key = a.slice(2);
      if (spec.bool.has(key)) {
        flags[key] = true;
      } else if (spec.value.has(key) || multi.has(key)) {
        if (i + 1 >= args.length || args[i + 1].startsWith("--")) {
          die(`missing value for --${key}`);
        }
        const val = args[++i];
        if (multi.has(key)) {
          (flags[key] = flags[key] || []).push(val);
        } else {
          flags[key] = val;
        }
      } else {
        die(`unknown flag '--${key}' for '${cmd}'`);
      }
    } else {
      positional.push(a);
    }
  }
  const wanted = spec.positional ?? 1;
  if (positional.length !== wanted) {
    die(wanted === 0 ? `${cmd} takes no positional arguments (got ${positional.length})` : `${cmd} expects exactly one issue number (got ${positional.length})`);
  }
  return { issueNum: wanted ? needNumber(positional[0]) : null, flags };
}

function postSourceComment(slug, issueNum, flags, preReadText = null) {
  const speaker = String(flags.speaker || "").trim().toLowerCase();
  if (!VALID_SPEAKERS.has(speaker)) {
    die("--speaker must be 'user' or 'mixed'");
  }
  const summary = oneLine(flags.summary || "");
  if (!summary) die("missing --summary");
  const verbatimText = preReadText ?? readInputBody(flags);
  const commentBody = buildSourceBody({
    speaker,
    summary,
    verbatimText,
    sourceRef: flags["source-ref"],
    recordedBy: flags["recorded-by"],
    coverage: flags.coverage,
    corrects: flags.corrects,
  });
  const res = ghApiJson("POST", `repos/${slug}/issues/${issueNum}/comments`, { body: commentBody });
  const htmlUrl = String(res.html_url || "").trim();
  if (!htmlUrl) die("GitHub API did not return html_url for posted comment", 1);
  return { commentId: res.id ?? null, htmlUrl };
}

function validateDecisionInputs({ title, decision, status }) {
  const cleanTitle = oneLine(title || "");
  const cleanDecision = oneLine(decision || "");
  if (!cleanTitle) die("missing --title");
  if (!cleanDecision) die("missing --decision");
  const cleanStatus = String(status || "accepted").trim().toLowerCase();
  if (!VALID_DECISION_STATUSES.has(cleanStatus)) {
    die(`invalid --status '${cleanStatus}'; expected accepted, locked, proposed, retired, or superseded`);
  }
  return { cleanTitle, cleanDecision, cleanStatus };
}

function patchDecisionOnIssue(slug, issueNum, { title, decision, sourceUrl, status, summary }) {
  const { cleanTitle, cleanDecision, cleanStatus } = validateDecisionInputs({ title, decision, status });
  const validUrl = validateSourceUrl(sourceUrl);
  const issue = ghApiJson("GET", `repos/${slug}/issues/${issueNum}`);
  const { body: nextBody, added, row } = upsertDecisionInStateBody(issue.body || "", {
    title: cleanTitle,
    decision: cleanDecision,
    sourceUrl: validUrl,
    status: cleanStatus,
    summary: summary || "",
  });
  const updated = ghApiJson("PATCH", `repos/${slug}/issues/${issueNum}`, { body: nextBody });
  return { issueUrl: String(updated.html_url || issue.html_url || ""), added, row };
}

function cmdSource(globalRepo, args) {
  const { issueNum, flags } = parseFlags("source", args);
  const slug = ensureGh(flags.R || globalRepo);
  const { commentId, htmlUrl } = postSourceComment(slug, issueNum, flags);
  if (flags.json) {
    console.log(JSON.stringify({ repo: slug, issue: Number(issueNum), kind: "source", commentId, html_url: htmlUrl }));
  } else {
    console.log(htmlUrl);
  }
}

function cmdDecide(globalRepo, args) {
  const { issueNum, flags } = parseFlags("decide", args);
  const slug = ensureGh(flags.R || globalRepo);
  const { issueUrl, added, row } = patchDecisionOnIssue(slug, issueNum, {
    title: flags.title,
    decision: flags.decision,
    sourceUrl: flags["source-url"],
    status: flags.status || "accepted",
    summary: flags.summary || "",
  });
  if (flags.json) {
    console.log(JSON.stringify({ repo: slug, issue: Number(issueNum), html_url: issueUrl, added, row }));
  } else {
    console.log(issueUrl);
  }
}

function cmdState(globalRepo, args) {
  const { issueNum, flags } = parseFlags("state", args);
  const summary = oneLine(flags.summary || "");
  if (!summary) die("missing --summary");
  const slug = ensureGh(flags.R || globalRepo);
  const rawBody = readInputBody(flags);
  const nextBody = normalizeStateEnvelope(rawBody, summary);
  const updated = ghApiJson("PATCH", `repos/${slug}/issues/${issueNum}`, { body: nextBody });
  const issueUrl = String(updated.html_url || "");
  if (flags.json) {
    console.log(JSON.stringify({ repo: slug, issue: Number(issueNum), kind: "state", html_url: issueUrl }));
  } else {
    console.log(issueUrl);
  }
}

function cmdCapture(globalRepo, args) {
  const { issueNum, flags } = parseFlags("capture", args);
  const hasTitle = flags.title !== undefined;
  const hasDecision = flags.decision !== undefined;
  if (hasTitle !== hasDecision) {
    die("capture requires both --title and --decision when recording a decision");
  }
  let validatedDecision = null;
  if (hasTitle && hasDecision) {
    validatedDecision = validateDecisionInputs({
      title: flags.title,
      decision: flags.decision,
      status: flags.status || "accepted",
    });
  }
  const slug = ensureGh(flags.R || globalRepo);
  const { commentId, htmlUrl } = postSourceComment(slug, issueNum, flags);

  let decisionResult = null;
  if (validatedDecision) {
    decisionResult = patchDecisionOnIssue(slug, issueNum, {
      title: validatedDecision.cleanTitle,
      decision: validatedDecision.cleanDecision,
      sourceUrl: htmlUrl,
      status: validatedDecision.cleanStatus,
      summary: flags["state-summary"] || "",
    });
  }

  if (flags.json) {
    console.log(
      JSON.stringify({
        repo: slug,
        issue: Number(issueNum),
        commentId,
        source_url: htmlUrl,
        decision_recorded: Boolean(decisionResult),
        issue_url: decisionResult ? decisionResult.issueUrl : null,
      })
    );
  } else {
    console.log(`source: ${htmlUrl}`);
    if (decisionResult) {
      console.log(`state:  ${decisionResult.issueUrl}`);
    }
  }
}

function buildEnvelope(kind, summary) {
  return `<!-- shiplog:\nkind: ${kind}\nsummary: ${safeEnvValue(summary)}\n-->`;
}

// Remove every leading shiplog envelope (any kind) so callers can re-wrap the text cleanly.
export function stripLeadingEnvelopes(raw) {
  let text = String(raw ?? "").replace(/\r\n?/g, "\n");
  for (;;) {
    const m = text.match(/^\s*<!--[ \t]*shiplog:[\s\S]*?-->[ \t]*(?:\n|$)/i);
    if (!m) break;
    text = text.slice(m[0].length);
  }
  return text.replace(/^\n+/, "").replace(/\s+$/, "");
}

export function buildNoteBody({ kind, summary, text }) {
  return `${buildEnvelope(kind, summary)}\n\n${stripLeadingEnvelopes(text)}\n`;
}

export function buildOpenBody({ summary, goal, tasks = [], nextAction = "", sourceUrl = "", decision = null }) {
  const lines = [buildEnvelope("state", summary), "", "## Goal", oneLine(goal || summary), ""];
  if (tasks.length > 0) {
    lines.push("## Tasks");
    tasks.forEach((t, i) => {
      const clean = oneLine(t).replace(/^[-*+]\s*\[[ xX]\]\s*/, "");
      lines.push(`- [ ] ${/^T[0-9]+\b/.test(clean) ? clean : `T${i + 1}: ${clean}`}`);
    });
    lines.push("");
  }
  if (nextAction) lines.push("## Next action", oneLine(nextAction), "");
  if (sourceUrl) lines.push("## Source", `- [source](${sourceUrl})`, "");
  let body = `${lines.join("\n").replace(/\n+$/, "")}\n`;
  if (decision && sourceUrl) {
    body = upsertDecisionInStateBody(body, {
      title: decision.title,
      decision: decision.decision,
      sourceUrl,
      status: decision.status,
    }).body;
  }
  return body;
}

function normalizeTitle(s) {
  return String(s ?? "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

// Trusted-only duplicate matching: only open issues (not PRs) from OWNER/MEMBER/COLLABORATOR count.
export function findTrustedDuplicate(items, { title, query }) {
  const wantTitle = normalizeTitle(title);
  const wantQuery = normalizeTitle(query || "");
  const queryTokens = wantQuery ? wantQuery.split(" ") : [];
  for (const it of Array.isArray(items) ? items : []) {
    if (!it || it.pull_request || (it.state && it.state !== "open")) continue;
    if (!TRUSTED_ASSOCIATIONS.has(String(it.author_association || "").toUpperCase())) continue;
    const have = normalizeTitle(it.title);
    if (!have) continue;
    if (wantQuery) {
      const haveTokens = new Set(have.split(" "));
      if (have.includes(wantQuery) || queryTokens.every((t) => haveTokens.has(t))) return it;
    } else if (have === wantTitle) {
      return it;
    } else {
      const [short, long] = have.length <= wantTitle.length ? [have, wantTitle] : [wantTitle, have];
      if (short.split(" ").length >= 3 && ` ${long} `.includes(` ${short} `)) return it;
    }
  }
  return null;
}

function listOpenIssues(slug) {
  const all = [];
  for (let page = 1; page <= 3; page++) {
    const batch = ghApiJson("GET", `repos/${slug}/issues?state=open&per_page=100&page=${page}`);
    if (!Array.isArray(batch)) break;
    all.push(...batch);
    if (batch.length < 100) break;
  }
  return all;
}

function cmdOpen(globalRepo, args) {
  const { flags } = parseFlags("open", args);
  const title = oneLine(flags.title || "");
  const summary = oneLine(flags.summary || "");
  if (!title) die("missing --title");
  if (title.length > 256) die("--title is longer than 256 characters");
  if (!summary) die("missing --summary");
  if (flags["no-dedupe"] && flags["dedupe-query"] !== undefined) {
    die("pass either --dedupe-query TEXT or --no-dedupe, not both");
  }
  if (flags["dedupe-query"] !== undefined && !normalizeTitle(flags["dedupe-query"])) {
    die("--dedupe-query has no searchable words");
  }
  const labels = [
    ...new Set(
      (flags.label || [])
        .flatMap((l) => String(l).split(","))
        .map((l) => oneLine(l))
        .filter(Boolean)
    ),
  ];
  if (labels.length > 20) die("too many --label values (max 20)");

  const hasSource = Boolean(flags.speaker) || Boolean(flags["body-file"]) || Boolean(flags.stdin);
  if (!hasSource) {
    for (const k of ["source-ref", "recorded-by", "coverage"]) {
      if (flags[k] !== undefined) die(`--${k} requires --speaker and --body-file/--stdin`);
    }
  }
  const hasDecTitle = flags["decision-title"] !== undefined;
  const hasDecision = flags.decision !== undefined;
  if (hasDecTitle !== hasDecision) die("open requires both --decision-title and --decision when recording a decision");
  if (flags.status !== undefined && !hasDecision) die("--status requires --decision-title and --decision");
  let decision = null;
  if (hasDecision) {
    if (!hasSource) die("--decision-title/--decision need --speaker and --body-file/--stdin to link their source");
    const v = validateDecisionInputs({ title: flags["decision-title"], decision: flags.decision, status: flags.status });
    decision = { title: v.cleanTitle, decision: v.cleanDecision, status: v.cleanStatus };
  }
  let verbatimText = null;
  if (hasSource) {
    if (!VALID_SPEAKERS.has(String(flags.speaker || "").trim().toLowerCase())) {
      die("--speaker must be 'user' or 'mixed' when posting an initial source");
    }
    verbatimText = readInputBody(flags);
  }

  const slug = ensureGh(flags.R || globalRepo);

  if (!flags["no-dedupe"]) {
    const dup = findTrustedDuplicate(listOpenIssues(slug), { title, query: flags["dedupe-query"] });
    if (dup) {
      const hit = {
        matched_existing: true,
        repo: slug,
        issue: Number(dup.number),
        html_url: String(dup.html_url || ""),
        title: oneLine(dup.title),
      };
      if (flags.json) console.log(JSON.stringify(hit));
      else console.log(`matched existing open issue #${hit.issue}: ${hit.title}\n${hit.html_url}`);
      process.exitCode = EXIT_DUPLICATE;
      return;
    }
  }

  const bodyOpts = {
    summary,
    goal: flags.goal,
    tasks: flags.task || [],
    nextAction: flags["next-action"] || "",
  };
  const payload = { title, body: buildOpenBody(bodyOpts) };
  if (labels.length > 0) payload.labels = labels;
  const created = ghApiJson("POST", `repos/${slug}/issues`, payload);
  const htmlUrl = String(created.html_url || "").trim();
  const issueNum = Number(created.number || (htmlUrl.match(/\/issues\/([0-9]+)$/) || [])[1]);
  if (!htmlUrl || !issueNum) die("GitHub API did not return number/html_url for created issue", 1);

  let commentId = null;
  let sourceUrl = null;
  if (hasSource) {
    dieHint = ` (issue ${htmlUrl} was already created; link its source manually)`;
    ({ commentId, htmlUrl: sourceUrl } = postSourceComment(slug, String(issueNum), flags, verbatimText));
    ghApiJson("PATCH", `repos/${slug}/issues/${issueNum}`, {
      body: buildOpenBody({ ...bodyOpts, sourceUrl, decision }),
    });
    dieHint = "";
  }

  if (flags.json) {
    console.log(
      JSON.stringify({
        repo: slug,
        issue: issueNum,
        html_url: htmlUrl,
        source_url: sourceUrl,
        commentId,
        decision_recorded: Boolean(decision),
      })
    );
  } else {
    console.log(htmlUrl);
    if (sourceUrl) console.log(`source: ${sourceUrl}`);
  }
}

function cmdNote(globalRepo, args) {
  const { issueNum, flags } = parseFlags("note", args);
  const kind = String(flags.kind || "").trim().toLowerCase();
  if (!VALID_NOTE_KINDS.has(kind)) die("--kind must be 'decision' or 'handoff'");
  const summary = oneLine(flags.summary || "");
  if (!summary) die("missing --summary");
  const text = readInputBody(flags);
  if (!stripLeadingEnvelopes(text)) die("input body is empty after removing its envelope");
  const slug = ensureGh(flags.R || globalRepo);
  const res = ghApiJson("POST", `repos/${slug}/issues/${issueNum}/comments`, {
    body: buildNoteBody({ kind, summary, text }),
  });
  const htmlUrl = String(res.html_url || "").trim();
  if (!htmlUrl) die("GitHub API did not return html_url for posted comment", 1);
  if (flags.json) {
    console.log(JSON.stringify({ repo: slug, issue: Number(issueNum), kind, commentId: res.id ?? null, html_url: htmlUrl }));
  } else {
    console.log(htmlUrl);
  }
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
    case "source":
      cmdSource(globalRepo, argv);
      break;
    case "decide":
      cmdDecide(globalRepo, argv);
      break;
    case "state":
      cmdState(globalRepo, argv);
      break;
    case "capture":
      cmdCapture(globalRepo, argv);
      break;
    case "open":
      cmdOpen(globalRepo, argv);
      break;
    case "note":
      cmdNote(globalRepo, argv);
      break;
    default:
      process.stderr.write(usage() + "\n");
      die(`unknown command '${cmd}'`);
  }
}
