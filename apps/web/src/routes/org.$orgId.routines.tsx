import { createFileRoute, useSearch } from "@tanstack/react-router";
import { Main } from "@/components/Main";
import { routineSearch } from "@/lib/calendar-search";
import { RoutinesPage } from "@/pages/RoutinesPage";

/** Rotinas. `?open=<id>` opens a routine's details. */
export const Route = createFileRoute("/org/$orgId/routines")({
  validateSearch: routineSearch,
  component: () => (
    <Main>
      <RoutinesPage {...useSearch({ from: "/org/$orgId/routines" })} />
    </Main>
  ),
});
