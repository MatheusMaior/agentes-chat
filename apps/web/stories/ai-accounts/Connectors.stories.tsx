import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { ADA_ID, ATLAS_ID, type FakeState } from "../../test/fake-api";
import { ORG_ID, screen } from "../app";
import { keyFocus, onPage } from "../plays";

const meta = {
  title: "Web/AI accounts/Connectors",
  parameters: {
    covers: {
      route: "/org/$orgId/settings/$section",
      files: [
        "components/AppStore.tsx",
        "components/app-store-context.tsx",
        "components/ConnectorCatalog.tsx",
        "components/Connectors.tsx",
        "components/ConnectFlow.tsx",
        "components/MaestriDialog.tsx",
        "components/ConnectorDialog.tsx",
        "components/ConnectedRow.tsx",
        "components/ReconnectPill.tsx",
        "pages/settings-sections.ts",
      ],
    },
  },
} satisfies Meta;
export default meta;

const SETTINGS = `/org/${ORG_ID}/settings/connectors`;
/** The app store, a dialog over Settings › Apps. */
const STORE = `${SETTINGS}?apps=store`;

/** The seeded GitHub connection's dialog, over Settings' list. */
const GITHUB = `${SETTINGS}?service=on:conn-gh`;

/** The store: the categories beside the page, featured services, what is already connected. */
export const Store: StoryObj = screen(STORE, {});

export const T3Code: StoryObj = screen(`${STORE}&app=coding:t3`, {});
export const Orca: StoryObj = screen(`${STORE}&app=coding:orca`, {});
export const Maestri: StoryObj = screen(`${STORE}&app=coding:maestri`, {});
export const MaestriPairing: StoryObj = screen(`${STORE}&app=coding:maestri`, {
  prepare(api) {
    api.code.maestri = async () => ({ computers: [{ id: "computer", label: "Studio" }], links: [] });
  },
  play: async () => {
    const page = within(document.body);
    await userEvent.click(await page.findByRole("button", { name: /Maestri/ }, { timeout: 5000 }));
    await onPage(".cflow [role='group']");
  },
});

/** A category reached by Tab: its ring whole inside the list, which scrolls and clips what it holds. */
export const StoreCategoryFocused: StoryObj = screen(STORE, {
  play: async () => {
    await keyFocus(await onPage(".app-store .ac-dialog__navitem"));
  },
});

/** Types into the store's search, on top of its categories (ADR 0016 addendum of 2026-12-17). */
const searchFor = async (words: string) => {
  const page = within(document.body);
  const store = within(await page.findByRole("dialog", { name: "App store" }, { timeout: 5000 }));
  await userEvent.type(await store.findByRole("combobox", { name: "Search apps" }, { timeout: 5000 }), words);
  return { page, store };
};

/** Typed into the search: the services that match with the typed part heavier, a category, every result last. */
export const StoreSearchSuggestions: StoryObj = screen(STORE, {
  play: async () => {
    const { page } = await searchFor("doc");
    await page.findByRole("listbox", { name: "Suggestions" }, { timeout: 5000 });
  },
});

/** Enter in the search: every result as the page, best first, under how many there are. */
export const StoreSearchResults: StoryObj = screen(STORE, {
  play: async () => {
    const { store } = await searchFor("docs{Enter}");
    await store.findByRole("heading", { name: /results for “docs”/ }, { timeout: 5000 });
  },
});

/** Nothing matches: said in the suggestions, over the way in by address. */
export const StoreSearchNothing: StoryObj = screen(STORE, {
  play: async () => {
    const { page } = await searchFor("zzz");
    await within(await page.findByRole("listbox", { name: "Suggestions" }, { timeout: 5000 })).findByText(
      "Nothing found for “zzz”.",
    );
  },
});

/** A connected service's dialog: its account, who uses it, what agents can do with it, its routine. */
export const ServicePage: StoryObj = screen(GITHUB, {});

/** A connected service as the store shows it. */
export const StoreServiceConnected: StoryObj = screen(`${STORE}&app=github`, {});

/** A service not connected yet: its page offers the connect button. */
export const ServicePageNotConnected: StoryObj = screen(`${STORE}&app=sentry`, {});

/**
 * The store's old address, kept for the links that still name it (ADR 0016 addendum of 2026-12-13): Settings › Apps,
 * with the store open over it on the service the link names.
 */
export const OldAddress: StoryObj = {
  ...screen(`/org/${ORG_ID}/connectors?service=sentry`, {
    // The service's page, which only the store opens, over Settings › Apps.
    play: async () => {
      const page = within(document.body);
      await expect(await page.findByRole("button", { name: "Connect Sentry" }, { timeout: 5000 })).toBeVisible();
    },
  }),
  parameters: { layout: "fullscreen", covers: { route: "/org/$orgId/connectors" } },
};
OldAddress.name = "The store's old address";

/** A connection whose sign-in ended: it asks to be reconnected. */
export const NeedsReconnect: StoryObj = screen(GITHUB, {
  state: (s: FakeState) => {
    const github = s.connections[0];
    if (github) github.status = "needs_reconnect";
    return s;
  },
});

/** A connection with a name that does not fit. */
export const LongName: StoryObj = {
  ...screen(SETTINGS, {
    state: (s) => {
      const github = s.connections[0];
      if (github)
        github.label = "Engineering repositories for the whole company, including every archived and forked project";
      return s;
    },
  }),
  tags: ["long-text"],
};

/** Settings, Connectors, with nothing connected. */
export const SettingsEmpty: StoryObj = screen(SETTINGS, {
  state: (s) => {
    s.connections = [];
    s.scopes = {};
    return s;
  },
});

const openMenu = async () => {
  const page = within(document.body);
  await userEvent.click(await page.findByRole("button", { name: "More for GitHub" }, { timeout: 5000 }));
  return page.findByRole("menu", {}, { timeout: 5000 });
};

/** A connection's menu, open. */
export const ConnectionMenu: StoryObj = screen(GITHUB, {
  play: async () => {
    await openMenu();
  },
});

/** Renaming a connection. */
export const Rename: StoryObj = screen(GITHUB, {
  play: async () => {
    await userEvent.click(within(await openMenu()).getByRole("menuitem", { name: "Rename" }));
    await expect(await within(document.body).findByRole("dialog", {}, { timeout: 5000 })).toBeVisible();
  },
});

/** Disconnecting a connection asks first: the faces of the agents that lose it, then the sentence naming them. */
export const Disconnect: StoryObj = screen(GITHUB, {
  play: async () => {
    await userEvent.click(within(await openMenu()).getByRole("menuitem", { name: "Disconnect" }));
    await expect(
      await within(document.body).findByRole("dialog", { name: "Disconnect GitHub?" }, { timeout: 5000 }),
    ).toBeVisible();
  },
});

/** A row of the connection's dialog, opened: its own page in the dialog. */
const openRow = (name: RegExp) => async () => {
  const page = within(document.body);
  await userEvent.click(await page.findByRole("button", { name }, { timeout: 5000 }));
  await page.findByRole("button", { name: "Back" }, { timeout: 5000 });
};

/** "Who uses it": a check per agent, and all of them at once. */
export const WhoUsesIt: StoryObj = screen(GITHUB, { play: openRow(/^Who uses it/) });

/** Two agents at different levels: one level for both over them, "Mixed" until one is picked. */
export const WhoUsesItMixed: StoryObj = screen(GITHUB, {
  prepare: async (api) => {
    const none = { all: false, connectors: {}, scopes: [], tools: { allow: [], deny: [] } };
    await api.access.set(ORG_ID, ADA_ID, { ...none, connectors: { "conn-gh": true } });
    await api.access.set(ORG_ID, ATLAS_ID, {
      ...none,
      scopes: [{ connectionId: "conn-gh", scope: "github:repo.read" }],
    });
  },
  play: openRow(/^Who uses it/),
});

/** Who will use a service, picked before connecting it: the same choice, every agent picked. */
export const WhoWillUseIt: StoryObj = screen(`${STORE}&app=sentry`, { play: openRow(/^Change: Who uses it/) });

/** "What they can do": the tools by the level they work at, each group with its count. */
export const WhatTheyCanDo: StoryObj = screen(GITHUB, { play: openRow(/^What they can do/) });

/**
 * Opens the store's "Connect by address" and returns the connect dialog. It waits for the store first: Settings › Apps
 * under it has a button of its own, which a cold load finds before the store opens, and the store then covers its dialog.
 */
const connectByAddress = async () => {
  const page = within(document.body);
  const store = within(await page.findByRole("dialog", { name: "App store" }, { timeout: 5000 }));
  await userEvent.click(await store.findByRole("button", { name: "Connect by address" }, { timeout: 5000 }));
  return within(await page.findByRole("dialog", { name: /Connect by address/ }, { timeout: 5000 }));
};

/** Connecting a server by its address: the address, with the advanced settings under their button. */
export const ConnectByAddress: StoryObj = screen(STORE, { play: () => connectByAddress().then(() => {}) });

/** The same, its advanced settings open: name, for whom, how to sign in, request headers. */
export const ConnectByAddressAdvanced: StoryObj = screen(STORE, {
  play: async () => {
    const dialog = await connectByAddress();
    await userEvent.click(await dialog.findByText("Advanced settings", {}, { timeout: 5000 }));
    await dialog.findByRole("radiogroup", { name: "Who it's for" }, { timeout: 5000 });
  },
});
