import { useIssue } from "@agenteschat/client";
import { createContext, type ReactNode, Suspense, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { lazyDialog } from "@/lib/lazy-dialog";
import { useToast } from "@/lib/toast";

// The task's page comes when one opens: a message's text links tasks everywhere (the Home's feed too), and the task
// page brings its conversation, which brings the whole chat.
const IssueDialog = lazyDialog(() => import("@/pages/IssuePage").then((m) => m.IssueDialog));

/**
 * Opens a task a conversation names in its dialog, over the conversation (routines: `DetailsLink`). With `talk` it
 * opens on the task's own conversation, at a message of it when one is named.
 */
export interface InPlace {
  issue: (number: number, talk?: { at?: string }) => void;
}

export const InPlaceContext = createContext<InPlace | null>(null);

type Shown = { kind: "issue"; number: number; talk?: { at?: string } };

/** True inside a task's own conversation: what is drawn there never offers to open that same task. */
export const InTaskConversation = createContext(false);

/**
 * In a conversation, a task an agent names (its receipt, an issue's card) opens in its dialog over the conversation, not on its page: closing it leaves the person where they were.
 */
export function InPlaceProvider({ children }: { children: ReactNode }) {
  const [shown, setShown] = useState<Shown | null>(null);
  const close = useCallback(() => setShown(null), []);
  const value = useMemo<InPlace>(
    () => ({
      issue: (number, talk) => setShown({ kind: "issue", number, talk }),
    }),
    [],
  );
  return (
    <InPlaceContext.Provider value={value}>
      {children}
      {shown?.kind === "issue" && (
        <IssueOver key={shown.number} number={shown.number} talk={shown.talk} onClose={close} />
      )}
    </InPlaceContext.Provider>
  );
}

/** Opens a task over the conversation; null elsewhere (callers link to its page instead). */
export const useInPlace = () => useContext(InPlaceContext);

/** A task's dialog by its number, once loaded; gone or out of reach, a toast says so. */
function IssueOver({ number, talk, onClose }: { number: number; talk?: { at?: string }; onClose: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const issue = useIssue(org.id, number);
  useEffect(() => {
    if (!issue.isError) return;
    toast.show(t("issues.notFound"), "error");
    onClose();
  }, [issue.isError, toast, t, onClose]);
  return issue.data ? (
    <Suspense fallback={null}>
      <IssueDialog issue={issue.data} startsTalking={Boolean(talk)} focusMessageId={talk?.at} onClose={onClose} />
    </Suspense>
  ) : null;
}
