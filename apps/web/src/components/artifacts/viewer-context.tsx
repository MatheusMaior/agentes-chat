import type { Artifact, ArtifactAuthor, ArtifactDetail, ArtifactRef } from "@agenteschat/client";
import { keys } from "@agenteschat/client";
import { whoSees } from "@agenteschat/client/lib/drive";
import { isPreviewImage, previewKind } from "@agenteschat/client/lib/files";
import { filePath } from "@agenteschat/client/lib/message-links";
import { InfoHint } from "@agenteschat/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import {
  createContext,
  type ReactNode,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { FilePanelContext, knownLive, openLivePage } from "@/components/live/open";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { lazyDialog } from "@/lib/lazy-dialog";
import { albumMedia } from "./album";

/*
 * Opening a file in the workspace's side panel, as the shell holds it: the context, its provider and the hooks. The
 * viewer itself (`ArtifactViewer.tsx`, with every kind's view and editor) comes when a file opens.
 */

const LazyArtifactViewer = lazyDialog(() => import("./ArtifactViewer").then((m) => m.ArtifactViewer));

/** Link to an artifact (opens Drive with the viewer). */
export const artifactLink = (origin: string, orgId: string, id: string, version?: number) =>
  `${origin}${filePath(orgId, id, version)}`;

/** An artifact at a version (the latest when left out). */
export interface ViewerItem {
  id: string;
  version?: number | undefined;
}

/** A picture, a video or a PDF opened with its comments beside it (ADR 0208), at one of them when `at` says so. */
export interface ViewerCommentsAt {
  at?: string | undefined;
}

interface ViewerTarget extends ViewerItem {
  /** The pictures of the message it opened from, in its order, to move through. */
  set?: ViewerItem[] | undefined;
  /** The one it opened on: moving through `set` keeps the same dialog, only its picture changes. */
  key: string;
  /** Opened with its comments open (the chat's line under it, a link to one). */
  comments?: ViewerCommentsAt | undefined;
  /** The page it opened over: a link inside it that goes to another page closes it, never left over that page. */
  path: string;
}

const ViewerContext = createContext<{
  open: (id: string, version?: number, set?: ViewerItem[], comments?: ViewerCommentsAt) => void;
  close: () => void;
} | null>(null);

/** Opens artifacts in the side panel from anywhere in the workspace (chat cards, Drive). */
export function ArtifactViewerProvider({ children }: { children: ReactNode }) {
  const [target, setTarget] = useState<ViewerTarget | null>(null);
  const { org } = useOrg();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const pathNow = useRef(pathname);
  pathNow.current = pathname;
  const orgId = org.id;
  const open = useCallback(
    (id: string, version?: number, set?: ViewerItem[], comments?: ViewerCommentsAt) => {
      // A spreadsheet, a presentation or a canvas opens on its own page (ADR 0196 §9), not in the viewer.
      if (knownLive(qc, orgId, id)) openLivePage(navigate, orgId, id, { version });
      else setTarget({ id, version, set, key: id, comments, path: pathNow.current });
    },
    [qc, orgId, navigate],
  );
  const close = useCallback(() => setTarget(null), []);
  const value = useMemo(() => ({ open, close }), [open, close]);
  const shown = target?.path === pathname ? target : null;
  useEffect(() => {
    if (target && target.path !== pathname) setTarget(null);
  }, [target, pathname]);
  return (
    <ViewerContext.Provider value={value}>
      {children}
      <Suspense fallback={null}>
        {shown && (
          <LazyArtifactViewer
            key={shown.key}
            id={shown.id}
            version={shown.version}
            set={shown.set}
            comments={shown.comments}
            onVersion={(version) => setTarget({ ...shown, version })}
            // The comment it opened at was the first picture's.
            onMove={(item) => setTarget({ ...shown, id: item.id, version: item.version, comments: undefined })}
            onClose={close}
          />
        )}
      </Suspense>
    </ViewerContext.Provider>
  );
}

/** The pictures and videos `ImageSet` opens together (two or more), or none. */
const ImageSetContext = createContext<((id: string) => ViewerItem[] | undefined) | null>(null);

/**
 * Around a message's attachments: a photo or video opens alongside the message's other media, in its
 * order, to move through. The newest details win. Folded items have only their refs until the viewer opens.
 */
export function ImageSet({ refs, children }: { refs: ArtifactRef[]; children: ReactNode }) {
  const { org } = useOrg();
  const qc = useQueryClient();
  const setOf = (id: string) => {
    const set = refs.flatMap((r) => {
      const a = r.deleted ? undefined : qc.getQueryData<ArtifactDetail>(keys.artifact(org.id, r.id));
      const media = a
        ? a.content.kind === "file" && (isPreviewImage(a.content) || previewKind(a.content.contentType) === "video")
        : albumMedia(r);
      return media ? [{ id: r.id }] : [];
    });
    return set.length > 1 && set.some((i) => i.id === id) ? set : undefined;
  };
  return <ImageSetContext.Provider value={setOf}>{children}</ImageSetContext.Provider>;
}

export function useArtifactViewer() {
  const value = useContext(ViewerContext);
  const setOf = useContext(ImageSetContext);
  // In a conversation, a live file opens in the panel beside it rather than on its own page.
  const beside = useContext(FilePanelContext);
  const qc = useQueryClient();
  const { org } = useOrg();
  if (!value) throw new Error("useArtifactViewer must be used inside ArtifactViewerProvider");
  if (!setOf && !beside) return value;
  return {
    ...value,
    open: (id: string, version?: number, set?: ViewerItem[], comments?: ViewerCommentsAt) => {
      if (beside && knownLive(qc, org.id, id)) beside(id, version);
      else value.open(id, version, setOf ? setOf(id) : set, comments);
    },
  };
}

/** The viewer where there is one; a text with no viewer around it (a page of its own) opens the Drive instead. */
export const useMaybeArtifactViewer = () => useContext(ViewerContext);

export function useAuthorName() {
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  return (a: ArtifactAuthor) => dir.authorName({ type: a.type, id: a.id } as Parameters<typeof dir.authorName>[0]);
}

/** Who sees a private file, for me (`whoSees`): null for one the whole workspace sees. */
export function useWhoSees() {
  const { t } = useTranslation();
  const { me } = useOrg();
  const authorName = useAuthorName();
  return (a: Pick<Artifact, "audience" | "sharing" | "createdBy">) => whoSees(t, a, authorName, me.user.id);
}

/**
 * A private file's lock, wherever the file shows: its hint says who sees it ("Só você e Atlas"), so no line of the
 * card spells it out. Nothing for a file the whole workspace sees. Compartilhar, in the file's menu, changes it.
 */
export function FileLock({
  artifact,
  centred = false,
  className,
}: {
  artifact: Pick<Artifact, "audience" | "sharing" | "createdBy">;
  /** In a flex row that centres its items (a card's meta line). */
  centred?: boolean;
  className?: string;
}) {
  const { t } = useTranslation();
  const who = useWhoSees()(artifact);
  if (!who) return null;
  return (
    <InfoHint icon="lock" name={t("whoSees.label")} centred={centred} {...(className ? { className } : {})}>
      {who}
    </InfoHint>
  );
}
