import { ChatsScreen } from "@/features/chats/ChatsScreen";
import { useBarTab } from "@/features/tabs/use-bar";

/** Conversas (the home: `/`). */
export default function ChatsTab() {
  useBarTab("chats");
  return <ChatsScreen />;
}
