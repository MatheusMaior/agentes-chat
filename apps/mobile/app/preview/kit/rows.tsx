import { ApiProvider, useNotificationAction } from "@agenteschat/client";
import { isAppLocale } from "@agenteschat/i18n/locale";
import { QueryClientProvider } from "@tanstack/react-query";
import { useLocalSearchParams } from "expo-router";
import { useHeaderHeight } from "expo-router/react-navigation";
import { type ComponentRef, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ScrollView, StyleSheet, View } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ActivityRow } from "@/features/activity/ActivityScreen";
import { SetupAsks } from "@/features/agents/setup/SetupCard";
import { WorkspaceRowData } from "@/features/chat/row-data";
import { ConversationItem } from "@/features/chats/ConversationRowView";
import { ROW_KEYS, type RowKey } from "@/features/chats/row-keys";
import { BoardRow } from "@/features/dashboards/parts";
import { silentApi } from "@/features/preview/me-stand-in";
import {
  PREVIEW_ACCOUNTS,
  PREVIEW_ASKS,
  PREVIEW_CHATS,
  PREVIEW_GUEST,
  PREVIEW_INBOX,
  PREVIEW_PLACE_ROWS,
  PREVIEW_STEPS,
  PREVIEW_TASKS,
  PREVIEW_USAGE,
  rowsStandInCache,
} from "@/features/preview/rows-stand-in";
import { useTour } from "@/features/preview/tour";
import { PlaceRow } from "@/features/right-hand/TeamWeekCard";
import { type SearchWords, useSearchModel } from "@/features/search/model";
import { SearchBody } from "@/features/search/SearchBody";
import { Face } from "@/features/shared/Face";
import { ActionList, PushedHeader } from "@/features/shared/parts";
import { rowState } from "@/features/task-manager/logic";
import { StateLine } from "@/features/task-manager/parts";
import { StepMark, StepRow, WhoRow } from "@/features/task-manager/TaskScreen";
import { PlanMeter } from "@/features/usage/parts";
import { i18n, setLocale } from "@/providers/i18n";
import { useOrgId } from "@/providers/org";
import {
  Card,
  Count,
  GroupedHeader,
  GroupedList,
  GroupedRow,
  Icon,
  LIST_AVATAR,
  LIST_PREVIEW,
  ListRow,
  ProviderLogo,
  Row,
  SCREEN_X,
  SectionHeader,
  Text,
} from "@/ui";
import { ReorderList } from "@/ui/ReorderList";
import { SwipeBehind } from "@/ui/SwipeBehind";
import { SwipeKeys } from "@/ui/SwipeKeys";
import { keysWidth } from "@/ui/swipe";
import { TextScaleProvider } from "@/ui/text-scale";
import { useTheme } from "@/ui/theme";
import { APP_TEXT_SCALE, type AppTextSize } from "@/ui/type-scale";

/**
 * How long each part stays in view: the pictures' script waits 1.5 s after a step, then takes one, and on a busy runner
 * a picture took seconds (4 s apart, the script missed most steps), as You's preview found.
 */
const STEP_MS = 9000;
/** When the walk starts, once the page has drawn its lists. */
const WALK_FROM_MS = 3500;

/** The page's parts, in order: each step brings one to the top. */
const PARTS = [
  "rows-search",
  "rows-chats",
  "rows-swipe",
  "rows-inbox",
  "rows-kit",
  "rows-settings",
  "rows-task",
  "rows-people",
  "rows-order",
  "rows-cards",
] as const;
type Part = (typeof PARTS)[number];

/** No task is being stopped here. */
const NONE: ReadonlySet<string> = new Set();

/**
 * Measuring builds only: the rows the app draws beside a face, with one to four lines of words, each list as its screen
 * draws it: the search's empty state with the places I was ("Where you were", `SearchBody`), Chats' rows
 * (`ConversationItem`), the same as a finger holds them mid swipe, on the iPhone's keys and on Android's, the Inbox's
 * (`ActivityRow`) and the kit's row (`ListRow`) with its dot and its chevron; a
 * grouped list's, a sheet's and a card's rows; a task's screen (its agent's row and its steps), people, pinned
 * messages, boards and an order that moves by its handles. On stand-in agents, people and conversations
 * (`rows-stand-in`); nothing reaches the server: the page has a cache of its own and an API that never answers. It
 * walks itself (`useTour`): a step per list, each scrolled to the top. `?lang=en` draws it in another of the app's
 * languages (Portuguese by default: the stand-in words are); `?text=xl` at another of the person's text sizes
 * (`APP_TEXT_SCALE`).
 */
export default function PreviewKitRows() {
  const params = useLocalSearchParams<{
    lang?: string;
    text?: string;
    from?: string;
    count?: string;
    wait?: string;
    ms?: string;
  }>();
  const text: AppTextSize = params.text && params.text in APP_TEXT_SCALE ? (params.text as AppTextSize) : "md";
  const [cache] = useState(rowsStandInCache);
  const [api] = useState(silentApi);
  const lang = params.lang ?? "pt-BR";
  useEffect(() => {
    const before = i18n.language;
    if (!isAppLocale(lang) || lang === before) return;
    setLocale(lang);
    return () => {
      if (isAppLocale(before)) setLocale(before);
    };
  }, [lang]);
  useEffect(() => () => cache.clear(), [cache]);
  return (
    <QueryClientProvider client={cache}>
      <ApiProvider client={api}>
        <WorkspaceRowData>
          <TextScaleProvider size={text}>
            <Rows
              from={params.from}
              count={Number(params.count) || PARTS.length}
              wait={Number(params.wait) || WALK_FROM_MS}
              ms={Number(params.ms) || STEP_MS}
            />
          </TextScaleProvider>
        </WorkspaceRowData>
      </ApiProvider>
    </QueryClientProvider>
  );
}

/**
 * The page and its walk. `from` (`?from=rows-task`): the part the walk starts at, the ones before it left out; `count`
 * (`&count=1`): how many parts it walks; `wait` (`&wait=30000`): when it starts; `ms` (`&ms=70000`): how long each part
 * stays. For a runner whose pictures come slowly: on the iOS 26 Simulator a picture took up to 30 s and the app's
 * launch came back to the script a minute or more late, so a walk of several parts lost the first ones (the script
 * read a later step, or "done"). One part per launch, started late and held long, is seen whenever the script looks.
 */
function Rows({ from, count, wait, ms }: { from: string | undefined; count: number; wait: number; ms: number }) {
  const { colors } = useTheme();
  const headerHeight = useHeaderHeight();
  const safe = useSafeAreaInsets();
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  // Where each part starts in the page: a step scrolls it to where the first one stands, under the bar.
  const tops = useRef(new Map<Part, number>());
  const toTop = (part: Part) => {
    const at = tops.current.get(part);
    const first = tops.current.get(PARTS[0]);
    if (at !== undefined && first !== undefined)
      scroll.current?.scrollTo({ y: Math.max(0, at - first), animated: false });
  };
  const start = Math.max(0, PARTS.indexOf(from as Part));
  const walked = PARTS.slice(start, start + count);
  useTour([...walked.map((name) => ({ name, ms, run: () => toTop(name) })), { name: "done", ms: 0 }], wait);
  const part = (name: Part, children: ReactNode) => (
    <View
      onLayout={(e) => {
        tops.current.set(name, e.nativeEvent.layout.y);
      }}
    >
      {children}
    </View>
  );
  return (
    <View style={[styles.fill, { backgroundColor: colors.bg }]}>
      <PushedHeader title="Linhas" />
      <ScrollView
        ref={scroll}
        style={styles.fill}
        contentInsetAdjustmentBehavior="never"
        automaticallyAdjustContentInsets={false}
        contentContainerStyle={{ paddingTop: headerHeight, paddingBottom: safe.bottom + 400 }}
      >
        {part("rows-search", <EmptySearch />)}
        {part("rows-chats", <Chats />)}
        {part("rows-swipe", <SwipedRows />)}
        {part("rows-inbox", <Inbox />)}
        {part("rows-kit", <KitRows />)}
        {part("rows-settings", <OtherRows />)}
        {part("rows-task", <TaskRows />)}
        {part("rows-people", <PeopleRows />)}
        {part("rows-order", <OrderRows />)}
        {part("rows-cards", <CardRows />)}
      </ScrollView>
    </View>
  );
}

/** The search with nothing typed, as the bar's search shows it under its field: the filters and the places I was. */
function EmptySearch() {
  const words = useMemo<SearchWords>(
    () => ({ q: "", setQ: () => {}, searching: true, setSearching: () => {}, focus: () => {}, blur: () => {} }),
    [],
  );
  return <SearchBody model={useSearchModel(words)} />;
}

/** Chats' rows: two lines (a DM, a channel), three with where it lives over the line (a thread, a mission). */
function Chats() {
  return (
    <>
      <SectionHeader title="Conversas" />
      {PREVIEW_CHATS.map((c) => (
        <ConversationItem key={c.row.key} roomy row={c.row} facts={c.facts} fresh={Boolean(c.fresh)} />
      ))}
    </>
  );
}

/** What stands under a swiped row, held still: both systems' on either phone, so one picture shows them all. */
const SWIPED: { name: string; keys: RowKey[]; moved: number; full: boolean; armed?: boolean; android?: boolean }[] = [
  { name: "coming in", keys: ["mute", "favorite", "read"], moved: 110, full: true },
  { name: "open", keys: ["mute", "favorite", "read"], moved: keysWidth(3), full: true },
  { name: "taken", keys: ["mute", "favorite", "read"], moved: 280, full: true, armed: true },
  { name: "nothing to mark", keys: ["unmute", "unfavorite"], moved: keysWidth(2), full: false },
  { name: "android, near", keys: ["favorite"], moved: 48, full: true, android: true },
  { name: "android, taken", keys: ["favorite"], moved: 120, full: true, armed: true, android: true },
];

function SwipedRows() {
  return (
    <>
      <SectionHeader title="Conversas · deslizar" />
      {SWIPED.map((swiped, i) => (
        <SwipedRow key={swiped.name} {...swiped} index={i} />
      ))}
    </>
  );
}

function SwipedRow({
  keys,
  moved,
  full,
  armed = false,
  android = false,
  index,
}: (typeof SWIPED)[number] & { index: number }) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const x = useSharedValue(-moved);
  const taken = useSharedValue(armed);
  const width = useSharedValue(0);
  const at = useAnimatedStyle(() => ({ transform: [{ translateX: x.get() }] }));
  const chat = PREVIEW_CHATS[index % PREVIEW_CHATS.length];
  const actions = keys.map((key) => ({
    label: t(ROW_KEYS[key].label),
    word: t(ROW_KEYS[key].word),
    icon: ROW_KEYS[key].icon,
    filled: key === "unfavorite",
    onAction: () => {},
  }));
  const [first] = actions;
  if (!chat || !first) return null;
  return (
    <View>
      {android ? (
        <SwipeBehind action={first} toward={-1} x={x} armed={taken} />
      ) : (
        <SwipeKeys actions={actions} full={full} toward={-1} x={x} armed={taken} row={width} open onKey={() => {}} />
      )}
      <Animated.View style={at}>
        <View style={{ backgroundColor: colors.bg }}>
          <ConversationItem roomy row={chat.row} facts={chat.facts} />
        </View>
      </Animated.View>
    </View>
  );
}

/** The Inbox's rows, as its day lists them: one line, two, three, and the workspace's restriction under its title. */
function Inbox() {
  const act = useNotificationAction(useOrgId()).mutate;
  return (
    <>
      <SectionHeader title="Caixa de entrada · Hoje" />
      {PREVIEW_INBOX.map((n, i) => (
        <ActivityRow key={n.id} item={n} divider={i > 0} href={null} busy={false} act={act} warm={() => {}} />
      ))}
    </>
  );
}

/**
 * The kit's row with one to four lines, each with the time, the unread dot and the chevron at its end; then a task's
 * row (Tasks: its check, its title and a line of its own that wraps: who has it and its state).
 */
function KitRows() {
  const { colors } = useTheme();
  const face = (id: string) => <Face who={{ type: "agent", id }} size={LIST_AVATAR} live={false} />;
  return (
    <>
      <SectionHeader title="ListRow · 1 a 4 linhas" />
      <ListRow leading={face("preview-agent-leo")} title="Leo" time="9:41" dot unread chevron onPress={() => {}} />
      <ListRow
        divider
        leading={face("preview-agent-atlas")}
        title="Atlas"
        time="9:12"
        sub="Subi o relatório da semana no Drive."
        subLines={1}
        dot
        chevron
        onPress={() => {}}
      />
      <ListRow
        divider
        leading={face("preview-agent-nina")}
        title="Nina"
        time="Ontem"
        over={
          <Text variant="footnote" tone="faint" numberOfLines={1}>
            Mensagem direta · Você escreveu há 34 min
          </Text>
        }
        sub="Nina: Deixei o texto da campanha pronto para revisão."
        subLines={1}
        trailing={<Count value={3} max={99} inverted />}
        dot
        unread
        chevron
        onPress={() => {}}
      />
      <ListRow
        divider
        leading={face("preview-agent-leo")}
        title="Leo"
        time="Seg"
        sub="Separei as contas do mês por categoria, marquei as que vencem esta semana e deixei um resumo com o que dá para cortar no próximo mês."
        subLines={3}
        dot
        chevron
        onPress={() => {}}
      />
      <ListRow
        divider
        leading={<Icon name="circle" size={TASK_CHECK} color={colors.faint} />}
        leadingSize={TASK_CHECK}
        title="Revisar o contrato do fornecedor"
        titleLines={2}
        sub={
          <View style={styles.subLine}>
            <Text variant="small" tone="muted" style={LIST_PREVIEW}>
              Atlas, Bia e Leo · vence amanhã às 18:00
            </Text>
            <Text variant="small" style={[LIST_PREVIEW, { color: colors.amber }]}>
              Pergunta algo
            </Text>
          </View>
        }
        onPress={() => {}}
      />
    </>
  );
}

/** A task's check in Tasks' list (`IssuesScreen`). */
const TASK_CHECK = 24;

/**
 * The app's other rows beside a face, an icon or a tile, with one line or more: a grouped list's (a setting with its
 * small line and its switch, a person with their address, a label that wraps), a sheet's actions (an agent and what it
 * does, an action whose name wraps) and a card's row with its subtitle.
 */
function OtherRows() {
  return (
    <>
      <SectionHeader title="Ajustes, pessoas e ações" />
      <View style={styles.inset}>
        <GroupedList>
          <GroupedRow icon="bell" label="Notificações" value="Todas" chevron onPress={() => {}} />
          <GroupedRow
            icon="moon"
            label="Tema automático"
            sub="Segue o claro e o escuro do celular"
            toggle
            onPress={() => {}}
          />
          <GroupedRow
            leading={<Face who={{ type: "person", id: "preview-person" }} size={30} live={false} />}
            label="Bia"
            sub="bia@example.com"
            more
            onPress={() => {}}
          />
          <GroupedRow
            icon="globe"
            label="Mostrar as conversas de todos os setores na lista de Conversas"
            labelLines={2}
            chevron
            onPress={() => {}}
          />
          <GroupedRow
            icon="shield"
            label="Aprovações"
            sub="Os agentes pedem a sua aprovação antes de publicar, apagar ou gastar acima do limite do mês."
            subLines={3}
            chevron
            onPress={() => {}}
          />
        </GroupedList>
      </View>
      <View style={styles.inset}>
        <ActionList
          items={[
            { key: "copy", icon: "copy", label: "Copiar link", onPress: () => {} },
            {
              key: "atlas",
              leading: <Face who={{ type: "agent", id: "preview-agent-atlas" }} size={32} live={false} />,
              avatar: true,
              label: "Atlas",
              hint: "Analista de vendas",
              oneLine: true,
              onPress: () => {},
            },
            {
              key: "long",
              icon: "chat",
              label: "Mandar a conversa inteira para outra pessoa do workspace",
              onPress: () => {},
            },
          ]}
        />
      </View>
      <View style={styles.inset}>
        <Card>
          <Row
            leading={<Face who={{ type: "agent", id: "preview-agent-leo" }} size={36} live={false} />}
            title="Leo"
            subtitle="Finanças da casa"
            meta={
              <Text variant="footnote" tone="faint">
                9:41
              </Text>
            }
            chevron
            onPress={() => {}}
          />
        </Card>
      </View>
    </>
  );
}

/**
 * A task's screen as its rows stand (`TaskScreen`): its agent's row at work (two lines), waiting on its computer
 * (three) and paused near its plan's limit, the state wrapping (four); then its steps: one line, a long one, one
 * waiting on you and the one running.
 */
function TaskRows() {
  const { colors } = useTheme();
  const now = Date.now();
  return (
    <View style={[styles.grouped, { backgroundColor: colors.grouped }]}>
      {PREVIEW_TASKS.map((task) => (
        <View key={task.runId} style={styles.group}>
          <GroupedList>
            <WhoRow
              agentId={task.agentId}
              working={task.status === "running"}
              state={<StateLine task={task} state={rowState(task, NONE)} now={now} />}
            />
          </GroupedList>
        </View>
      ))}
      <GroupedHeader>{`Passos · ${PREVIEW_STEPS.length}`}</GroupedHeader>
      <GroupedList>
        {PREVIEW_STEPS.map((s) => (
          <StepRow
            key={s.key}
            leading={<StepMark state={s.state} held={s.held} color="violet" />}
            label={s.label}
            time={s.time}
            held={s.held}
          />
        ))}
      </GroupedList>
    </View>
  );
}

/**
 * A grouped list's rows with buttons at their end: the members' (a face, the name over the address, the chat button and
 * ···; with who is from outside under them, three lines), pinned messages' (the time and the ×) and boards' (the
 * thumbnail, the name over who made it).
 */
function PeopleRows() {
  const { colors } = useTheme();
  const person = (id: string) => <Face who={{ type: "person", id }} size={30} live={false} />;
  const chat = (name: string) => [{ icon: "chat" as const, label: `Mensagem para ${name}`, onPress: () => {} }];
  const unpin = (name: string) => ({ label: `Desafixar a mensagem de ${name}`, onPress: () => {} });
  return (
    <View style={[styles.grouped, { backgroundColor: colors.grouped }]}>
      <GroupedHeader>Membros</GroupedHeader>
      <GroupedList>
        <GroupedRow
          leading={person("preview-person")}
          label="Bia"
          sub="bia@example.com"
          buttons={chat("Bia")}
          more
          onPress={() => {}}
        />
        <GroupedRow
          leading={person(PREVIEW_GUEST)}
          label="Caio"
          sub="caio@example.com"
          belowText="Convidado de fora do workspace"
          buttons={chat("Caio")}
          more
          onPress={() => {}}
        />
      </GroupedList>
      <GroupedHeader>Mensagens fixadas</GroupedHeader>
      <GroupedList>
        <GroupedRow
          leading={<Face who={{ type: "agent", id: "preview-agent-leo" }} size={30} live={false} />}
          label="Leo"
          sub="Seis pacotes pra três pessoas dá 2 pra cada um."
          value="9:41"
          remove={unpin("Leo")}
          onPress={() => {}}
        />
        <GroupedRow
          leading={person("preview-person")}
          label="Bia"
          sub="Fechei a planilha com os números da semana."
          value="Ontem"
          remove={unpin("Bia")}
          onPress={() => {}}
        />
      </GroupedList>
      <GroupedHeader>Painéis</GroupedHeader>
      <GroupedList>
        <BoardRow
          board={{
            thumbs: [
              { agentId: "preview-agent-atlas", w: 4 },
              { agentId: "preview-agent-leo", w: 2 },
              { agentId: "preview-agent-nina", w: 2 },
            ],
          }}
          title="Vendas da semana"
          sub="Criado por você · 4 widgets"
          onPress={() => {}}
        />
        <BoardRow
          board={{ thumbs: [{ agentId: "preview-agent-nina", w: 4 }] }}
          title="Metas do time"
          sub="Criado por Atlas · 2 widgets"
          onPress={() => {}}
        />
      </GroupedList>
    </View>
  );
}

/**
 * The AI accounts' rows (`AccountsTab`): the button beside the name, the meter under both to the row's end. Then their
 * order moved by its handles (`ReorderList`): one, two and three lines.
 */
function OrderRows() {
  const { colors } = useTheme();
  return (
    <View style={[styles.grouped, { backgroundColor: colors.grouped }]}>
      <GroupedHeader>Contas</GroupedHeader>
      <GroupedList>
        <GroupedRow
          leading={<ProviderLogo id="anthropic" size="row" />}
          label="Trabalho"
          labelLines={2}
          sub="Claude Max · Mac do estúdio"
          subLines={0}
          below={<PlanMeter usage={PREVIEW_USAGE} compact />}
          action={{ label: "3 agentes", onPress: () => {} }}
          chevron
          onPress={() => {}}
        />
      </GroupedList>
      <GroupedHeader>Ordem de uso</GroupedHeader>
      <GroupedList>
        <ReorderList
          items={PREVIEW_ACCOUNTS}
          keyOf={(a) => a.id}
          movable={PREVIEW_ACCOUNTS.length}
          onMove={() => {}}
          handleLabel={(a) => `Mover ${a.label}`}
          renderItem={(a) => (
            <GroupedRow
              leading={
                <Text variant="callout" tone="muted" style={styles.place}>
                  {a.place}
                </Text>
              }
              label={a.label}
              {...(a.sub ? { sub: a.sub } : {})}
              {...(a.state
                ? {
                    below: (
                      <Text variant="footnote" numberOfLines={1} style={{ color: colors.amber }}>
                        {a.state}
                      </Text>
                    ),
                  }
                : {})}
              onPress={() => {}}
            />
          )}
        />
      </GroupedList>
    </View>
  );
}

/**
 * Cards' rows beside a face or an icon: the week card's places (`PlaceRow`: a face with a title over a line that
 * wraps, a kind's icon with a title that wraps) and a setup card's asks (`SetupAsks`: an icon, a label that wraps, the
 * chevron).
 */
function CardRows() {
  const { colors } = useTheme();
  return (
    <View style={[styles.grouped, { backgroundColor: colors.grouped }]}>
      <View style={styles.group}>
        <Card>
          <View style={styles.cardBody}>
            {PREVIEW_PLACE_ROWS.map((p, i) => (
              <PlaceRow
                key={p.row.id}
                divider={i > 0}
                row={p.row}
                state="open"
                title={p.title}
                line={p.line}
                action="Abrir"
                doneText=""
                onOpen={() => {}}
              />
            ))}
          </View>
        </Card>
      </View>
      <Card>
        <View style={styles.cardBody}>
          <SetupAsks lead="Peça uma destas" asks={PREVIEW_ASKS.map((label) => ({ label, onPress: () => {} }))} />
        </View>
      </Card>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  inset: { paddingHorizontal: SCREEN_X, paddingBottom: 16 },
  // A card's own room around its rows, as the week card's.
  cardBody: { paddingHorizontal: 14, paddingVertical: 12, gap: 8 },
  // A grouped screen's gray under its lists, the screen's side room around them.
  grouped: { paddingHorizontal: SCREEN_X, paddingTop: 12, paddingBottom: 24 },
  group: { paddingBottom: 12 },
  // As Tasks' line under a task's title: who has it and its state, the state under them when it doesn't fit.
  subLine: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 8, rowGap: 2, minWidth: 0 },
  // As the AI accounts' order: the account's place, in figures of one width.
  place: { minWidth: 24, textAlign: "center", fontVariant: ["tabular-nums"], fontWeight: "600" },
});
