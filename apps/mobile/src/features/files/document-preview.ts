import { codeLangOfPath, formatJson } from "@agenteschat/client/lib/code";
import { isCodeName, isJsonFile, MAX_PREVIEW_BYTES, mediaKindOfArtifact } from "@agenteschat/client/lib/files";
import { type FileInfo, type FileView, utf8Bytes } from "./logic";

/** These previews keep the complete string in memory. Check the upload metadata before requesting its bytes.
 * A generated HTML page is already inline and has no file size. */
export function documentTooLarge(info: Pick<FileInfo, "view" | "size"> | null, inlineHtml?: string): boolean {
  if (!info || (info.view !== "text" && info.view !== "markdown" && info.view !== "html")) return false;
  if (info.size !== null) return info.size > MAX_PREVIEW_BYTES;
  // Each UTF-16 unit contributes at most three UTF-8 bytes. Only scan pages near the limit.
  if (!inlineHtml || inlineHtml.length <= MAX_PREVIEW_BYTES / 3) return false;
  return inlineHtml.length > MAX_PREVIEW_BYTES || utf8Bytes(inlineHtml) > MAX_PREVIEW_BYTES;
}

/** A filename can open a PDF or HTML preview even when the server does not support comments on the upload. */
export function supportsDocumentTalk(view: FileView | undefined, detail: Parameters<typeof mediaKindOfArtifact>[0]) {
  const kind = mediaKindOfArtifact(detail);
  return (view === "pdf" && kind === "pdf") || (view === "html" && kind === "page");
}

/** Budget 256 Ki characters for synchronous JSON formatting. A small nested array
 * can grow quadratically when formatted. Count a line break and two spaces per level outside strings,
 * conservatively including empty objects. Larger files still open as highlighted, chunked source. */
function fitsJsonFormat(source: string): boolean {
  let room = 256 * 1024 - source.length;
  if (room < 0) return false;
  let quoted = false;
  let depth = 0;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (quoted && ch === "\\") {
      i++;
      continue;
    }
    if (ch === '"') quoted = !quoted;
    if (quoted) continue;
    if (ch === ":") room--;
    else {
      if (ch === "[" || ch === "{") depth++;
      else if (ch === "]" || ch === "}") depth--;
      else if (ch !== ",") continue;
      room -= 1 + 2 * depth;
    }
    if (room < 0 || depth < 0) return false;
  }
  return true;
}

/** Format a JSON upload once. Keep its original text for Copy and for switching back to the source. */
export function documentText(name: string, mime: string, source: string) {
  const json = isJsonFile(name, mime);
  const formatted = json && fitsJsonFormat(source) ? formatJson(source) : null;
  return {
    language: json ? "json" : isCodeName(name) ? codeLangOfPath(name) : "",
    formatted: formatted !== null && formatted !== source.trim() ? formatted : null,
  };
}

/** Remount once if the OS discarded the page. A recurring termination or a load error needs an explicit retry. */
type PageState = "open" | "restored" | "failed";
export function documentPage(state: PageState, event: "discarded" | "error" | "retry"): PageState {
  if (event === "retry") return "open";
  return event === "discarded" && state === "open" ? "restored" : "failed";
}
