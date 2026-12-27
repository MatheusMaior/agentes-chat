import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { MAP_FILE, settingsMap, settingsMapJson } from "../../../scripts/settings-map";
import { SETTINGS_SECTIONS } from "../src/pages/settings-sections";

describe("the settings map agents answer from (product_help)", () => {
  const { entries, unread } = settingsMap();

  test("every settings row's words are read from its source", () => {
    // A row titled by a variable or a prop the map can't follow: title it with t("…"), or list it in DATA_ROWS.
    expect(unread).toEqual([]);
  });

  test("is current: run `bun run settings:map` after changing a settings screen", () => {
    expect(readFileSync(MAP_FILE, "utf8")).toBe(settingsMapJson(entries));
  });

  describe("a setting added to a screen without remaking the map fails", () => {
    const committed = readFileSync(MAP_FILE, "utf8");
    /** The map after `added` goes into Appearance's first list of rows. */
    const withRow = (added: string) =>
      settingsMap((file, src) => {
        if (file !== "components/AppearanceSettings.tsx") return src;
        expect(src).toContain("<SettingRows>");
        return src.replace("<SettingRows>", `<SettingRows>${added}`);
      });

    test("untouched, it is the committed one", () => {
      expect(settingsMapJson(withRow("").entries)).toBe(committed);
    });

    test.each([
      ["a row", '<SettingRow title={t("contextMenu.pin")}><Switch /></SettingRow>'],
      ["a form's field", '<Field label={t("contextMenu.pin")}><Input /></Field>'],
      ["a control with its own label", '<Segmented label={t("contextMenu.pin")} options={[]} />'],
      ["a switch beside its label", '<label htmlFor="x">{t("contextMenu.pin")}</label><Switch id="x" />'],
      ["a button that adds something", '<Button icon="plus">{t("contextMenu.pin")}</Button>'],
    ])("%s: the map made now is not the committed one", (_, added) => {
      const { entries: now } = withRow(added);
      expect(now).toContainEqual(expect.objectContaining({ screen: "appearance", title: "contextMenu.pin" }));
      expect(settingsMapJson(now)).not.toBe(committed);
    });

    test.each([
      ["a row", "<SettingRow title={whatever}><Switch /></SettingRow>"],
      ["a switch", "<Switch checked />"],
    ])("%s whose words can't be read is named", (_, added) => {
      expect(withRow(added).unread).toHaveLength(1);
    });

    test("a new choice, help line or heading changes it, and a component on no screen is named", () => {
      const edited = (from: string, to: string) =>
        settingsMap((file, src) => (file === "components/AppearanceSettings.tsx" ? src.replace(from, to) : src));
      for (const from of ["shell.themeDark", "settings.account.chat.listHelp", "settings.sounds.title"])
        expect(settingsMapJson(edited(`t("${from}")`, 't("contextMenu.pin")').entries)).not.toBe(committed);
      expect(edited("<SoundSettings />", "").unread).toEqual([
        "components/AppearanceSettings.tsx SoundSettings (on no screen the map reads)",
      ]);
      const orphan = settingsMap((file, src) =>
        file === "components/Sky.tsx"
          ? `${src}\nfunction New() { return <SettingRow title={t("contextMenu.pin")} />; }`
          : src,
      );
      expect(orphan.unread).toEqual(["components/Sky.tsx New (on no screen the map reads)"]);
    });
  });

  test("holds what stands beside the settings: conversation looks, who pauses every agent, a message's edit and delete", () => {
    const style = entries.find((e) => e.title === "settings.account.chat.styleChannels");
    expect(style?.choices).toEqual(
      expect.arrayContaining(["settings.account.chat.left", "settings.account.chat.bubbles"]),
    );
    expect(entries).toContainEqual({
      screen: "task_manager",
      path: ["taskManager.title"],
      page: "task_manager",
      may: ["administrator"],
      title: "taskManager.pause.button",
    });
    for (const title of ["contextMenu.edit", "contextMenu.delete"])
      expect(entries).toContainEqual({ screen: "message", path: ["contextMenu.label"], title });
    // Every section by its own name, and every permission a role gives.
    for (const s of SETTINGS_SECTIONS) expect(entries).toContainEqual(expect.objectContaining({ screen: s.id }));
    expect(entries.some((e) => e.title === "permissions.approve_actions.title")).toBe(true);
  });

  test("holds every settings section, and a control's path, choices and help line", () => {
    const screens = new Set(entries.map((e) => e.screen));
    for (const s of ["account", "appearance", "notifications", "general", "connectors", "usage", "agent:settings"])
      expect(screens).toContain(s);
    expect(entries).toContainEqual({
      screen: "appearance",
      path: ["settings.section.appearance"],
      page: "appearance",
      card: "settings.account.chat.sidebar",
      title: "settings.account.chat.agents",
      hint: "settings.account.chat.agentsHelp",
      choices: ["settings.account.chat.agents_dms", "settings.account.chat.agents_sections"],
    });
    const notifications = entries.find((e) => e.screen === "notifications");
    expect(notifications?.path).toEqual(["settings.section.account", "settings.section.notifications"]);
    expect(entries.find((e) => e.screen === "general")?.may).toEqual(["configure"]);
    expect(entries.find((e) => e.screen === "voice")?.edition).toBe("selfhost");
  });

  test("a row's card is the heading it sits under: a card's own head, never a section closed before it", () => {
    const costly = entries.find((e) => e.screen === "agent:settings" && e.title === "brakes.costly");
    expect(costly?.card).toBe("brakes.title");
  });

  test("a templated title is one row per value its variable takes, never every key under its prefix", () => {
    const usage = entries.filter((e) => e.screen === "usage" && e.title?.startsWith("aiHub.detail."));
    expect(usage.map((e) => e.title)).toEqual([
      "aiHub.detail.agents",
      "aiHub.detail.usage",
      "aiHub.detail.manage",
      "aiHub.detail.use",
      "aiHub.detail.reply",
    ]);
    // A list only the server knows reads its own family of keys: one with words after the variable.
    expect(entries.some((e) => e.title?.startsWith("noticePrefs.category.") && e.title.endsWith(".title"))).toBe(true);
  });
});
