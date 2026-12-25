import { useLocalSearchParams } from "expo-router";
import { WhoUsesScreen } from "@/features/ai/WhoUses";
import { type WhoUsesParams, whoAddedOf, whoSourceOf, whoStartOf } from "@/features/ai/who-uses";

/**
 * "Quem usa X?" for an AI account, an API key or a computer's own sign-in (`whoUsesHref`): `ids` start checked (or, with
 * `idle=1`, the agents with no AI), and `added=1` when it ends adding that AI.
 */
export default function WhoUsesRoute() {
  const p = useLocalSearchParams<WhoUsesParams & Record<string, string>>();
  return <WhoUsesScreen source={whoSourceOf(p)} start={whoStartOf(p)} added={whoAddedOf(p)} />;
}
