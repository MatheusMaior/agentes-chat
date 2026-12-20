import { Children, isValidElement, type ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { itemRowEdges } from "./item-rows";
import { useTheme } from "./theme";

/** Items one under the other with a hairline between them (a call's action items, decisions, a recap's parts). */
export function ItemRows({ children }: { children: ReactNode }) {
  const { colors } = useTheme();
  const rows = Children.toArray(children).filter(isValidElement);
  return (
    <View>
      {rows.map((row, i) => (
        <View key={row.key ?? i} style={itemRowEdges(i, rows.length, colors.line, StyleSheet.hairlineWidth)}>
          {row}
        </View>
      ))}
    </View>
  );
}
