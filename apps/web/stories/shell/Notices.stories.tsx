import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import type { AppServices } from "@/app/providers";
import { island } from "@/lib/island";
import { ADA_ID, GENERAL_ID } from "../../test/fake-api";
import { notification } from "../../test/fakes/notifications";
import { ENG_ID, ORG_ID, screen } from "../app";
import { edited } from "./shell";

const meta = {
  title: "Web/Shell/Notices",
  parameters: {
    covers: {
      route: "/org/$orgId",
      files: [
        "routes/org.$orgId.tsx",
        "components/Standing.tsx",
        "components/ConfirmEmail.tsx",
        "components/NoticeIsland.tsx",
        "components/NoticeStack.tsx",
        "components/ReconnectPill.tsx",
      ],
    },
  },
} satisfies Meta;
export default meta;

const path = `/org/${ORG_ID}/c/${ENG_ID}`;

/** The workspace is on hold for a stated reason. */
export const HoldWithReason: StoryObj = screen(path, {
  state: edited((s) => {
    const org = s.me?.organizations[0];
    if (org) org.standing = { state: "hold", reason: "payment check" };
  }),
});
HoldWithReason.name = "Hold with a reason";

/** On hold with no reason given. */
export const Hold: StoryObj = {
  ...screen(path, {
    state: edited((s) => {
      const org = s.me?.organizations[0];
      if (org) org.standing = { state: "hold", reason: null };
    }),
  }),
  tags: ["long-text", "narrow"],
};

/** The workspace is suspended: the whole screen says so. */
export const Suspended: StoryObj = {
  ...screen(path, {
    state: edited((s) => {
      const org = s.me?.organizations[0];
      if (org) org.standing = { state: "suspended", reason: null };
    }),
  }),
  tags: ["long-text", "narrow"],
};

/** The workspace's deletion is scheduled; its owner can restore it. */
export const DeletionPending: StoryObj = screen(path, {
  state: edited((s) => {
    const org = s.me?.organizations[0];
    if (org) org.deletion = { dueAt: "2026-10-20T00:00:00Z", requestedAt: null, requestedBy: null };
  }),
});
DeletionPending.name = "Deletion pending";

/** The person's address was never confirmed: a reminder with a way to resend or change it. */
export const ConfirmEmail: StoryObj = {
  ...screen(path, {
    state: edited((s) => {
      if (s.me)
        s.me.user = { ...s.me.user, email: "walter@example.com", emailVerified: false, emailConfirmation: "reminder" };
    }),
  }),
  tags: ["long-text", "narrow"],
};
ConfirmEmail.name = "Confirm your email";

const several = edited((s) => {
  const org = s.me?.organizations[0];
  if (org) org.standing = { state: "hold", reason: null };
  if (!s.me) return;
  s.me.user = { ...s.me.user, email: "walter@example.com", emailVerified: false, emailConfirmation: "reminder" };
  s.me.invitations = [{ token: "invited", orgName: "North Studio" }] as typeof s.me.invitations;
});

/** Three notices at once: the most urgent one, and how many more there are. */
export const Several: StoryObj = {
  ...screen(path, { state: several }),
  tags: ["long-text", "narrow"],
};
Several.name = "Several at once";

/** The rest open under the first, each one a person can put off with its ×. */
export const SeveralOpen: StoryObj = {
  ...screen(path, {
    state: several,
    play: async () => {
      const more = await waitFor(
        () => {
          const el = document.querySelector<HTMLElement>(".shell__notices-stack > button");
          if (!el) throw new Error("No way to the other notices");
          return el;
        },
        { timeout: 5000 },
      );
      await userEvent.click(more);
      await expect(more).toHaveAttribute("aria-expanded", "true");
    },
  }),
  tags: ["long-text", "narrow"],
};
SeveralOpen.name = "Several, all open";

const example = (en: string, pt: string, de: string) => {
  const lang = document.documentElement.lang;
  return lang.startsWith("pt") ? pt : lang.startsWith("de") ? de : en;
};

const reply = () =>
  notification({
    id: "n-reply",
    kind: "agent_reply",
    actors: [{ type: "agent", id: ADA_ID }],
    source: { channelId: GENERAL_ID, messageId: "m-1" },
    latest: {
      text: example(
        "I'm not against it, but it is worth testing first.",
        "Acho que vale testar antes de seguir.",
        "Wir sollten das zuerst testen.",
      ),
    },
    updatedAt: "2026-10-14T13:43:00Z",
  });

/** Notices leave after a few seconds; held still so the picture shows them. */
const arrive = (...notices: ReturnType<typeof reply>[]) => {
  island.clear();
  island.pause("story", true);
  for (const n of notices) island.arrive(n);
};

/** The island's closed pill, found by its class so the same play works in every language. */
const pill = () =>
  waitFor(
    async () => {
      const el = document.querySelector<HTMLElement>(".ni__pill");
      if (!el) throw new Error("The notice island did not appear");
      await expect(el).toBeVisible();
      return el;
    },
    { timeout: 5000 },
  );

const openIsland = async () => {
  await userEvent.click(await pill());
  await waitFor(() => expect(document.querySelector(".ni--open")).not.toBeNull(), { timeout: 5000 });
};

/** A reply arrives while the person is in the app: the closed island. */
export const IslandClosed: StoryObj = screen(path, {
  play: async () => {
    arrive(reply());
    const summary = await pill();
    await expect(summary.getBoundingClientRect().height).toBeLessThanOrEqual(48);
    const title = summary.querySelector(".ni__head") as HTMLElement;
    const line = summary.querySelector(".ni__line") as HTMLElement;
    await expect(title.getBoundingClientRect().top).toBeCloseTo(line.getBoundingClientRect().top, 0);
  },
});
IslandClosed.name = "Notice island closed";

/** Hover near either edge must stay inside the notice as the list opens. Measure the rendered bounds. */
const hoverIsland = async () => {
  const summary = await pill();
  const frame = summary.closest(".ni") as HTMLElement;
  const before = frame.getBoundingClientRect();
  const face = summary.querySelector(".ni__face")?.getBoundingClientRect();
  await userEvent.hover(summary);
  await waitFor(() => expect(frame.querySelector(".ni__list")).toBeVisible(), { timeout: 5000 });
  const after = frame.getBoundingClientRect();
  await expect([after.left, after.right]).toEqual([before.left, before.right]);
  await waitFor(() => expect(frame.getBoundingClientRect().height).toBeGreaterThan(before.height));
  await expect(frame.querySelector(".ni__face")?.getBoundingClientRect().left).toBe(face?.left);
  await expect(frame.scrollWidth).toBeLessThanOrEqual(frame.clientWidth);
};

export const IslandOpen: StoryObj = {
  ...screen(path, {
    play: async () => {
      arrive(reply());
      await hoverIsland();
      await expect(within(document.querySelector(".ni") as HTMLElement).getByRole("region")).toHaveAccessibleName();
    },
  }),
  tags: ["narrow", "mid-width"],
};
IslandOpen.name = "Notice island open";

/** A mention with a long unbroken identifier, the sort that used to size the summary to its contents. */
export const IslandMention: StoryObj = {
  ...screen(path, {
    state: edited((s) => {
      const ada = s.agents.find((a) => a.id === ADA_ID);
      if (ada) ada.appearance = { color: "violet", eyes: "round" };
    }),
    play: async () => {
      arrive(
        notification({
          ...reply(),
          id: "n-mention",
          kind: "mention",
          latest: {
            text: example(
              "The report is ready in analytics_workspace_usage_by_department_for_the_last_quarter. Could you check the totals before I share it with the team?",
              "Terminei a análise em analytics_workspace_usage_by_department_for_the_last_quarter. Você consegue conferir os totais antes de eu enviar o relatório?",
              "Der Bericht in analytics_workspace_usage_by_department_for_the_last_quarter ist fertig. Kannst du vor dem Versand die Summen prüfen?",
            ),
          },
        }),
      );
      await hoverIsland();
    },
  }),
  tags: ["long-text", "narrow"],
};

/** Several notices stacked, one of them long. */
export const IslandStacked: StoryObj = {
  ...screen(path, {
    play: async () => {
      arrive(
        reply(),
        notification({
          id: "n-long",
          kind: "mention",
          actors: [{ type: "user", id: "u-joao" }],
          source: { channelId: ENG_ID, messageId: "m-2" },
          latest: {
            text: example("A very long answer ", "Uma resposta muito longa ", "Eine sehr lange Antwort ").repeat(30),
          },
          updatedAt: "2026-10-14T13:44:00Z",
        }),
      );
      await hoverIsland();
    },
  }),
  tags: ["long-text", "narrow"],
};
IslandStacked.name = "Notice island stacked";

const question = () => {
  const base = reply();
  return notification({
    ...base,
    id: "n-question",
    kind: "agent_question",
    waiting: true,
    source: { ...base.source, questionId: "q-1" },
    latest: {
      text: example(
        "When should I send the report?",
        "Quando devo enviar o relatório?",
        "Wann soll ich den Bericht senden?",
      ),
      suggestions: [
        example("Send it now", "Enviar agora", "Jetzt senden"),
        example(
          "Wait until the team has reviewed the numbers tomorrow morning",
          "Esperar a equipe conferir os números amanhã de manhã",
          "Warten, bis das Team morgen Vormittag die Zahlen geprüft hat",
        ),
      ],
    },
  });
};

/** A waiting request after its preview expires. */
export const IslandWaiting: StoryObj = {
  ...screen(path, {
    play: async () => {
      arrive(question());
      island.putAway();
      await pill();
    },
  }),
  tags: ["narrow"],
};

/** A question opens into one group of choices, even with long answers. */
export const IslandChoices: StoryObj = {
  ...screen(path, {
    play: async () => {
      arrive(question());
      await hoverIsland();
      const choices = document.querySelector(".ni .rq__choices") as HTMLElement;
      await expect(choices.scrollWidth).toBeLessThanOrEqual(choices.clientWidth);
      for (const button of choices.querySelectorAll("button")) {
        await expect(button.clientWidth).toBe(button.parentElement?.clientWidth);
        await expect(button.scrollHeight).toBeLessThanOrEqual(button.clientHeight + 1);
      }
    },
  }),
  tags: ["narrow", "long-text"],
};

export const IslandReply: StoryObj = {
  ...screen(path, {
    play: async ({ loaded }) => {
      const { services } = loaded.app as { services: AppServices };
      arrive(reply());
      await openIsland();
      const row = within(document.querySelector(".ni__item") as HTMLElement);
      await userEvent.click(row.getByRole("button", { name: services.i18n.t("island.reply") }));
      await userEvent.type(
        await row.findByRole("textbox"),
        example("I can check it now.", "Posso conferir agora.", "Ich kann das jetzt prüfen."),
      );
    },
  }),
  tags: ["narrow"],
};
