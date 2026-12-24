import { createFileRoute } from "@tanstack/react-router";
import { useCallback } from "react";
import { CallPage } from "@/calls/CallPage";

/** A call's page in its focus view (`?focus`): the call alone in the window, the sidebar stepped aside. */
export interface CallSearch {
  focus?: true;
}

/** A conversation's call on a page of its own: the tiles as big as the room allows, its chat or its people beside them. */
export const Route = createFileRoute("/org/$orgId/call/$channelId")({
  validateSearch: (search: Record<string, unknown>): CallSearch => ({
    focus: search.focus === true || search.focus === "true" || search.focus === 1 ? true : undefined,
  }),
  component: function Call() {
    const { channelId } = Route.useParams();
    const { focus } = Route.useSearch();
    const navigate = Route.useNavigate();
    const onFocus = useCallback(
      (on: boolean) => void navigate({ search: { focus: on ? true : undefined }, replace: true }),
      [navigate],
    );
    return <CallPage key={channelId} channelId={channelId} focus={focus === true} onFocus={onFocus} />;
  },
});
