import type { ApiClient } from "@agenteschat/client";
import { workspaceOpens } from "@agenteschat/client/lib/deletion";
import { agentLook } from "../shared/logic";
import type { PushFacesInput } from "./faces";

/** The workspace on screen, whose faces are already saved: `ids` are its agents and people. */
export interface OpenWorkspace {
  place: string;
  orgId: string;
  ids: ReadonlySet<string>;
}

interface OtherFacesDeps {
  /** A place's API, with its own session. */
  api: (place: string) => Pick<ApiClient, "account" | "agents" | "orgs">;
  save: (input: PushFacesInput) => Promise<void>;
  /** False once the app moved on (another workspace, signed out): nothing more is read. */
  live: () => boolean;
}

/**
 * Reads the agents and people of every other workspace this phone hears, one workspace at a time, and saves their
 * faces: a push from them otherwise shows an initial until that workspace is opened. Someone in several workspaces
 * keeps the face of the first one read, the open one before any. Whether all of them were read: one that didn't
 * answer is asked again next time.
 */
export async function saveOtherFaces(
  open: OpenWorkspace,
  places: readonly string[],
  { api: apiOf, save, live }: OtherFacesDeps,
): Promise<boolean> {
  const seen = new Set(open.ids);
  const first = (id: string) => !seen.has(id) && Boolean(seen.add(id));
  let all = true;
  for (const place of places) {
    if (!live()) return false;
    const api = apiOf(place);
    const me = await api.account.me().catch(() => undefined);
    if (me === undefined) all = false;
    // Nobody's push shows the person themselves.
    if (me) seen.add(me.user.id);
    for (const org of me?.organizations.filter(workspaceOpens) ?? []) {
      if (place === open.place && org.id === open.orgId) continue;
      if (!live()) return false;
      const lists = await Promise.all([api.agents.list(org.id), api.orgs.members(org.id)]).catch(() => null);
      if (!lists) {
        all = false;
        continue;
      }
      const [agents, members] = lists;
      await save({
        place,
        agents: agents.filter((a) => first(a.id)).map((a) => ({ id: a.id, look: agentLook(a) })),
        people: members
          .filter((m) => first(m.userId))
          .map((m) => ({ id: m.userId, photo: m.avatarUrl ?? m.image ?? null })),
      });
    }
  }
  return all;
}
