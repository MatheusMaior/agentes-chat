import { useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useSessionCookie } from "@/lib/auth";
import { usePlace, useSignedInServers } from "@/lib/server";
import { useOrg } from "@/providers/org";
import { usePush } from "@/providers/push";
import { useTheme } from "@/ui/theme";
import { ringTheme, ringWords } from "../calls/system-ring";
import { AfterLaunch } from "../launch/after-launch";
import { useDirectory, useMeId } from "../shared/hooks";
import { agentLook } from "../shared/logic";

/**
 * The faces the app's pushes show in place of its icon (ADR 0071, addendum of 2026-12-10): the workspace's agents and
 * people, then those of the person's other workspaces, accounts and servers, saved where the phone reads them when a
 * push arrives, from the moment notifications are allowed. A leaf of its own: the directory's changes redraw nothing
 * else. It starts once the app is in view (`AfterLaunch`).
 */
export function PushFacesWork() {
  return (
    <AfterLaunch>
      <PushFacesWriter />
    </AfterLaunch>
  );
}

/** Required where it starts, not imported: drawing the faces (Skia, the agents' engine) is nothing a launch needs. */
const faces = () => require("./faces") as typeof import("./faces");

function PushFacesWriter() {
  const dir = useDirectory();
  const meId = useMeId();
  const { allowed } = usePush();
  const { preference } = useTheme();
  const { t } = useTranslation();
  useEffect(() => void ringTheme(preference), [preference]);
  useEffect(() => {
    ringWords({
      ringing: t("mobile.phoneCall.ringing"),
      ringingIn: t("mobile.phoneCall.ringingIn", { place: "%s" }),
      decline: t("mobile.phoneCall.decline"),
      answer: t("mobile.phoneCall.answer"),
      connecting: t("mobile.phoneCall.connecting"),
      leave: t("mobile.phoneCall.leave"),
    });
  }, [t]);
  const { orgId, orgs } = useOrg();
  const place = usePlace();
  const signedIn = useSignedInServers();
  // People's photos are read with the session: wait for its cookie.
  const cookie = useSessionCookie();
  const agents = useMemo(
    () => Array.from(dir.agentById.values(), (agent) => ({ id: agent.id, look: agentLook(agent) })),
    [dir.agentById],
  );
  const people = useMemo(
    () =>
      Array.from(dir.memberById.values())
        .filter((m) => m.userId !== meId)
        .map((m) => ({ id: m.userId, photo: m.avatarUrl ?? m.image ?? null })),
    [dir.memberById, meId],
  );
  // The workspaces it hears, as text: the list is a new one each time the account is read.
  const heard = JSON.stringify({ places: signedIn.length ? signedIn : [place], orgs: orgs.map((o) => o.id) });
  const ready = allowed && !dir.loading && cookie !== undefined;
  useEffect(() => {
    if (!ready) return;
    let live = true;
    void (async () => {
      await faces().writePushFaces({ place, agents, people });
      if (!live) return;
      const ids = new Set([...agents, ...people].map((f) => f.id));
      await faces().writeOtherPushFaces({ place, orgId, ids }, JSON.parse(heard), () => live);
    })();
    return () => {
      live = false;
    };
  }, [ready, agents, people, place, orgId, heard]);
  return null;
}
