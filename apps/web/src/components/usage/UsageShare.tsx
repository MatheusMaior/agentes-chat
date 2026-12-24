import type { UsageOverview } from "@agenteschat/client";
import { posterFile } from "@agenteschat/client/lib/usage-parts";
import {
  Button,
  Dialog,
  DialogBody,
  prefersReducedMotion,
  Segmented,
  SettingRow,
  SettingRows,
  Switch,
} from "@agenteschat/ui";
import { type PosterData, type PosterFormat, type PosterId, postersOf } from "@agenteschat/ui/usage/posters";
import { type CSSProperties, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { fileSaver } from "@/components/artifacts/fileSaver";
import { canCopyImage, copyImage } from "@/lib/context-menu";
import { useToast } from "@/lib/toast";
import { Poster } from "./Poster";
import { type PosterShot, posterPicture } from "./poster-canvas";
import { SendPicture } from "./SendPicture";
import "./usage-share.css";

const FORMATS = ["post", "story", "wide"] as const satisfies readonly PosterFormat[];

/** The dialog opens by day for this long, then the night falls. */
const DAY_MS = 550;
const DUSK_MS = 900;

/** 0 by day, 1 at night: turning takes a moment, and the first night waits for the picture to be seen by day. */
function useDusk(night: boolean) {
  const [at, setAt] = useState(() => (prefersReducedMotion() && night ? 1 : 0));
  const now = useRef(at);
  const opened = useRef(false);
  useEffect(() => {
    const to = night ? 1 : 0;
    const from = now.current;
    const start = performance.now() + (opened.current ? 0 : DAY_MS);
    opened.current = true;
    if (prefersReducedMotion()) {
      now.current = to;
      setAt(to);
      return;
    }
    let frame = 0;
    const step = (time: number) => {
      const k = Math.min(1, Math.max(0, (time - start) / DUSK_MS));
      now.current = from + (to - from) * k;
      setAt(now.current);
      if (k < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [night]);
  return at;
}

/**
 * The period as a picture to share (ADR 0296, addendum of 2026-12-23): which one, for where, by day or at night and
 * what it tells of the workspace. Drawn here, on the person's own device; it leaves by their hand alone.
 */
export function UsageShare({
  picture,
  onPicture,
  data,
  view,
}: {
  /** The one shown; null: closed. */
  picture: PosterId | null;
  onPicture: (id: PosterId | null) => void;
  data: PosterData;
  view: UsageOverview;
}) {
  const { t } = useTranslation();
  return (
    <Dialog
      open={picture !== null}
      onOpenChange={(open) => !open && onPicture(null)}
      title={t("usageShare.title")}
      size="lg"
    >
      {picture && (
        <DialogBody>
          <Choices picture={picture} onPicture={onPicture} data={data} view={view} />
        </DialogBody>
      )}
    </Dialog>
  );
}

function Choices({
  picture: id,
  onPicture,
  data,
  view,
}: {
  picture: PosterId;
  onPicture: (id: PosterId) => void;
  data: PosterData;
  view: UsageOverview;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const [format, setFormat] = useState<PosterFormat>("post");
  const [night, setNight] = useState(true);
  const [workspace, setWorkspace] = useState(true);
  const [names, setNames] = useState(true);
  const [cost, setCost] = useState(false);
  const [saving, setSaving] = useState(false);
  const [sending, setSending] = useState(false);
  const dusk = useDusk(night);
  const look = { night, workspace, names, cost };
  const shot: PosterShot = { id, format, data, look };
  const failed = () => toast.show(t("usageShare.failed"), "error");
  const save = async () => {
    setSaving(true);
    try {
      const url = URL.createObjectURL(await posterPicture.png(shot));
      fileSaver.save(url, posterFile(view, id));
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch {
      failed();
    } finally {
      setSaving(false);
    }
  };
  const copy = () =>
    copyImage(
      posterPicture.png(shot),
      () => toast.show(t("contextMenu.imageCopied")),
      () => toast.show(t("contextMenu.copyImageFailed"), "error"),
    );
  const copies = canCopyImage();
  return (
    <div className="uso-share">
      <div className="uso-share__stage">
        <Poster shot={shot} night={dusk} />
      </div>
      <div className="uso-share__side">
        <div className="uso-share__pictures" role="radiogroup" aria-label={t("usageShare.picture")}>
          {postersOf(data).map((p) => (
            <Button
              key={p}
              variant="bare"
              className="uso-share__picture"
              role="radio"
              aria-checked={p === id}
              onClick={() => onPicture(p)}
            >
              <Poster shot={{ id: p, format: "post", data, look }} hidden />
              <span>{t(`usageShare.pictures.${p}`)}</span>
            </Button>
          ))}
        </div>
        <div className="uso-share__ways">
          <Segmented
            block
            size="sm"
            label={t("usageShare.format")}
            value={format}
            onValueChange={setFormat}
            options={FORMATS.map((value) => ({ value, label: t(`usageShare.formats.${value}`) }))}
          />
          <Segmented
            block
            size="sm"
            label={t("usageShare.light")}
            // The answers given in the night are always at night.
            disabled={id === "night"}
            value={night || id === "night" ? "dark" : "day"}
            onValueChange={(v) => setNight(v === "dark")}
            options={[
              { value: "day", label: t("usageShare.day") },
              { value: "dark", label: t("usageShare.dark") },
            ]}
          />
        </div>
        <div className="uso-share__tells" style={{ "--card-pad": "var(--space-2)" } as CSSProperties}>
          <SettingRows>
            <SettingRow title={t("usageShare.workspace")}>
              <Switch checked={workspace} onCheckedChange={setWorkspace} aria-label={t("usageShare.workspace")} />
            </SettingRow>
            {data.agents.length > 0 && (
              <SettingRow title={t("usageShare.names")}>
                <Switch checked={names} onCheckedChange={setNames} aria-label={t("usageShare.names")} />
              </SettingRow>
            )}
            {data.words.cost && (
              <SettingRow title={t("usageShare.cost")}>
                <Switch checked={cost} onCheckedChange={setCost} aria-label={t("usageShare.cost")} />
              </SettingRow>
            )}
          </SettingRows>
        </div>
        <div className="uso-share__acts">
          {copies && (
            <Button variant="primary" icon="copy" block onClick={copy}>
              {t("contextMenu.copyImage")}
            </Button>
          )}
          <Button variant={copies ? "default" : "primary"} icon="download" block loading={saving} onClick={save}>
            {t("contextMenu.download")}
          </Button>
          <Button icon="channel" block onClick={() => setSending(true)}>
            {t("usageShare.toChat")}
          </Button>
        </div>
      </div>
      <SendPicture
        open={sending}
        onClose={() => setSending(false)}
        make={async () => new File([await posterPicture.png(shot)], posterFile(view, id), { type: "image/png" })}
      />
    </div>
  );
}
