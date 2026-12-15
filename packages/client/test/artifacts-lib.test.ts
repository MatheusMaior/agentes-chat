import { describe, expect, test } from "bun:test";
import { artifactRefs, documentStart, messageAlbum, parseDelimited, talkFileOf } from "../src/lib/artifacts";

describe("a message's files (`meta.artifacts`)", () => {
  test("a file listed twice shows once, at its newest version", () => {
    const meta = {
      artifacts: [
        { id: "a", version: 1 },
        { id: "b", version: 1 },
        { id: "a", version: 1 },
        { id: "a", version: 2 },
      ],
    };
    expect(artifactRefs(meta)).toEqual([
      { id: "a", version: 2 },
      { id: "b", version: 1 },
    ]);
  });

  test("only entries it can show", () => {
    expect(artifactRefs({ artifacts: [null, { id: 1 }, { id: "x", deleted: true, title: "x.png" }] })).toEqual([
      { id: "x", deleted: true, title: "x.png" },
    ]);
    expect(artifactRefs(undefined)).toEqual([]);
  });
});

describe("talkFileOf (a message whose talk is its file's comments)", () => {
  const none = () => undefined;
  test("one picture, video, PDF or page: its comments", () => {
    expect(talkFileOf([{ id: "p", version: 1, contentType: "image/png" }], none)).toBe("p");
    expect(talkFileOf([{ id: "d", version: 1, contentType: "application/pdf" }], none)).toBe("d");
    // An agent's page is told by the file the app holds.
    expect(talkFileOf([{ id: "h", version: 3 }], () => ({ kind: "html" }))).toBe("h");
  });

  test("two files, another kind, a removed file or nothing known: the message's own thread", () => {
    const png = { id: "p", version: 1, contentType: "image/png" };
    expect(talkFileOf([png, { ...png, id: "q" }], none)).toBeNull();
    expect(talkFileOf([{ id: "z", version: 1, contentType: "application/zip" }], none)).toBeNull();
    expect(talkFileOf([{ id: "x", deleted: true, contentType: "image/png" }], none)).toBeNull();
    expect(talkFileOf([{ id: "h", version: 1 }], none)).toBeNull();
    expect(talkFileOf([{ id: "s", version: 1 }], () => ({ kind: "spreadsheet" }))).toBeNull();
    expect(talkFileOf([], none)).toBeNull();
  });
});

describe("parseDelimited (a CSV's tile cover)", () => {
  test("its first lines as rows, quotes understood, CRLF too, no more than asked", () => {
    const csv = 'Cliente,Valor\r\n"Acme, Ltda",10\r\n"Diz ""oi""",20\r\nBeta,30\r\n';
    expect(parseDelimited(csv, ",", 3)).toEqual([
      ["Cliente", "Valor"],
      ["Acme, Ltda", "10"],
      ['Diz "oi"', "20"],
    ]);
    expect(parseDelimited("a\tb\n1\t2", "\t", 10)).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });
});

describe("documentStart (a document's tile cover)", () => {
  test("a short document whole; a long one cut at its last line within the limit", () => {
    expect(documentStart("# Título\n\nTexto", 100)).toBe("# Título\n\nTexto");
    const long = `# Título\n\n${"a".repeat(60)}\n${"b".repeat(60)}`;
    expect(documentStart(long, 100)).toBe(`# Título\n\n${"a".repeat(60)}`);
    // No line break in the second half: cut at the limit.
    expect(documentStart("x".repeat(150), 100)).toBe("x".repeat(100));
  });
});

describe("a message's media album", () => {
  const media = (name: string) => /\.(png|mp4)$/.test(name);
  test("a single photo or video keeps its own view, even with other files beside it", () => {
    expect(messageAlbum(["still.png", "plan.pdf"], media)).toBeNull();
    expect(messageAlbum(["plan.pdf", "demo.mp4"], media)).toBeNull();
    expect(messageAlbum([], media)).toBeNull();
  });

  test("the gallery skips documents while the complete list keeps the original order", () => {
    const files = Object.freeze(["1.png", "plan.pdf", "2.mp4", "3.png", "notes.txt", "4.mp4", "5.png", "map.pdf"]);
    expect(messageAlbum(files, media)).toEqual({
      media: ["1.png", "2.mp4", "3.png", "4.mp4", "5.png"],
      tiles: ["1.png", "2.mp4", "3.png", "4.mp4"],
      rows: ["plan.pdf", "notes.txt"],
      moreMedia: 1,
      moreFiles: 1,
    });
    expect(files[1]).toBe("plan.pdf");
  });
});
