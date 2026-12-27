import { plural } from "@agenteschat/i18n/format";
import type { Inline, Text } from "../layout";

/**
 * Every email's words, in English and pt-BR. Plain text only (bold is `{ b }`): the layout escapes it.
 * Subjects, preheaders, headlines and buttons hold only these words; what people type or agents write
 * goes in the body, made inert by the caller. Plain voice, no em dashes or semicolons.
 * The layout keeps every text's last two words on one line, so a wrapped one never ends on a word alone. A card's
 * closing line ends in a `{ nobr }` of its own where those two would leave its last line above the baseline, short
 * of what the card's end margin expects (`END` in the layout), and a host keeps the word before it.
 */

export type Step = [title: string, text: string];

/**
 * A self-hosted server's host and the word before it ("at", "em") on one line: a narrow screen moves them down
 * together, so the host is never split at a hyphen nor alone on the last line. A host over 36 characters moves down
 * alone: with the word it may not fit a 320 px phone's line (digits run wide), and would then break inside again or
 * leave the word alone on a line of its own.
 */
/** Sentences of inline parts, the missing ones left out: a space between two, none after a full-width stop ("。"). */
export const sentences = (...parts: (Inline[] | null)[]): Inline[] =>
  parts
    .filter((p): p is Inline[] => p !== null)
    .flatMap((p, i, all) => {
      const end = all[i - 1]?.at(-1);
      return i > 0 && !(typeof end === "string" && /[。！？]$/.test(end)) ? [" ", ...p] : p;
    });

export const atHost = (lead: string, word: string, host: string): Text =>
  host.length > 36 ? [`${lead} ${word} `, { nobr: `${host}.` }] : [`${lead} `, { nobr: `${word} ${host}.` }];

export const en = {
  /** Who sent it: agentes.chat, or a self-hosted server named by its host. */
  sentBy: (host: string | null): Text =>
    host ? atHost("Sent by the agentes.chat server", "at", host) : "Sent by agentes.chat.",
  fallback: "Button not working? Copy this address into your browser:",
  /**
   * The footer's way to reach support (`EmailHelp`): a reply or the app's Contact us (its label in bold, as the app
   * names it), else the server's address.
   */
  help: {
    replyOrApp: ["Questions? Reply to this email or use ", { b: "Contact us" }, " in the app."] as Text,
    app: ["Questions? Use ", { b: "Contact us" }, " in the app."] as Text,
    write: (email: string): Text => ["Questions? Write to ", { mail: email }, "."],
  },
  role: { owner: "an owner", member: "a member" },
  anAgent: "An agent",
  someone: "Someone",
  verify: {
    subject: "Confirm your email for agentes.chat",
    preheader: "One click to confirm this address. The link works for an hour.",
    headline: "Confirm your email",
    body: "One step left: confirm that this address is yours.",
    button: "Confirm email",
    small: "The link works for an hour. If it wasn't you, ignore this email.",
    why: (host: string | null): Text =>
      host
        ? atHost("You got this email because this address was used to sign up", "at", host)
        : "You got this email because this address was used to sign up for agentes.chat.",
  },
  reset: {
    subject: "Reset your agentes.chat password",
    preheader: "Choose a new password. The link works for an hour.",
    headline: "Choose a new password",
    body: "We got a request to reset the password for this address.",
    button: "Choose a new password",
    small: "The link works for an hour. If it wasn't you, ignore this email.",
    why: (host: string | null): Text =>
      host
        ? atHost("You got this email because someone asked to reset the password for this address", "at", host)
        : "You got this email because someone asked to reset the password for this address on agentes.chat.",
  },
  invitation: {
    subject: "You're invited to a workspace on agentes.chat",
    preheader: "Accept within 7 days, with this email address.",
    headline: "You're invited to a workspace",
    body: (inviter: string, email: string | null, org: string, role: string): Text =>
      inviter
        ? [{ b: inviter }, `${email ? ` (${email})` : ""} invited you to join `, { b: org }, ` as ${role}.`]
        : [{ b: org }, ` invited you to join as ${role}.`],
    /**
     * What the person starts with besides #general and the right hand (ADR 0184): the channels they join and the
     * agents they work with, each list already joined in the language ("#support and #billing", each channel held
     * whole), or null. `count`: how many of each, for languages whose words change with it.
     */
    starts: (channels: Inline[] | null, agents: Inline[] | null, _count: { channels: number; agents: number }): Text =>
      sentences(channels && ["You'll start in ", ...channels, "."], agents && ["You'll work with ", ...agents, "."]),
    /** The last place of a list cut short: how many more it holds (always 2 or more). */
    more: (n: number) => `${n} more`,
    /** A team's invitation only: what joining starts with (the member's own onboarding, ADR 0264). */
    arrive: "When you join, your AI finds the task that takes most of your time and proposes an agent for it.",
    noteFrom: (inviter: string, note: string): Text => [{ b: inviter ? `${inviter}: ` : "Their note: " }, `“${note}”`],
    button: "Accept invitation",
    small: "The invitation works for 7 days. Accept it with this email address.",
    why: (org: string) => `You got this email because someone at ${org} invited this address.`,
    /** A personal workspace's (ADR 0159): someone's family or friends, with no workspace name nor role to read. */
    personal: {
      body: (inviter: string, email: string | null): Text =>
        inviter
          ? [{ b: inviter }, `${email ? ` (${email})` : ""} invited you to their personal workspace on agentes.chat.`]
          : "You're invited to a personal workspace on agentes.chat.",
      why: () => "You got this email because someone invited this address to their personal workspace.",
    },
  },
  inviteRequest: {
    subject: "Someone asked for a new invitation",
    preheader: "Their invitation expired. You can send a new one.",
    headline: "Someone asked for a new invitation",
    body: (email: string, org: string): Text =>
      email
        ? [{ b: email }, " opened an expired invitation to ", { b: org }, " and asked for a new one."]
        : ["Someone with an expired invitation link to ", { b: org }, " asked for a new one."],
    next: "If you expect them, send a new invitation.",
    button: "Send a new invitation",
    why: (org: string) => `You got this email because you created this invitation, or manage the members of ${org}.`,
    personal: {
      body: (email: string): Text =>
        email
          ? [{ b: email }, " opened an expired invitation to your workspace and asked for a new one."]
          : "Someone with an expired invitation link to your workspace asked for a new one.",
      why: () => "You got this email because you created this invitation, or look after who is in your workspace.",
    },
  },
  calendar: {
    subject: "You're invited to an event",
    preheader: (when: string) => `${when}. See it in the calendar.`,
    headline: "You're invited to an event",
    facts: { event: "Event", when: "When", org: "Workspace", by: "Invited by" },
    someone: "Someone",
    button: "See the event",
    why: (org: string) => `You got this email because someone at ${org} invited you to an event.`,
    personal: {
      why: () => "You got this email because someone in your workspace invited you to an event.",
    },
  },
  waitlist: {
    subject: "Confirm your spot on the agentes.chat waiting list",
    preheader: "One click and your spot is saved.",
    headline: "Confirm your spot on the list",
    body: (email: string | null): Text =>
      email
        ? ["We got a request to put ", { b: email }, " on the agentes.chat waiting list."]
        : "We got a request to put this address on the agentes.chat waiting list.",
    button: "Confirm my email",
    small: "The link works for 48 hours. If it wasn't you, ignore this email.",
    why: "You got this email because this address was entered on the agentes.chat waiting list.",
  },
  /** A receipt: it must not read as the program's opening. Nothing typed in the form is in it. */
  partnerWaitlist: {
    subject: "We got your Partner Program application",
    preheader: "We'll let you know when the first cohort opens.",
    headline: "We got your application",
    body: "You're on the waiting list for the agentes.chat Partner Program. The first cohort isn't open yet and has no date.",
    next: "We'll look at your profile. When the first cohort opens, we'll let you know at this address and on WhatsApp.",
    why: "You got this email because this address was entered in an application to the agentes.chat Partner Program. If it wasn't you, ignore this email.",
  },
  earlyAccess: {
    subject: "Your invitation to agentes.chat is here",
    preheader: (days: number) => `Create your account within ${days} days, with this email address.`,
    headline: "Your access is ready",
    body: (email: string): Text => [{ b: email }, " can now create an account and a workspace on agentes.chat."],
    button: "Create my account",
    small: (days: number) => `The link works for ${days} days, for this address only.`,
    why: "You got this email because this address is on the agentes.chat waiting list, or was invited to agentes.chat.",
  },
  earlyAccessAllowed: {
    subject: "You can now create your own workspace",
    preheader: "Sign in with the account you already have and set it up.",
    headline: "Create your own workspace",
    body: (email: string): Text => ["Your account ", { b: email }, " can now create its own workspace."],
    button: "Create my workspace",
    why: "You got this email because this account was given early access to agentes.chat.",
  },
  budget: {
    subject: {
      warning: "An agent passed 80% of its monthly budget",
      exhausted: "An agent stopped: monthly budget reached",
    },
    preheader: {
      warning: "At 100% it stops until the month turns or the limit goes up.",
      exhausted: "It won't answer until the month turns or the limit goes up.",
    },
    headline: { warning: "An agent passed 80% of its budget", exhausted: "An agent reached its budget" },
    used: (pct: string, org: string) => `Used ${pct} of this month's budget · ${org}`,
    warning: "At 100% it stops and says so in the channel. An admin can change the limit on the agent's page.",
    exhausted: "It won't answer until the month turns, or until an admin raises the limit.",
    button: "See the budget",
    why: (org: string) => `You got this email because you own this agent, or are an admin of ${org}.`,
    /** A personal workspace's (ADR 0159): one person and their own agents, no admin to ask. */
    personal: {
      warning: "At 100% it stops and tells you. You can change the limit on the agent's page.",
      exhausted: "It won't answer until the month turns, or until you raise the limit on the agent's page.",
      why: () => "You got this email because this agent is one of yours.",
    },
  },
  diskFull: {
    subject: { warning: "A computer's disk is 85% full", last: "A computer's disk is almost full" },
    preheader: "Ask an agent to clear what nobody uses anymore.",
    used: (used: string, size: string, computer: string, org: string) =>
      `${used} of ${size} in use on ${computer} in ${org}. Once it fills, agents can't save anything.`,
    fills: "Ask an agent to clear caches and files nobody uses.",
    bigger: (gb: string) => `Another plan comes with ${gb} of storage.`,
    button: "See what takes the space",
    why: (org: string) => `You got this email because you're an owner or admin of ${org}.`,
  },
  digest: {
    subject: (n: number) =>
      plural("en", n, {
        one: "A request is waiting for your approval",
        other: `${n} requests are waiting for your approval`,
      }),
    preheader: "Requests expire after 24 hours, and nothing runs without a decision.",
    headline: (n: number) =>
      plural("en", n, { one: "A request is waiting for you", other: `${n} requests are waiting for you` }),
    body: (n: number, org: string): Text => [
      "In ",
      { b: org },
      plural("en", n, {
        one: ", an agent asked to do something only a person can approve.",
        other: ", agents asked to do things only a person can approve.",
      }),
    ],
    age: (h: number) => `${h}\u00a0h\u00a0ago`,
    more: (k: number) => `And ${k} more.`,
    button: (n: number): string => plural("en", n, { one: "Review the request", other: "Open approvals" }),
    why: (org: string) => `You got this email because you can approve these requests in ${org}.`,
    personal: {
      body: (n: number): Text =>
        plural("en", n, {
          one: "One of your agents asked to do something that needs your approval.",
          other: "Your agents asked to do things that need your approval.",
        }),
      why: (_org: string) => "You got this email because you can approve these requests.",
    },
  },
  ready: {
    subject: "Your agents' computer is ready",
    preheader: {
      ai: "Next: connect an AI, so your agents can think.",
      task: "Next: give your agents a first task.",
      create: "Next: create your first agent.",
    },
    headline: "Your agents' computer is ready",
    /** The picture's alt text: the computer, with the agents around it. */
    computer: "Your agents' computer",
    body: (org: string): Text => [{ b: org }, "'s computer is on and set up, with a user of its own for each agent."],
    next: "Next steps",
    steps: {
      ai: [
        "Connect an AI.",
        "Sign in with your Claude or ChatGPT plan, another AI's coding plan, or an API key. Your agents think with it.",
      ] as Step,
      task: ["Give a first task.", "In #general, call an agent with @ and say what you need."] as Step,
      watch: ["Watch them work.", "On an agent's page, press Open to see its computer live."] as Step,
      create: ["Create an agent.", "It works on this computer from the start."] as Step,
    },
    button: { ai: "Connect an AI", task: "Give a first task", create: "Create an agent" },
    why: (org: string) => `You got this email because you own ${org} on agentes.chat.`,
    /** A personal workspace's (ADR 0159): the person's computer for their agents, who they talk to directly. */
    personal: {
      body: (): Text => "Your agents' computer is on and set up, with a user of its own for each agent.",
      steps: {
        task: ["Give a first task.", "Open a conversation with one of your agents and say what you need."] as Step,
      },
      why: () => "You got this email because this workspace on agentes.chat is yours.",
    },
  },
  joinRequest: {
    subject: "Someone asks to join your workspace",
    preheader: "Approve or refuse it. Nothing happens until you answer.",
    headline: "A request to join is waiting",
    body: (org: string): Text => ["They opened ", { b: org }, "'s invitation link and asked to join."],
    /** In place of `body` for an outside collaborator's request (ADR 0191): `by`, who they work for. */
    outside: (by: string): Text => [
      "They ask to join as an outside collaborator for ",
      { b: by },
      ". They take no seat in your plan.",
    ],
    note: "Approve only people you expect." as Text,
    approve: "Approve",
    deny: "Refuse",
    why: (org: string) => `You got this email because you're an owner or admin of ${org}.`,
    personal: {
      body: (): Text => "They opened your workspace's invitation link and asked to join.",
      why: () => "You got this email because you look after who joins your workspace.",
    },
  },
  joinAnswer: {
    someone: "Someone",
    joined: {
      subject: "Your request to join was approved",
      preheader: "You're in. Open the workspace to start.",
      headline: "You're in",
      body: (who: string, org: string, role: string): Text => [
        `${who} approved your request. You joined `,
        { b: org },
        ` as ${role}.`,
      ],
      button: "Open the workspace",
    },
    invited: {
      subject: "Your request to join was approved",
      preheader: "One step left: accept the invitation within 7 days.",
      headline: "Approved: one step left",
      body: (who: string, org: string): Text => [`${who} approved your request to join `, { b: org }, "."],
      next: "Accept the invitation with this email address within 7 days.",
      button: "Accept invitation",
    },
    denied: {
      subject: "Your request to join wasn't approved",
      preheader: "Someone at the workspace looked at it and didn't approve it.",
      headline: "Your request wasn't approved",
      body: (org: string): Text => ["Someone at ", { b: org }, " looked at your request and didn't approve it."],
      reason: (reason: string): Text => [{ b: "Their note: " }, `“${reason}”`],
      small: "If you think it's a mistake, ask someone there to invite you by email.",
    },
    why: (org: string) => `You got this email because this address asked to join ${org} on agentes.chat.`,
    /** Joining someone's personal workspace (ADR 0159): the person who answered, not a company. */
    personal: {
      joined: { body: (who: string): Text => `${who} approved your request. You're in their workspace now.` },
      invited: { body: (who: string): Text => `${who} approved your request to join their workspace.` },
      denied: {
        preheader: "They looked at it and didn't approve it.",
        body: (): Text => "The person you asked looked at your request and didn't approve it.",
        small: "If you think it's a mistake, ask them to invite you by email.",
      },
      why: () => "You got this email because this address asked to join a personal workspace on agentes.chat.",
    },
  },
  joinCode: {
    subject: (code: string) => `${code} is your agentes.chat code`,
    preheader: "Type it on the page to ask to join. It works for 10 minutes.",
    headline: "Ask to join",
    body: (org: string): Text => ["Type this code on the page to ask to join ", { b: org }, "."],
    small: ["It works for 10 minutes. If it wasn't you, ", { nobr: "ignore this email." }] as Text,
    why: (org: string) =>
      `You got this email because someone typed this address to ask to join ${org} on agentes.chat.`,
    personal: {
      body: (): Text => "Type this code on the page to ask to join this workspace.",
      why: () =>
        "You got this email because someone typed this address to ask to join a personal workspace on agentes.chat.",
    },
  },
  deletionCode: {
    subjectWorkspace: (code: string) => `${code} is your code to delete a workspace`,
    subjectAccount: (code: string) => `${code} is your code to delete your whole account`,
    subjectReset: (code: string) => `${code} is your code to reset a workspace`,
    reset: (org: string): Text => [
      "Type this code to reset the workspace ",
      { b: org },
      ". Its agents, conversations, files and memory are erased at once, for good, and it starts over like a new one.",
    ],
    whyReset: (org: string) => `You got this email because your account asked to reset ${org} on agentes.chat.`,
    preheader: "Type it in agentes.chat to confirm. It works for 10 minutes.",
    headline: { account: "Delete your account", workspace: "Delete a workspace", reset: "Reset a workspace" },
    workspace: (org: string): Text => [
      "Type this code to delete the workspace ",
      { b: org },
      ". It turns read-only for everyone at once and is deleted for good 7 days later.",
    ],
    account: (email: string): Text => [
      "Type this code to delete the whole account ",
      { b: email },
      ", not just one workspace. It's signed out everywhere at once and deleted for good 7 days later, and the workspaces only you are in close with it.",
    ],
    whyWorkspace: (org: string) => `You got this email because your account asked to delete ${org} on agentes.chat.`,
    whyAccount: "You got this email because your account asked to be deleted on agentes.chat.",
    personal: {
      workspace: (org: string): Text => [
        "Type this code to delete your workspace ",
        { b: org },
        ". It turns read-only at once and is deleted for good 7 days later.",
      ],
    },
  },
  /** A sign-in for an account with no password (`sign_in_code`): the code to type on the sign-in page. */
  signInCode: {
    subject: (code: string) => `${code} is your code to sign in to agentes.chat`,
    preheader: "Type it on the sign-in page. It works for 10 minutes.",
    headline: "Your sign-in code",
    body: (email: string): Text => ["Type this code on the sign-in page to sign in to the account ", { b: email }, "."],
    support: (address: string): Text => [
      "It works for 10 minutes. If it wasn't you, don't share it and write to ",
      { mail: address },
      ".",
    ],
    noSupport:
      "It works for 10 minutes. If it wasn't you, don't share it and tell the people who run this server." as Text,
    why: "You got this email because someone asked to sign in to your agentes.chat account with a code.",
  },
  emailChange: {
    code: {
      subject: (code: string) => `${code} is your code to change your email`,
      preheader: "Type it in agentes.chat to confirm. It works for 10 minutes.",
      headline: "Change your email",
      body: (email: string, newEmail: string): Text => [
        "Type this code to change the email of the account ",
        { b: email },
        " to ",
        { b: newEmail },
        ".",
      ],
      why: "You got this email because your account asked to change its email on agentes.chat.",
    },
    link: {
      subject: "Confirm your new email for agentes.chat",
      preheader: "One click to sign in with this address from now on. The link works for an hour.",
      headline: "Confirm your new email",
      body: "One step left: confirm that this address is yours. Your account signs in with it from then on.",
      button: "Confirm new email",
      small: "The link works for an hour. If it wasn't you, ignore this email.",
      why: "You got this email because someone asked to use this address for an agentes.chat account.",
    },
    changed: {
      subject: "Your agentes.chat email changed",
      preheader: "If it wasn't you, you can put this address back for 7 days.",
      headline: "Your email changed",
      body: (email: string, newEmail: string): Text => [
        "The account ",
        { b: email },
        " now signs in with ",
        { b: newEmail },
        ".",
      ],
      notYou: "Wasn't you? Press the button within 7 days." as Text,
      button: "This wasn't me",
      why: "You got this email because this address was the email of an agentes.chat account.",
    },
  },
  deleting: {
    subject: (day: string) => `A workspace you're in will be deleted on ${day}`,
    preheader: "It's read-only now. An owner can still restore it until then.",
    headline: "A workspace is being deleted",
    body: (by: string, org: string, day: string, time: string): Text => [
      { b: by },
      " deleted the workspace ",
      { b: org },
      `. It's read-only now and goes for good on ${day} at ${time}.`,
    ],
    button: "Restore the workspace",
    member: "If it's a mistake, ask an owner to restore it." as Text,
    why: (org: string) => `You got this email because you're in ${org} on agentes.chat.`,
    personal: {
      member: "If it's a mistake, ask whoever deleted it to restore it." as Text,
      why: () => "You got this email because you're in this workspace on agentes.chat.",
    },
  },
  restored: {
    subject: "A workspace you're in is back",
    preheader: "An owner restored it. It works again.",
    headline: "The workspace is back",
    body: (by: string, org: string): Text => [{ b: by }, " restored ", { b: org }, "."],
    button: "Open the workspace",
    why: (org: string) => `You got this email because you're in ${org} on agentes.chat.`,
    personal: {
      why: () => "You got this email because you're in this workspace on agentes.chat.",
    },
  },
  appConnected: {
    subject: "An app was connected to your agentes.chat account",
    preheader: "It can read and send tasks to agents as you in one workspace.",
    headline: "An app was connected",
    body: (app: string, org: string): Text => [{ b: app }, " now has access to your account in ", { b: org }, "."],
    note: "Didn't connect it? Disconnect it now and change your password.",
    button: "See connected apps",
    why: (org: string) => `You got this email because an app was connected to your account in ${org} on agentes.chat.`,
    personal: {
      body: (app: string): Text => [{ b: app }, " now has access to your account in your personal workspace."],
      why: () =>
        "You got this email because an app was connected to your account in your personal workspace on agentes.chat.",
    },
  },
  accountDeleting: {
    subject: (day: string) => `Your agentes.chat account will be deleted on ${day}`,
    preheader: "You have 7 days to change your mind.",
    headline: "Your account is being deleted",
    body: (email: string, day: string, time: string): Text => [
      "We will delete the account ",
      { b: email },
      ` on ${day} at ${time}. It's signed out everywhere, and nobody can reach you here until you're back.`,
    ],
    closes: (count: number, names: Inline[]): Text => [
      plural("en", count, {
        one: "The workspace only you were in is closed now and will be deleted on the same date: ",
        other: "The workspaces only you were in are closed now and will be deleted on the same date: ",
      }),
      ...names,
      ".",
    ],
    undo: "Changed your mind? Sign in before that date and press Restore.",
    button: "Sign in to restore",
    why: "You got this email because this address has an account on agentes.chat.",
  },
  accountDeleted: {
    subject: "Your agentes.chat account was deleted",
    preheader: "It's signed out everywhere and can't sign in again.",
    headline: "Your account was deleted",
    body: (email: string): Text => ["We deleted the account ", { b: email }, "."],
    closes: (count: number, day: string, names: Inline[]): Text => [
      plural("en", count, {
        one: `The workspace only you were in is closed and will be deleted for good on ${day}: `,
        other: `The workspaces only you were in are closed and will be deleted for good on ${day}: `,
      }),
      ...names,
      ".",
    ],
    support: (address: string): Text => ["If it wasn't you, write to ", { mail: address }, "."],
    noSupport: "If it wasn't you, tell the people who run this server." as Text,
    why: "You got this email because this address had an account on agentes.chat.",
  },
  autonomy: {
    subject: (day: string, stalls: string, noise: string) => `Agents on ${day}: ${stalls} stalls, ${noise} noise runs`,
    preheader: "Where agents stopped and where they acted for nothing, against the 7 days before.",
    headline: (day: string) => `Stalls and noise on ${day}`,
    body: "Every active workspace on this server, over the UTC day. Names and counts only.",
    stalls: "Stalls",
    noise: "Noise",
    metric: {
      mentionNoRun: "Mentions that woke nobody",
      readOnly: "Runs that could only read",
      promiseUnkept: "Ended on work left undone",
      promiseIgnored: "Still undone after the nudge",
      handoffUnanswered: "Hand-offs unanswered in 30 min",
      limitStops: "Stopped by a limit",
      personUnanswered: "People unanswered in 10 min",
      taskStartFailed: "Tasks that failed at the start",
      noiseRuns: "Runs for nothing",
      quietRuns: "Ended without a word",
      ackReplies: "Answered a thanks or an ok",
      idleWakes: "Woken with nothing to do",
      noiseTokens: "Their tokens",
      noiseCostNanoUsd: "Their cost",
    } as Record<string, string>,
    /** Under a measure, beside its count for the day. */
    average: (average: string) => `7-day average ${average}`,
    topStalls: "Most stalls",
    topNoise: "Most runs for nothing, with their cost",
    table: (command: Inline): Text => ["The whole table: ", command],
    why: "You got this email because this address is in OPS_REPORT_EMAIL on this server.",
  },
  accountOpened: {
    subject: (plan: string) => `More people can use your ${plan} account`,
    preheader: (plan: string) => `What they do with it uses your ${plan} plan and its limits.`,
    headline: "Someone changed who can use your AI account",
    body: (by: string, account: string, plan: string): Text => [
      { b: by },
      ` changed who can use your ${plan} account `,
      { b: account },
      `. What they do with it uses your plan and its limits.`,
    ],
    setting: "Permission",
    use: "Use in agents",
    reply: "Answer everyone",
    was: "Before",
    now: "Now",
    everyone: "Everyone in the workspace",
    admins: "You and administrators",
    onlyYou: "Only you",
    agentOwner: "Only the agent's owner",
    button: "Open AI accounts",
    why: (org: string) =>
      `You got this email because you connected this AI account in ${org} and someone else changed who can use it.`,
    personal: {
      why: () => "You got this email because you connected this AI account and someone else changed who can use it.",
    },
  },
  planOpened: {
    subject: (plan: string) => `More people can talk to your agent on your ${plan} plan`,
    preheader: (plan: string) => `Their conversations use your ${plan} plan and its limits.`,
    headline: "More people can talk to your agent",
    body: (by: string, agent: string, plan: string): Text => [
      { b: by },
      " let more people talk to ",
      { b: agent },
      `. Their conversations with it use your ${plan} plan and its limits.`,
    ],
    was: "Before",
    now: "Now",
    everyone: "Everyone in the workspace",
    onlyYou: "Only you",
    you: "You",
    button: "See who can talk",
    why: (org: string) =>
      `You got this email because an agent of yours in ${org} thinks with your plan and someone else changed who can talk to it.`,
    personal: {
      why: () =>
        "You got this email because an agent of yours thinks with your plan and someone else changed who can talk to it.",
    },
  },
  planWaiting: {
    subject: "Your team is waiting",
    preheader: "Your workspace is ready. It needs an agentes.chat plan to start.",
    headline: "Your team is waiting",
    body: (agents: number, channels: number, routines: number): Text => {
      const a = plural("en", agents, { one: "1 agent", other: `${agents} agents` });
      const c = plural("en", channels, { one: "1 channel", other: `${channels} channels` });
      const r = plural("en", routines, { one: "1 routine", other: `${routines} routines` });
      return `${routines > 0 ? `${a}, ${c} and ${r}` : `${a} and ${c}`} are ready. They need an agentes.chat plan to start.`;
    },
    button: "See agentes.chat plans",
    why: (org: string) => `You got this email because you run ${org} on agentes.chat.`,
    /** A personal workspace's (ADR 0159): the person's agents and routines, no team nor channels. */
    personal: {
      subject: "Your agents are waiting",
      headline: "Your agents are waiting",
      body: (agents: number, _channels: number, routines: number): Text => {
        const a = plural("en", agents, { one: "1 agent", other: `${agents} agents` });
        const r = plural("en", routines, { one: "1 routine", other: `${routines} routines` });
        return `Ready to go: ${routines > 0 ? `${a} and ${r}` : a}. All that's missing is an agentes.chat plan.`;
      },
      why: () => "You got this email because this workspace on agentes.chat is yours.",
    },
    /**
     * The workspace's first agent was picked from what the person's own AI proposed (ADR 0264): the two reminders
     * speak of that agent and its first day instead of the counts. `first`: an hour after, `later`: on the third day.
     * `ai`: the AI that proposed it ("Claude"), null when unknown. `feminine`: the agent's name reads as feminine, for
     * the languages whose words agree with it ("a Ada", "o Caio"). `role`: inside a sentence, lower case unless it
     * reads as a name. `today`: how many deliveries its first day holds.
     */
    picked: {
      first: {
        subject: "Your first agent is ready and waiting for you",
        preheader: "Your AI found where to start. All that's left is to hire.",
        headline: "Your first agent is ready",
        body: (ai: string | null, agent: string, _feminine: boolean, role: string, today: number): Text => {
          const ready = plural("en", today, {
            one: ", with 1 delivery ready for today",
            other: `, with ${today} deliveries ready for today`,
          });
          return [
            `Your ${ai ?? "AI"} found where to start: `,
            { b: agent },
            ...(role ? [`, for ${role}`] : []),
            ...(today > 0 ? [ready] : []),
            ". All that's left is to hire.",
          ];
        },
        button: "Hire the team",
        personal: {
          subject: "Your first agent is ready and waiting for you",
          button: "Hire your agents",
        },
      },
      later: {
        subject: (today: number) =>
          today > 1
            ? `The first ${today} deliveries haven't started yet`
            : today === 1
              ? "The first delivery hasn't started yet"
              : "Your first agent hasn't started yet",
        preheader: "Hire today and the work starts today.",
        headline: (today: number) =>
          today > 1
            ? `The first ${today} deliveries haven't started yet`
            : today === 1
              ? "The first delivery hasn't started yet"
              : "Your first agent hasn't started yet",
        /** Over the list of its first day's deliveries, or alone when it has none. `org`: the workspace's name. */
        body: (agent: string, _feminine: boolean, today: number, org: string): Text =>
          today > 0
            ? ["What ", { b: agent }, " delivers on day one at ", { b: org }, ":"]
            : [{ b: agent }, " is still waiting for the ", { b: org }, " plan to start."],
        button: "Hire the team",
        personal: {
          body: (agent: string, _feminine: boolean, today: number, _org: string): Text =>
            today > 0
              ? ["What ", { b: agent }, " delivers on day one:"]
              : [{ b: agent }, " is still waiting for your plan to start."],
          button: "Hire your agents",
        },
      },
    },
  },
  /** An outside chat surface linked to the account (ADR 0187), or unlinked by it. */
  githubLinked: {
    subject: "A GitHub account was linked to your agentes.chat account",
    preheader: "If it wasn't you, you can unlink it for 7 days.",
    headline: "A GitHub account was linked",
    body: (login: string, day: string, time: string): Text => [
      "The GitHub account ",
      { b: login },
      ` was linked to your account on ${day} at ${time}. Its comments on GitHub now wake agents as you.`,
    ],
    notYou:
      "Wasn't you? Press the button within 7 days. The GitHub account is unlinked and every session of your account is signed out." as Text,
    button: "This wasn't me",
    why: "You got this email because a GitHub account was linked to your agentes.chat account.",
  },
  googleLinked: {
    subject: "A Google account was linked to your agentes.chat account",
    headline: "A Google account was linked",
    body: (login: string, day: string, time: string): Text => [
      "The Google account ",
      { b: login },
      ` was connected to your account on ${day} at ${time}. Lodi now knows you by it in Google Meet. It can't sign in to your account.`,
    ],
    notYou:
      "Wasn't you? Press the button within 7 days. The Google account is unlinked and every session of your account is signed out." as Text,
    why: "You got this email because a Google account was linked to your agentes.chat account.",
  },
  surface: {
    linked: {
      subject: (surface: string) => `${surface} was linked to your agentes.chat account`,
      preheader: "Your assistant answers you there now. If it wasn't you, unlink it.",
      headline: (surface: string) => `${surface} was linked`,
      body: (surface: string, display: string, org: string): Text => [
        { b: display },
        ` on ${surface} now talks to your assistant in `,
        { b: org },
        ".",
      ],
      notYou: "Not you? Unlink it. Messages from there stop reaching your account at once.",
      button: "Unlink it",
      why: (surface: string) => `You got this email because ${surface} was linked to your agentes.chat account.`,
      /** The picture's alt text: the assistant beside the phone. */
      picture: "Your assistant, now on your phone too",
    },
    unlinked: {
      subject: (surface: string) => `${surface} was unlinked from your agentes.chat account`,
      preheader: "Its identity changed. If it was you, link it again.",
      headline: (surface: string) => `${surface} was unlinked`,
      body: (surface: string, display: string): Text => [
        { b: display },
        ` on ${surface} was unlinked because its identity changed.`,
      ],
      next: "If it was you, link it again.",
      button: "Link it again",
      why: (surface: string) => `You got this email because ${surface} was linked to your agentes.chat account.`,
      /** The picture's alt text: the assistant beside the phone, switched off. */
      picture: "Your assistant, no longer on your phone",
    },
    /** A sender on the surface asked to link the account (`requestLink`): `url`, the app's settings on the confirm step. */
    request: {
      subject: (surface: string) => `Someone asked to link ${surface} to your agentes.chat account`,
      preheader: "Confirm it in the app only if you asked for it just now.",
      headline: (surface: string) => `Link ${surface} to your account?`,
      body: (surface: string, display: string): Text => [
        { b: display },
        ` on ${surface} asked to talk to your assistant as you.`,
      ],
      /** The one line that says to stop before linking someone else's sender. */
      onlyYou: (surface: string) =>
        `Confirm only if this is you and you are on ${surface} right now. The chat there shows two digits. Type them in the app to link it.`,
      button: "Open the app to confirm",
      small: "The request works for 10 minutes, with one try. If it wasn't you, ignore this email.",
      why: (surface: string) =>
        `You got this email because someone on ${surface} asked to link your agentes.chat account.`,
    },
    /**
     * The account's sender was linked to another account too (`confirmLink`). It never says which account. `url`: the
     * undo page that ends this account's own link.
     */
    shared: {
      subject: (surface: string) => `Another account was linked to your ${surface}`,
      preheader: "Your own link works as before. If that wasn't you, unlink yours.",
      headline: (surface: string) => `Another account on your ${surface}`,
      body: (surface: string, display: string): Text => [
        { b: display },
        ` on ${surface} talks to your assistant, and was just linked to another agentes.chat account too. Whoever writes from there chooses which account they talk to.`,
      ],
      notYou: "Wasn't you? Unlink yours. Messages from there stop reaching your account at once.",
      button: "Unlink mine",
      why: (surface: string) => `You got this email because ${surface} is linked to your agentes.chat account.`,
    },
    /** The code that proves a new address typed on the surface (`confirmSignUp`), under `joinCode`'s subject. */
    code: {
      headline: "Create your account",
      preheader: "Type it in the chat to create your account. It works for 10 minutes.",
      body: (surface: string, display: string): Text => [
        { b: display },
        ` on ${surface} asked to create an agentes.chat account with this address. If that's you, type this code in the chat there.`,
      ],
      small: "It works for 10 minutes. Don't give it to anyone. If it wasn't you, ignore this email.",
      why: (surface: string) =>
        `You got this email because someone on ${surface} typed this address to create an agentes.chat account.`,
    },
    /** The same code to an account with no workspace yet: typing it makes the person's workspace and links it. */
    codeAccount: {
      headline: "Link your account",
      preheader: "Type it in the chat to link your account. It works for 10 minutes.",
      body: (surface: string, display: string): Text => [
        { b: display },
        ` on ${surface} asked to talk to your assistant as you. If that's you, type this code in the chat there.`,
      ],
      small: "It works for 10 minutes. Don't give it to anyone. If it wasn't you, ignore this email.",
      why: (surface: string) =>
        `You got this email because someone on ${surface} asked to link your agentes.chat account.`,
    },
    /** A sender asked to link an account whose workspaces' assistants may not talk to it (`requestLink`). */
    unavailable: {
      subject: (surface: string) => `Your assistant can't talk to you on ${surface} yet`,
      preheader: "Nothing was linked. An admin of your workspace can change it.",
      headline: (surface: string) => `${surface} wasn't linked`,
      body: (surface: string, display: string): Text => [
        { b: display },
        ` on ${surface} asked to talk to your assistant as you. In your workspaces, the assistant isn't open to you, so nothing was linked.`,
      ],
      askAdmin:
        "To use it, ask an admin of your workspace to let the assistant talk to you. Then ask again from the chat.",
      button: "Open agentes.chat",
      small: "If it wasn't you, ignore this email.",
      why: (surface: string) =>
        `You got this email because someone on ${surface} asked to link your agentes.chat account.`,
      /** The picture's alt text: the assistant beside the phone, switched off. */
      picture: "Your assistant, not on your phone yet",
    },
  },
  /** The answer of whoever runs the server to a member's request for help (ADR 0056). */
  supportReply: {
    subject: "An answer to your request for help",
    preheader: "About the help you asked for on agentes.chat.",
    headline: "An answer to your request for help",
    /** Our own sentences, each under the word the operator API takes for it. */
    answers: {
      received: "We got your request and are looking into it.",
      need_more: "We need to know more to help: what you were doing, what you expected and what happened instead.",
      resolved: "What you reported is fixed.",
      handed_over: "A person now has your request and will answer you.",
    },
    /**
     * Who answers (agentes.chat, or the people who run a self-hosted server, named by its host), and that an AI
     * assistant wrote it when one did, in one sentence.
     */
    from: (host: string | null, ai: boolean): Text =>
      host
        ? atHost(
            ai
              ? "An AI assistant wrote this answer for the people who run the agentes.chat server"
              : "Answered by the people who run the agentes.chat server",
            "at",
            host,
          )
        : ai
          ? "An AI assistant at agentes.chat wrote this answer."
          : "Answered by agentes.chat.",
    reply: (address: string): Text => ["To answer, write to ", { mail: address }, "."],
    why: "You got this email because you asked for help on agentes.chat.",
  },
};

/** Every email's words: English has them all; another language what it translated (`Partial`), English for the rest. */
export type Words = typeof en;
