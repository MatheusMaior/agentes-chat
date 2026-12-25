import { useLocalSearchParams } from "expo-router";
import { DriveScreen } from "@/features/drive/DriveScreen";
import { isSafeId } from "@/features/shared/logic";
import { LandOn } from "@/ui/navigation";

/**
 * A Drive folder's own screen (`/folder/<id>`), pushed over the tabs from the Drive tab or another folder
 * (`openFolder`), so the system's back goes up the path. The Drive's top level is the tab (`/drive`); a bad id lands
 * there.
 */
export default function FolderRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  if (!isSafeId(id)) return <LandOn href="/drive" />;
  return <DriveScreen key={id} folderId={id} />;
}
