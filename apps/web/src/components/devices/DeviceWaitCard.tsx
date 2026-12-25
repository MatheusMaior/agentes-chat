import { type Message, useMe } from "@agenteschat/client";
import { type DeviceWait, waitDecider, waitEndedText, waitText, waitTitle } from "@agenteschat/client/lib/devices";
import { errorText } from "@agenteschat/client/lib/errors";
import { clockAt, firstName } from "@agenteschat/client/lib/format";
import { computerShape } from "@agenteschat/client/lib/machines";
import { ComputerIcon, EventPillAction, Icon, MenuItem, MenuNote, MenuSub } from "@agenteschat/ui";
import { useTranslation } from "react-i18next";
import { useChannelActions } from "@/components/channel-actions";
import { useOrg } from "@/components/org-context";
import { RequestDone, RequestOpen } from "@/components/RequestCard";
import { useDirectory } from "@/hooks/useDirectory";
import { TYPED_VALUES } from "@/i18n";
import { Trans } from "@/i18n/Trans";
import { useToast } from "@/lib/toast";
import { useDecideAccess, useDevices, useDeviceWait } from "./queries";

/**
 * An agent's run parked until a device can take it (`meta.deviceWait`): one waiting pill (it waits for the device, not
 * for the viewer) with Try now, Use another device and Stop waiting behind its ⋯, the why under it. Once the server ends the wait
 * (`state` past `waiting`, live through `device_wait.updated`), one quiet line saying how, never live buttons. A wait
 * on its owner's yes is theirs to end in one click: Allow (once, for this work) and Not now on their card; anyone else
 * reads who can in its details. An OS permission is allowed in the app on that computer only, so its card just waits.
 */
export function DeviceWaitCard({ wait, message }: { wait: DeviceWait; message: Pick<Message, "author"> }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const devices = useDevices(org.id);
  const act = useDeviceWait(org.id);
  const decideAccess = useDecideAccess(org.id);
  const me = useMe().data?.user.id;
  const actions = useChannelActions();
  const dir = useDirectory(org.id);
  const agent = message.author.type === "agent" && message.author.id ? dir.agentById.get(message.author.id) : undefined;
  const owner = wait.ownerUserId ? (dir.memberById.get(wait.ownerUserId)?.name ?? null) : null;
  if (wait.state !== "waiting") {
    const text = waitEndedText(t, wait, owner);
    return (
      <RequestDone
        done={wait.state === "back" || wait.state === "allowed" || wait.state === "retried"}
        label={text}
        time={wait.endedAt ? clockAt(i18n.language, wait.endedAt) : undefined}
      >
        {text}
      </RequestDone>
    );
  }
  const title = waitTitle(t, wait);
  const decider = waitDecider(wait);
  const decides = !!decider && decider === me;
  const decide = (decision: "once" | "no") =>
    wait.requestId &&
    decideAccess.mutate({ id: wait.requestId, decision }, { onError: (err) => toast.show(errorText(t, err), "error") });
  if (decides && wait.requestId) {
    const agentName = agent?.name ?? t("channel.unknownAgent");
    const person = wait.requesterUserId ? dir.memberById.get(wait.requesterUserId)?.name : undefined;
    const who = person ? t("devices.notice.agentFor", { agent: agentName, person: firstName(person) }) : agentName;
    return (
      <RequestOpen
        mine
        label={t("devices.notice.access", { who, deviceName: wait.deviceName }).replace(/<\/?b>/g, "")}
        action={
          <>
            <EventPillAction primary disabled={decideAccess.isPending} onClick={() => decide("once")}>
              {t("approval.allow")}
            </EventPillAction>
            <EventPillAction disabled={decideAccess.isPending} onClick={() => decide("no")}>
              {t("approval.notNow")}
            </EventPillAction>
          </>
        }
      >
        <Trans
          i18nKey="devices.notice.access"
          values={{ who, deviceName: wait.deviceName }}
          components={{ b: <b /> }}
          {...TYPED_VALUES}
        />
      </RequestOpen>
    );
  }
  const run = (action: "retry" | "stop") =>
    wait.runId &&
    act.mutate({ runId: wait.runId, action }, { onError: (err) => toast.show(errorText(t, err), "error") });
  // Devices the people here may point agents at, besides the one it waits for, that can take work now.
  const others = (devices.data?.devices ?? [])
    .flatMap((d) => [d, ...d.phones])
    .filter((d) => d.mayUse && d.id !== wait.deviceId && d.status.kind !== "offline" && d.status.kind !== "needs_you");
  return (
    <RequestOpen
      mine={false}
      icon="waiting"
      label={title}
      more={
        decider && !decides && owner
          ? { label: t("common.details"), content: <p>{t("approval.onlyCanAllow", { name: firstName(owner) })}</p> }
          : undefined
      }
      menu={
        wait.runId ? (
          <>
            <MenuItem disabled={act.isPending} onSelect={() => run("retry")}>
              {t("devices.wait.tryNow")}
            </MenuItem>
            <MenuSub label={t("devices.wait.useAnother")}>
              {others.length === 0 ? (
                <MenuNote>
                  {devices.data
                    ? t("devices.wait.noOther")
                    : devices.isError
                      ? errorText(t, devices.error)
                      : t("common.loading")}
                </MenuNote>
              ) : (
                others.map((d) => (
                  <MenuItem
                    key={d.id}
                    leading={
                      "platform" in d ? (
                        <Icon name="phone" size={16} />
                      ) : (
                        <ComputerIcon kind={computerShape(d)} size={16} />
                      )
                    }
                    onSelect={() =>
                      actions?.resend(
                        agent
                          ? t("devices.wait.useInstead", { handle: agent.handle, name: d.name })
                          : t("devices.wait.useInsteadPlain", { name: d.name }),
                      )
                    }
                  >
                    {d.name}
                  </MenuItem>
                ))
              )}
            </MenuSub>
            <MenuItem disabled={act.isPending} onSelect={() => run("stop")}>
              {t("devices.wait.stop")}
            </MenuItem>
          </>
        ) : undefined
      }
      below={
        // The way to allow an OS permission is the person's own, on that computer: said to them alone.
        wait.reason === "permission" && !decides ? undefined : <p>{waitText(t, i18n.language, wait, { owner })}</p>
      }
    >
      {title}
    </RequestOpen>
  );
}
