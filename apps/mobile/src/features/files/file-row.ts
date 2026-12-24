import type { ArtifactContent, ArtifactDetail } from "@agenteschat/client";
import { patchCounts } from "@agenteschat/client/lib/artifacts";
import { fileIcon } from "@agenteschat/client/lib/files";
import { nameShape } from "@agenteschat/ui/file-name";
import type { TFunction } from "i18next";
import type { IconName } from "../../ui/icons.data";
import { LIVE_ICON } from "../live-files/routes";
import { fileFacts, fileInfo } from "./logic";

/** What a file's row on a message says: its name, its kind and how big it is, and the icon of its kind. */
export interface FileRowWords {
  name: string;
  meta: string;
  icon: IconName;
}

const KIND_ICON: Record<Exclude<ArtifactContent["kind"], "file">, IconName> = {
  ...LIVE_ICON,
  table: "list",
  diff: "code",
  diagram: "chart",
  html: "globe",
  block: "globe",
  poll: "check",
  choices: "check",
};

/** The app's icon for a file's type, as its details (`FileInfo.type`) or its name (`fileIcon`) tell it. */
function iconOf(type: string): IconName {
  switch (type) {
    case "video":
      return "play";
    case "table":
      return "list";
    case "code":
    case "diff":
      return "code";
    case "pdf":
    case "document":
      return "doc";
    case "archive":
    case "image":
    case "slides":
    case "spreadsheet":
    case "text":
      return type;
    default:
      return "file";
  }
}

/** A row from what the message knows of the file, then from its details: the same name in the same place. */
export function fileRowOf(
  t: TFunction,
  locale: string,
  file: { title: string; name?: string | undefined; size?: number | undefined },
  detail: ArtifactDetail | undefined,
  failed = false,
): FileRowWords {
  if (!detail) {
    const name = file.title || file.name || "";
    const facts = file.size === undefined ? "" : fileFacts(file.name || name, file.size, locale);
    const meta = failed ? t("mobile.files.loadFailed") : facts || t("mobile.common.loading");
    return { name, meta, icon: iconOf(fileIcon(file.name || name)) };
  }
  const content = detail.content;
  if (content.kind !== "file")
    return { name: detail.title || file.title, meta: metaOf(t, content), icon: KIND_ICON[content.kind] };
  const info = fileInfo(detail);
  return {
    name: info.name || file.title,
    meta: fileFacts(info.name || detail.title, content.size, locale),
    icon: iconOf(info.type),
  };
}

/** "Tabela · 15 linhas", "2 arquivos · +58 −31", "Apresentação · 8 slides"; a document says only what it is. */
function metaOf(t: TFunction, content: Exclude<ArtifactContent, { kind: "file" }>) {
  const kind = t(`artifacts.kind.${content.kind}`);
  switch (content.kind) {
    case "table":
      return `${kind} · ${t("artifacts.rows", { count: content.rows.length })}`;
    case "spreadsheet":
      return `${kind} · ${t("mobile.live.card.sheets", { count: content.preview.sheets })}`;
    case "slides":
      return `${kind} · ${t("mobile.live.card.slides", { count: content.preview.count })}`;
    case "canvas":
      return `${kind} · ${t("mobile.live.card.shapes", { count: content.preview.count })}`;
    case "diff": {
      const total = { added: 0, removed: 0 };
      for (const f of content.files) {
        const n = patchCounts(f.patch);
        total.added += n.added;
        total.removed += n.removed;
      }
      return `${t("artifacts.files", { count: content.files.length })} · ${t("artifacts.counts", total)}`;
    }
    default:
      return kind;
  }
}

/**
 * A name as its row draws it: free to wrap after a "-", a "_" or a "." as after a space, never before its extension
 * (as on the web). By themselves Android and iOS part a long name in the middle of a word.
 */
export function wrappingName(name: string) {
  const { head, tail } = nameShape(name);
  return head.replace(/[-_.]/gu, "$&\u200b") + tail;
}
