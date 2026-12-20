import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { FlatList, StyleSheet, useWindowDimensions, View } from "react-native";
import { IconButton } from "./IconButton";
import { cardEdge } from "./palette";
import { firstCarouselWidth, settledSlide, slideDraws } from "./picture-carousel";
import { SPACE } from "./rhythm";
import { useTheme } from "./theme";

export interface PictureCarouselProps {
  /** Names it for screen readers ("Camera"). */
  label: string;
  previousLabel: string;
  nextLabel: string;
  count: number;
  /** The slide shown. A chevron or a swipe asks for another through `onIndex`. */
  index: number;
  onIndex: (index: number) => void;
  /**
   * Slide `i`, `width` × `height`. `near`: the one shown or beside it, drawn in full; the others hold their place empty
   * (a long run of pictures would all draw at once).
   */
  slide: (i: number, near: boolean, width: number, height: number) => ReactNode;
  /** Height over width: 16:9 by default (a camera's room). */
  aspect?: number;
}

/**
 * One large picture at a time, of many (an agent's camera room, its eyes): the system's paging list, so a swipe
 * settles on one whole slide, with a chevron over each side for a tap (and a screen reader, which can't swipe). Where it
 * is shown is the caller's (`index`), so a filter beside it can move it too. As wide as its place; until it is laid
 * out, as wide as a screen's content, so it never opens as an empty gap. Its ground is a grouped list's card, so a
 * picture that leaves room around it (an agent alone) still reads as one box on the grouped gray.
 */
export function PictureCarousel({
  label,
  previousLabel,
  nextLabel,
  count,
  index,
  onIndex,
  slide,
  aspect = 9 / 16,
}: PictureCarouselProps) {
  const { colors, reducedMotion, scheme } = useTheme();
  const screen = useWindowDimensions().width;
  const [width, setWidth] = useState(firstCarouselWidth(screen));
  const height = Math.round(width * aspect);
  const list = useRef<FlatList<number>>(null);
  // The slide the list is on: a swipe moves it before `index` hears of it, so following `index` then is no scroll.
  const at = useRef(index);
  const slides = useMemo(() => Array.from({ length: count }, (_, i) => i), [count]);
  const clamp = (i: number) => Math.min(count - 1, Math.max(0, i));
  useEffect(() => {
    if (at.current === index) return;
    at.current = index;
    list.current?.scrollToOffset({ offset: index * width, animated: !reducedMotion });
  }, [index, width, reducedMotion]);
  // A new width (a turn, a split screen) keeps the same slide in place.
  useEffect(() => {
    list.current?.scrollToOffset({ offset: at.current * width, animated: false });
  }, [width]);
  const go = (i: number) => {
    const to = clamp(i);
    if (to !== index) onIndex(to);
  };
  return (
    <View
      style={[styles.box, { height, backgroundColor: colors.raised }, cardEdge(scheme)]}
      onLayout={(e) => {
        const w = Math.round(e.nativeEvent.layout.width);
        if (w > 0 && w !== width) setWidth(w);
      }}
      accessibilityLabel={label}
    >
      <FlatList
        ref={list}
        horizontal
        pagingEnabled
        data={slides}
        keyExtractor={String}
        initialScrollIndex={index}
        getItemLayout={(_, i) => ({ length: width, offset: width * i, index: i })}
        initialNumToRender={1}
        maxToRenderPerBatch={2}
        windowSize={3}
        showsHorizontalScrollIndicator={false}
        extraData={`${width}:${index}`}
        onMomentumScrollEnd={(e) => {
          const to = settledSlide(e.nativeEvent.contentOffset.x, width, count);
          at.current = to;
          if (to !== index) onIndex(to);
        }}
        renderItem={({ item }) => (
          <View
            style={{ width, height }}
            accessibilityElementsHidden={item !== index}
            importantForAccessibility={item === index ? "auto" : "no-hide-descendants"}
          >
            {slide(item, slideDraws(item, index), width, height)}
          </View>
        )}
      />
      {index > 0 ? (
        <View style={[styles.side, styles.left]}>
          <IconButton icon="left" small plate label={previousLabel} onPress={() => go(index - 1)} />
        </View>
      ) : null}
      {index < count - 1 ? (
        <View style={[styles.side, styles.right]}>
          <IconButton icon="right" small plate label={nextLabel} onPress={() => go(index + 1)} />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { borderRadius: SPACE[4], overflow: "hidden" },
  side: { position: "absolute", top: 0, bottom: 0, justifyContent: "center" },
  left: { left: SPACE[2] },
  right: { right: SPACE[2] },
});
