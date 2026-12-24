import type { FaceState } from "@agenteschat/client/lib/call-faces";
import type { CallMember } from "@agenteschat/client/lib/call-store";
import { cameraSceneName } from "@agenteschat/client/lib/camera";
import { AgentCamera, type AgentCameraProps, cameraSceneMeta } from "@agenteschat/ui";
import { useTranslation } from "react-i18next";
import { lookOf } from "@/lib/look";

/** A reaction older than this doesn't play on a camera that shows only now (turned on, scrolled to). */
const REACTION_FRESH_MS = 3000;

/** A small number per agent, so two cameras never move in step. */
const seedOf = (id: string) => {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) % 997;
  return h / 97;
};

/**
 * An agent's camera in a call: its room (this call's, else its own) with its face in it, moving with its voice and
 * what the call tells of it.
 */
export function MemberCamera({
  member,
  name,
  agent,
  face,
  ...rest
}: {
  member: CallMember;
  name: string;
  agent?: { appearance?: unknown; cameraScene?: string | null };
  face?: FaceState;
} & Pick<AgentCameraProps, "level" | "gaze" | "office">) {
  const { t } = useTranslation();
  const scene = cameraSceneMeta(member.scene) ?? cameraSceneMeta(agent?.cameraScene);
  const look = lookOf(agent);
  return (
    <AgentCamera
      {...rest}
      scene={scene?.id ?? "office"}
      color={look?.color ?? "sky"}
      eyes={look?.eyes}
      seed={seedOf(member.id)}
      mode={member.activity === "thinking" ? "thinking" : member.activity === "speaking" ? "speaking" : "listening"}
      handUp={member.hand !== null}
      nodKey={face?.nodKey}
      nodAmp={face?.nodAmp}
      reaction={face?.reaction && Date.now() - face.reaction.at < REACTION_FRESH_MS ? face.reaction : null}
      label={t("call.cameraOf", { name, scene: cameraSceneName(t, scene?.id) })}
    />
  );
}
