const u32 = (...v: number[]) => {
  const out = new Uint8Array(v.length * 4);
  const d = new DataView(out.buffer);
  v.forEach((n, i) => {
    d.setUint32(i * 4, n);
  });
  return out;
};
function box(type: string, ...parts: Uint8Array[]) {
  const size = 8 + parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(size);
  new DataView(out.buffer).setUint32(0, size);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  let at = 8;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** An AAC file reduced to what the join reads: samples of `sizes` bytes filled with `fill`, 1024 ticks each. */
export function m4a(sizes: number[], fill: number) {
  const ftyp = box("ftyp", new TextEncoder().encode("M4A "));
  const stsd = box("stsd", u32(0, 0));
  const tables = (at: number) =>
    box(
      "stbl",
      stsd,
      box("stts", u32(0, 1, sizes.length, 1024)),
      box("stsc", u32(0, 1, 1, sizes.length, 1)),
      box("stsz", u32(0, 0, sizes.length, ...sizes)),
      box("stco", u32(0, 1, at)),
    );
  const moov = (at: number) =>
    box(
      "moov",
      box("mvhd", u32(0, 0, 0, 1000, 0)),
      box(
        "trak",
        box("tkhd", u32(0, 0, 0, 1, 0, 0)),
        box("edts", u32(0)),
        box("mdia", box("mdhd", u32(0, 0, 0, 44_100, 0)), box("minf", tables(at))),
      ),
    );
  const dataAt = ftyp.length + moov(0).length + 8;
  const total = sizes.reduce((s, n) => s + n, 0);
  const mdat = box("mdat", new Uint8Array(total).fill(fill));
  const out = new Uint8Array(ftyp.length + moov(0).length + mdat.length);
  out.set(ftyp, 0);
  out.set(moov(dataAt), ftyp.length);
  out.set(mdat, ftyp.length + moov(0).length);
  return out;
}
