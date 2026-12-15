import { ImageFormat } from "@shopify/react-native-skia";
import { widgetTones } from "../dashboards/logic";
import { stillFace } from "../live-activity/faces";
import type { Directory } from "../shared/hooks";
import { agentLook } from "../shared/logic";
import type { CardLook } from "./card";

// A dashboard's byline, drawn with the same avatar as the Live Activity. No directory ids or file URLs in a card.
const looks = new WeakMap<object, CardLook>();

export function cardLook(dir: Directory, agentId: string): CardLook {
  const agent = dir.anyAgent(agentId);
  const cached = agent && looks.get(agent);
  if (cached) return cached;
  const look = agentLook(agent);
  const colors: CardLook = {
    light: widgetTones(look.color, false).stroke,
    dark: widgetTones(look.color, true).stroke,
  };
  if (agent) {
    colors.agent = agent.name;
    try {
      colors.face = stillFace(agent.id, look, 48)?.encodeToBase64(ImageFormat.PNG, 100);
    } catch {
      // The name is still useful on its own.
    }
    looks.set(agent, colors);
  }
  return colors;
}
