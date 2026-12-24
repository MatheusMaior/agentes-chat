import { type CallWork, keys, useArtifact, useLivePeers } from "@agenteschat/client";
import { KIND_ICON } from "@agenteschat/client/lib/artifacts";
import { stageAgentPeer } from "@agenteschat/client/lib/call-room";
import type { Peer } from "@agenteschat/live/awareness";
import { Button, Icon } from "@agenteschat/ui";
import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useContext, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { EDITORS, EditorSkeleton } from "@/components/live/LiveFilePage";
import { useOpenLive } from "@/components/live/open";
import { FollowingIsland } from "@/components/live/peers";
import { useLiveRoomWeb } from "@/components/live/useLiveRoomWeb";
import { useOrg } from "@/components/org-context";
import { useCallName } from "./CallTile";
import { StageActs } from "./stage-work";
import "@/components/live/live.css";

const noop = () => {};

/**
 * An agent's live file on the call's stage (ADR 0298): the real file, read-only, following the agent's cursor as it
 * works, with the live files' island (Stop looks around on one's own), and Open the file to edit beside it.
 */
export default function CallWorkView({
  work,
  head,
  onReady,
}: {
  /** `agentId` null: a file shown with no agent of its own, following whichever works in it. */
  work: Omit<CallWork, "agentId"> & { agentId: string | null };
  /** Its own head instead of the title and buttons, from the agents in the file (the one followed first). */
  head?: (title: string, agents: Peer[]) => ReactNode;
  /** The file is drawn, or not (loading, closed). */
  onReady?: (ready: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const qc = useQueryClient();
  const acts = useContext(StageActs);
  const open = useOpenLive();
  const artifact = useArtifact(org.id, work.fileId).data;
  const live = useLiveRoomWeb(org.id, work.fileId, { kind: work.kind });
  const peers = useLivePeers(live.room);
  const agent = stageAgentPeer(peers, work.agentId);
  const name = useCallName()("agent", work.agentId ?? agent?.user.id ?? "");
  const [stopped, setStopped] = useState(false);
  // Another file, or another agent's: following starts again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset per file and agent
  useEffect(() => setStopped(false), [work.fileId, work.agentId]);
  const following = stopped ? null : agent;
  useEffect(() => {
    live.room?.setLocal({ following: following?.clientId ?? undefined });
  }, [live.room, following?.clientId]);
  // Closed for good: the file can't be read here any more. Its contents go now, and asking for it again tells the
  // stage, which goes back to the tiles.
  const closed = live.status === "closed";
  useEffect(() => {
    if (closed) void qc.invalidateQueries({ queryKey: keys.artifact(org.id, work.fileId) });
  }, [closed, qc, org.id, work.fileId]);
  const stop = () => setStopped(acts);
  const Editor = EDITORS[work.kind] ?? null;
  const ready = Boolean(artifact && live.room && live.loaded && !closed && Editor);
  const title = artifact?.title ?? "";
  useEffect(() => {
    onReady?.(ready);
    return () => onReady?.(false);
  }, [onReady, ready]);
  return (
    <section className="call-work" aria-label={head ? title : t("call.work.label", { name, title })}>
      {head ? (
        head(title, agent ? [agent, ...peers.filter((p) => p !== agent && p.user.kind === "agent")] : [])
      ) : (
        <header className="call-work__head">
          {/* No name yet (the file still loading): no icon alone on the line of the buttons' words. */}
          {title && (
            <span className="call-work__title ac-iconline">
              <Icon name={KIND_ICON[work.kind]} size={16} />
              <b>{title}</b>
            </span>
          )}
          {acts && (
            <span className="call-work__acts">
              {stopped && agent && (
                <Button size="sm" onClick={() => setStopped(false)}>
                  {t("call.work.follow", { name })}
                </Button>
              )}
              <Button size="sm" icon="external" onClick={() => open(work.fileId)}>
                {t("call.work.open")}
              </Button>
            </span>
          )}
        </header>
      )}
      <div className="call-work__file lf-page" data-kind={work.kind} data-compact>
        <div className="lf-stage">
          {acts && following && <FollowingIsland peer={following} onStop={stop} />}
          {ready && Editor && live.room && artifact ? (
            <div className="lf-editor" data-kind={work.kind}>
              <Editor
                room={live.room}
                orgId={org.id}
                artifact={artifact}
                readOnly
                locale={i18n.language}
                search={{}}
                onSearch={noop}
                following={following}
                onStopFollowing={stop}
                onSelection={noop}
              />
            </div>
          ) : (
            <EditorSkeleton kind={work.kind} label={t("live.shell.loading")} />
          )}
        </div>
      </div>
    </section>
  );
}
