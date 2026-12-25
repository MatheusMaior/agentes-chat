import { Redirect, useLocalSearchParams } from "expo-router";
import { IssueDescriptionScreen } from "@/features/issues/IssueDescriptionScreen";
import { issueNumberOf } from "@/features/issues/logic";

/** Writing a task's description (`?number=134`). */
export default function IssueDescriptionRoute() {
  const { number } = useLocalSearchParams<{ number?: string }>();
  const n = issueNumberOf(number ?? "");
  if (n === null) return <Redirect href="/issues" />;
  return <IssueDescriptionScreen key={n} number={n} />;
}
