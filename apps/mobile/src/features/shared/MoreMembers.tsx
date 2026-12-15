import { useRoster } from "@agenteschat/client";
import { joinNames } from "@agenteschat/client/lib/format";
import { type GroupFaceMembers, groupOverflow, groupPortrait } from "@agenteschat/client/lib/group-conversations";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, GroupedHeader, GroupedList, GroupedRow, SkeletonList } from "@/ui";
import { router } from "@/ui/navigation";
import { channelMembersHrefs } from "../chat/members";
import { Face } from "./Face";
import { LoadFailed } from "./FirstUse";
import { GroupFace } from "./GroupFace";
import { portraitMembers } from "./group-face";
import { useMeId, useOrgId } from "./hooks";
import { SheetTitle } from "./PromptForm";
import { useSheet, useSheetIfAny } from "./SheetHost";

/** Looking behind a count never opens the conversation. Fetch its roster only when the sheet opens. */
export function useMoreMembers(channelId: string, name: string, face: GroupFaceMembers | null, onAll?: () => void) {
  const sheet = useSheetIfAny();
  const { t } = useTranslation();
  if (!face) return null;
  const more = groupOverflow(face.agentIds.length, face.personIds.length, face.count);
  if (!more) return null;
  const all = onAll ?? (() => router.push(channelMembersHrefs.list(channelId)));
  return {
    label: t("mobile.chat.headerMembers", {
      who: [name, t("mobile.chat.otherParticipants", { count: more })].join(", "),
    }),
    open: () => {
      if (!sheet) return all();
      sheet.open(<MoreMembers channelId={channelId} name={name} face={face} onAll={all} />);
    },
  };
}

const PAGE = 12;

function MoreMembers({
  channelId,
  name,
  face,
  onAll,
}: {
  channelId: string;
  name: string;
  face: GroupFaceMembers;
  onAll: () => void;
}) {
  const { t } = useTranslation();
  const sheet = useSheet();
  const me = useMeId();
  const roster = useRoster(useOrgId(), channelId);
  const [limit, setLimit] = useState(PAGE);
  if (!roster.data || !me)
    return (
      <>
        <SheetTitle title={name} />
        {roster.isError ? (
          <LoadFailed size="inline" onRetry={() => void roster.refetch()} />
        ) : (
          <SkeletonList rows={2} />
        )}
      </>
    );
  const { shown } = groupPortrait(face.agentIds, face.personIds, face.count);
  const { pictured, others } = portraitMembers(roster.data, me, shown);
  return (
    <>
      <SheetTitle
        leading={
          <GroupFace
            agentIds={pictured.filter((m) => m.type === "agent").map((m) => m.id)}
            personIds={pictured.filter((m) => m.type === "person").map((m) => m.id)}
            size={64}
          />
        }
        title={pictured.length ? t("mobile.chat.inPortrait") : name}
        subtitle={joinNames(
          pictured.map((m) => m.name),
          t,
        )}
      />
      <GroupedHeader>{t("mobile.chat.otherParticipants", { count: others.length })}</GroupedHeader>
      {others.length ? (
        <GroupedList>
          {others.slice(0, limit).map((m) => (
            <GroupedRow
              key={`${m.type}:${m.id}`}
              leading={<Face who={m} size={32} live={false} />}
              label={m.name}
              sub={m.type === "agent" ? t("mobile.mention.agent") : t("mobile.mention.person")}
            />
          ))}
          {others.length > limit ? (
            <GroupedRow label={t("drive.loadMore")} onPress={() => setLimit(limit + PAGE)} />
          ) : null}
        </GroupedList>
      ) : null}
      <Button
        variant="secondary"
        label={t("mobile.chat.seeParticipants", { count: roster.data.length })}
        wrap
        onPress={() => sheet.close(onAll)}
      />
    </>
  );
}
