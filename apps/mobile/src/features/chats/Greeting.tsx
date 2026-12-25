import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import { AgentAvatar, Button, CARD_PAD, GroupedHeader, GroupedList, GroupedRow, PAGE_X, Sky, Text } from "@/ui";
import { router } from "@/ui/navigation";
import { SPACE } from "@/ui/rhythm";
import { mayCreate } from "../new/logic";
import { ASK_HEIGHT } from "../right-hand/Pin";
import { FirstUse } from "../shared/FirstUse";
import { useSurface } from "../shared/parts";
import { FIRST_AGENT_EXAMPLES } from "./examples";

/** The look of an agent still to be born (the new-agent sheet and the empty state). */
export const NEWBORN = { color: "indigo", eyes: "round" } as const;

/**
 * Under Conversas' bar, scrolling away with the list: only the way to ask the right hand (`RightHandAsk`), on the sky.
 * No greeting and no line of news over it: the home stays clean, and the list below says who works and what changed.
 * `room`: its place is kept while the conversations are still on their way, so it never pushes them down as it comes.
 */
export function Greeting({ after, room = false }: { after?: ReactNode; room?: boolean }) {
  if (!after && !room) return null;
  return <View style={[styles.mini, after ? null : styles.room]}>{after}</View>;
}

/**
 * Conversas with nothing in it yet: the sky with an agent about to
 * be born, one primary "Criar meu primeiro agente", and examples of what an agent can do (each opens "Novo
 * agente" with "o que faz" filled in). Who can't create agents gets the place's line instead.
 */
export function FirstAgentEmpty() {
  const { t } = useTranslation();
  const surface = useSurface();
  const { org } = useOrg();
  const newAgent = (what?: string) =>
    router.push(what ? { pathname: "/new-agent", params: { what } } : { pathname: "/new-agent" });
  if (!mayCreate(org, "agent")) return <FirstUse place="agents" acts={false} />;
  return (
    <View>
      <View style={[styles.empty, surface]}>
        <View style={styles.emptySky}>
          <Sky color="indigo" depth={0.9} surface="raised" style={StyleSheet.absoluteFill} />
          <AgentAvatar agent={NEWBORN} size={78} />
        </View>
        <Text variant="display2" style={styles.center} accessibilityRole="header">
          {t("mobile.chats.first.title")}
        </Text>
        <Text variant="small" tone="muted" style={[styles.center, styles.emptyText]}>
          {t("mobile.homeNow.first.subtitle")}
        </Text>
        <View style={styles.acts}>
          <Button
            variant="primary"
            wide
            icon="plus"
            label={t("mobile.homeNow.first.create")}
            onPress={() => newAgent()}
          />
        </View>
      </View>
      {/* Examples, each opening "Novo agente" with what it does filled in: the app's grouped rows. */}
      <View style={styles.ideas}>
        <GroupedHeader>{t("mobile.homeNow.first.examples")}</GroupedHeader>
        <GroupedList>
          {FIRST_AGENT_EXAMPLES.map((ex) => (
            <GroupedRow
              key={ex.key}
              icon={ex.icon}
              label={t(`mobile.chats.first.example.${ex.key}.title`)}
              sub={t(`mobile.chats.first.example.${ex.key}.hint`)}
              chevron
              onPress={() => newAgent(t(`mobile.chats.first.example.${ex.key}.what`))}
            />
          ))}
        </GroupedList>
      </View>
    </View>
  );
}

/** The empty state's card: its padding, which the sky runs past to the card's edges. */
const EMPTY_PAD = CARD_PAD;
const styles = StyleSheet.create({
  // On the list's margins, a step under the bar. With the first section's own room over it (12), what follows stands 24
  // under the field, as far as the field from the workspace's mark: a pill and a card's corners so close read as one
  // shape gone wrong.
  mini: { paddingHorizontal: PAGE_X, paddingTop: SPACE[2], paddingBottom: SPACE[3] },
  room: { height: SPACE[2] + ASK_HEIGHT + SPACE[3] },
  empty: {
    marginHorizontal: 16,
    marginTop: 6,
    borderRadius: 20,
    overflow: "hidden",
    padding: EMPTY_PAD,
    paddingTop: 0,
  },
  emptySky: {
    height: 150,
    marginHorizontal: -EMPTY_PAD,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 6,
  },
  center: { textAlign: "center" },
  emptyText: { marginTop: 6, marginBottom: 20 },
  acts: { gap: 8 },
  ideas: { paddingHorizontal: PAGE_X, paddingTop: 4 },
  bold: { fontWeight: "600" },
});
