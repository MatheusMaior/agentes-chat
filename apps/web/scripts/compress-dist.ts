/**
 * Beside each script, stylesheet and other text file of the build, its Brotli and gzip copies (`app.js.br`,
 * `app.js.gz`): the server sends them to a browser that takes them (`serveStatic` with `precompressed`), so a server
 * with nothing in front of it (a self-hosted one) sends about a quarter of the bytes. Pages are left plain: the server
 * rewrites their HTML. `bun scripts/compress-dist.ts [dist]`
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { brotliCompress, constants, gzip } from "node:zlib";

const COMPRESSED = /\.(js|mjs|css|svg|json|webmanifest|wasm)$/;
/** Smaller files gain nothing worth a second file. */
const MIN_BYTES = 1024;

/** The calls that hand the work to threads: one file at a time on one core took 22 of a build's 26 s. */
const brotli = promisify(brotliCompress);
const gz = promisify(gzip);

export async function compressDist(dir: string) {
  const files = (readdirSync(dir, { recursive: true }) as string[])
    .map((name) => join(dir, name))
    .filter((path) => COMPRESSED.test(path) && statSync(path).isFile() && statSync(path).size >= MIN_BYTES);
  await Promise.all(
    files.map(async (path) => {
      const bytes = readFileSync(path);
      const params = { [constants.BROTLI_PARAM_QUALITY]: 10, [constants.BROTLI_PARAM_SIZE_HINT]: bytes.byteLength };
      const [br, gzipped] = await Promise.all([brotli(bytes, { params }), gz(bytes, { level: 9 })]);
      writeFileSync(`${path}.br`, br);
      writeFileSync(`${path}.gz`, gzipped);
    }),
  );
  return files.length;
}

if (import.meta.main) {
  const dir = process.argv[2] ?? join(import.meta.dir, "..", "dist");
  console.log(`compressed ${await compressDist(dir)} files in ${dir}`);
}
