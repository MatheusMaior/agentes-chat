/**
 * Public-fork privacy gate for Corvus ERP (`bun scripts/corvus-privacy-check.ts [base-ref]`):
 *
 * Ensures no commit message, file path, added diff line, or untracked file on the Corvus ERP fork
 * exposes internal customer names, private host addresses, or internal `#taskN` ticket tags.
 * Forbidden identifiers are stored exclusively as SHA-256 hashes so this file never spells them.
 */
import { createHash } from "node:crypto";

export const FORBIDDEN_TOKEN_HASHES = new Set([
  "abecf0e6de8dec8beed7ca71e08c7f6ef30d1d231c53501f123b41b6fd0d18bd",
  "3b489afc91614c603a558d07bce4f2c2e813694b693485cd413513e8202f307c",
  "5f76841387e7a8473c61c7fd821dcf268662b20d78320b5d4181d0bd1259437f",
  "1d54208457c4c1ce5bc7d36696da20465a879ac2dafd143c25e7f9f407488216",
  "9c5786e8720ee194de3118bd9fb249f5afd1fd1286e33f5dfb363405836904dc",
  "bcc6da6e072f10a659a4159ed78fc68a69e055c20502e328f864874773cce89a",
  "b3f730e75788d7df38097c944da098ab087b47da4af56739e429d12c83e2441c",
]);

const INTERNAL_TASK_REF = /(?:^|[\s([/'":-])#task\d+\b/i;

const hashCache = new Map<string, string>();

function sha256(token: string): string {
  const cached = hashCache.get(token);
  if (cached) return cached;
  const digest = createHash("sha256").update(token).digest("hex");
  hashCache.set(token, digest);
  return digest;
}

/** Splits camelCase, snake_case, kebab-case, domains, paths, and IPv4 tokens for hashed lookup. */
export function extractCandidateTokens(line: string): string[] {
  const out = new Set<string>();
  for (const ip of line.match(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g) ?? []) {
    out.add(ip.toLowerCase());
  }
  const splitCamel = line
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase();
  for (const word of splitCamel.match(/[a-z0-9]+/g) ?? []) {
    out.add(word);
  }
  return [...out];
}

export function scanPrivacyViolations(
  text: string,
  label: string,
  forbiddenHashes: ReadonlySet<string> = FORBIDDEN_TOKEN_HASHES,
): string[] {
  const violations: string[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (!line) continue;
    if (INTERNAL_TASK_REF.test(line)) {
      violations.push(`${label}:${i + 1}: references internal #taskN identifier`);
    }
    for (const token of extractCandidateTokens(line)) {
      if (forbiddenHashes.has(sha256(token))) {
        violations.push(`${label}:${i + 1}: contains a forbidden private identifier`);
        break;
      }
    }
  }
  return violations;
}

function runGit(args: string[]): string {
  const res = Bun.spawnSync(["git", ...args]);
  if (!res.success) {
    throw new Error(`git ${args.join(" ")} failed: ${res.stderr.toString().trim()}`);
  }
  return res.stdout.toString();
}

function tryGit(args: string[]): string | null {
  const res = Bun.spawnSync(["git", ...args]);
  return res.success ? res.stdout.toString().trim() : null;
}

export function resolveUpstreamBase(explicitBase?: string): string {
  if (explicitBase) return explicitBase;
  for (const candidate of ["upstream/main", "origin/main"]) {
    const mb = tryGit(["merge-base", "HEAD", candidate]);
    if (mb) return mb;
  }
  const latestTag = tryGit(["describe", "--tags", "--abbrev=0", "--match", "v[0-9]*"]);
  if (latestTag) return latestTag;
  throw new Error("Could not determine upstream base ref for privacy scan");
}

/** Parses unified diff (`git diff -U0`) and returns only added lines (`+...`) with file and new line number. */
export function scanUnifiedDiff(
  diffText: string,
  forbiddenHashes: ReadonlySet<string> = FORBIDDEN_TOKEN_HASHES,
): string[] {
  const violations: string[] = [];
  let currentFile = "(unknown)";
  let currentLine = 0;
  for (const rawLine of diffText.split(/\r?\n/)) {
    if (rawLine.startsWith("+++ b/")) {
      currentFile = rawLine.slice("+++ b/".length);
      for (const hit of scanPrivacyViolations(currentFile, `${currentFile} (path)`, forbiddenHashes)) {
        violations.push(hit);
      }
      continue;
    }
    if (rawLine.startsWith("@@ ")) {
      const match = /\+(\d+)/.exec(rawLine);
      currentLine = match ? Number(match[1]) - 1 : 0;
      continue;
    }
    if (rawLine.startsWith("+") && !rawLine.startsWith("+++")) {
      currentLine++;
      const added = rawLine.slice(1);
      for (const hit of scanPrivacyViolations(added, currentFile, forbiddenHashes)) {
        violations.push(hit.replace(`${currentFile}:1:`, `${currentFile}:${currentLine}:`));
      }
    }
  }
  return violations;
}

if (import.meta.main) {
  const base = resolveUpstreamBase(process.argv[2]);
  const violations: string[] = [];

  // 1. Commit subjects and bodies added since upstream base
  const commitsRaw = runGit(["log", "--format=%H%x00%B%x1e", `${base}..HEAD`]);
  for (const entry of commitsRaw.split("\x1e")) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const nul = trimmed.indexOf("\0");
    if (nul < 0) continue;
    const sha = trimmed.slice(0, nul).slice(0, 12);
    const body = trimmed.slice(nul + 1);
    violations.push(...scanPrivacyViolations(body, `commit:${sha}`));
  }

  // 2. Committed + staged + working-tree diffs since upstream base
  const diffSinceBase = runGit(["diff", "-U0", base]);
  violations.push(...scanUnifiedDiff(diffSinceBase));

  // 3. Untracked non-ignored files in working tree
  const untracked = runGit(["ls-files", "-z", "--others", "--exclude-standard"]).split("\0").filter(Boolean);
  for (const filePath of untracked) {
    violations.push(...scanPrivacyViolations(filePath, `${filePath} (path)`));
    const file = Bun.file(filePath);
    if (!(await file.exists())) continue;
    const content = await file.text();
    if (content.includes("\0")) continue;
    violations.push(...scanPrivacyViolations(content, filePath));
  }

  if (violations.length > 0) {
    console.error(`Corvus ERP privacy check failed (base ${base.slice(0, 12)}):`);
    for (const v of violations) console.error(`  - ${v}`);
    process.exit(1);
  }
  console.log(`corvus privacy ok (base ${base.slice(0, 12)})`);
}
