import { AppsCard } from "./AppsCard";
import { ReadOnlyNote } from "./pieces";

/** Aplicativos: what the agent can use, how much it asks and its built-in tools. */
export function AccessTab() {
  return (
    <>
      <ReadOnlyNote field="levels" />
      <div className="agp-cols agp-cols--one">
        <div className="agp-col">
          <AppsCard />
        </div>
      </div>
    </>
  );
}
