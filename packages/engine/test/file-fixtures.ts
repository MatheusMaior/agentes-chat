import { zip } from "../src";

/** A PNG as far as its first bytes tell. */
export const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff]);

/** A workbook as Excel writes one: shared strings, an inline string, a number, a boolean, a gap between columns. */
export function xlsxFixture(): Uint8Array {
  return zip([
    [
      "xl/workbook.xml",
      '<workbook><sheets><sheet name="Preços &amp; prazos" sheetId="1" r:id="rId1"/><sheet name="Vazia" sheetId="2" r:id="rId2"/></sheets></workbook>',
    ],
    [
      "xl/_rels/workbook.xml.rels",
      '<Relationships><Relationship Id="rId1" Type="ws" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="ws" Target="/xl/worksheets/sheet2.xml"/></Relationships>',
    ],
    [
      "xl/sharedStrings.xml",
      "<sst><si><t>Item</t></si><si><t>Preço</t></si><si><r><t>Café, </t></r><r><t>moído</t></r></si></sst>",
    ],
    [
      "xl/worksheets/sheet1.xml",
      '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2" t="inlineStr"><is><t>sim</t></is></c><c r="C2"><v>12.5</v></c><c r="D2" t="b"><v>1</v></c></row></sheetData></worksheet>',
    ],
    ["xl/worksheets/sheet2.xml", "<worksheet><sheetData/></worksheet>"],
  ]);
}

export function pptxFixture(): Uint8Array {
  return zip([
    ["ppt/slides/slide10.xml", "<p:sld><a:p><a:r><a:t>Dez</a:t></a:r></a:p></p:sld>"],
    [
      "ppt/slides/slide2.xml",
      "<p:sld><a:p><a:r><a:t>Metas &amp; prazos</a:t></a:r></a:p><a:p><a:r><a:t>Q4</a:t></a:r></a:p></p:sld>",
    ],
    ["ppt/presentation.xml", "<p:presentation/>"],
  ]);
}

/** An OLE compound file (old Office, Outlook) of these streams; `storage/stream` puts one in a storage of the root. */
export function compoundFixture(streams: Record<string, Uint8Array>): Uint8Array {
  const SECTOR = 512;
  const NONE = 0xffffffff;
  const END = 0xfffffffe;
  const sectors: Uint8Array[] = [];
  const next: number[] = [];
  /** Writes bytes as a chain of sectors, and answers with the first. */
  const chain = (bytes: Uint8Array) => {
    if (bytes.length === 0) return END;
    const first = sectors.length;
    for (let at = 0; at < bytes.length; at += SECTOR) {
      const sector = new Uint8Array(SECTOR);
      sector.set(bytes.subarray(at, at + SECTOR));
      sectors.push(sector);
      next.push(at + SECTOR < bytes.length ? sectors.length : END);
    }
    return first;
  };
  type Entry = { name: string; type: number; right: number; child: number; start: number; size: number };
  const entries: Entry[] = [{ name: "Root Entry", type: 5, right: NONE, child: NONE, start: END, size: 0 }];
  const add = (parent: Entry, entry: Omit<Entry, "right" | "child">) => {
    const made = { ...entry, right: parent.child, child: NONE };
    parent.child = entries.push(made) - 1;
    return made;
  };
  const storages = new Map<string, Entry>();
  for (const [path, bytes] of Object.entries(streams)) {
    const [folder, name] = path.includes("/") ? (path.split("/") as [string, string]) : [null, path];
    let parent = entries[0] as Entry;
    if (folder) {
      parent = storages.get(folder) ?? add(parent, { name: folder, type: 1, start: 0, size: 0 });
      storages.set(folder, parent);
    }
    add(parent, { name, type: 2, start: chain(bytes), size: bytes.length });
  }
  const directory = new Uint8Array(Math.ceil(entries.length / 4) * SECTOR);
  const dir = new DataView(directory.buffer);
  entries.forEach((e, i) => {
    const at = i * 128;
    [...e.name].forEach((c, k) => {
      dir.setUint16(at + k * 2, c.charCodeAt(0), true);
    });
    dir.setUint16(at + 0x40, (e.name.length + 1) * 2, true);
    dir.setUint8(at + 0x42, e.type);
    dir.setUint32(at + 0x44, NONE, true);
    dir.setUint32(at + 0x48, e.right, true);
    dir.setUint32(at + 0x4c, e.child, true);
    dir.setUint32(at + 0x74, e.start, true);
    dir.setUint32(at + 0x78, e.size, true);
  });
  const directoryStart = chain(directory);
  const fatCount = Math.ceil((sectors.length + 1) / 127);
  const fatStart = sectors.length;
  const fat = new Uint32Array(fatCount * 128).fill(NONE);
  fat.set(next);
  const out = new Uint8Array((1 + fatStart + fatCount) * SECTOR);
  const head = new DataView(out.buffer);
  out.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  head.setUint16(0x1e, 9, true);
  head.setUint16(0x20, 6, true);
  head.setUint32(0x2c, fatCount, true);
  head.setUint32(0x30, directoryStart, true);
  // No small-stream table: every stream is kept in whole sectors.
  head.setUint32(0x38, 0, true);
  head.setUint32(0x3c, END, true);
  head.setUint32(0x44, END, true);
  for (let i = 0; i < 109; i++) head.setUint32(0x4c + i * 4, i < fatCount ? fatStart + i : NONE, true);
  sectors.forEach((sector, i) => {
    out.set(sector, (i + 1) * SECTOR);
  });
  out.set(new Uint8Array(fat.buffer), (fatStart + 1) * SECTOR);
  return out;
}

/** One tar entry as GNU tar writes it; `size` may lie, and `extra` sets the header's other bytes. */
export function tarEntry(
  name: string,
  data: Uint8Array | string = "",
  { type = "0", size, extra }: { type?: string; size?: number; extra?: [number, string][] } = {},
): Uint8Array {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  const out = new Uint8Array(512 + Math.ceil(bytes.length / 512) * 512);
  const put = (at: number, text: string) => out.set(new TextEncoder().encode(text), at);
  put(0, name);
  put(100, "0000644\0");
  put(124, `${(size ?? bytes.length).toString(8).padStart(11, "0")}\0`);
  put(148, "        ");
  put(156, type);
  put(257, "ustar\0" + "00");
  for (const [at, text] of extra ?? []) put(at, text);
  const sum = out.subarray(0, 512).reduce((n, b) => n + b, 0);
  put(148, `${sum.toString(8).padStart(6, "0")}\0 `);
  out.set(bytes, 512);
  return out;
}

export const tar = (...entries: Uint8Array[]) => new Uint8Array(Buffer.concat([...entries, new Uint8Array(1024)]));
