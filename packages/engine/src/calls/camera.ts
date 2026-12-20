import { and, asc, type Executor, eq, inArray, schema } from "@agenteschat/db";
import { cameraSceneMeta, defaultCameraScenes, isCameraScene } from "@agenteschat/ui/camera/catalog";

const { agents, channelMembers } = schema;

/**
 * The room each agent's camera shows in calls: the one a person chose, else its default, which `defaultCameraScenes`
 * picks over every agent the workspace ever made (deleted ones keep their place, so nobody's room moves on its own).
 */
export async function cameraScenes(db: Executor, orgId: string): Promise<Map<string, string>> {
  const rows = await db
    .select({ id: agents.id, role: agents.role, chosen: agents.cameraScene })
    .from(agents)
    .where(eq(agents.orgId, orgId))
    .orderBy(asc(agents.createdAt), asc(agents.id));
  const defaults = defaultCameraScenes(rows);
  return new Map(rows.map((r, i) => [r.id, isCameraScene(r.chosen) ? r.chosen : (defaults[i] as string)]));
}

/** An agent's room with what it is told about it: its English name and one line of what the camera shows. */
export async function agentCamera(db: Executor, orgId: string, agentId: string) {
  const meta = cameraSceneMeta((await cameraScenes(db, orgId)).get(agentId));
  return meta ? { scene: meta.id, name: meta.name, line: meta.line } : null;
}

/**
 * What links an agent to others in a shared office (`officeGroups`): the call's channel, when it is a member, and its
 * team; nothing with Share an office with teammates off. Two agents with a link in common share one.
 */
export const officeLinks = (a: { shareOffice: boolean; groupId: string | null }, inChannel: boolean): string[] =>
  a.shareOffice
    ? [inChannel ? "channel" : null, a.groupId ? `team:${a.groupId}` : null].filter((k): k is string => k !== null)
    : [];

/**
 * Who may share an office on camera in a call: each agent's group, for agents that share the call's channel or a
 * team (directly or through another agent of the call) and keep Share an office with teammates on. An agent with no
 * one to share with has none. The devices seat the ones of a group whose rooms are offices (`callOffices`).
 */
export async function officeGroups(
  db: Executor,
  orgId: string,
  channelId: string,
  agentIds: readonly string[],
): Promise<Map<string, string>> {
  const groups = new Map<string, string>();
  if (agentIds.length < 2) return groups;
  const [rows, members] = await Promise.all([
    db
      .select({ id: agents.id, team: agents.groupId })
      .from(agents)
      .where(and(eq(agents.orgId, orgId), inArray(agents.id, [...agentIds]), eq(agents.shareOffice, true))),
    db
      .select({ id: channelMembers.agentId })
      .from(channelMembers)
      .where(and(eq(channelMembers.channelId, channelId), inArray(channelMembers.agentId, [...agentIds]))),
  ]);
  const inChannel = new Set(members.map((m) => m.id));
  // Union-find over the agents, linked by the channel and by each team.
  const up = new Map(rows.map((r) => [r.id, r.id]));
  const root = (id: string): string => {
    const p = up.get(id) as string;
    if (p === id) return id;
    const r = root(p);
    up.set(id, r);
    return r;
  };
  const join = (a: string, b: string) => {
    const [ra, rb] = [root(a), root(b)];
    if (ra !== rb) up.set(ra < rb ? rb : ra, ra < rb ? ra : rb);
  };
  const firstOf = new Map<string, string>();
  for (const r of rows) {
    for (const key of officeLinks({ shareOffice: true, groupId: r.team }, inChannel.has(r.id))) {
      const first = firstOf.get(key);
      if (first) join(first, r.id);
      else firstOf.set(key, r.id);
    }
  }
  const size = new Map<string, number>();
  for (const r of rows) size.set(root(r.id), (size.get(root(r.id)) ?? 0) + 1);
  for (const r of rows) if ((size.get(root(r.id)) ?? 0) >= 2) groups.set(r.id, root(r.id));
  return groups;
}
