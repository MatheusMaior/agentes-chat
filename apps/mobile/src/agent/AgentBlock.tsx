import { type AgentColorName, drawBlock, drawnKey, type EyeStyle } from "@agenteschat/ui/agent/engine";
import type { GroupBlock } from "@agenteschat/ui/agent/group";
import { Canvas, createPicture, Picture } from "@shopify/react-native-skia";
import { memo, useMemo } from "react";
import { PixelRatio } from "react-native";
import { StaticAvatarView } from "@/lib/app-perf";
import { keepStill } from "./native-still";
import { asCtx, compile, RecordingContext } from "./recorder";
import { replay } from "./skia-ctx";

/**
 * An agent as its block of a group's picture (`drawBlock`, `groupBlocks`): its own colour with its eyes on it, still.
 * Drawn once per look and shape and kept as a native image, so a list of groups costs a list of small pictures. An old
 * build without the native store draws the same picture on a canvas.
 */
export const AgentBlock = memo(function AgentBlock({
  color,
  eyes,
  block: { width, height, corners },
}: {
  color: AgentColorName;
  eyes: EyeStyle;
  block: GroupBlock;
}) {
  const px = PixelRatio.get();
  // By the colour it resolves to: `sky` follows the workspace's accent.
  const key = ["block", drawnKey(color), eyes, width, height, corners.join(","), px].join("|");
  // The picture itself only where there is no native store to keep it in.
  const picture = useMemo(() => {
    // In device pixels, as the engine draws everywhere: its cells and its thinnest line are whole ones.
    const drawing = () => {
      const rec = new RecordingContext();
      rec.scale(1 / px, 1 / px);
      drawBlock(asCtx(rec), 0, 0, width * px, height * px, { color, eyes, corners: corners.map((r) => r * px) });
      return compile(rec.commands);
    };
    if (StaticAvatarView && keepStill(key, width, height, px, drawing)) return null;
    const ops = drawing();
    return createPicture((canvas) => replay(canvas, ops), { width, height });
  }, [key, color, eyes, width, height, corners, px]);
  if (!picture) return StaticAvatarView ? <StaticAvatarView avatarKey={key} style={{ width, height }} /> : null;
  return (
    <Canvas style={{ width, height }}>
      <Picture picture={picture} />
    </Canvas>
  );
});
