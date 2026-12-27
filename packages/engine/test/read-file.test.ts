import { describe, expect, test } from "bun:test";
import { gzipSync } from "node:zlib";
import { MAX_TEXT_PREVIEW_BYTES } from "@agenteschat/tokens/files";
import { zip } from "../src";
import { isReadFile, readFileHtml } from "../src/live/read-file";
import { PNG, tar, tarEntry } from "./file-fixtures";

const bytesOf = (s: string) => new TextEncoder().encode(s);
const read = (name: string, bytes: Uint8Array) =>
  readFileHtml({ name, contentType: "application/octet-stream", bytes });

describe("files read out as a page", () => {
  test("which files: by name or by type, never one the apps draw themselves", () => {
    expect(isReadFile("Old.DOC")).toBe(true);
    expect(isReadFile("letter", "application/rtf; charset=binary")).toBe(true);
    expect(isReadFile("costs.xlsx")).toBe(false);
    expect(isReadFile("notes.txt", "text/plain")).toBe(false);
    expect(isReadFile("x.constructor")).toBe(false);
  });

  test("a document's words, its headings as headings and its markup as text", async () => {
    const odt = zip([
      ["mimetype", "application/vnd.oasis.opendocument.text"],
      [
        "content.xml",
        `<office:document-content xmlns:office="o" xmlns:text="t"><text:h text:outline-level="2">Plan &amp; goals</text:h><text:p>&lt;script&gt;alert(1)&lt;/script&gt;</text:p></office:document-content>`,
      ],
    ]);
    const html = await read("plan.odt", odt);
    expect(html).toContain("<h2>Plan &amp; goals</h2>");
    expect(html).toContain("<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>");
    expect(html).not.toContain("<script");
    expect(await read("letter.rtf", bytesOf("{\\rtf1\\ansi Dear Ana,\\par See you soon.}"))).toContain(
      "<p>Dear Ana,\nSee you soon.</p>",
    );
  });

  test("a slide's number stands alone, with none of the words an AI is told", async () => {
    const odp = zip([
      ["mimetype", "application/vnd.oasis.opendocument.presentation"],
      [
        "content.xml",
        `<o:d xmlns:o="o" xmlns:draw="d" xmlns:text="t"><draw:page><text:p>Hello</text:p></draw:page></o:d>`,
      ],
    ]);
    const html = await read("deck.odp", odp);
    expect(html).toContain("<h2>1</h2>\n<p>Hello</p>");
    expect(html).not.toContain("Slide");
  });

  test("an email: subject, people, date, words and what is attached", async () => {
    const eml = [
      "From: Ana <ana@example.com>",
      "To: Bo <bo@example.com>",
      "Subject: Prices <new>",
      "Date: Fri, 25 Dec 2026 14:03:00 +0000",
      'Content-Type: multipart/mixed; boundary="b"',
      "",
      "--b",
      "Content-Type: text/plain",
      "",
      "See the list.",
      "--b",
      'Content-Disposition: attachment; filename="list.csv"',
      "Content-Type: text/csv",
      "",
      "a,b",
      "--b--",
      "",
    ].join("\r\n");
    const html = await read("prices.eml", bytesOf(eml));
    expect(html).toContain("<h1>Prices &lt;new&gt;</h1>");
    expect(html).toContain("Ana &lt;ana@example.com&gt; → Bo &lt;bo@example.com&gt;\n2026-12-25 14:03 UTC");
    expect(html).toContain("See the list.");
    expect(html).toContain("<span>list.csv</span>");
  });

  test("an archive's files by name and size, escaped, through a gzip too", async () => {
    const html = await read("files.zip", zip([["docs/<b>.txt", "hello"]]));
    expect(html).toContain("<li><span>docs/&lt;b&gt;.txt</span><span>5 bytes</span></li>");
    const packed = new Uint8Array(gzipSync(tar(tarEntry("a.txt", "one"))));
    expect(await read("backup.tgz", packed)).toContain("<span>a.txt</span>");
    expect(await read("server.log.gz", new Uint8Array(gzipSync("# started\nready")))).toContain(
      "<pre># started\nready</pre>",
    );
    // A gzip in a gzip is named, never opened again.
    const twice = new Uint8Array(gzipSync(gzipSync("deep")));
    expect(await read("twice.gz.gz", twice)).toContain("<span>twice.gz</span>");
  });

  test("a design file shows the picture it carries; one with none, its files", async () => {
    const sketch = zip([
      ["document.json", "{}"],
      ["previews/preview.png", PNG],
    ]);
    expect(await read("home.sketch", sketch)).toContain('src="data:image/png;base64,');
    // What only calls itself a picture never goes in the page.
    const forged = await read("home.sketch", zip([["previews/preview.png", "<svg onload=alert(1)>"]]));
    expect(forged).not.toContain("<img");
    expect(forged).toContain("<span>previews/preview.png</span>");
    // A damaged one is passed over.
    const damaged = Uint8Array.from(sketch);
    damaged[Buffer.from(sketch).indexOf("previews/preview.png") - 30] = 0;
    expect(await read("home.sketch", damaged)).toContain("<span>previews/preview.png</span>");
    // A plain zip lists its files even with such a name among them.
    expect(await read("site.zip", zip([["preview.png", PNG]]))).toContain("<span>preview.png</span>");
  });

  test("a page holds so much text and no more, however small the file it was packed in", async () => {
    const max = MAX_TEXT_PREVIEW_BYTES;
    const html = await read("big.log.gz", new Uint8Array(gzipSync('"'.repeat(max + 1_000_000))));
    expect(html.length).toBeLessThan(max * 6 + 5_000);
    expect(html).toEndWith("&quot;…</pre>");
    const long = "a".repeat(max + 1);
    for (const [name, body] of [
      ["old.doc", long],
      ["letter.rtf", `{\\rtf1 ${long}}`],
      ["mail.eml", `From: a@example.com\r\nSubject: ${long}\r\n\r\n${long}`],
    ] as const) {
      const page = await read(name, bytesOf(body));
      expect(page.length).toBeLessThan(max + 10_000);
      expect(page).toContain("a…</p");
    }
    expect(await read("names.zip", zip([["n".repeat(5_000), ""]]))).toContain(`<span>${"n".repeat(1_000)}…</span>`);
  });

  test("a document cut short ends in an ellipsis, never in words said to an AI", async () => {
    const html = await read("long.rtf", bytesOf(`{\\rtf1 Hello${"{}".repeat(2_500_001)} end}`));
    expect(html).toEndWith("<p>Hello\n…</p>");
    // A workbook that lost its name is still read as one.
    const book = zip([
      ["xl/workbook.xml", '<workbook><sheet name="Costs" r:id="r1"/></workbook>'],
      ["xl/_rels/workbook.xml.rels", '<Relationship Id="r1" Target="worksheets/sheet1.xml"/>'],
      ["xl/worksheets/sheet1.xml", '<c r="A1"><v>7</v></c><c r="A900000"><v>8</v></c>'],
    ]);
    expect(await read("download.zip", book)).toEndWith("<h2>Costs</h2>\n<p>7\n…</p>");
  });

  test("a file with no words is unreadable, never an empty page", async () => {
    const nothing = [
      ["blank.eml", bytesOf("\r\n\r\n \r\n")],
      ["blank.log.gz", new Uint8Array(gzipSync("  \n\t\n"))],
      ["blank.rtf", bytesOf("{\\rtf1 }")],
    ] as const;
    for (const [name, bytes] of nothing)
      await expect(read(name, bytes)).rejects.toMatchObject({ code: "office.unreadable" });
    // One with a subject alone shows it, and no more.
    const subject = await read("short.eml", bytesOf("Subject: Lunch?\r\n\r\n"));
    expect(subject).toEndWith("<header><h1>Lunch?</h1></header>");
  });

  test("a file that is none of what its name says is unreadable", async () => {
    await expect(read("old.doc", new Uint8Array([0, 1, 2, 3]))).rejects.toMatchObject({ code: "office.unreadable" });
  });
});
