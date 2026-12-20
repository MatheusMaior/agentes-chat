import { type LinkPill, linkPillLabel, linkPillText, type SitePill } from "@agenteschat/client/lib/link-pills";
import { Image } from "expo-image";
import { Text as RNText, StyleSheet } from "react-native";
import { serverUrl } from "@/lib/server";
import { Icon, type IconName } from "@/ui";
import { os } from "@/ui/Text";
import { weightOn, weights } from "@/ui/type-scale";
import { brandOf, iconUri } from "../connectors/logic";
import { openLink } from "../links/open-link";
import { useColors } from "../shared/hooks";
import { SiteIcon } from "../shared/SiteIcon";
import { pillLook } from "./logic";
import { useRowLook } from "./look";
import { useRowEnv } from "./row-env";

/** A pill's plate and words where it stands (`pillLook`): this conversation's look, and the bubble's ink under it. */
function usePillLook(ink: string | undefined) {
  return pillLook(useRowLook().style === "bubbles", useColors(), ink);
}

const KIND_ICON: Record<NonNullable<LinkPill["kind"]>, IconName> = {
  pull: "gitPull",
  merge: "gitPull",
  issue: "issue",
};

/**
 * A bare address of a known service (the web's `LinkPill`): the service's logo and a few words on a #channel's plate;
 * a tap opens the page, as any link. The message sheet's "Copiar texto" copies the message as written, address and all.
 * `ink`: over a solid bubble of mine, the bubble's words' color, which its words and logo take.
 */
export function LinkPillText({ href, pill, ink }: { href: string; pill: LinkPill; ink?: string | undefined }) {
  const { t } = useRowEnv();
  const c = useColors();
  const uri = iconUri(serverUrl(), pill.iconUrl);
  const look = usePillLook(ink);
  return (
    <RNText
      accessibilityRole="link"
      accessibilityLabel={linkPillLabel(t, pill)}
      accessibilityHint={href}
      onPress={() => openLink(href)}
      style={[styles.pill, look.pill]}
    >
      {uri ? (
        <Image
          source={{ uri }}
          cachePolicy="memory-disk"
          tintColor={ink ?? brandOf(pill.brandColor) ?? c.ink}
          contentFit="contain"
          style={styles.mark}
        />
      ) : null}
      {uri ? MARK_GAP : " "}
      {pill.kind ? (
        <>
          <RNText style={look.words}>{pill.name}</RNText>{" "}
          <Icon name={KIND_ICON[pill.kind]} size={14} color={look.icon} />
          <RNText style={look.words}>{pill.ref}</RNText>
        </>
      ) : (
        <RNText style={look.words}>{linkPillText(t, pill)}</RNText>
      )}
    </RNText>
  );
}

/**
 * A bare address of any other site (`sitePill`), drawn as a known service's pill: the site's icon as the server keeps it
 * (a globe without one) and a few words ("tiktok.com/@trips/…"); a tap opens the page in the in-app browser's sheet. The
 * full address is its hint and stays in "Copiar texto". `ink`: as a known service's.
 */
export function SitePillText({ href, pill, ink }: { href: string; pill: SitePill; ink?: string | undefined }) {
  const look = usePillLook(ink);
  return (
    <RNText
      accessibilityRole="link"
      accessibilityLabel={pill.text}
      accessibilityHint={href}
      onPress={() => openLink(href)}
      style={[styles.pill, styles.site, look.pill]}
    >
      <SiteIcon host={new URL(href).hostname} size={14} fallback={<Icon name="globe" size={14} color={look.icon} />} />
      {MARK_GAP}
      <RNText style={look.words}>{pill.text}</RNText>
    </RNText>
  );
}

/** Between a pill's mark and its words, about the web's 6: a plain space set the mark against the first word. */
const MARK_GAP = "\u2002";

const styles = StyleSheet.create({
  // Raw text in the message's paragraph, which the kit's `Text` doesn't reach: semibold on iOS, Material's medium on
  // Android.
  pill: { fontWeight: weightOn(os, weights.semibold), borderRadius: 4 },
  mark: { width: 14, height: 14 },
  // A site's few words are an address, not a name: the words' own weight.
  site: { fontWeight: "400" },
});
