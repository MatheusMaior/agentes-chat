import { describe, expect, test } from "bun:test";
import { createBarControl } from "../../src/features/tabs/control";

const watched = () => {
  const bar = createBarControl();
  let told = 0;
  const stop = bar.subscribe(() => {
    told++;
  });
  return { bar, told: () => told, stop };
};

describe("the bar at the tabs' foot", () => {
  test("says a change once, and nothing when nothing changed", () => {
    const { bar, told, stop } = watched();
    bar.arrive("chats");
    expect(told()).toBe(1);
    bar.arrive("chats");
    bar.fold(false);
    bar.close();
    expect(told()).toBe(1);
    stop();
    bar.arrive("drive");
    expect(told()).toBe(1);
    expect(bar.get().tab).toBe("drive");
  });

  test("another place closes the search, whole and with no words; a screen closed over the same place keeps it", () => {
    const { bar } = watched();
    bar.arrive("chats");
    bar.open();
    bar.say("orçamento");
    bar.fold(true);
    bar.arrive("chats");
    expect(bar.get()).toMatchObject({ searching: true, words: "orçamento", folded: true });
    bar.arrive("activity");
    expect(bar.get()).toMatchObject({ tab: "activity", searching: false, words: "", folded: false });
  });

  test("Android's Back, pressed while a place is being drawn, leaves the bar at the place it went back to", () => {
    const { bar } = watched();
    bar.arrive("drive");
    bar.ask("agents");
    bar.arrive("chats");
    bar.drawn("agents");
    expect(bar.get().tab).toBe("chats");
    // Another place asked for meanwhile is still to come: the one drawn on the way to it isn't in front.
    bar.ask("drive");
    bar.ask("activity");
    bar.arrive("drive");
    bar.drawn("drive");
    expect(bar.get().tab).toBe("chats");
    bar.arrive("activity");
    expect(bar.get().tab).toBe("activity");
  });

  test("a link to the search opens it over the conversations, whose root coming to the front keeps it", () => {
    const { bar } = watched();
    bar.arrive("agents");
    bar.land();
    expect(bar.get()).toMatchObject({ tab: "chats", searching: true });
    bar.arrive("chats");
    expect(bar.get().searching).toBe(true);
  });

  test("what is typed goes through the open search, which writes the words; before it is drawn they are kept as typed", () => {
    const { bar } = watched();
    bar.type("d");
    expect(bar.get().words).toBe("d");
    const seen: string[] = [];
    const back = bar.search.hand({
      change: (text) => {
        seen.push(text);
        bar.say(text.replace("de:tito ", ""));
      },
      remember: () => seen.push("kept"),
    });
    bar.type("de:tito nota");
    bar.submit();
    expect(seen).toEqual(["de:tito nota", "kept"]);
    expect(bar.get().words).toBe("nota");
    back();
    bar.submit();
    bar.type("x");
    expect(seen).toHaveLength(2);
    expect(bar.get().words).toBe("x");
  });

  test("the + is the front root's own where it makes something, else the app's", () => {
    const { bar } = watched();
    const ran: string[] = [];
    const app = () => ran.push("app");
    bar.create(app);
    const back = bar.offer({ label: "Criar agente", disabled: false }, () => ran.push("agent"));
    expect(bar.get().create).toEqual({ label: "Criar agente", disabled: false });
    bar.create(app);
    back();
    bar.create(app);
    expect(ran).toEqual(["app", "agent", "app"]);
    expect(bar.get().create).toBeNull();
  });

  test("the root that leaves after the next one came takes back only what is its own", () => {
    const { bar } = watched();
    const ran: string[] = [];
    const drive = bar.offer({ label: "Novo arquivo", disabled: false }, () => ran.push("file"));
    const driveTop = bar.onTop(() => ran.push("drive top"));
    const agents = bar.offer({ label: "Criar agente", disabled: false }, () => ran.push("agent"));
    const agentsTop = bar.onTop(() => ran.push("agents top"));
    drive();
    driveTop();
    bar.create(() => ran.push("app"));
    bar.toTop();
    expect(ran).toEqual(["agent", "agents top"]);
    agents();
    agentsTop();
    bar.toTop();
    expect(ran).toHaveLength(2);
    expect(bar.get().create).toBeNull();
  });
});
