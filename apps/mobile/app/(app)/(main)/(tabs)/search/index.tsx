import { TabRoot } from "@/features/launch/tab-root";
import { SearchScreen } from "@/features/search/SearchScreen";
import { useBarControl, useSearchLanding } from "@/features/tabs/use-bar";

/**
 * Buscar: conversations, messages and files. On a phone the search is the bar's (`features/tabs`), over whatever place
 * is in front: a link here opens it over Conversas. A wide window has it as a tab of its own.
 */
export default function SearchTab() {
  return useBarControl() ? <OverChats /> : <OwnTab />;
}

function OverChats() {
  useSearchLanding();
  return null;
}

/** Drawn once shown or once the app has launched (`TabRoot`). */
function OwnTab() {
  return (
    <TabRoot>
      <SearchScreen />
    </TabRoot>
  );
}
