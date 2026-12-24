import { describe, expect, test } from "bun:test";
import type { ArtifactContent, ArtifactDetail } from "@agenteschat/client";
import type { TFunction } from "i18next";
import { fileRowOf, wrappingName } from "../../src/features/files/file-row";

const t = ((key: string, options?: Record<string, unknown>) =>
  `${key}${options ? `(${Object.values(options).join(",")})` : ""}`) as unknown as TFunction;

const detail = (title: string, content: Partial<ArtifactContent> & { kind: ArtifactContent["kind"] }) =>
  ({ id: "f1", kind: content.kind, title, version: 1, shownVersion: 1, content }) as ArtifactDetail;

describe("a file's row on a message", () => {
  test("says its name, its type and its size, the same before and after its details load", () => {
    const sent = { title: "brief.pdf", name: "brief.pdf", size: 2048 };
    const loaded = detail("brief.pdf", {
      kind: "file",
      name: "brief.pdf",
      contentType: "application/pdf",
      size: 2048,
      sha256: "",
    });
    const before = fileRowOf(t, "en", sent, undefined);
    expect(before).toEqual({ name: "brief.pdf", meta: "PDF · 2 kB", icon: "doc" });
    expect(fileRowOf(t, "en", sent, loaded)).toEqual(before);
  });

  test("a file the message says nothing of waits for its details, and says when they can't be read", () => {
    const file = { title: "Plan" };
    expect(fileRowOf(t, "en", file, undefined).meta).toBe("mobile.common.loading");
    expect(fileRowOf(t, "en", file, undefined, true).meta).toBe("mobile.files.loadFailed");
  });

  test("what an agent made says its kind and how much it holds", () => {
    const row = (content: Parameters<typeof detail>[1]) => fileRowOf(t, "en", { title: "x" }, detail("Sales", content));
    expect(row({ kind: "document", markdown: "# Hi" } as never)).toEqual({
      name: "Sales",
      meta: "artifacts.kind.document",
      icon: "doc",
    });
    expect(row({ kind: "table", columns: ["a"], rows: [["1"], ["2"]] } as never)).toMatchObject({
      meta: "artifacts.kind.table · artifacts.rows(2)",
      icon: "list",
    });
    expect(row({ kind: "slides", preview: { count: 8 } } as never)).toMatchObject({
      meta: "artifacts.kind.slides · mobile.live.card.slides(8)",
      icon: "slides",
    });
    expect(row({ kind: "diff", files: [{ path: "a.ts", patch: "+one\n-two\n+three" }] } as never)).toMatchObject({
      meta: "artifacts.files(1) · artifacts.counts(2,1)",
      icon: "code",
    });
  });
});

test("a name wraps after its separators, and keeps its extension with its last word", () => {
  expect(wrappingName("brief-of_the.new plan-v2.docx").split("\u200b")).toEqual([
    "brief-",
    "of_",
    "the.",
    "new plan-",
    "v2.docx",
  ]);
  expect(wrappingName("Launch plan")).toBe("Launch plan");
  expect(wrappingName("notes.txt")).toBe("notes.txt");
});
