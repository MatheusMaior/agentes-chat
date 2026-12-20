import { type Agent, useUpdateAgent } from "@agenteschat/client";
import { cameraSceneName } from "@agenteschat/client/lib/camera";
import {
  AgentCamera,
  Button,
  CAMERA_KINDS,
  Card,
  CardHeader,
  cameraRoomIndex,
  cameraRooms,
  PictureCarousel,
  Select,
  SettingRow,
  Switch,
} from "@agenteschat/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { lookOf } from "@/lib/look";
import { useCalls } from "./CallProvider";

/**
 * Settings › Camera: whether it shares an office with teammates, and the room the agent's camera shows in calls, one
 * large live preview at a time, starting at the one in use (its default until someone picks). A kind's select jumps to
 * its first room; "Use this room" saves at once.
 */
export function CameraCard({ agent, editable }: { agent: Agent; editable: boolean }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const calls = useCalls();
  const update = useUpdateAgent(org.id, agent.id);
  const rooms = cameraRooms();
  const current = update.isPending ? (update.variables?.cameraScene ?? agent.cameraScene) : agent.cameraScene;
  const [index, setIndex] = useState(() => cameraRoomIndex(current));
  if (!calls?.available) return null;
  const look = lookOf(agent);
  const busy = !editable || update.isPending;
  const shown = rooms[index] ?? rooms[0];
  if (!shown) return null;
  const name = cameraSceneName(t, shown.id);
  const inUse = shown.id === current;
  return (
    <Card className="agp-card agp-sec" aria-labelledby="agp-h-camera">
      <CardHeader
        id="agp-h-camera"
        icon="camera"
        title={t("agentPage.camera.title")}
        subtitle={t("agentPage.camera.sub", { name: agent.name })}
      />
      <SettingRow
        title={t("agentPage.camera.shareOffice")}
        hint={t("agentPage.camera.shareOfficeSub", { name: agent.name })}
      >
        <Switch
          checked={
            update.isPending
              ? (update.variables?.shareOffice ?? agent.shareOffice !== false)
              : agent.shareOffice !== false
          }
          disabled={busy}
          onCheckedChange={(shareOffice) => update.mutate({ shareOffice })}
        />
      </SettingRow>
      <div className="camera-pick">
        <PictureCarousel
          className="camera-pick__pics"
          label={t("agentPage.camera.title")}
          previousLabel={t("agentPage.camera.previous")}
          nextLabel={t("agentPage.camera.next")}
          count={rooms.length}
          index={index}
          onIndex={setIndex}
          slide={(i, near) => {
            const s = rooms[i];
            return s && near ? (
              <AgentCamera
                scene={s.id}
                color={look?.color ?? "sky"}
                eyes={look?.eyes}
                still={i !== index}
                label={t("call.cameraOf", { name: agent.name, scene: cameraSceneName(t, s.id) })}
              />
            ) : null;
          }}
        />
        <div className="camera-pick__about">
          <Select
            size="sm"
            aria-label={t("agentPage.camera.kind")}
            value={shown.kind}
            options={CAMERA_KINDS.map((kind) => ({ value: kind, label: t(`agentPage.camera.kinds.${kind}`) }))}
            onValueChange={(kind) => setIndex(rooms.findIndex((s) => s.kind === kind))}
          />
          <div className="camera-pick__name" aria-live="polite">
            <strong>{name}</strong>
            <span>{t("agentPage.camera.position", { n: index + 1, total: rooms.length })}</span>
          </div>
          <div className="camera-pick__use">
            <Button
              variant={inUse ? "default" : "primary"}
              icon={inUse ? "check" : undefined}
              disabled={inUse || busy}
              loading={update.isPending && update.variables?.cameraScene === shown.id}
              onClick={() => update.mutate({ cameraScene: shown.id })}
            >
              {inUse ? t("agentPage.camera.inUse") : t("agentPage.camera.use")}
            </Button>
          </div>
        </div>
      </div>
    </Card>
  );
}
