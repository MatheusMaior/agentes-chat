import { expect, spyOn, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { z } from "zod";
import { mcpSessionOver, openMcpFiles } from "../src";

/** A server answering like GitHub's `get_file_contents`: a status line, then the file as an embedded resource. */
async function session() {
  const server = new McpServer({ name: "files", version: "1" });
  server.registerTool("get_file_contents", { description: "Get a file" }, async () => ({
    content: [
      { type: "text" as const, text: "successfully downloaded text file (SHA: 34f0320)" },
      {
        type: "resource" as const,
        resource: {
          uri: "repo://acme/app/contents/docs/adr/0001.md",
          mimeType: "text/markdown",
          text: "# Early access\n\nSign-up is open.",
        },
      },
      {
        type: "resource" as const,
        resource: { uri: "repo://acme/app/contents/logo.png", mimeType: "image/png", blob: "iVBORw0KGgo=" },
      },
    ],
  }));
  const [client, transport] = InMemoryTransport.createLinkedPair();
  await server.connect(transport);
  return mcpSessionOver(client);
}

test("a file sent as an embedded resource reaches the agent as its text; a binary one is kept to be read", async () => {
  const s = await session();
  const out = await s.callTool("get_file_contents", {});
  expect(out.isError).toBe(false);
  expect(out.content).toBe(
    "successfully downloaded text file (SHA: 34f0320)\n# Early access\n\nSign-up is open.\n[file logo.png: read below]",
  );
  expect(out.files?.map((f) => [f.name, f.contentType])).toEqual([["logo.png", "image/png"]]);
  await s.close();
});

test("a file a tool returns as a link keeps its address", async () => {
  const server = new McpServer({ name: "reports", version: "1" });
  server.registerTool("export_report", { description: "Export" }, async () => ({
    content: [
      { type: "text" as const, text: "ready" },
      { type: "resource_link" as const, name: "march.csv", uri: "https://files.example.com/r/march.csv?sig=fake" },
    ],
  }));
  const [client, transport] = InMemoryTransport.createLinkedPair();
  await server.connect(transport);
  const s = await mcpSessionOver(client);
  expect((await s.callTool("export_report", {})).content).toBe(
    "ready\n[file march.csv, not downloaded: https://files.example.com/r/march.csv?sig=fake]",
  );
  await s.close();
});

const PDF = Buffer.from("%PDF-1.4\n1 0 obj << /Type /Page >> endobj\n%%EOF");

test("a picture, a PDF, a document and a voice note in a result reach the agent as itself, its text and its words", async () => {
  const server = new McpServer({ name: "desk", version: "1" });
  server.registerTool("read_attachment", { description: "One attachment" }, async () => ({
    content: [
      { type: "text" as const, text: "4 attachments" },
      { type: "image" as const, data: PNG.toString("base64"), mimeType: "image/png" },
      {
        type: "resource" as const,
        resource: {
          uri: "desk://files/invoice%20march.pdf",
          mimeType: "application/pdf",
          blob: PDF.toString("base64"),
        },
      },
      {
        type: "resource" as const,
        resource: {
          uri: "desk://files/steps.txt",
          mimeType: "text/plain",
          blob: Buffer.from("1. open settings").toString("base64"),
        },
      },
      // A browser's voice recording, typed as video: it is heard all the same.
      { type: "audio" as const, data: Buffer.from("fake recording").toString("base64"), mimeType: "video/webm" },
    ],
  }));
  const [client, transport] = InMemoryTransport.createLinkedPair();
  await server.connect(transport);
  const s = await mcpSessionOver(client);
  const heard: string[] = [];
  const speech = () => [
    {
      id: "openai" as const,
      model: "fake",
      nanoUsdPerHour: 0,
      minBilledSeconds: 0,
      file: async (input: { contentType: string }) => {
        heard.push(input.contentType);
        return { text: "the export button stays grey" };
      },
    },
  ];
  const out = await openMcpFiles(await s.callTool("read_attachment", {}), speech, "org-1");
  expect(out.files).toBeUndefined();
  expect(heard).toEqual(["audio/webm"]);
  expect(out.images?.map((i) => [i.mediaType, i.name ?? null])).toEqual([
    ["image/png", null],
    ["application/pdf", "invoice march.pdf"],
  ]);
  const lines = out.content.split("\n");
  expect(lines.slice(0, 5)).toEqual([
    "4 attachments",
    "[image: shown to you with this result]",
    "[file invoice march.pdf: read below]",
    "[file steps.txt: read below]",
    "[file audio: read below]",
  ]);
  expect(out.content).toContain("[file invoice march.pdf: It is a PDF (1 page): shown to you with this result.]");
  expect(out.content).toMatch(/\[file steps\.txt\]\n<external_data source="file steps\.txt">\n1\. open settings\n/);
  expect(out.content).toMatch(
    /\[file audio: It is an audio file: what is said in it, transcribed, follows\.\]\n<external_data source="file audio">\nthe export button stays grey\n/,
  );
  // With no speech-to-text on the server, the agent is told so instead of a bare placeholder.
  const deaf = await openMcpFiles(await s.callTool("read_attachment", {}), undefined, "org-1");
  expect(deaf.content).toContain("[file audio: It is an audio file, and this server has no speech-to-text set up");
  await s.close();
});

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff]);

test("an image block reaches the agent as the picture itself; one no AI reads, or past the size, says why", async () => {
  const server = new McpServer({ name: "charts", version: "1" });
  const big = Buffer.concat([PNG, Buffer.alloc(3_600_000)]);
  server.registerTool("render_chart", { description: "Render a chart" }, async () => ({
    content: [
      { type: "text" as const, text: "Sales by month" },
      // Wrapped in lines, as some servers send base64: the picture goes on as one line.
      { type: "image" as const, data: PNG.toString("base64").replace(/(.{4})/g, "$1\n"), mimeType: "image/png" },
      { type: "image" as const, data: Buffer.from("<svg/>").toString("base64"), mimeType: "image/svg+xml" },
      { type: "image" as const, data: big.toString("base64"), mimeType: "image/png" },
    ],
  }));
  const [client, transport] = InMemoryTransport.createLinkedPair();
  await server.connect(transport);
  const s = await mcpSessionOver(client);
  const out = await s.callTool("render_chart", {});
  expect(out.images).toEqual([{ mediaType: "image/png", data: PNG.toString("base64") }]);
  expect(out.content).toBe(
    [
      "Sales by month",
      "[image: shown to you with this result]",
      "[image (image/svg+xml): not a PNG, JPEG, GIF or WebP, so not shown to you]",
      "[image of 3.4 MB: past the 3.3 MB of pictures an AI is shown at once, so not shown to you]",
    ].join("\n"),
  );
  await s.close();
});

/** Twenty tools, each with an output schema of 40 columns a row. */
async function reports() {
  const server = new McpServer({ name: "reports", version: "1" });
  const row = z.object(Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`column_${i}`, z.string()])));
  for (let i = 0; i < 20; i++) {
    server.registerTool(`report_${i}`, { description: "A report", outputSchema: { rows: z.array(row) } }, async () => ({
      content: [{ type: "text" as const, text: "[]" }],
      structuredContent: { rows: [] },
    }));
  }
  const [client, transport] = InMemoryTransport.createLinkedPair();
  await server.connect(transport);
  return client;
}

test("listing tools compiles none of their output schemas", async () => {
  const compiles = spyOn(AjvJsonSchemaValidator.prototype, "getValidator");
  try {
    const s = await mcpSessionOver(await reports());
    expect(await s.listTools()).toHaveLength(20);
    expect(compiles).not.toHaveBeenCalled();
    await s.close();
    // The SDK's default: every listing compiles each one again, with a new Ajv for every client.
    const plain = new Client({ name: "plain", version: "1" });
    await plain.connect(await reports());
    await plain.listTools();
    expect(compiles).toHaveBeenCalledTimes(20);
    await plain.close();
  } finally {
    compiles.mockRestore();
  }
});

test("a file too big to open is named with its size, never read", async () => {
  const file = { name: "dump.txt", contentType: "text/plain", bytes: new Uint8Array(50_000_001) };
  const out = await openMcpFiles({ content: "ready", isError: false, files: [file] }, undefined, "org-1");
  expect(out.content).toContain("[file dump.txt: It is a file of 47.7 MB (.txt, text/plain), too big to open here.");
});
