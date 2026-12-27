import { type Message, sendHelpers, UNTYPED, usePostMessage } from "@agenteschat/client";
import { waitDecider } from "@agenteschat/client/lib/devices";
import { errorText } from "@agenteschat/client/lib/errors";
import { firstName } from "@agenteschat/client/lib/format";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { EventPillAction, EventPillText, Text, useToast } from "@/ui";
import { AskDone, AskWaiting } from "../chat/asks";
import { useDirectory, useMeId, useOrgId, useWhen } from "../shared/hooks";
import { pickOne } from "../shared/PickerSheet";
import { deviceWaitOf, isUp, reasonText, statusView } from "./logic";
import { useDeviceMutation, useDevices } from "./queries";

type WaitMessage = Pick<Message, "meta" | "agentRunId" | "channelId" | "threadId">;

/**
 * A run waiting for a device, in its conversation: the waiting pill (a quiet clock, "Waiting for Pixel 8", why under
 * it) with Try now, Use another device (a device the viewer may use, sent as "Use <name> instead" in the thread, which
 * the waiting run reads) and Stop waiting behind its ⋯; once the device is back, a decided pill. Not a device wait: `fallback`.
 * A wait on its owner's yes is theirs to end in one click (Allow, once for this work, and Not now); anyone else reads
 * who can under it. An OS permission is allowed in the app on that computer only, so its pill just waits.
 */
export function DeviceWait({ message, fallback }: { message: WaitMessage; fallback: ReactNode }) {
  const info = deviceWaitOf(message.meta);
  return info ? <DeviceWaitPill message={message} info={info} /> : fallback;
}

function DeviceWaitPill({
  message: m,
  info,
}: {
  message: WaitMessage;
  info: NonNullable<ReturnType<typeof deviceWaitOf>>;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const when = useWhen();
  const orgId = useOrgId();
  const meId = useMeId();
  const devices = useDevices();
  const post = usePostMessage(orgId, m.channelId, { me: { id: meId ?? "" } });
  const runId = info.runId ?? m.agentRunId;
  const act = useDeviceMutation((api, org, action: "retry" | "stop") =>
    api.devices.deviceWait(org, runId ?? "", action),
  );
  const decideAccess = useDeviceMutation((api, org, decision: "once" | "no") =>
    api.devices.decideAccess(org, info.requestId ?? "", decision),
  );
  const dir = useDirectory();
  if (info.over) return <AskDone done words={t("mobile.devices.wait.back", { device: info.device })} />;
  const decider = waitDecider({ reason: info.reason ?? "", ownerUserId: info.ownerUserId });
  const decides = !!decider && decider === meId;
  const ownerName = decider ? dir.memberById.get(decider)?.name : undefined;
  if (decides && info.requestId) {
    const agentId = (m.meta?.deviceWait as { agentId?: string } | undefined)?.agentId;
    const agent = (agentId && dir.agentById.get(agentId)?.name) || t("channel.unknownAgent");
    const person = info.requesterUserId ? dir.memberById.get(info.requesterUserId)?.name : undefined;
    const who = person ? t("devices.notice.agentFor", { agent, person: firstName(person) }) : agent;
    const answer = (decision: "once" | "no") =>
      decideAccess.mutate(decision, { onError: (err) => toast({ title: errorText(t, err), icon: "x" }) });
    return (
      <AskWaiting
        forMe
        mark="clock"
        words={t("devices.notice.access", {
          who,
          deviceName: info.device,
          interpolation: { escapeValue: false },
        }).replace(/<\/?b>/g, "")}
        actions={
          <>
            <EventPillAction
              key="allow"
              primary
              label={t("approval.allow")}
              disabled={decideAccess.isPending}
              onPress={() => answer("once")}
            />
            <EventPillAction
              key="no"
              label={t("approval.notNow")}
              disabled={decideAccess.isPending}
              onPress={() => answer("no")}
            />
          </>
        }
      />
    );
  }
  // What the button did, said at once: a device still away changes nothing on the card.
  const run = (action: "retry" | "stop") =>
    act.mutate(action, {
      onSuccess: () =>
        toast({
          title: t(action === "retry" ? "mobile.devices.wait.tried" : "mobile.devices.wait.stopped", {
            device: info.device,
          }),
          icon: "check",
        }),
      onError: (err) => toast({ title: errorText(t, err), icon: "x" }),
    });
  const other = async () => {
    const usable = (devices.data?.devices ?? [])
      .flatMap((d) => [d, ...d.phones])
      .filter((d) => d.mayUse && isUp(d.status) && d.name !== info.device);
    if (usable.length === 0) {
      toast({ title: t("mobile.devices.wait.none"), icon: "info" });
      return;
    }
    const key = await pickOne({
      title: t("mobile.devices.wait.other"),
      options: usable.map((d) => ({ key: d.id, label: d.name, sub: statusView(t, d.status, when).label })),
    });
    const name = usable.find((d) => d.id === key)?.name;
    if (name) sendHelpers(post).send(t("mobile.devices.wait.useInstead", { name }), m.threadId, UNTYPED);
  };
  const permission = info.reason === "permission" ? t(`devices.permission.names.${info.detail ?? ""}` as never) : null;
  const why =
    info.reason === "permission"
      ? decides
        ? t("devices.permission.next")
        : ownerName
          ? t("approval.onlyCanAllow", { name: firstName(ownerName) })
          : null
      : info.reason === "asked" && !decides && ownerName
        ? t("approval.onlyCanAllow", { name: firstName(ownerName) })
        : info.reason
          ? info.reason === "offline"
            ? t("mobile.devices.status.offline")
            : reasonText(t, info.reason)
          : null;
  const line = [
    why,
    info.host ? t("mobile.devices.onHost", { host: info.host }) : null,
    info.lastSeenAt ? t("mobile.devices.status.seen", { when: when.short(info.lastSeenAt) }) : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <AskWaiting
      forMe={false}
      mark="clock"
      words={
        permission
          ? t("devices.permission.title", { permission, computer: info.device })
          : t("mobile.devices.wait.waiting", { device: info.device })
      }
      more={
        runId && !act.isPending
          ? [
              { label: t("mobile.devices.wait.tryNow"), onPress: () => run("retry") },
              { label: t("mobile.devices.wait.other"), onPress: () => void other() },
              { label: t("mobile.devices.wait.stop"), onPress: () => run("stop") },
            ]
          : undefined
      }
      below={
        line ? (
          <EventPillText>
            <Text variant="small" tone="muted">
              {line}
            </Text>
          </EventPillText>
        ) : undefined
      }
    />
  );
}
