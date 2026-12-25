import { type AgentQuestion, useApi } from "@agenteschat/client";
import { questionWaitsOn } from "@agenteschat/client/lib/agent-questions";
import { whenAt } from "@agenteschat/client/lib/format";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { useQueryClient } from "@tanstack/react-query";
import * as Location from "expo-location";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Linking, StyleSheet, View } from "react-native";
import { Button, LineIcon, Pressable, Text, useToast } from "@/ui";
import { os } from "@/ui/Text";
import { weightOn, weights } from "@/ui/type-scale";
import { useColors, useOrgId } from "../shared/hooks";
import { successHaptic } from "../shared/parts";
import { useInDock } from "./ask-dock-parts";
import { type AskAnswer, AskButtons, AskCard, AskFoot, useAskStore } from "./asks";
import { cacheQuestion } from "./live";
import { accuracyMeters, addressLine, isApproximate, locationOutcome } from "./location-place";
import { useRowDirectory, useRowMeId } from "./row-data";

/** Why the phone couldn't give the location, said in one line under the agent's words. */
type Problem = "denied" | "blocked" | "off" | "unavailable";

/** "Open Settings" is an 18-point line: 13 above and below reach the 44-point target. */
const SETTINGS_SLOP = { top: 13, bottom: 13 };
/** The problem line's mark, the warning line's size on an approval's card, and the room between it and the words. */
const MARK = 15;
const MARK_GAP = 6;

/**
 * An agent's request for the person's location (`ask_location`, ADR 0277): a question of its own kind, as the request
 * card. "Asks for your location" on its first line, the agent's words at the conversation's size, then Share and
 * Decline. Share asks the system for the when-in-use permission (once, with our purpose string), reads the point once
 * while the app is open, names the place with the device's own geocoder and sends it (`questions.shareLocation`); the
 * button shows it working meanwhile. What stops it (the permission refused, refused for good, location off on the
 * device, no point found) is one line under the words; refused for good, with "Open Settings". Decline closes it
 * (`questions.dismiss`). Only the person it asks may share: everyone else reads who it waits for, nothing to press.
 *
 * Decided, the agent's words go: the place stays as a message-size line where the person alone reads it (the server
 * keeps it only there), and how it ended takes the buttons' place: "Shared" (approximate when the device gave only
 * that), declined, answered by a reply in words, taken back by the agent, or closed with no answer.
 */
export function LocationCard({ question }: { question: AgentQuestion }) {
  const { t, i18n } = useTranslation();
  const api = useApi();
  const orgId = useOrgId();
  const meId = useRowMeId();
  const dir = useRowDirectory();
  const toast = useToast();
  const qc = useQueryClient();
  const asks = useAskStore();
  const inDock = useInDock();
  // What this phone did to it.
  const [answered, setAnswered] = useState<AgentQuestion | null>(null);
  // Refused because it ended meanwhile (answered in words, its run stopped): the card closes here, even with no event,
  // and over the field the message's own closes with it.
  const [taken, setTaken] = useState(false);
  const [busy, setBusy] = useState<"share" | "decline" | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const q = answered ?? question;
  const agentName = dir.anyAgent(q.agentId)?.name ?? t("channel.unknownAgent");

  const close = (res: AgentQuestion) => {
    asks?.settle(q.id);
    setAnswered(res);
    cacheQuestion(qc, orgId, q.channelId, res);
  };
  const ended = (err: unknown, failed: string) => {
    if ((err as { status?: number }).status !== 409) return toast({ title: failed, icon: "x" });
    asks?.settle(q.id);
    setTaken(true);
    const over: AgentQuestion = {
      ...q,
      status: "answered",
      answer: null,
      answeredByUserId: null,
      sharedLocation: null,
    };
    setAnswered(over);
    if (inDock) cacheQuestion(qc, orgId, q.channelId, over);
  };

  const share = async () => {
    if (busy) return;
    setBusy("share");
    setProblem(null);
    try {
      if (!(await Location.hasServicesEnabledAsync())) {
        setProblem("off");
        return;
      }
      // The system's own prompt the first time; after that it answers at once with what the person chose.
      const grant = await Location.requestForegroundPermissionsAsync();
      if (!grant.granted) {
        setProblem(grant.canAskAgain ? "denied" : "blocked");
        return;
      }
      const point = await readPoint();
      if (!point) {
        setProblem("unavailable");
        return;
      }
      const { latitude, longitude, accuracy } = point.coords;
      // The place as the device names it; none is fine (the agent still has the point).
      const place = await Location.reverseGeocodeAsync({ latitude, longitude }).then(
        (found) => addressLine(found[0]),
        () => null,
      );
      const approximate = isApproximate(grant);
      const res = await api.questions.shareLocation(orgId, q.id, {
        latitude,
        longitude,
        accuracy: accuracyMeters(accuracy),
        address: place,
        approximate,
      });
      successHaptic();
      close({ ...res, sharedLocation: res.sharedLocation ?? { address: place, approximate } });
    } catch (err) {
      ended(err, t("question.location.failed"));
    } finally {
      setBusy(null);
    }
  };

  const decline = () => {
    if (busy) return;
    setBusy("decline");
    api.questions
      .dismiss(orgId, q.id)
      .then(close)
      .catch((err: unknown) => ended(err, t("question.location.declineFailed")))
      .finally(() => setBusy(null));
  };

  if (q.status === "answered") {
    const said = locationOutcome(q, meId, taken);
    // Someone else did it: their name (a person who left, still someone).
    const by = "by" in said && said.by ? (dir.memberById.get(said.by)?.name ?? t("channel.unknownPerson")) : null;
    const answer: AskAnswer =
      said.kind === "shared"
        ? {
            done: true,
            words: [
              by ? t("question.location.sharedBy", { name: by }) : t("question.location.shared"),
              said.approximate ? t("question.location.approximate") : null,
            ]
              .filter(Boolean)
              .join(" · "),
          }
        : said.kind === "withdrawn"
          ? { done: false, words: t("question.withdrawn", agentGrammar(agentName)) }
          : said.kind === "declined"
            ? {
                done: false,
                refused: true,
                words: by ? t("question.location.declined", { name: by }) : t("question.location.declinedByYou"),
              }
            : said.kind === "taken"
              ? { done: false, words: t("mobile.chat.question.taken") }
              : said.kind === "answeredInChat"
                ? { done: true, words: t("question.location.answeredInChat") }
                : { done: false, words: t("mobile.chat.question.closed") };
    const shared = q.sharedLocation;
    return (
      <AskCard
        id={q.id}
        kind="location"
        agentId={q.agentId}
        waitsFor={null}
        mine={q.requestedForUserId ? q.requestedForUserId === meId : q.answeredByUserId === meId}
        // What was asked stays: the place, where the person alone reads it (the agent's words go).
        lead={shared?.address ?? ""}
        answer={{ ...answer, time: q.answeredAt ? whenAt(t, i18n.language, q.answeredAt) : undefined }}
      />
    );
  }

  if (!questionWaitsOn(q, meId)) {
    const person = dir.memberById.get(q.requestedForUserId ?? "")?.name ?? t("channel.unknownPerson");
    return (
      <AskCard
        id={q.id}
        kind="location"
        agentId={q.agentId}
        waitsFor={t("ask.waitingFor", { name: person })}
        lead={q.text}
      />
    );
  }

  return (
    <AskCard
      id={q.id}
      kind="location"
      agentId={q.agentId}
      waitsFor="you"
      lead={q.text}
      notice={problem ? <LocationProblem problem={problem} /> : null}
      foot={
        <AskFoot>
          <AskButtons
            request
            primary={
              <Button
                variant="primary"
                size="ask"
                label={t("question.location.share")}
                loading={busy === "share"}
                disabled={busy === "decline"}
                onPress={() => void share()}
              />
            }
            secondary={
              <Button
                variant="ghost"
                size="ask"
                muted
                label={t("question.location.decline")}
                loading={busy === "decline"}
                disabled={busy === "share"}
                onPress={decline}
              />
            }
          />
        </AskFoot>
      }
    />
  );
}

/**
 * The point, read once: the device's current one at a balanced accuracy (a city block, quick, little battery), else
 * the last one it knows from the last few minutes; null when it has neither.
 */
async function readPoint(): Promise<Location.LocationObject | null> {
  try {
    return await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
  } catch {
    return Location.getLastKnownPositionAsync({ maxAge: 5 * 60_000 }).catch(() => null);
  }
}

/**
 * Why the location can't go, in one line under the agent's words, its mark on the words' first line (the warning line's
 * shape on an approval's card). Refused for good, "Open Settings" under it, where the person allows it again.
 */
function LocationProblem({ problem }: { problem: Problem }) {
  const { t } = useTranslation();
  const c = useColors();
  return (
    <View style={styles.problem}>
      <View style={styles.line}>
        <LineIcon variant="footnote" name="info" size={MARK} color={c.amberInk} />
        <Text variant="footnote" style={[styles.grow, { color: c.amberInk }]}>
          {problem === "unavailable" ? t("question.location.unavailable") : t(`mobile.chat.location.${problem}`)}
        </Text>
      </View>
      {problem === "blocked" ? (
        <Pressable
          onPress={() => void Linking.openSettings()}
          accessibilityRole="button"
          hitSlop={SETTINGS_SLOP}
          style={({ pressed }) => [styles.settings, pressed && styles.pressed]}
        >
          <Text variant="footnote" tone="ink2" style={styles.semibold}>
            {t("mobile.common.openSettings")}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  problem: { gap: 4 },
  line: { flexDirection: "row", alignItems: "flex-start", gap: MARK_GAP },
  grow: { flex: 1, minWidth: 0 },
  // Under the words, from their column (past the mark and its gap).
  settings: { alignSelf: "flex-start", marginLeft: MARK + MARK_GAP, minHeight: 18, justifyContent: "center" },
  semibold: { fontWeight: weightOn(os, weights.semibold) },
  pressed: { opacity: 0.7 },
});
