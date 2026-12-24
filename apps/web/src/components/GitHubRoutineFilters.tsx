import type { GitHubRoutineFilter, RoutineEvent } from "@agenteschat/client";
import {
  MAX_RUNS_PER_PR,
  runsPerPrOf,
  splitLogins,
  splitPaths,
  splitRepos,
} from "@agenteschat/client/lib/routine-github";
import { Checkbox, Field, Input } from "@agenteschat/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AddressList } from "@/components/AddressList";
import { PeoplePicker, type PickKey } from "@/components/MemberPicker";

/**
 * A GitHub pull request routine's filters, under its event: which repositories, whose pull requests, whose comments,
 * which files, forks or not, and how many runs a pull request gets a day. `onCapValid`: whether the typed cap is one.
 */
export function GitHubRoutineFilters({
  event,
  value,
  onChange,
  onCapValid,
}: {
  event: RoutineEvent;
  value: GitHubRoutineFilter;
  onChange: (value: GitHubRoutineFilter) => void;
  onCapValid: (valid: boolean) => void;
}) {
  const { t } = useTranslation();
  const set = (patch: Partial<GitHubRoutineFilter>) => onChange({ ...value, ...patch });
  const [cap, setCap] = useState(String(value.maxRunsPerPr));
  const capOk = runsPerPrOf(cap) !== null;
  const commenters = new Set(value.commentAuthors.map((id) => `person:${id}` as PickKey));
  return (
    <div className="routine-email">
      <span className="ac-eyebrow">{t("routines.github.title")}</span>
      <AddressList
        id="nr-gh-repos"
        label={t("routines.github.repos")}
        example={t("routines.github.reposExample")}
        values={value.repos}
        onChange={(repos) => set({ repos })}
        split={splitRepos}
        inputMode="text"
        placeholder={t("routines.github.reposPlaceholder")}
        invalidText={t("routines.github.reposInvalid")}
      />
      <label htmlFor="nr-gh-agents" className="scope-row">
        <Checkbox
          id="nr-gh-agents"
          checked={value.byOurAgents}
          onCheckedChange={(byOurAgents) => set({ byOurAgents })}
        />
        <span className="scope-row__text">{t("routines.github.byOurAgents")}</span>
      </label>
      <AddressList
        id="nr-gh-authors"
        label={t("routines.github.authors")}
        example={t("routines.github.authorsExample")}
        values={value.prAuthors}
        onChange={(prAuthors) => set({ prAuthors })}
        split={splitLogins}
        inputMode="text"
        placeholder={t("routines.github.authorsPlaceholder")}
        invalidText={t("routines.github.authorsInvalid")}
      />
      {event === "github.pr_comment" && (
        <PeoplePicker
          label={t("routines.github.commenters")}
          searchLabel={t("routines.github.commentersSearch")}
          hint={t("routines.github.commentersHint")}
          emptyText={(q) => t("common.noMatch", { q })}
          selected={commenters}
          onChange={(next) => set({ commentAuthors: [...next].map((k) => k.slice("person:".length)) })}
          me
          agents={false}
        />
      )}
      <AddressList
        id="nr-gh-paths"
        label={t("routines.github.paths")}
        example={t("routines.github.pathsExample")}
        values={value.paths}
        onChange={(paths) => set({ paths })}
        split={splitPaths}
        inputMode="text"
        placeholder={t("routines.github.pathsPlaceholder")}
        invalidText={t("routines.github.pathsInvalid")}
      />
      <AddressList
        id="nr-gh-ignore"
        label={t("routines.github.ignorePaths")}
        example={t("routines.github.ignorePathsExample")}
        values={value.ignorePaths}
        onChange={(ignorePaths) => set({ ignorePaths })}
        split={splitPaths}
        inputMode="text"
        placeholder={t("routines.github.pathsPlaceholder")}
        invalidText={t("routines.github.pathsInvalid")}
      />
      <label htmlFor="nr-gh-forks" className="scope-row">
        <Checkbox
          id="nr-gh-forks"
          checked={value.sameRepoOnly}
          onCheckedChange={(sameRepoOnly) => set({ sameRepoOnly })}
        />
        <span className="scope-row__text">{t("routines.github.sameRepoOnly")}</span>
      </label>
      <Field
        label={t("routines.github.cap")}
        id="nr-gh-cap"
        example={t("routines.github.capExample", { max: MAX_RUNS_PER_PR })}
        error={capOk ? undefined : t("routines.github.capInvalid", { max: MAX_RUNS_PER_PR })}
      >
        <Input
          type="number"
          inputMode="numeric"
          min={1}
          max={MAX_RUNS_PER_PR}
          value={cap}
          onChange={(e) => {
            setCap(e.target.value);
            const n = runsPerPrOf(e.target.value);
            onCapValid(n !== null);
            if (n !== null) set({ maxRunsPerPr: n });
          }}
        />
      </Field>
    </div>
  );
}
