import { createFileRoute } from "@tanstack/react-router";
import { EmailUndoPage, LinkUndoPage, SurfaceUndoPage } from "@/pages/EmailUndoPage";

/**
 * Where an email's undo lands (`?token=`): the notice to an account's old address (“This wasn't me”), or with
 * `kind=surface` the one that says a chat app was linked (ADR 0187), or with `kind=github` or `google` the one that says
 * an account there was linked.
 */
export const Route = createFileRoute("/email-undo")({
  validateSearch: (search: Record<string, unknown>): { token?: string; kind?: "surface" | "github" | "google" } => ({
    token: typeof search.token === "string" ? search.token : undefined,
    kind: search.kind === "surface" || search.kind === "github" || search.kind === "google" ? search.kind : undefined,
  }),
  component: function EmailUndo() {
    const { token, kind } = Route.useSearch();
    if (kind === "github" || kind === "google") return <LinkUndoPage kind={kind} token={token} />;
    return kind === "surface" ? <SurfaceUndoPage token={token} /> : <EmailUndoPage token={token} />;
  },
});
