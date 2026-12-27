import { describe, expect, test } from "bun:test";
import { fileCards } from "../src/lib/card-files";
import {
  isCodeName,
  isConvertedPicture,
  isFontFile,
  isJsonFile,
  isOfficePreview,
  isRawPicture,
  mediaKindOfType,
  previewKind,
  previewKindOfName,
} from "../src/lib/files";
import { notebookParts } from "../src/lib/ipynb";

describe("which files preview, and how", () => {
  test("pictures, videos and sounds a browser may draw or play", () => {
    for (const type of ["image/avif", "image/bmp", "image/x-icon"]) expect(previewKind(type)).toBe("image");
    expect(previewKindOfName("Icon.ICO")).toBe("image");
    expect(previewKind("video/x-matroska")).toBe("video");
    expect(previewKind("application/octet-stream", "take.aiff")).toBe("audio");
  });

  test("what the server reads out, the name over a type many formats share", () => {
    expect(previewKind("application/msword")).toBe("office-text");
    expect(previewKind("application/octet-stream", "Book.EPUB")).toBe("office-text");
    expect(previewKind("application/zip")).toBe("office-text");
    expect(previewKind("application/zip", "plan.docx")).toBe("office-doc");
    expect(previewKind("application/octet-stream", "macros.xlsm")).toBe("office-sheet");
    expect(isOfficePreview("office-text")).toBe(true);
    // No reader opens it.
    expect(previewKind("application/octet-stream", "files.7z")).toBeNull();
  });

  test("a picture to convert is none a list draws; comments stay on the types the server gives them to", () => {
    expect(isConvertedPicture("IMG_1.HEIC")).toBe(true);
    expect(isConvertedPicture("scan", "image/tiff")).toBe(true);
    expect(isConvertedPicture("a.png", "image/png")).toBe(false);
    expect(isRawPicture("DSC_1.NEF")).toBe(true);
    expect(isRawPicture("scan.tif")).toBe(false);
    expect(previewKind("image/heic")).toBeNull();
    expect(mediaKindOfType("image/png; charset=binary")).toBe("image");
    expect(mediaKindOfType("image/avif")).toBeNull();
    expect(mediaKindOfType("application/zip")).toBeNull();
  });

  test("fonts, data and code by their names", () => {
    expect(isFontFile("Brand.woff2")).toBe(true);
    expect(isJsonFile("map.geojson")).toBe(true);
    expect(isCodeName("deploy.ps1")).toBe(true);
  });
});

describe("a notebook's parts", () => {
  test("cells, what they printed and their plots, in order", () => {
    const book = {
      metadata: { language_info: { name: "r" } },
      cells: [
        { cell_type: "markdown", source: ["# Sales\n", "By month"] },
        {
          cell_type: "code",
          source: "plot(x)",
          outputs: [
            { output_type: "stream", text: ["one\n", "two\n"] },
            { output_type: "display_data", data: { "image/png": "aGk=\n", "text/plain": "<Figure>" } },
            { output_type: "error", evalue: "no", traceback: ["\u001b[0;31mError\u001b[0m: no"] },
          ],
        },
      ],
    };
    expect(notebookParts(JSON.stringify(book))).toEqual([
      { kind: "markdown", text: "# Sales\nBy month" },
      { kind: "code", text: "plot(x)", lang: "r" },
      { kind: "output", text: "one\ntwo" },
      { kind: "image", src: "data:image/png;base64,aGk=" },
      { kind: "output", text: "Error: no" },
    ]);
  });

  test("a plot says its size, so its place is kept", () => {
    const png = btoa("\x89PNG\r\n\x1a\n\0\0\0\rIHDR\0\0\x02\x80\0\0\x01\xe0\x08\x06\0\0\0");
    const book = { cells: [{ cell_type: "code", source: "", outputs: [{ data: { "image/png": png } }] }] };
    expect(notebookParts(JSON.stringify(book))).toEqual([
      { kind: "image", src: `data:image/png;base64,${png}`, width: 640, height: 480 },
    ]);
  });

  test("words in lists without end are no words, and never bring the page down", () => {
    const deep = `${"[".repeat(100_000)}"a"${"]".repeat(100_000)}`;
    const book = `{"cells":[{"cell_type":"code","source":["x",${deep}],"outputs":[{"traceback":[${deep},"no"]}]}]}`;
    expect(notebookParts(book)).toEqual([
      { kind: "code", text: "x", lang: "python" },
      { kind: "output", text: "no" },
    ]);
  });

  test("anything else is none, however it is broken", () => {
    for (const text of ["", "[]", "null", "{", '{"cells":1}']) expect(notebookParts(text)).toBeNull();
    expect(notebookParts('{"cells":[null,{"cell_type":"code","source":5,"outputs":[1]}]}')).toEqual([]);
  });
});

describe("calendar and contact files", () => {
  test("an event: when in its own zone, where, who and what, never its alarm's words", () => {
    const ics = [
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "SUMMARY:Review\\, part 2",
      'DTSTART;TZID="America/Sao_Paulo":20260310T140000',
      "DTEND;TZID=America/Sao_Paulo:20260310T150000",
      "LOCATION:Room 4",
      'ORGANIZER;CN="Ana: Lead":mailto:ana@example.com',
      "ATTENDEE:mailto:bo@example.com",
      "DESCRIPTION:Bring the",
      "  numbers\\nand coffee",
      "BEGIN:VALARM",
      "DESCRIPTION:Reminder",
      "END:VALARM",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");
    const [card, ...rest] = fileCards(ics, "en");
    expect(rest).toEqual([]);
    expect({ ...card, lines: card?.lines.map((l) => l.replaceAll("\u202f", " ")) }).toEqual({
      title: "Review, part 2",
      lines: [
        "Tuesday, March 10, 2026, 2:00 PM – 3:00 PM (America/Sao_Paulo)",
        "Room 4",
        "Ana: Lead, bo@example.com",
        "Bring the numbers\nand coffee",
      ],
    });
  });

  test("a whole day has no hour and no second day", () => {
    const ics = "BEGIN:VEVENT\nSUMMARY:Off\nDTSTART;VALUE=DATE:20260310\nDTEND;VALUE=DATE:20260311\nEND:VEVENT";
    expect(fileCards(ics, "en")).toEqual([{ title: "Off", lines: ["Tuesday, March 10, 2026"] }]);
  });

  test("people, an old phone's quoted words too", () => {
    const vcf = [
      "BEGIN:VCARD",
      "VERSION:2.1",
      "N;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:Mu=C3=B1oz;Jos=C3=",
      "=A9;;;",
      "TEL;CELL:+1 555 0100",
      "END:VCARD",
      "BEGIN:VCARD",
      "FN:Bo",
      "ORG:Acme;Sales",
      "item1.EMAIL;TYPE=work:bo@example.com",
      "ADR;TYPE=work:;;1 Main St;Springfield;;00000;USA",
      "END:VCARD",
    ].join("\r\n");
    expect(fileCards(vcf, "en")).toEqual([
      { title: "Muñoz José", lines: ["+1 555 0100"] },
      { title: "Bo", lines: ["Acme, Sales", "bo@example.com", "1 Main St, Springfield, 00000, USA"] },
    ]);
    expect(fileCards("just words", "en")).toEqual([]);
    const fruit = "BEGIN:VCARD\nFN;ENCODING=QUOTED-PRINTABLE:abc=20=F0=9F=8D=8B 🍋 a=b\nEND:VCARD";
    expect(fileCards(fruit, "en")).toEqual([{ title: "abc 🍋 🍋 a=b", lines: [] }]);
  });

  test("one card closed again and again takes its lines once", () => {
    const n = 2_000;
    const start = performance.now();
    const cards = fileCards(`${"BEGIN:VCARD\n".repeat(n)}${"TEL:1\n".repeat(n)}${"END:VCARD\n".repeat(n)}`, "en");
    expect(cards.reduce((all, card) => all + card.lines.length, 0)).toBe(n);
    expect(performance.now() - start).toBeLessThan(1_000);
  });
});
