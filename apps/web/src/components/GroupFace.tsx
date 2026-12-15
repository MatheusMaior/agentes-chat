import { groupPortrait } from "@agenteschat/client/lib/group-conversations";
import { accessoryTop, cx, Icon } from "@agenteschat/ui";
import { groupCell } from "@agenteschat/ui/agent/group";
import { avatarSkyTones } from "@agenteschat/ui/sky/avatar";
import type { CSSProperties } from "react";
import { AgentAvatar } from "@/components/AgentAvatar";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { lookOf } from "@/lib/look";
import { useTheme } from "@/lib/theme";
import "./group-conversation.css";

/** A personal workspace's group (ADR 0159): two agents share one portrait, three or more fill a mosaic. */
export function GroupFace({
  agentIds,
  count = agentIds.length,
  size,
  className,
}: {
  /** Its agents, in the order they joined (the channel list's `agentIds`, or its members). */
  agentIds: readonly string[];
  /** How many agents it has in all, when `agentIds` holds only the first ones. */
  count?: number;
  size?: number;
  className?: string;
}) {
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const dark = useTheme().resolved === "dark";
  const { shown, badge } = groupPortrait(agentIds, [], count);
  const style = size ? ({ "--group-face": `${size}px` } as CSSProperties) : undefined;
  if (shown.length === 0) {
    return (
      <span className={cx("group-face group-face--empty", className)} style={style} aria-hidden="true">
        <Icon name="members" />
      </span>
    );
  }
  const pair = shown.length === 2;
  const cells = shown.map(({ id }, i) => {
    const agent = dir.agentById.get(id);
    const look = lookOf(agent);
    const [topTone, bottomTone] = avatarSkyTones(look?.color, dark);
    const { left, top, width, height } = groupCell(shown.length, i, 100);
    // An unframed agent's hat paints above its box. Reserve that space inside each mosaic cell.
    const reach = accessoryTop(look?.accessory);
    const body = pair ? 96 : height > width ? 82 : Math.min(76, 88 / (1 + reach));
    return {
      id,
      name: agent?.name ?? "",
      topTone,
      bottomTone,
      cell: {
        left: `${left}%`,
        top: `${top}%`,
        width: `${width}%`,
        height: `${height}%`,
        background: pair ? undefined : `linear-gradient(${topTone}, ${bottomTone})`,
      },
      body: { width: `${body}%`, top: `${(reach * body * width) / height / (pair ? 4 : 2)}%` },
    };
  });
  const sky = pair ? `linear-gradient(115deg, ${cells[0]?.topTone}, ${cells[1]?.bottomTone})` : undefined;
  return (
    <span className={cx("group-face", className)} data-count={shown.length} style={style} aria-hidden="true">
      <span className="group-face__picture" style={{ background: sky }}>
        {cells.map(({ id, name, cell, body }) => (
          <span key={id} className="group-face__cell" style={cell}>
            <span className="group-face__body" style={body}>
              <AgentAvatar agentId={id} name={name} size="fill" framed={false} />
            </span>
          </span>
        ))}
      </span>
      {badge && <span className="group-face__more">{badge}</span>}
    </span>
  );
}
