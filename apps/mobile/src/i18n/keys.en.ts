import type { Widen } from "@agenteschat/i18n/widen";

/** The app's own strings in English, the source: every other language follows this shape. */
export const mobileEn = {
  common: {
    back: "Back",
    cancel: "Cancel",
    close: "Close",
    continue: "Continue",
    done: "Done",
    retry: "Try again",
    /** A list that didn't load, over its Try again: short enough for one line on a phone. */
    loadFailed: "Couldn't load this. Check your connection.",
    /** Opens this app's page in the phone's Settings, where a permission it was refused is given. */
    openSettings: "Open Settings",
    /** A page whose whole body didn't load (`LoadFailed size="page"`): its title, over the hint and Try again. */
    loadFailedTitle: "Couldn't load this",
    loadFailedHint: "Check your connection.",
    loading: "Loading",
    or: "or",
  },
  auth: {
    skyLabel: "Sky with agents",
    social: {
      failed: "Couldn't sign you in right now. Try again.",
      unfinished: "Sign-in didn't finish. Try again or use your email.",
      scanLead:
        "On a computer where you're signed in, click your name and choose Open on another device\u00a0›\u00a0Phone.",
    },
    errors: {
      network: "No connection. Check the internet and try again.",
      generic: "Something went wrong. Try again.",
      /** On the e-mail step with no connection: the lookup tries again by itself, the e-mail stays. */
      offlineRetry: "No internet right now. I'll go on as soon as it's back.",
    },
    flow: {
      /** The first question, alone: the keyboard is open under it from the start. */
      email: "What's your email?",
      /** Under "What's your email?" on a server the app runs (owner key): its owner's way in, the QR its computer shows. */
      ownerElsewhere:
        "Set up this server on your computer? There, click your name and choose Open on another device\u00a0›\u00a0Phone, then scan the code.",
      /** An account with no password on a server that sends no email: the QR another device of theirs shows. */
      noPasswordScan:
        "On a computer where you're signed in, click your name and choose Open on another device\u00a0›\u00a0Phone, then scan the code.",
      /** Criar conta: the same question, for a new account. */
      emailUp: "Create your account",
      emailUpLead: "Start with your email.",
      /** New here: the name and the password on one screen. */
      signUp: "What does the team call you?",
    },
    /** The first screen before signing in: the team on the sky, the ways in under it (create an account, or sign in). */
    cover: {
      title: "Work with agents",
      lead: "People and AI agents, working together.",
      email: "Sign in with email",
    },
    server: {
      line: "Server: {{host}} ·",
      change: "Change",
      /** The question is the title; the keyboard's return key ("go") is the action. */
      title: "Where is your agentes.chat?",
      subtitle: "The address you open in the browser.",
      label: "Server address",
      placeholder: "agentes.example.com",
      use: "Use this server",
      checking: "Checking…",
      scan: "Scan QR code",
      backTo: "Back to {{host}}",
      /** The quiet line under the sign-in: where it goes (the Cloud or a server), and the way to another. */
      footCloud: "Signing in to agentes.chat Cloud",
      footOn: "Signing in on {{host}}",
      /** The first screen's bar button: where the sign-in goes (agentes.chat, or a server's address), its menu the others. */
      menuCloud: "agentes.chat",
      menuTitle: "Where is your workspace?",
      menuCloudRow: "agentes.chat Cloud",
      menuOwn: "My server",
      menuOwnSub: "Type its address",
      menuGet: "Get your own server",
      menuGetSub: "On your computer or on a server",
      now: "Now on {{host}}",
      invalid: "Check the address, something like agentes.example.com.",
      /** A plain http address: the store app reaches servers over https only. */
      needsHttps:
        "The app only connects over https, and {{host}} is plain http. Turn on HTTPS on the server (the setup does it with Tailscale), then type the https:// address it shows or scan its QR code.",
      /** A typed address on the local network that no https answered. */
      localNoHttps:
        "We can't reach {{host}} over https. The app only connects over https: turn on HTTPS on the server (the setup does it with Tailscale), then use the https:// address it shows.",
      unreachable: "We can't reach {{host}}. Check the address and your connection, and try again.",
      unreachableTailscale:
        "We can't reach {{host}}. It's on Tailscale: open the Tailscale app, connect and try again. Connected already? The computer it runs on may be asleep, or its app closed.",
      certificate: "The certificate of {{host}} isn't valid. Talk to whoever runs the server.",
      notAgentes: "{{host}} isn't an agentes.chat server. Check the address.",
      serverTooOld: "{{host}} needs an update to work with this app.",
      appTooOld: "Update the agentes app to use {{host}}.",
      down: {
        line: "{{host}} didn't answer.",
        text: "It may be down or outside your network. The app opens on its own once it's back.",
        tryNow: "Try now",
        /** Beside Sign out on the waiting splash: fix the address without leaving the account. */
        switchServer: "Change server",
        /** Beside the wick burning down to the next automatic try. */
        retryIn_one: "tries again in {{count}} s",
        retryIn_other: "tries again in {{count}} s",
      },
    },
    connect: {
      title: "Connect to this server?",
      titleSignIn: "Sign in with the computer's account?",
      on: "Server: {{host}}",
      leave: "You'll be signed out of the current account on this phone.",
      confirm: "Connect",
      notNow: "Not now",
      checking: "Checking the server…",
      notALink: "This link isn't from an agentes.chat server.",
      tokenFailed: "The code expired or was already used. Sign in with your email, or show a new code on the computer.",
      signInSlow:
        "Signing in is taking longer than it should. Sign in with your email, or show a new code on the computer.",
    },
    scan: {
      hint: "Point at the QR code on the computer",
      /** Under the camera: the address, for whoever has no code to scan. */
      typeAddress: "Type the address",
      notOurs: "This QR code isn't from an agentes.chat server.",
      /** The code of a server set up without HTTPS. */
      needsHttps:
        "This code opens {{host}} over plain http. The app only connects over https: turn on HTTPS on the server and scan its new code.",
      cameraTitle: "Use the camera",
      cameraText: "It's only used to read the QR code.",
      allow: "Allow camera",
      settings: "Open Settings",
      /** Refused for good: the system won't ask again, the way back is its Settings (or typing the address). */
      deniedTitle: "The camera is off for this app.",
      deniedText: "Turn it on in Settings to scan the code.",
    },
  },
  org: {
    signOut: "Sign out",
  },
  account: {
    deleteFailed: "Couldn't delete your account right now. Try again.",
    deleted: "Your account goes for good on {{date}}. Sign in before then to restore it.",
    signedOut: "You signed out.",
  },
  theme: {
    system: "Same as the phone",
    light: "Light",
    dark: "Dark",
  },
  push: {
    channel: "Alerts",
    channelDescription: "What's waiting for you, mentions and conversations.",
    /** One event line in the conversation, after an agent said it will take a while. */
    offer: {
      line: "Want to know when {{name}} is done?",
      action: "Notify me",
    },
    ask: {
      title: "Know when an agent needs you",
      on: "Turn on notifications",
      later: "Not now",
      done: "Notifications on",
      failed: "Couldn't turn on notifications on this phone.",
      someone: "An agent",
      examples: "Examples of notifications",
      now: "now",
      minutes: "{{n}} min",
      approval: { title: "{{name}} needs your ok", body: "Can I go ahead with what you asked?" },
      finished: { title: "{{name}} is done", body: "What you asked for is ready." },
      mention: { title: "{{name}} called you", body: "Can you take a look when you have a minute?" },
    },
  },
  a11y: {
    agent: "{{name}}, agent",
    agentWorking: "{{name}}, agent, working",
    agentPlain: "Agent",
    person: "{{name}}",
    loading: "Loading",
    grabber: "Drag down to close",
    send: "Send",
    attach: "Attach and more",
    hold: "Hold to confirm",
    clearSearch: "Clear search",
  },
  composer: {
    placeholder: "Write a message",
    join: "Add to the task in progress",
    now: "Stop and send",
    choice: "How to send while the agent works",
    /** Under the field while an agent works here, until the person has held the send button once. */
    holdToStop: "Hold to stop and send",
  },
  search: {
    placeholder: "Search",
  },
};

/** Every language of these strings has this shape (English is the source). */
export type MobileTranslations = Widen<typeof mobileEn>;
