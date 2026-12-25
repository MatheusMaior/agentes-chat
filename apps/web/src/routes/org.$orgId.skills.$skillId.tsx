import { createFileRoute } from "@tanstack/react-router";
import { Main } from "@/components/Main";
import { SkillPage } from "@/components/skills/SkillPage";

/**
 * A skill's page: what it teaches, who knows it, where it was used and what changed. `?teach=1`, right after it is
 * installed, asks which agents know it while none does.
 */
export const Route = createFileRoute("/org/$orgId/skills/$skillId")({
  validateSearch: (search: Record<string, unknown>): { teach?: 1 } => ({
    teach: search.teach === undefined ? undefined : 1,
  }),
  component: function SkillRoute() {
    const { skillId } = Route.useParams();
    const { teach } = Route.useSearch();
    return (
      <Main>
        <SkillPage key={skillId} id={skillId} teach={teach !== undefined} />
      </Main>
    );
  },
});
