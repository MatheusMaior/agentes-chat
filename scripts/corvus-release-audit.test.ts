import { describe, expect, test } from "bun:test";
import { analyzeUpstreamRelease, renderReleaseAuditMarkdown } from "./corvus-release-audit";

describe("corvus-release-audit", () => {
  test("flags high risk when an upstream release adds a DEFAULT false webhook column and tightens outsideFed tool policy", () => {
    const diff = [
      "diff --git a/packages/db/migrations/0199_trusted_webhooks.sql b/packages/db/migrations/0199_trusted_webhooks.sql",
      "--- /dev/null",
      "+++ b/packages/db/migrations/0199_trusted_webhooks.sql",
      "@@ -0,0 +1,2 @@",
      '+ALTER TABLE "routine_hooks" ADD COLUMN "trusted" boolean NOT NULL DEFAULT false;',
      "diff --git a/packages/engine/src/tools/run-policy.ts b/packages/engine/src/tools/run-policy.ts",
      "--- a/packages/engine/src/tools/run-policy.ts",
      "+++ b/packages/engine/src/tools/run-policy.ts",
      "@@ -40,0 +41,2 @@",
      "+  if (outsideFed(authority)) return { action: 'refuse', reason: REFUSALS.outsideWrite };",
      "diff --git a/packages/engine/src/tools/gateway.ts b/packages/engine/src/tools/gateway.ts",
      "--- a/packages/engine/src/tools/gateway.ts",
      "+++ b/packages/engine/src/tools/gateway.ts",
      "@@ -1330,0 +1331,1 @@",
      "+    const names = tool.actions ? tool.actions(input) : [tool.name];",
    ].join("\n");

    const report = analyzeUpstreamRelease({
      fromRef: "v0.1.30",
      toRef: "v0.1.31",
      changedFiles: [
        "packages/db/migrations/0199_trusted_webhooks.sql",
        "packages/engine/src/tools/run-policy.ts",
        "packages/engine/src/tools/gateway.ts",
        "apps/web/src/routes/inbox.tsx",
      ],
      corvusModifiedFiles: ["packages/engine/src/tools/gateway.ts", "packages/engine/src/corvus.ts"],
      sqlAndPolicyDiff: diff,
      commits: [
        {
          sha: "1111111111abcdef",
          subject: "feat(routines): untrusted webhooks require own_actions or trusted flag",
          files: ["packages/db/migrations/0199_trusted_webhooks.sql", "packages/engine/src/tools/run-policy.ts"],
        },
        {
          sha: "2222222222abcdef",
          subject: "feat(web): faster inbox keyboard navigation",
          files: ["apps/web/src/routes/inbox.tsx"],
        },
      ],
    });

    expect(report.riskLevel).toBe("high");
    expect(report.mergeClean).toBe(true);
    expect(report.corvusOverlaps).toEqual(["packages/engine/src/tools/gateway.ts"]);
    expect(report.risks.some((r) => r.area === "database" && r.severity === "high")).toBe(true);
    expect(report.risks.some((r) => r.area === "authority_webhooks_mcp" && r.severity === "high")).toBe(true);
    expect(report.improvements).toContainEqual({
      sha: "2222222222",
      subject: "feat(web): faster inbox keyboard navigation",
      category: "ui_apps",
    });

    const md = renderReleaseAuditMarkdown(report);
    expect(md).toContain("RISCO ALTO");
    expect(md).toContain("DEFAULT false");
    expect(md).toContain("faster inbox keyboard navigation");
  });

  test("classifies UI-only upstream releases with zero overlaps or policy changes as low risk", () => {
    const report = analyzeUpstreamRelease({
      fromRef: "v0.1.31",
      toRef: "v0.1.32",
      changedFiles: ["apps/web/src/components/chart.tsx", "apps/mobile/app/index.tsx"],
      corvusModifiedFiles: ["packages/engine/src/corvus.ts", "packages/engine/src/tools/gateway.ts"],
      sqlAndPolicyDiff: "",
      commits: [
        {
          sha: "abcdef1234567890",
          subject: "fix(web,mobile): polish chart tooltip layout on small screens",
          files: ["apps/web/src/components/chart.tsx", "apps/mobile/app/index.tsx"],
        },
      ],
    });

    expect(report.riskLevel).toBe("low");
    expect(report.risks).toEqual([]);
    expect(report.corvusOverlaps).toEqual([]);
    expect(renderReleaseAuditMarkdown(report)).toContain("BAIXO RISCO");
  });
});
