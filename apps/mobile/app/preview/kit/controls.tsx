import { useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { useTour } from "@/features/preview/tour";
import { PushedHeader } from "@/features/shared/parts";
import {
  Button,
  Chip,
  Count,
  GlassTabs,
  GroupedList,
  GroupedRow,
  IconButton,
  RowMenu,
  SCREEN_X,
  SectionHeader,
  Tag,
  Toggle,
  useToast,
} from "@/ui";

/**
 * Measuring builds only: a page pushed over the kit's root, with the system's bar, its back and two buttons in it
 * ("+" and the more menu), on the grouped gray: rows of every kind, the buttons, chips, a switch, icon buttons and
 * counts, the words over a list with their menu beside them, then a toast.
 */
export default function PreviewKitControls() {
  const toast = useToast();
  const [on, setOn] = useState(false);
  const [shown, setShown] = useState("unread");
  const [seen, setSeen] = useState("recent");
  useTour([{ name: "controls-toast", ms: 2200, run: () => toast({ title: "Link copiado", icon: "check" }) }], 3000);
  return (
    <>
      <PushedHeader
        title="Conectores"
        grouped
        actions={[
          { icon: "plus", sf: "plus", label: "Adicionar", onPress: () => {} },
          { icon: "more", sf: "ellipsis", label: "Mais", onPress: () => {} },
        ]}
      />
      <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.body}>
        <GroupedList>
          <GroupedRow icon="plug" label="GitHub" sub="3 ferramentas" chevron onPress={() => {}} />
          <GroupedRow
            icon="mail"
            label="E-mail da equipe"
            sub="Precisa reconectar"
            subTone="amber"
            chevron
            onPress={() => {}}
          />
          <GroupedRow icon="calendar" label="Agenda" value="Ligado" chevron onPress={() => {}} />
          <GroupedRow icon="key" label="Senhas" checked onPress={() => {}} />
          <GroupedRow icon="trash" label="Remover conector" danger onPress={() => {}} />
        </GroupedList>
        <SectionHeader title="Botões" />
        <View style={styles.stack}>
          <Button variant="primary" label="Conectar" onPress={() => {}} wide />
          <Button variant="secondary" label="Testar conexão" icon="bolt" onPress={() => {}} wide />
          <View style={styles.row}>
            <Button variant="ghost" size="sm" label="Cancelar" onPress={() => {}} />
            <Button variant="text" size="sm" label="Saiba mais" onPress={() => {}} />
            <Button variant="primary" size="sm" label="Salvar" onPress={() => {}} />
          </View>
        </View>
        <SectionHeader title="Marcas" />
        <View style={[styles.row, styles.pad]}>
          <Chip icon="agent" label="Atlas" />
          <Chip icon="clock" label="Esperando" tone="wait" />
          <Tag label="Beta" />
          <Count value={3} inverted />
          <Count value={128} max={99} inverted />
        </View>
        <View style={[styles.row, styles.pad]}>
          <IconButton icon="search" label="Buscar" onPress={() => {}} />
          <IconButton icon="plus" label="Novo" plate onPress={() => {}} />
          <IconButton icon="more" label="Mais" small onPress={() => {}} />
        </View>
        <View style={styles.pad}>
          <Toggle value={on} onChange={setOn} label="Avisar quando um agente terminar" />
        </View>
        <SectionHeader title="Palavras sobre uma lista" />
        <GlassTabs
          label="Quais conversas mostrar"
          items={[
            { key: "all", label: "Todas" },
            { key: "unread", label: "Não lidas", count: 3 },
            { key: "waiting", label: "Esperando", count: 12 },
          ]}
          value={shown}
          onChange={setShown}
          end={
            <RowMenu
              look="float"
              icon="filter"
              label="Modo de ver"
              items={[
                { label: "Recentes", icon: "clock", checked: seen === "recent", onPress: () => setSeen("recent") },
                { label: "Seções", icon: "list", checked: seen === "sections", onPress: () => setSeen("sections") },
              ]}
            />
          }
        />
      </ScrollView>
    </>
  );
}

const styles = StyleSheet.create({
  body: { paddingBottom: 40, gap: 8 },
  stack: { paddingHorizontal: SCREEN_X, gap: 10 },
  row: { flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap" },
  pad: { paddingHorizontal: SCREEN_X, paddingVertical: 6 },
});
