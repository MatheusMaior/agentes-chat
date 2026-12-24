import { ValidationError } from "@agenteschat/engine";

/** A request's body of exactly `size` bytes, into one buffer of that size; refused as soon as it is longer. */
export async function readBytes(req: Request, size: number): Promise<Uint8Array> {
  const wrong = () => new ValidationError(`this part is ${size} bytes`, "upload.part_size");
  const said = req.headers.get("content-length");
  if (said !== null && Number(said) !== size) throw wrong();
  const out = new Uint8Array(size);
  let at = 0;
  if (req.body) {
    for await (const chunk of req.body) {
      if (at + chunk.byteLength > size) throw wrong();
      out.set(chunk, at);
      at += chunk.byteLength;
    }
  }
  if (at !== size) throw wrong();
  return out;
}
