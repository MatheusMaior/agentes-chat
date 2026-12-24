import { meQuery } from "@agenteschat/client";
import { landingFor } from "@agenteschat/client/lib/guards";
import { isSurfaceLinkResult, type SurfaceLinkResult } from "@agenteschat/client/lib/surface-links";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { STORAGE_KEYS, storage } from "@/lib/storage";

/**
 * Where a surface's own sign-in page sends the person back (ADR 0322 §6), with no workspace in the address since it
 * knows none: `?surface=<id>&result=pending|denied|expired|failed`. Signed in, Contas vinculadas of the workspace they
 * were last in, with that surface's dialog open on what happened; signed out, sign-in first, then the same.
 */
export const Route = createFileRoute("/surface-link")({
  validateSearch: (search: Record<string, unknown>): { surface?: string; result?: SurfaceLinkResult } => ({
    ...(typeof search.surface === "string" && search.surface ? { surface: search.surface } : {}),
    ...(isSurfaceLinkResult(search.result) ? { result: search.result } : {}),
  }),
  beforeLoad: async ({ context, search }) => {
    const me = await context.queryClient.ensureQueryData(meQuery(context.api));
    if (!me) {
      const back = new URLSearchParams(search as Record<string, string>).toString();
      throw redirect({ to: "/login", search: { redirect: back ? `/surface-link?${back}` : "/surface-link" } });
    }
    const landing = landingFor(me, storage.get(STORAGE_KEYS.lastOrg));
    if ("to" in landing) throw redirect({ to: landing.to });
    if ("invitation" in landing) throw redirect({ to: "/invite/$token", params: { token: landing.invitation } });
    throw redirect({
      to: "/org/$orgId/settings/$section",
      params: { orgId: landing.orgId, section: "links" },
      search,
      replace: true,
    });
  },
});
