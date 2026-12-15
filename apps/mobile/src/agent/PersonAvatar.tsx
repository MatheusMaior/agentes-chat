import { initialsOf } from "@agenteschat/tokens/names";
import { Image } from "expo-image";
import { LinearGradient } from "expo-linear-gradient";
import { useEffect, useState } from "react";
import { Text as RNText, StyleSheet } from "react-native";
import type { PhotoSource } from "@/lib/photo";
import { useTheme } from "@/ui/theme";
import { initialText } from "@/ui/type-scale";

export interface PersonAvatarProps {
  name: string;
  size: number;
  /** A person's full-height column in a three-member mosaic. */
  height?: number | undefined;
  /** The person's photo; while it loads, or if it fails, the initial shows. */
  photo?: PhotoSource | null;
  /** The tile's corner. Default 30% of the side; `size / 2` inside a fully round pill. */
  radius?: number;
}

/**
 * A person: their photo, or a neutral tile with the first letter (agents are the ones with color). The web's tile
 * shape for everyone: a rounded square, radius 30% of the side, as the agents' own. The photo is cached in memory and
 * on disk (its address changes with its content) and drawn at once, with no fade: a face seen in every list must not
 * flicker in each time a row comes back.
 */
export function PersonAvatar({ name, size, height = size, photo, radius = size * 0.3 }: PersonAvatarProps) {
  const { scheme } = useTheme();
  const dark = scheme === "dark";
  // The first of the web's initials: an emoji before the name gives way to it, and no character is cut in half.
  const initial = Array.from(initialsOf(name))[0] ?? "?";
  const [failed, setFailed] = useState(false);
  const uri = photo?.uri;
  // A new photo gets a new chance.
  useEffect(() => {
    if (uri) setFailed(false);
  }, [uri]);
  return (
    <LinearGradient
      colors={dark ? ["#3a3a37", "#2a2a28"] : ["#e9e9e5", "#d4d4cf"]}
      start={{ x: 0.3, y: 0 }}
      end={{ x: 0.7, y: 1 }}
      style={{
        width: size,
        height,
        borderRadius: radius,
        alignItems: "center",
        justifyContent: "center",
        overflow: "hidden",
      }}
      accessible
      accessibilityRole="image"
      accessibilityLabel={name}
    >
      <RNText
        allowFontScaling={false}
        style={{
          ...initialText(size),
          // A square-cut mosaic cell shares the picture's outer corners. Enlarge its single letter.
          ...(radius === 0 ? { fontSize: size * (height > size ? 0.65 : 0.56) } : null),
          fontWeight: "600",
          color: dark ? "#efefec" : "#2a2a28",
        }}
      >
        {initial}
      </RNText>
      {photo && !failed ? (
        <Image
          source={photo}
          cachePolicy="memory-disk"
          recyclingKey={photo.uri}
          transition={0}
          contentFit="cover"
          onError={() => setFailed(true)}
          style={[StyleSheet.absoluteFill, { borderRadius: radius }]}
          accessibilityIgnoresInvertColors
        />
      ) : null}
    </LinearGradient>
  );
}
