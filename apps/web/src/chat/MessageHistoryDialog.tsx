import { type Message, useMessageVersions } from "@agenteschat/client";
import { dayAndTime } from "@agenteschat/client/lib/format";
import { namedMentions, plainInline } from "@agenteschat/client/lib/markdown";
import { Dialog, DialogBody, Diff, type DiffLine, diffWords } from "@agenteschat/ui";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { ActorAvatar } from "@/components/AgentAvatar";
import { ErrorState, LoadingList } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { ClippedBody } from "./ClippedBody";
import "./message-history.css";

/** Unchanged words longer than this fold to those beside each change, the rest one click away. */
const FOLD_OVER = 600;
const FOLD_KEEPS = 160;

/** A change in a long text, without the long stretches it left as they were. Null: short enough to read whole. */
function folded(lines: DiffLine[]): DiffLine[] | null {
  if (lines.length < 2 || !lines.some((l) => l.kind === "same" && l.text.length > FOLD_OVER)) return null;
  return lines.map((l, i) => {
    if (l.kind !== "same" || l.text.length <= FOLD_OVER) return l;
    const start = i === 0 ? "" : l.text.slice(0, FOLD_KEEPS).replace(/\S*$/, "");
    const end = i === lines.length - 1 ? "" : l.text.slice(-FOLD_KEEPS).replace(/^\S*/, "");
    return { kind: "same", text: `${start}…${end}` };
  });
}

/** A version's words as they read, without the marks of bold or a link; code as it was typed. */
const asRead = (text: string) => (text.includes("```") ? text : plainInline(text));

/** What a version changed. One that touched only the marks (a link's address) shows them as typed. */
function changes(before: string, text: string): DiffLine[] {
  const [was, now] = [asRead(before), asRead(text)];
  return was === now ? diffWords(before, text) : diffWords(was, now);
}

/** One version: its words with what changed from the one before (`before` null: the first, nothing to compare). */
function Version({ id, text, before }: { id: string; text: string; before: string | null }) {
  const { t } = useTranslation();
  const lines = useMemo<DiffLine[]>(
    () => (before === null ? [{ kind: "same", text: asRead(text) }] : changes(before, text)),
    [before, text],
  );
  const short = useMemo(() => folded(lines), [lines]);
  return (
    <ClippedBody id={id} lead={short ? "" : undefined}>
      {(clip, lead) => (
        <Diff
          words
          className={clip}
          lines={lead === undefined || !short ? lines : short}
          addedLabel={t("proposals.added")}
          removedLabel={t("proposals.removed")}
        />
      )}
    </ClippedBody>
  );
}

/** What a message said before each edit: its words now first, each version marked with what it changed. */
export function MessageHistoryDialog({ message, onClose }: { message: Message; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const versions = useMessageVersions(org.id, message.id);
  const name = dir.authorName(message.author, message.meta);
  const list = useMemo(
    () => (versions.data ?? []).map((v) => ({ ...v, body: namedMentions(v.body, dir.mentionName) })),
    [versions.data, dir.mentionName],
  );
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={t("channel.editHistory")}
      closeLabel={t("common.close")}
      size="md"
    >
      <DialogBody>
        <div className="msg-history">
          {message.author.id && message.author.type !== "app" && (
            <p className="msg-history__who">
              <ActorAvatar actor={{ type: message.author.type, id: message.author.id }} name={name} size="sm" />
              <span>{name}</span>
            </p>
          )}
          {versions.data ? (
            <ol className="msg-history__list">
              {list.map((v, i) => (
                <li key={v.at}>
                  <p className="msg-history__at">
                    <time dateTime={v.at}>{dayAndTime(t, i18n.language, v.at)}</time>
                    {i === list.length - 1 && <span>{t("channel.original")}</span>}
                  </p>
                  <Version id={`${message.id}:${v.at}`} text={v.body} before={list[i + 1]?.body ?? null} />
                </li>
              ))}
            </ol>
          ) : versions.isError ? (
            <ErrorState error={versions.error} onRetry={() => void versions.refetch()} />
          ) : (
            <LoadingList count={2} avatar={false} />
          )}
        </div>
      </DialogBody>
    </Dialog>
  );
}
