import { Canvas, Fill, Image, ImageShader, Shader, type SkImage, Skia } from "@shopify/react-native-skia";
import type { StyleProp, ViewStyle } from "react-native";
import { type SharedValue, useDerivedValue } from "react-native-reanimated";

/**
 * One picture over another in an 8×8 dither: the night falls over the day from the top down, and a picture of the recap
 * stands up from the ground.
 */
const SOURCE = `
uniform shader before;
uniform shader after;
uniform float2 size;
uniform float px;
uniform float k;
uniform float up;

float two(float x, float y) {
  float a = mod(x, 2.0);
  float b = mod(y, 2.0);
  return a < 0.5 ? (b < 0.5 ? 0.0 : 3.0) : (b < 0.5 ? 2.0 : 1.0);
}
float eight(float x, float y) {
  return (16.0 * two(x, y) + 4.0 * two(floor(x / 2.0), floor(y / 2.0)) + two(floor(x / 4.0), floor(y / 4.0)) + 0.5) / 64.0;
}
half4 main(float2 at) {
  float2 cell = floor(at / px);
  float row = clamp(cell.y * px / size.y, 0.0, 1.0);
  if (up > 0.5) row = 1.0 - row;
  return k * 2.3 - row * 1.3 > eight(cell.x, cell.y) ? after.eval(at) : before.eval(at);
}`;

let effect: ReturnType<typeof Skia.RuntimeEffect.Make> | undefined;
const dusk = () => {
  if (effect === undefined) effect = Skia.RuntimeEffect.Make(SOURCE);
  return effect;
};

/** A square of the dusk, in points. */
const CELL = 4;

export function Dusk({
  before,
  after,
  k,
  up = false,
  width,
  height,
  style,
}: {
  /** Without one, the other stands alone. */
  before: SkImage | null | undefined;
  after: SkImage | null | undefined;
  /** 0: `before`; 1: `after`. */
  k: SharedValue<number>;
  /** From the ground up; without it, from the top down. */
  up?: boolean;
  width: number;
  height: number;
  style?: StyleProp<ViewStyle>;
}) {
  const uniforms = useDerivedValue(() => ({ size: [width, height], px: CELL, k: k.value, up: up ? 1 : 0 }));
  const box = { x: 0, y: 0, width, height, fit: "fill" } as const;
  const source = dusk();
  const one = after ?? before;
  return (
    <Canvas style={[{ width, height }, style]}>
      {source && before && after ? (
        <Fill>
          <Shader source={source} uniforms={uniforms}>
            <ImageShader image={before} {...box} />
            <ImageShader image={after} {...box} />
          </Shader>
        </Fill>
      ) : one ? (
        <Image image={one} {...box} />
      ) : null}
    </Canvas>
  );
}
