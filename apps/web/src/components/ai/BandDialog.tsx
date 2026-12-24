import { type AiChoice, planMark } from "@agenteschat/client/lib/no-ai";
import { Button, CloseButton, Dialog, DialogBody, Icon, ProviderLogo } from "@agenteschat/ui";
import { type CSSProperties, type ReactNode, useRef } from "react";
import { useTranslation } from "react-i18next";
import { type SceneAgent, TeamScene } from "@/components/arrival/TeamScene";

/**
 * The sky over the narrow dialog: who wakes (four drawn, the rest as "+N"), and the AI's mark at the end of a trail:
 * walking while it connects, lit once done, broken when the provider refused the key (`failed`).
 */
export interface BandScene {
  agents: readonly SceneAgent[];
  lead?: string;
  awake: boolean;
  day: number;
  more?: number;
  mark?: AiChoice;
  trail?: "walk" | "done" | "failed" | undefined;
}

/** How deep each screen of the narrow dialog is: a deeper one comes in from the end, a shallower one from the start. */
const DEPTH: Record<string, number> = {
  pick: 0,
  other: 1,
  all: 1,
  agents: 1,
  steps: 2,
  done: 3,
  who: 3,
  failed: 3,
};

/**
 * The narrow dialog under the sky (ADR 0160, addendum) every way to connect or add an AI opens: the sky with who wakes,
 * the title with the way back on its line, one thing in the middle, a plan's own actions when it has any, and the
 * footer. A screen that changes slides in from the side it comes from, its title with it; no motion for
 * whoever asked for less (arrival.css).
 */
export function BandDialog({
  title,
  scene,
  screen,
  depth = screen,
  onBack,
  onClose,
  actsRef,
  footer,
  children,
}: {
  title: string;
  scene: BandScene;
  /** Which screen it shows: a change is what slides. */
  screen: string;
  /** Its place in `DEPTH`, where `screen` also counts rounds of the same screen ("steps:2"). */
  depth?: string;
  onBack?: () => void;
  onClose: () => void;
  /** Where a plan's panel puts its own actions: a footer row shown only while it holds any. */
  actsRef?: (el: HTMLElement | null) => void;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  // The first screen comes with the dialog's own entrance; only a change slides.
  const last = useRef<{ screen: string; depth: string; dir?: "fwd" | "back" }>({ screen, depth });
  if (last.current.screen !== screen)
    last.current = {
      screen,
      depth,
      dir: (DEPTH[depth] ?? 0) < (DEPTH[last.current.depth] ?? 0) ? "back" : "fwd",
    };
  const { dir } = last.current;
  const { mark } = scene;
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={title}
      closeLabel={t("common.close")}
      bare
      className="arrival arrival-chat"
    >
      <div className="arrival-hero">
        <TeamScene
          agents={scene.agents}
          lead={scene.lead}
          asleep={!scene.awake}
          day={scene.day}
          expression={scene.awake ? "happy" : undefined}
        >
          {scene.more ? <span className="team-scene__more">{`+${scene.more}`}</span> : null}
          {mark && (
            <>
              <span className="team-scene__trail" data-state={scene.trail}>
                {[0, 1, 2, 3, 4].map((n) => (
                  <i key={n} style={{ "--n": n } as CSSProperties} />
                ))}
              </span>
              <span className="team-scene__mark" data-state={scene.trail === "failed" ? "failed" : undefined}>
                {mark === "key" ? <Icon name="key" /> : <ProviderLogo id={planMark(mark)} size="tile" />}
              </span>
            </>
          )}
        </TeamScene>
        <CloseButton glass className="arrival-hero__close" onClick={onClose} />
      </div>
      {/* The dialog's name is its hidden title; this is the same sentence, drawn. */}
      <div className="arrival-lede arrival-lede--row">
        {onBack && (
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            icon="chevronLeft"
            aria-label={t("common.back")}
            onClick={onBack}
          />
        )}
        <p key={screen} className="arrival-lede__title arrival-swap" data-dir={dir} aria-hidden="true">
          {title}
        </p>
      </div>
      <DialogBody>
        <div key={screen} className="arrival-swap" data-dir={dir}>
          {children}
        </div>
      </DialogBody>
      {actsRef && <div className="ac-dialog__foot arrival-chat__acts" ref={actsRef} />}
      {footer}
    </Dialog>
  );
}
