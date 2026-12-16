import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { HELP } from "@agenteschat/i18n/help";
import { PackageProblem, readAgentPackage } from "../src/agent-package-format";
import { PLUGIN_IDS } from "../src/plugins/catalog";
import { importSkillZip, parseSkillMarkdown } from "../src/skills";
import { zip } from "../src/zip";
import { setup } from "./fixtures";

const agent = { name: "Rita", handle: "rita", instructions: "Revise as pautas." };
const manifest = { version: 1, name: "Produção", agents: [agent] };
const archive = (extra: Record<string, unknown> = {}, files: [string, string | Uint8Array][] = []) =>
  zip([["manifest.json", JSON.stringify({ ...manifest, ...extra })], ...files]);
const skill = "---\nname: ritmo\ndescription: Confira a duração de cada cena.\n---\nLeia o roteiro antes de começar.";
const withSkill = (...files: [string, string | Uint8Array][]) =>
  archive({ skills: ["ritmo"], agents: [{ ...agent, skills: ["ritmo"] }] }, [
    ["skills/ritmo/SKILL.md", skill],
    ...files,
  ]);
const fails = (bytes: Uint8Array, reason: PackageProblem["problem"]) => {
  try {
    readAgentPackage(bytes);
  } catch (error) {
    expect(error).toBeInstanceOf(PackageProblem);
    expect((error as PackageProblem).problem).toBe(reason);
    return;
  }
  throw new Error(`Expected ${reason}`);
};

describe("the .agentes archive", () => {
  test("the published skill installs, and the examples in every language build valid packages", async () => {
    const source = await Bun.file(join(import.meta.dir, "../../../docs/skills/create-agent-package/SKILL.md")).text();
    for (const [locale, pages] of Object.entries(HELP)) {
      const code = (id: string) => {
        const block = pages["agent-packages"]?.sections
          .find((s) => s.id === id)
          ?.blocks.find((b) => typeof b === "object" && "code" in b);
        if (!block || typeof block === "string" || !("code" in block))
          throw new Error(`No ${locale} example for ${id}`);
        return block.code;
      };
      const skill = code("skill");
      if (locale === "pt-BR") expect(skill).toBe(source.trim());
      const parsed = parseSkillMarkdown(skill);
      expect(parsed.name).toBe("create-agent-package");
      const minimal = JSON.parse(code("manifest"));
      expect(readAgentPackage(archive(minimal)).summary.agents[0]?.handle).toBe("luma");
      expect(readAgentPackage(archive({ ...minimal, ...JSON.parse(code("mcps")) })).summary.mcps?.[0]?.label).toBe(
        "Notion",
      );
      expect(readAgentPackage(archive({ ...minimal, ...JSON.parse(code("plugins")) })).summary.plugins).toEqual([
        { plugin: "heygen", agent: "luma", why: expect.any(String) },
      ]);
      // The skill names every plugin a package may ask for: a new one is taught in every language.
      for (const id of PLUGIN_IDS)
        expect({ locale, id, taught: skill.includes(id) }).toEqual({ locale, id, taught: true });
      const example = parsed.body.match(/```json\n([\s\S]*?)\n```[\s\S]*?```markdown\n([\s\S]*?)\n```/);
      if (!example?.[1] || !example[2]) throw new Error(`Missing ${locale} skill example`);
      const full = readAgentPackage(
        zip([
          ["manifest.json", example[1]],
          ["skills/brief/SKILL.md", example[2]],
          ["wiki/studio.md", "Studio"],
        ]),
      );
      expect(full.summary.totals).toMatchObject({ pages: 1, columns: 1, tasks: 1, routines: 1, skills: 1 });
      expect(full.details.mcps?.[0]?.agents).toEqual(["luma"]);
      expect(full.details.plugins?.map((p) => [p.plugin, p.agent])).toEqual([["heygen", "luma"]]);
    }
    const f = await setup();
    try {
      const uploaded = await importSkillZip(f.artifactDeps, f.owner.id, f.org.id, zip([["SKILL.md", source]]));
      expect(uploaded).toMatchObject({ name: "create-agent-package", source: "upload", version: 1 });
    } finally {
      await f.close();
    }
  });
  test("a minimal package gets an appearance and a reproducible receipt, without the agents' instructions", () => {
    const data = archive();
    const parsed = readAgentPackage(data);
    expect(parsed.summary.agents[0]?.appearance.eyes).toBe("round");
    expect(parsed.summary.agents[0]).not.toHaveProperty("instructions");
    expect(parsed.details.agents[0]?.instructions).toBe(agent.instructions);
    expect(parsed.digest).toHaveLength(64);
    expect(parsed.digest).toBe(readAgentPackage(data).digest);
    expect(parsed.digest).not.toBe(readAgentPackage(archive({ name: "Another" })).digest);
  });
  test("MCP requests resolve to trusted preset names or the exact HTTPS host and declare recipients", () => {
    const request = { why: "Ler pautas", agents: ["rita"] };
    const mcps = [
      { ...request, connector: "notion" },
      { ...request, url: "https://studio.example.com/mcp" },
    ];
    const { details, summary } = readAgentPackage(archive({ mcps }));
    expect(summary.mcps).toEqual([
      { ...request, connector: "notion", label: "Notion", url: "https://mcp.notion.com/mcp" },
      { ...request, label: "studio.example.com", url: "https://studio.example.com/mcp" },
    ]);
    expect(details.mcps).toEqual(summary.mcps);
    expect(readAgentPackage(archive()).summary).not.toHaveProperty("mcps");
  });
  test("MCP requests cannot smuggle credentials, commands, misleading labels or other agents", () => {
    const request = { why: "Ler pautas", agents: ["rita"] };
    const notion = { ...request, connector: "notion" };
    for (const extra of [
      { headers: [{ name: "Authorization" }] },
      { token: "secret" },
      { apiKey: "secret" },
      { command: "echo" },
      { scopes: ["*"] },
      { label: "Other" },
      { url: "https://example.com/mcp" },
      { agents: [] },
      { why: "" },
    ])
      fails(archive({ mcps: [{ ...notion, ...extra }] }), "manifest");
    for (const url of [
      "http://example.com",
      "file:///tmp",
      "https://localhost/mcp",
      "https://127.0.0.1",
      "https://[::1]/",
      "https://example.com@other.example.com",
      "https://a:b@example.com",
      "https://example.com/mcp?key=test",
      "https://example.com/mcp#login",
      "https://example.com\\@other.example.com",
    ])
      fails(archive({ mcps: [{ ...request, url }] }), "manifest");
    fails(archive({ mcps: Array(11).fill(notion) }), "manifest");
    fails(archive({ mcps: [notion, { ...request, url: "https://mcp.notion.com/mcp" }] }), "reference");
    for (const extra of [{ agents: ["rita", "rita"] }, { agents: ["other"] }, { connector: "other" }]) {
      fails(archive({ mcps: [{ ...notion, ...extra }] }), "reference");
    }
  });
  test("plugin requests name one of the server's plugins on one of the package's agents", () => {
    const team = { agents: [agent, { ...agent, name: "Caio", handle: "caio" }] };
    const plugins = [
      { plugin: "heygen", agent: "rita", why: "Gravar o vídeo da semana" },
      { plugin: "heygen", agent: "caio", why: "Gravar os cortes" },
      { plugin: "whatsapp", agent: "rita", why: "Responder os clientes" },
    ];
    const { details, summary } = readAgentPackage(archive({ ...team, plugins }));
    expect(summary.plugins).toEqual(plugins);
    expect(details.plugins).toEqual(plugins);
    expect(readAgentPackage(archive()).summary).not.toHaveProperty("plugins");
  });
  test("plugin requests carry no keys, accounts or commands, and name what exists, once", () => {
    const heygen = { plugin: "heygen", agent: "rita", why: "Gravar o vídeo da semana" };
    for (const extra of [
      { token: "secret" },
      { values: { clientId: "id" } },
      { phone: "+5511999990000" },
      { command: "heygen auth login" },
      { agents: ["rita"] },
      { agent: "" },
      { why: "" },
      { why: "x".repeat(201) },
    ])
      fails(archive({ plugins: [{ ...heygen, ...extra }] }), "manifest");
    fails(archive({ plugins: [{ plugin: "heygen", agent: "rita" }] }), "manifest");
    fails(archive({ plugins: Array(11).fill(heygen) }), "manifest");
    for (const plugins of [
      [{ ...heygen, plugin: "heygen-cli" }],
      [{ ...heygen, plugin: "HeyGen" }],
      [{ ...heygen, agent: "other" }],
      [heygen, { ...heygen, why: "De novo" }],
    ])
      fails(archive({ plugins }), "reference");
  });
  test("unsupported fields, privileged options and undeclared references cannot be installed", () => {
    for (const change of [
      { version: 2 },
      { agents: [] },
      { agents: [{ ...agent, credentialId: "secret" }] },
      { agents: [{ ...agent, scopes: ["drive:write"] }] },
      { agents: [{ ...agent, appearance: { color: "blue", eyes: "sleepy" } }] },
      { routines: [{ name: "Daily", agent: "rita", prompt: "Report.", time: "19:45", timezone: "Invalid/Zone" }] },
    ])
      fails(archive(change), "manifest");
    for (const change of [
      { agents: [agent, agent] },
      { agents: [{ ...agent, skills: ["missing"] }] },
      {
        board: {
          name: "Studio",
          columns: [{ name: "Edit", stage: "todo" }],
          tasks: [{ title: "Video", column: "Publish" }],
        },
      },
      { routines: [{ name: "Daily", agent: "other", prompt: "Report.", time: "19:45", timezone: "UTC" }] },
    ])
      fails(archive(change), "reference");
  });
  test("only files in the manifest and its declared skills, in unambiguous relative paths", () => {
    for (const file of [
      "../a",
      "/absolute",
      "a/../b",
      String.raw`a\b`,
      ".env",
      "assets/.config",
      "assets//file",
      "a:b",
      "assets/ spaced",
      "a\u202Eb",
    ]) {
      fails(withSkill([`skills/ritmo/${file}`, "ignored"]), "files");
    }
    fails(archive({}, [["extra.md", "not declared"]]), "files");
    fails(withSkill(["skills/ritmo/A.wav", "one"], ["skills/ritmo/a.wav", "two"]), "reference");
    fails(
      archive({ wiki: [{ path: "wiki/intro.md", title: "Welcome" }] }, [["wiki/intro.md", new Uint8Array([255])]]),
      "files",
    );
    fails(archive({ skills: ["ritmo"] }, [["skills/ritmo/SKILL.md", skill.replace("ritmo", "other")]]), "reference");
  });
  test("symlinks, encrypted, oversized and damaged entries fail before installation", () => {
    const modify = (offset: number, value: number) => {
      const data = archive();
      const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
      const central = view.getUint32(data.length - 6, true);
      view.setUint32(central + offset, value, true);
      return data;
    };
    fails(modify(38, 0o120000 << 16), "files");
    fails(modify(8, 1), "files");
    fails(modify(24, 257 * 1024 * 1024), "limit");
    fails(modify(24, 1024 * 1024 + 1), "limit");
    fails(modify(24, 1), "manifest");
    fails(modify(42, 0xffffffff), "manifest");
  });
  test("a skill's scripts are disclosed and kept as bytes", () => {
    const parsed = readAgentPackage(withSkill(["skills/ritmo/scripts/time.sh", "echo example"]));
    expect(parsed.summary.totals.scripts).toBe(1);
    expect(parsed.details.skills[0]?.files).toEqual([{ path: "scripts/time.sh", size: 12, script: true }]);
    expect(parsed.bundles[0]?.files[0]?.data).toEqual(new TextEncoder().encode("echo example"));
  });
});
