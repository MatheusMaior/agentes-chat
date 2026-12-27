import { foldText } from "@agenteschat/adapters";
import { and, eq, inArray, schema, sql } from "@agenteschat/db";
import { type DocBlock, documentToMarkdown, readDeck, readDocument, runsText } from "@agenteschat/live";
import { bytesToBase64 } from "@agenteschat/providers";
import type * as Y from "yjs";
import type { ArtifactDeps, ArtifactFileFormat, LiveArtifactKind, LiveExport } from "../artifacts";
import { UUID } from "../authority";
import { ValidationError } from "../errors";
import { writeDocx } from "../office/docx-write";
import { type PdfImage, pdfPicture } from "../office/pdf-images";
import { markdownToPdf, pdfDraws } from "../pdf";
import { fileFonts } from "./file-fonts";
import { rasterPicture } from "./svg";

/**
 * What a document downloads as (ADR 0200): a Word file (its own writer, pictures included; the default), Markdown or a
 * PDF (the Drive's Markdown PDF, its pictures drawn in). The Drive's downloads and `exportLive` both write it here, so a
 * document downloads the same whether a process holds it or not.
 */

/** A live file's picture by its id, for an export the caller already let through. */
export async function liveAssetBytes(deps: ArtifactDeps, orgId: string, fileId: string, assetId: string) {
  if (!UUID.test(assetId)) return null;
  const [row] = await deps.db
    .select()
    .from(schema.liveAssets)
    .where(
      and(
        eq(schema.liveAssets.orgId, orgId),
        eq(schema.liveAssets.artifactId, fileId),
        eq(schema.liveAssets.id, assetId),
      ),
    );
  if (!row) return null;
  const store = await deps.blobs.forConfig(orgId, row.storageConfigId).catch(() => null);
  const object = await store?.get(row.blobKey).catch(() => null);
  if (!object) return null;
  // Word, PowerPoint and our PDFs take PNG and JPEG: an SVG goes as a PNG when the server can draw one, else not.
  const picture = await rasterPicture({ bytes: object.body, contentType: row.contentType });
  return picture ? { bytes: picture.bytes, type: picture.contentType } : null;
}

/** One of a file's own fonts as its bytes (for a PDF to embed), or null. */
export async function liveFontBytes(deps: ArtifactDeps, orgId: string, fileId: string, assetId: string) {
  if (!UUID.test(assetId)) return null;
  const [row] = await deps.db
    .select()
    .from(schema.liveAssets)
    .where(
      and(
        eq(schema.liveAssets.orgId, orgId),
        eq(schema.liveAssets.artifactId, fileId),
        eq(schema.liveAssets.id, assetId),
      ),
    );
  if (!row?.font) return null;
  const store = await deps.blobs.forConfig(orgId, row.storageConfigId).catch(() => null);
  const object = await store?.get(row.blobKey).catch(() => null);
  return object ? object.body : null;
}

/** A document's pictures (quoted ones too), each once, with its width. */
function pictureWidths(blocks: readonly DocBlock[]) {
  const widths = new Map<string, number | undefined>();
  const visit = (list: readonly DocBlock[]) => {
    for (const b of list) {
      if (b.type === "image" && !widths.has(b.asset)) widths.set(b.asset, b.width);
      else if (b.type === "blockquote") visit(b.blocks);
    }
  };
  visit(blocks);
  return widths;
}

/** What the pictures a live file's export reads weigh as stored, each once: those it shows now, none read here. */
export async function exportPictureBytes(
  deps: ArtifactDeps,
  file: { orgId: string; id: string },
  kind: LiveArtifactKind,
  doc: Y.Doc,
): Promise<number> {
  const used =
    kind === "document"
      ? [...pictureWidths(readDocument(doc)).keys()]
      : kind === "slides"
        ? readDeck(doc).slides.flatMap((s) => [
            ...(s.bg && typeof s.bg === "object" ? [s.bg.asset] : []),
            ...s.elements.flatMap((el) => el.asset ?? []),
          ])
        : [];
  const ids = [...new Set(used)].filter((id) => UUID.test(id));
  if (ids.length === 0) return 0;
  const [sum] = await deps.db
    .select({ bytes: sql<string>`coalesce(sum(${schema.liveAssets.size}), 0)` })
    .from(schema.liveAssets)
    .where(
      and(
        eq(schema.liveAssets.orgId, file.orgId),
        eq(schema.liveAssets.artifactId, file.id),
        inArray(schema.liveAssets.id, ids),
      ),
    );
  return Number(sum?.bytes ?? 0);
}

/** Whether a document's PDF draws every character of its title and text. */
export const documentFitsPdf = (title: string, doc: Y.Doc) =>
  pdfDraws(`${title}\n${documentToMarkdown(readDocument(doc))}`);

/** A document's pictures as PDF images, each read once; one that can't be drawn is left out. */
async function documentPictures(deps: ArtifactDeps, file: { orgId: string; id: string }, blocks: readonly DocBlock[]) {
  const out = new Map<string, { image: PdfImage; width?: number }>();
  await Promise.all(
    [...pictureWidths(blocks)].map(async ([asset, width]) => {
      const got = await liveAssetBytes(deps, file.orgId, file.id, asset).catch(() => null);
      const image = got ? await pdfPicture(got.bytes) : null;
      if (image) out.set(asset, width ? { image, width } : { image });
    }),
  );
  return out;
}

/**
 * A document's pictures as `data:` addresses, for its `.md`: a downloaded file is read away from the app, where the
 * app's picture addresses (behind sign-in) don't load.
 */
async function markdownPictures(deps: ArtifactDeps, file: { orgId: string; id: string }, blocks: readonly DocBlock[]) {
  const out = new Map<string, string>();
  await Promise.all(
    [...pictureWidths(blocks).keys()].map(async (asset) => {
      const got = await liveAssetBytes(deps, file.orgId, file.id, asset).catch(() => null);
      if (got) out.set(asset, `data:${got.type};base64,${bytesToBase64(got.bytes)}`);
    }),
  );
  return out;
}

/** The body without a first heading that only repeats the title, which every download already puts first. */
function withoutTitleHeading(blocks: readonly DocBlock[], title: string): readonly DocBlock[] {
  const [first] = blocks;
  const same = first?.type === "heading" && foldText(runsText(first.runs)).trim() === foldText(title).trim();
  return same ? blocks.slice(1) : blocks;
}

const TYPES = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  md: "text/markdown; charset=utf-8",
  pdf: "application/pdf",
} as const;

/** A document written out as `format` (null: Word), or `artifact.format_unavailable`. */
export async function documentExport(
  deps: ArtifactDeps,
  file: { orgId: string; id: string; title: string },
  doc: Y.Doc,
  format: ArtifactFileFormat | null,
): Promise<LiveExport> {
  const blocks = withoutTitleHeading(readDocument(doc), file.title);
  if (format === "md") {
    const pictures = await markdownPictures(deps, file, blocks);
    // The title first, as the page shows it (a document's title is the file's own, not in its body).
    const text = `# ${file.title.replace(/\s+/g, " ").trim()}\n\n${documentToMarkdown(blocks, { picture: (a) => pictures.get(a) })}`;
    return { body: new TextEncoder().encode(text), contentType: TYPES.md, ext: "md" };
  }
  if (format === "pdf") {
    return {
      body: markdownToPdf(documentToMarkdown(blocks), {
        title: file.title,
        images: await documentPictures(deps, file, blocks),
      }),
      contentType: TYPES.pdf,
      ext: "pdf",
    };
  }
  if (format === null || format === "docx") {
    const media = (asset: string) => liveAssetBytes(deps, file.orgId, file.id, asset);
    const own = await fileFonts(deps, file.orgId, file.id);
    const fonts = new Map(own.list.map((f) => [f.id, f.family]));
    return { body: await writeDocx(blocks, { title: file.title, media, fonts }), contentType: TYPES.docx, ext: "docx" };
  }
  throw new ValidationError(
    `${format.toUpperCase()} export is not available for this file`,
    "artifact.format_unavailable",
  );
}
