import { rightHandOf } from "@agenteschat/client/lib/right-hand";
import { isPersonal } from "@agenteschat/client/lib/workspace-mode";
import type { StickerLook, StickerMood } from "@agenteschat/ui/agent/stickers";
import { useTranslation } from "react-i18next";
import { useOrgMaybe } from "@/providers/org";
import { Button, EmptyState, type EmptyStateProps, type IconName } from "@/ui";
import { type EmptyPlace, firstUseCopy, loadFailure } from "./first-use";
import { useDirectory } from "./hooks";
import { agentLook } from "./logic";

/** Who stands over an empty place when it has no agent of its own: the right hand, else the default look. */
export function useEmptyLook(): StickerLook | true {
  const lodi = rightHandOf(useDirectory().agents);
  return lodi ? agentLook(lodi) : true;
}

/** A failed page gets its own space and one retry. A row among other useful results stays compact. */
export function LoadFailed({
  onRetry,
  busy = false,
  size,
  title,
}: {
  onRetry: () => void;
  /** The retry is on its way. */
  busy?: boolean;
  size?: EmptyStateProps["size"];
  title?: string;
}) {
  const { t } = useTranslation();
  const failure = loadFailure(size);
  return (
    <EmptyState
      size={failure.size}
      icon="cloud"
      title={title ?? t(failure.title)}
      {...(failure.subtitle ? { subtitle: t(failure.subtitle) } : {})}
      action={
        <Button
          variant={failure.variant}
          size="sm"
          wrap
          label={t("mobile.common.retry")}
          loading={busy}
          onPress={onRetry}
        />
      }
    />
  );
}

/** A filtered list still has content behind it. Leave room for the keyboard and one clear way back. */
export function NoResults({
  title,
  subtitle,
  icon = "search",
  size = "panel",
  label,
  onPress,
}: {
  title: string;
  subtitle?: string;
  icon?: IconName;
  size?: "page" | "panel";
  label: string;
  onPress: () => void;
}) {
  return (
    <EmptyState
      size={size}
      icon={icon}
      title={title}
      {...(subtitle ? { subtitle } : {})}
      action={<Button variant="primary" size="sm" wrap label={label} onPress={onPress} />}
    />
  );
}

/**
 * A place with nothing in it yet: the agent, its words, and the first step. With `acts` false the button is gone
 * (the server would refuse it) and the words say who does it.
 */
export function FirstUse({
  place,
  acts,
  label,
  onPress,
  icon,
  busy = false,
  size = "page",
  align,
  look,
  mood,
  copy: words,
}: {
  place: EmptyPlace;
  acts: boolean;
  label?: string | undefined;
  onPress?: (() => void) | undefined;
  /** The button's words stand alone (no icon by default): the button ruler's one primary, at its full 48 height. */
  icon?: IconName;
  busy?: boolean;
  size?: EmptyStateProps["size"];
  /** Among grouped lists: the words on the left, where the groups' headers start (`EmptyState`'s `align`). */
  align?: EmptyStateProps["align"];
  look?: StickerLook;
  mood?: StickerMood;
  /** Words of a side of the place that has its own (as a list's Pessoal tab), in place of the place's. */
  copy?: { title: string; text: string };
}) {
  const { t } = useTranslation();
  const fallback = useEmptyLook();
  // A personal workspace's places speak to one person (ADR 0159).
  const placeCopy = firstUseCopy(place, acts, isPersonal(useOrgMaybe()?.org));
  const copy = words ?? placeCopy;
  return (
    <EmptyState
      size={size}
      {...(align ? { align } : {})}
      agent={look ?? fallback}
      {...(mood ? { mood } : {})}
      title={t(copy.title)}
      subtitle={t(copy.text)}
      {...(acts && label && onPress
        ? {
            action: (
              <Button
                variant="primary"
                size="md"
                {...(icon ? { icon } : {})}
                label={label}
                loading={busy}
                onPress={onPress}
              />
            ),
          }
        : {})}
    />
  );
}
