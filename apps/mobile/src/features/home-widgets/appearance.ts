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
    // The larger transparent portrait is only needed on a standalone reading. Cache it with this appearance.
    const png = (px: number, frame: boolean | "unframed") => {
      try {
        const image = stillFace(agent.id, look, px, frame);
        try {
          return image?.encodeToBase64(ImageFormat.PNG, 100);
        } finally {
          image?.dispose();
        }
      } catch {
        return undefined;
      }
    };
    colors.face = png(48, true);
    let portrait: string | undefined;
    colors.makePortrait = () => (portrait ??= png(240, "unframed"));
    looks.set(agent, colors);
  }
  return colors;
}
