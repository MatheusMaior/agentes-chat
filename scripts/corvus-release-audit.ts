/**
 * Corvus ERP Upstream Release Impact Analyzer
 * Usage:
 *   bun scripts/corvus-release-audit.ts <from-ref> <to-ref> [--corvus-ref HEAD] [--conflicts file1,file2] [--json out.json] [--md out.md]
 *
 * Classifies every upstream change between <from-ref> and <to-ref> into:
 *   1. Breaking / behavior-changing risks for Corvus ERP integrations (migrations with restrictive defaults,
 *      webhook/MCP authority & approval gates, custom endpoint/judge changes, runner CLI flags, or Corvus file overlaps)
 *   2. Safe updates and product improvements worth adopting.
 */
import { writeFileSync } from "node:fs";

export type RiskSeverity = "high" | "medium";

export interface ReleaseRisk {
  severity: RiskSeverity;
  area: "database" | "authority_webhooks_mcp" | "providers_judge" | "runner" | "corvus_overlap";
  file: string;
  summary: string;
  evidence: string[];
}

export interface CommitSummary {
  sha: string;
  subject: string;
  category: "ui_apps" | "engine_server" | "providers_connectors" | "infra_other";
}

export interface ReleaseAuditInput {
  fromRef: string;
  toRef: string;
  changedFiles: string[];
  corvusModifiedFiles: string[];
  mergeConflicts?: string[];
  sqlAndPolicyDiff: string;
  commits: { sha: string; subject: string; files: string[] }[];
}

export interface ReleaseAuditReport {
  fromRef: string;
  toRef: string;
  riskLevel: "high" | "medium" | "low";
  mergeClean: boolean;
  mergeConflicts: string[];
  corvusOverlaps: string[];
  risks: ReleaseRisk[];
  improvements: CommitSummary[];
}

const SENSITIVE_DB_TABLES =
  /\b(routines|routine_hooks|routine_runs|agents|agent_runs|messages|custom_tools|connector_connections|provider_credentials|context_items|issues)\b/i;

const AUTHORITY_POLICY_FILES = new Set([
  "packages/engine/src/authority.ts",
  "packages/engine/src/routine-inbound.ts",
  "packages/engine/src/routines.ts",
  "packages/engine/src/tools/run-policy.ts",
  "packages/engine/src/tools/gateway.ts",
  "packages/engine/src/approvals.ts",
  "packages/engine/src/approval-rules.ts",
  "packages/engine/src/stretch.ts",
  "packages/engine/src/brakes.ts",
]);

const PROVIDER_JUDGE_FILES = new Set([
  "packages/engine/src/endpoints.ts",
  "packages/engine/src/gateway.ts",
  "packages/engine/src/jev-key.ts",
  "packages/engine/src/judge.ts",
  "packages/providers/src/openrouter.ts",
  "packages/providers/src/plans.ts",
  "packages/providers/src/custom.ts",
]);

const RUNNER_CRITICAL_FILES = new Set([
  "apps/server/runner/brain-antigravity.ts",
  "apps/server/runner/brain-codex.ts",
  "apps/server/runner/brain-codex-app.ts",
  "apps/server/runner/handlers.ts",
  "apps/server/runner/mcp.ts",
]);

/** Extracts added `+` lines grouped by target file from a unified diff. */
export function parseAddedLinesByFile(diffText: string): Map<string, string[]> {
  const byFile = new Map<string, string[]>();
  let current: string | null = null;
  for (const line of diffText.split(/\r?\n/)) {
    if (line.startsWith("+++ b/")) {
      current = line.slice("+++ b/".length);
      if (!byFile.has(current)) byFile.set(current, []);
      continue;
    }
    if (current && line.startsWith("+") && !line.startsWith("+++")) {
      byFile.get(current)?.push(line.slice(1));
    }
  }
  return byFile;
}

function categorizeCommit(files: string[], subject: string): CommitSummary["category"] {
  if (
    files.length > 0 &&
    files.every(
      (f) =>
        f.startsWith("apps/web/") ||
        f.startsWith("apps/mobile/") ||
        f.startsWith("apps/desktop/") ||
        f.startsWith("packages/ui/") ||
        f.startsWith("packages/i18n/") ||
        f.startsWith("packages/tokens/") ||
        f.startsWith("tools/catalog/"),
    )
  ) {
    return "ui_apps";
  }
  if (files.some((f) => f.startsWith("packages/providers/") || f.startsWith("packages/engine/src/connectors/"))) {
    return "providers_connectors";
  }
  if (
    files.some((f) => f.startsWith("packages/engine/") || f.startsWith("apps/server/") || f.startsWith("packages/db/"))
  ) {
    return "engine_server";
  }
  if (/\b(web|ui|mobile|desktop|i18n)\b/i.test(subject)) return "ui_apps";
  return "infra_other";
}

export function analyzeUpstreamRelease(input: ReleaseAuditInput): ReleaseAuditReport {
  const corvusSet = new Set(input.corvusModifiedFiles);
  const mergeConflicts = [...(input.mergeConflicts ?? [])].sort();
  const corvusOverlaps = input.changedFiles.filter((f) => corvusSet.has(f)).sort();
  const addedByFile = parseAddedLinesByFile(input.sqlAndPolicyDiff);
  const risks: ReleaseRisk[] = [];

  // 1. Direct merge conflicts
  for (const conflict of mergeConflicts) {
    risks.push({
      severity: "high",
      area: "corvus_overlap",
      file: conflict,
      summary: "Conflito direto de merge com customização ativa do Corvus ERP.",
      evidence: ["git merge reportou conflito textual neste arquivo."],
    });
  }

  // 2. Semantic overlaps on Corvus-customized files (even when git auto-merged cleanly)
  for (const overlap of corvusOverlaps) {
    if (mergeConflicts.includes(overlap)) continue;
    risks.push({
      severity: "medium",
      area: "corvus_overlap",
      file: overlap,
      summary: "Arquivo customizado pelo Corvus ERP também foi alterado pelo upstream (revisar interação semântica).",
      evidence: (addedByFile.get(overlap) ?? []).filter((l) => l.trim().length > 0).slice(0, 3),
    });
  }

  // 3. Database migrations & schema changes
  for (const file of input.changedFiles) {
    if (!file.startsWith("packages/db/migrations/") || !file.endsWith(".sql")) continue;
    const added = addedByFile.get(file) ?? [];
    const joined = added.join("\n");
    const evidence: string[] = [];
    let severity: RiskSeverity = "medium";

    for (const line of added) {
      if (/\bDEFAULT\s+false\b/i.test(line)) {
        severity = "high";
        evidence.push(`Coluna com DEFAULT false (pode restringir registros existentes em produção): ${line.trim()}`);
      } else if (/\bDROP\s+(?:COLUMN|TABLE)\b|\bRENAME\s+(?:COLUMN|TO)\b/i.test(line)) {
        severity = "high";
        evidence.push(`Operação destrutiva/renomeação SQL: ${line.trim()}`);
      } else if (/\bALTER\s+TABLE\b/i.test(line) && SENSITIVE_DB_TABLES.test(line)) {
        evidence.push(`Alteração em tabela crítica do motor: ${line.trim()}`);
      }
    }

    if (evidence.length > 0 || SENSITIVE_DB_TABLES.test(joined)) {
      risks.push({
        severity,
        area: "database",
        file,
        summary:
          severity === "high"
            ? "Migração SQL com default restritivo ou alteração estrutural que afeta dados existentes no upgrade."
            : "Nova migração SQL tocando tabelas usadas pelos agentes Corvus ERP.",
        evidence: evidence.slice(0, 5),
      });
    }
  }

  // 4. Webhook, MCP, authority & approval policy gates
  for (const file of input.changedFiles) {
    if (!AUTHORITY_POLICY_FILES.has(file)) continue;
    const added = addedByFile.get(file) ?? [];
    const hits = added.filter((l) =>
      /\b(outsideFed|fedByWebhook|outsideWrite|OUTSIDE_REFUSAL|ownJobCovers|ownActions|trusted|unaskedAtNever|REFUSALS|approvalsLevel)\b/.test(
        l,
      ),
    );
    risks.push({
      severity: hits.length > 0 ? "high" : "medium",
      area: "authority_webhooks_mcp",
      file,
      summary:
        hits.length > 0
          ? "Mudança em regra de autoridade, webhooks, aprovações ou ferramentas MCP (`own_actions` / `outsideFed`)."
          : "Mudança em módulo de política de execução, rotinas ou limites de autonomia.",
      evidence: (hits.length > 0 ? hits : added.filter((l) => l.trim().length > 0)).slice(0, 4).map((s) => s.trim()),
    });
  }

  // 5. Custom endpoints, OpenRouter/OpenCode, Jev / judge
  for (const file of input.changedFiles) {
    if (!PROVIDER_JUDGE_FILES.has(file)) continue;
    const added = addedByFile.get(file) ?? [];
    risks.push({
      severity: "medium",
      area: "providers_judge",
      file,
      summary: "Mudança em gateway de modelos, endpoints customizados (OpenCode/DeepSeek) ou juiz Jev.",
      evidence: added
        .filter((l) => l.trim().length > 0)
        .slice(0, 3)
        .map((s) => s.trim()),
    });
  }

  // 6. Runner CLI execution & admission
  for (const file of input.changedFiles) {
    if (!RUNNER_CRITICAL_FILES.has(file)) continue;
    const added = addedByFile.get(file) ?? [];
    risks.push({
      severity: "medium",
      area: "runner",
      file,
      summary: "Mudança no agentes-runner (invocação de CLIs Codex/Antigravity, ponte MCP ou admissão de memória).",
      evidence: added
        .filter((l) => l.trim().length > 0)
        .slice(0, 3)
        .map((s) => s.trim()),
    });
  }

  const improvements: CommitSummary[] = input.commits.map((c) => ({
    sha: c.sha.slice(0, 10),
    subject: c.subject,
    category: categorizeCommit(c.files, c.subject),
  }));

  const hasHigh = mergeConflicts.length > 0 || risks.some((r) => r.severity === "high");
  const hasMedium = risks.length > 0 || corvusOverlaps.length > 0;
  const riskLevel: ReleaseAuditReport["riskLevel"] = hasHigh ? "high" : hasMedium ? "medium" : "low";

  return {
    fromRef: input.fromRef,
    toRef: input.toRef,
    riskLevel,
    mergeClean: mergeConflicts.length === 0,
    mergeConflicts,
    corvusOverlaps,
    risks,
    improvements,
  };
}

const CATEGORY_LABELS: Record<CommitSummary["category"], string> = {
  engine_server: "Motor, Memória e Servidor",
  providers_connectors: "Modelos, Provedores e Conectores MCP",
  ui_apps: "Interface Web, Mobile e Desktop",
  infra_other: "Infraestrutura, Segurança e Outros",
};

export function renderReleaseAuditMarkdown(report: ReleaseAuditReport): string {
  const badge =
    report.riskLevel === "high"
      ? "🚨 **RISCO ALTO — Revisão obrigatória antes de aprovar**"
      : report.riskLevel === "medium"
        ? "⚠️ **RISCO MODERADO — Conferir pontos de atenção e suíte de invariantes**"
        : "✅ **BAIXO RISCO — Atualização limpa para aproveitar**";

  const lines: string[] = [
    `## Relatório de Impacto Corvus ERP: \`${report.fromRef}\` → \`${report.toRef}\``,
    "",
    `- **Classificação geral:** ${badge}`,
    `- **Merge com a branch \`corvus\`:** ${
      report.mergeClean
        ? "✅ Limpo (sem conflitos de git)"
        : `❌ Conflito em ${report.mergeConflicts.length} arquivo(s): ${report.mergeConflicts.map((f) => `\`${f}\``).join(", ")}`
    }`,
    `- **Arquivos customizados pelo Corvus ERP tocados no release:** ${
      report.corvusOverlaps.length === 0 ? "Nenhum" : report.corvusOverlaps.map((f) => `\`${f}\``).join(", ")
    }`,
    `- **Commits analisados do upstream:** ${report.improvements.length}`,
    "",
    "---",
    "",
    "### 1. O que pode quebrar ou alterar comportamento nosso",
    "",
  ];

  if (report.risks.length === 0) {
    lines.push(
      "Nenhum ponto de quebra detectado nas migrações SQL, políticas de webhooks/MCP, provedores customizados ou arquivos do Corvus ERP.",
      "",
    );
  } else {
    for (const r of report.risks) {
      const icon = r.severity === "high" ? "🚨" : "⚠️";
      lines.push(`- ${icon} **\`${r.file}\`** — ${r.summary}`);
      for (const ev of r.evidence) {
        lines.push(`  - \`${ev.replace(/`/g, "'").slice(0, 180)}\``);
      }
    }
    lines.push("");
  }

  lines.push("### 2. O que é atualização e melhoria para deixar passar", "");
  if (report.improvements.length === 0) {
    lines.push("Nenhum commit novo listado neste intervalo.", "");
  } else {
    for (const cat of ["engine_server", "providers_connectors", "ui_apps", "infra_other"] as const) {
      const items = report.improvements.filter((c) => c.category === cat);
      if (items.length === 0) continue;
      lines.push(`#### ${CATEGORY_LABELS[cat]} (${items.length})`);
      for (const item of items.slice(0, 40)) {
        lines.push(`- \`${item.sha}\` ${item.subject}`);
      }
      if (items.length > 40) {
        lines.push(`- _(+${items.length - 40} commits adicionais nesta categoria)_`);
      }
      lines.push("");
    }
  }

  return lines.join("\n");
}

function runGit(args: string[]): string {
  const res = Bun.spawnSync(["git", ...args]);
  if (!res.success) {
    throw new Error(`git ${args.join(" ")} failed: ${res.stderr.toString().trim()}`);
  }
  return res.stdout.toString();
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const positional: string[] = [];
  let corvusRef = "HEAD";
  let conflictsArg = "";
  let jsonOut = "";
  let mdOut = "";

  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? "";
    if (a === "--corvus-ref") corvusRef = args[++i] ?? "HEAD";
    else if (a === "--conflicts") conflictsArg = args[++i] ?? "";
    else if (a === "--json") jsonOut = args[++i] ?? "";
    else if (a === "--md") mdOut = args[++i] ?? "";
    else positional.push(a);
  }

  const [fromRef, toRef] = positional;
  if (!fromRef || !toRef) {
    console.error(
      "Usage: bun scripts/corvus-release-audit.ts <from-ref> <to-ref> [--corvus-ref HEAD] [--conflicts a,b] [--json out.json] [--md out.md]",
    );
    process.exit(1);
  }

  const changedFiles = runGit(["diff", "--name-only", `${fromRef}..${toRef}`])
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);

  let corvusBase = fromRef;
  try {
    const described = runGit(["describe", "--tags", "--abbrev=0", "--match", "v[0-9]*", corvusRef]).trim();
    if (described) corvusBase = described;
  } catch {
    // fallback to fromRef if no tag is reachable
  }

  const corvusModifiedFiles = runGit(["diff", "--name-only", `${corvusBase}..${corvusRef}`])
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);

  const diffPaths = changedFiles.filter(
    (f) =>
      (f.startsWith("packages/db/migrations/") && f.endsWith(".sql")) ||
      AUTHORITY_POLICY_FILES.has(f) ||
      PROVIDER_JUDGE_FILES.has(f) ||
      RUNNER_CRITICAL_FILES.has(f) ||
      corvusModifiedFiles.includes(f),
  );

  const sqlAndPolicyDiff =
    diffPaths.length > 0 ? runGit(["diff", "-U0", `${fromRef}..${toRef}`, "--", ...diffPaths]) : "";

  const logRaw = runGit(["log", "--no-merges", "--name-only", "--format=%x1e%H%x00%s", `${fromRef}..${toRef}`]);
  const commits: ReleaseAuditInput["commits"] = [];
  for (const chunk of logRaw.split("\x1e")) {
    const trimmed = chunk.trim();
    if (!trimmed) continue;
    const [header = "", ...fileLines] = trimmed.split(/\r?\n/);
    const nul = header.indexOf("\0");
    if (nul < 0) continue;
    commits.push({
      sha: header.slice(0, nul),
      subject: header.slice(nul + 1),
      files: fileLines.map((s) => s.trim()).filter(Boolean),
    });
  }

  const report = analyzeUpstreamRelease({
    fromRef,
    toRef,
    changedFiles,
    corvusModifiedFiles,
    mergeConflicts: conflictsArg
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    sqlAndPolicyDiff,
    commits,
  });

  const md = renderReleaseAuditMarkdown(report);
  if (jsonOut) writeFileSync(jsonOut, `${JSON.stringify(report, null, 2)}\n`);
  if (mdOut) writeFileSync(mdOut, `${md}\n`);
  console.log(md);
}
