import { outbox } from "@agenteschat/client";
import { draftKeyOf } from "@agenteschat/client/lib/composer-drafts";
import { previewBody } from "@agenteschat/client/lib/message-body";
import { useMemo, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { drafts } from "@/lib/drafts";
import { useOrgId } from "../shared/hooks";
import type { ConversationRow } from "./logic";
import { lastUnsent, type RowFacts, withOwnWords } from "./rowFacts";

/**
 * A row's facts with what is only on this phone (`withOwnWords`). Each row reads its own conversation's, so leaving a
 * conversation with words in its field draws its row again and no other.
 */
export function useOwnWords(row: ConversationRow, facts: RowFacts): RowFacts {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const { channelId } = row;
  const threadId = row.kind === "thread" || row.kind === "mission" ? row.threadId : null;
  const key = draftKeyOf(channelId, threadId);
  const draft = useSyncExternalStore(drafts.subscribe, () => drafts.get(key));
  const unsent = useSyncExternalStore(outbox.subscribe, () => lastUnsent(outbox.of(orgId), { channelId, threadId }));
  return useMemo(
    () =>
      draft || unsent
        ? withOwnWords(facts, { draft, unsent: unsent && previewBody(t, unsent.body, unsent.meta ?? null) }, t)
        : facts,
    [facts, draft, unsent, t],
  );
}
