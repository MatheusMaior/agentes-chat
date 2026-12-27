import { plural } from "@agenteschat/i18n/format";
import { atHost, sentences } from "./en";
import type { EmailWords } from "./index";

/**
 * The emails in nl: whatever is here replaces English, word group by word group (`deepMerge`); write a count's
 * forms with `plural("nl", n, { one, few, many, other })` from `@agenteschat/i18n/format`.
 */
export const words: EmailWords = {
  sentBy: (host) =>
    host ? atHost("Verstuurd door de agentes.chat-server", "op", host) : "Verstuurd door agentes.chat.",
  fallback: "Werkt de knop niet? Kopieer dit adres naar je browser:",
  help: {
    replyOrApp: ["Vragen? Beantwoord deze e-mail of gebruik ", { b: "Contact opnemen" }, " in de app."],
    app: ["Vragen? Gebruik ", { b: "Contact opnemen" }, " in de app."],
    write: (email) => ["Vragen? Mail naar ", { mail: email }, "."],
  },
  role: { owner: "eigenaar", member: "lid" },
  anAgent: "Een agent",
  someone: "Iemand",
  verify: {
    subject: "Bevestig je e-mailadres voor agentes.chat",
    preheader: "Eén klik om dit adres te bevestigen. De link werkt een uur.",
    headline: "Bevestig je e-mailadres",
    body: "Nog één stap: bevestig dat dit adres van jou is.",
    button: "E-mailadres bevestigen",
    small: "De link werkt een uur. Was jij het niet? Negeer deze e-mail.",
    why: (host) =>
      host
        ? atHost("Je krijgt deze e-mail omdat dit adres is gebruikt om je aan te melden", "bij", host)
        : "Je krijgt deze e-mail omdat dit adres is gebruikt om je aan te melden bij agentes.chat.",
  },
  reset: {
    subject: "Stel je wachtwoord voor agentes.chat opnieuw in",
    preheader: "Kies een nieuw wachtwoord. De link werkt een uur.",
    headline: "Kies een nieuw wachtwoord",
    body: "We kregen een verzoek om het wachtwoord van dit adres opnieuw in te stellen.",
    button: "Nieuw wachtwoord kiezen",
    small: "De link werkt een uur. Was jij het niet? Negeer deze e-mail.",
    why: (host) =>
      host
        ? [
            "Je krijgt deze e-mail omdat iemand heeft gevraagd het wachtwoord van dit adres op ",
            { nobr: host },
            " opnieuw in te stellen.",
          ]
        : "Je krijgt deze e-mail omdat iemand heeft gevraagd het wachtwoord van dit adres op agentes.chat opnieuw in te stellen.",
  },
  invitation: {
    subject: "Je bent uitgenodigd voor een werkruimte op agentes.chat",
    preheader: "Accepteer binnen 7 dagen, met dit e-mailadres.",
    headline: "Je bent uitgenodigd voor een werkruimte",
    body: (inviter, email, org, role) =>
      inviter
        ? [
            { b: inviter },
            `${email ? ` (${email})` : ""} nodigt je uit om lid te worden van `,
            { b: org },
            ` als ${role}.`,
          ]
        : [{ b: org }, ` nodigt je uit als ${role}.`],
    starts: (channels, agents) =>
      sentences(channels && ["Je zit meteen in ", ...channels, "."], agents && ["Je werkt samen met ", ...agents, "."]),
    more: (n) => `nog ${n}`,
    arrive:
      "Als je lid wordt, zoekt je AI de taak die je de meeste tijd kost en stelt een agent voor die dat werk overneemt.",
    noteFrom: (inviter, note) => [{ b: inviter ? `${inviter}: ` : "Hun bericht: " }, `‘${note}’`],
    button: "Uitnodiging accepteren",
    small: "De uitnodiging werkt 7 dagen. Accepteer haar met dit e-mailadres.",
    why: (org) => `Je krijgt deze e-mail omdat iemand bij ${org} dit adres heeft uitgenodigd.`,
    personal: {
      body: (inviter, email) =>
        inviter
          ? [
              { b: inviter },
              `${email ? ` (${email})` : ""} nodigt je uit voor een persoonlijke werkruimte op agentes.chat.`,
            ]
          : "Je bent uitgenodigd voor een persoonlijke werkruimte op agentes.chat.",
      why: () => "Je krijgt deze e-mail omdat iemand dit adres heeft uitgenodigd voor een persoonlijke werkruimte.",
    },
  },
  inviteRequest: {
    subject: "Iemand vraagt om een nieuwe uitnodiging",
    preheader: "De uitnodiging is verlopen. Je kunt een nieuwe sturen.",
    headline: "Iemand vraagt om een nieuwe uitnodiging",
    body: (email, org) =>
      email
        ? [{ b: email }, " opende een verlopen uitnodiging voor ", { b: org }, " en vraagt om een nieuwe."]
        : ["Iemand met een verlopen uitnodigingslink voor ", { b: org }, " vraagt om een nieuwe."],
    next: "Verwacht je deze persoon? Stuur dan een nieuwe uitnodiging.",
    button: "Nieuwe uitnodiging sturen",
    why: (org) => `Je krijgt deze e-mail omdat je deze uitnodiging hebt gemaakt of de leden van ${org} beheert.`,
    personal: {
      body: (email) =>
        email
          ? [{ b: email }, " opende een verlopen uitnodiging voor je werkruimte en vraagt om een nieuwe."]
          : "Iemand met een verlopen uitnodigingslink voor je werkruimte vraagt om een nieuwe.",
      why: () => "Je krijgt deze e-mail omdat je deze uitnodiging hebt gemaakt of bepaalt wie er in je werkruimte zit.",
    },
  },
  calendar: {
    subject: "Je bent uitgenodigd voor een afspraak",
    preheader: (when) => `${when}. Bekijk het in de agenda.`,
    headline: "Je bent uitgenodigd voor een afspraak",
    facts: { event: "Afspraak", when: "Wanneer", org: "Werkruimte", by: "Uitgenodigd door" },
    someone: "Iemand",
    button: "Afspraak bekijken",
    why: (org) => `Je krijgt deze e-mail omdat iemand bij ${org} je heeft uitgenodigd voor een afspraak.`,
    personal: {
      why: () => "Je krijgt deze e-mail omdat iemand in je werkruimte je heeft uitgenodigd voor een afspraak.",
    },
  },
  waitlist: {
    subject: "Bevestig je plek op de wachtlijst van agentes.chat",
    preheader: "Eén klik en je plek is vastgelegd.",
    headline: "Bevestig je plek op de lijst",
    body: (email) =>
      email
        ? ["We kregen een verzoek om ", { b: email }, " op de wachtlijst van agentes.chat te zetten."]
        : "We kregen een verzoek om dit adres op de wachtlijst van agentes.chat te zetten.",
    button: "Mijn e-mailadres bevestigen",
    small: "De link werkt 48 uur. Was jij het niet? Negeer deze e-mail.",
    why: "Je krijgt deze e-mail omdat dit adres is opgegeven voor de wachtlijst van agentes.chat.",
  },
  partnerWaitlist: {
    subject: "We hebben je aanmelding voor het Partnerprogramma ontvangen",
    preheader: "We laten het je weten als de eerste lichting opengaat.",
    headline: "We hebben je aanmelding ontvangen",
    body: "Je staat op de wachtlijst voor het Partnerprogramma van agentes.chat. De eerste lichting is nog niet open en heeft nog geen datum.",
    next: "We bekijken je profiel. Als de eerste lichting opengaat, laten we het je weten via dit adres en WhatsApp.",
    why: "Je krijgt deze e-mail omdat dit adres is opgegeven in een aanmelding voor het Partnerprogramma van agentes.chat. Was jij het niet? Negeer deze e-mail.",
  },
  earlyAccess: {
    subject: "Je uitnodiging voor agentes.chat is er",
    preheader: (days) => `Maak binnen ${days} dagen je account aan, met dit e-mailadres.`,
    headline: "Je toegang staat klaar",
    body: (email) => [{ b: email }, " kan nu een account en een werkruimte aanmaken op agentes.chat."],
    button: "Mijn account aanmaken",
    small: (days) => `De link werkt ${days} dagen, alleen voor dit adres.`,
    why: "Je krijgt deze e-mail omdat dit adres op de wachtlijst van agentes.chat staat of is uitgenodigd voor agentes.chat.",
  },
  earlyAccessAllowed: {
    subject: "Je kunt nu je eigen werkruimte aanmaken",
    preheader: "Log in met het account dat je al hebt en richt hem in.",
    headline: "Maak je eigen werkruimte aan",
    body: (email) => ["Met je account ", { b: email }, " kun je nu je eigen werkruimte aanmaken."],
    button: "Mijn werkruimte aanmaken",
    why: "Je krijgt deze e-mail omdat dit account vroege toegang tot agentes.chat heeft gekregen.",
  },
  budget: {
    subject: {
      warning: "Een agent zit boven 80% van zijn maandbudget",
      exhausted: "Een agent is gestopt: maandbudget bereikt",
    },
    preheader: {
      warning: "Bij 100% stopt hij tot de nieuwe maand begint of de limiet omhooggaat.",
      exhausted: "Hij antwoordt niet tot de nieuwe maand begint of de limiet omhooggaat.",
    },
    headline: { warning: "Een agent zit boven 80% van zijn budget", exhausted: "Een agent heeft zijn budget bereikt" },
    used: (pct, org) => `${pct} van het budget van deze maand gebruikt · ${org}`,
    warning:
      "Bij 100% stopt hij en meldt dat in het kanaal. Een beheerder kan de limiet aanpassen op de pagina van de agent.",
    exhausted: "Hij antwoordt niet tot de nieuwe maand begint, of tot een beheerder de limiet verhoogt.",
    button: "Budget bekijken",
    why: (org) => `Je krijgt deze e-mail omdat je eigenaar bent van deze agent of beheerder van ${org}.`,
    personal: {
      warning: "Bij 100% stopt hij en laat hij het je weten. Je kunt de limiet aanpassen op de pagina van de agent.",
      exhausted:
        "Hij antwoordt niet tot de nieuwe maand begint, of tot je de limiet verhoogt op de pagina van de agent.",
      why: () => "Je krijgt deze e-mail omdat deze agent van jou is.",
    },
  },
  diskFull: {
    subject: { warning: "De schijf van een computer is voor 85% vol", last: "De schijf van een computer is bijna vol" },
    preheader: "Vraag een agent op te ruimen wat niemand meer gebruikt.",
    used: (used, size, computer, org) =>
      `${used} van ${size} in gebruik op ${computer} (${org}). Is hij vol, dan kunnen agents niets meer opslaan.`,
    fills: "Vraag een agent caches en bestanden te verwijderen die niemand gebruikt.",
    bigger: (gb) => `Een ander abonnement heeft ${gb} opslag.`,
    button: "Bekijk wat ruimte inneemt",
    why: (org) => `Je krijgt deze e-mail omdat je eigenaar of admin bent van ${org}.`,
  },
  digest: {
    subject: (n) =>
      plural("nl", n, {
        one: "Er wacht een verzoek op je goedkeuring",
        other: `Er wachten ${n} verzoeken op je goedkeuring`,
      }),
    preheader: "Verzoeken verlopen na 24 uur, en zonder beslissing gebeurt er niets.",
    headline: (n) => plural("nl", n, { one: "Er wacht een verzoek op je", other: `Er wachten ${n} verzoeken op je` }),
    body: (n, org) => [
      "In ",
      { b: org },
      plural("nl", n, {
        one: " vroeg een agent om iets te doen wat alleen een mens kan goedkeuren.",
        other: " vroegen agents om dingen te doen die alleen een mens kan goedkeuren.",
      }),
    ],
    age: (h) => `${h} u geleden`,
    more: (k) => `En nog ${k}.`,
    button: (n) => plural("nl", n, { one: "Verzoek bekijken", other: "Goedkeuringen openen" }),
    why: (org) => `Je krijgt deze e-mail omdat je deze verzoeken in ${org} kunt goedkeuren.`,
    personal: {
      body: (n) =>
        plural("nl", n, {
          one: "Een van je agents vroeg om iets te doen waarvoor je goedkeuring nodig is.",
          other: "Je agents vroegen om dingen te doen waarvoor je goedkeuring nodig is.",
        }),
      why: (_org) => `Je krijgt deze e-mail omdat je deze verzoeken kunt goedkeuren.`,
    },
  },
  ready: {
    subject: "De computer van je agents staat klaar",
    preheader: {
      ai: "Volgende stap: koppel een AI, zodat je agents kunnen denken.",
      task: "Volgende stap: geef je agents een eerste taak.",
      create: "Volgende stap: maak je eerste agent aan.",
    },
    headline: "De computer van je agents staat klaar",
    computer: "De computer van je agents",
    body: (org) => [
      "De computer van ",
      { b: org },
      " staat aan en is ingericht, met een eigen gebruiker voor elke agent.",
    ],
    next: "Volgende stappen",
    steps: {
      ai: [
        "Koppel een AI.",
        "Log in met je Claude- of ChatGPT-abonnement, het codeerabonnement van een andere AI of een API-sleutel. Daarmee denken je agents.",
      ],
      task: ["Geef een eerste taak.", "Roep in #general een agent aan met @ en zeg wat je nodig hebt."],
      watch: ["Kijk hoe ze werken.", "Klik op de pagina van een agent op Openen om zijn computer live te zien."],
      create: ["Maak een agent aan.", "Hij werkt vanaf het begin op deze computer."],
    },
    button: { ai: "AI koppelen", task: "Eerste taak geven", create: "Agent aanmaken" },
    why: (org) => `Je krijgt deze e-mail omdat je eigenaar bent van ${org} op agentes.chat.`,
    personal: {
      body: () => "De computer van je agents staat aan en is ingericht, met een eigen gebruiker voor elke agent.",
      steps: {
        task: ["Geef een eerste taak.", "Open een gesprek met een van je agents en zeg wat je nodig hebt."],
      },
      why: () => "Je krijgt deze e-mail omdat deze werkruimte op agentes.chat van jou is.",
    },
  },
  joinRequest: {
    subject: "Iemand wil lid worden van je werkruimte",
    preheader: "Keur het goed of weiger het. Er gebeurt niets tot je antwoordt.",
    headline: "Er wacht een verzoek om lid te worden",
    body: (org) => ["Diegene opende de uitnodigingslink van ", { b: org }, " en vraagt om lid te worden."],
    outside: (by) => [
      "Diegene werkt voor ",
      { b: by },
      " en vraagt om lid te worden als externe medewerker. Diegene neemt geen plek in je abonnement in.",
    ],
    note: "Keur alleen mensen goed die je verwacht.",
    approve: "Goedkeuren",
    deny: "Weigeren",
    why: (org) => `Je krijgt deze e-mail omdat je eigenaar of beheerder bent van ${org}.`,
    personal: {
      body: () => "Diegene opende de uitnodigingslink van je werkruimte en vraagt om lid te worden.",
      why: () => "Je krijgt deze e-mail omdat jij bepaalt wie er lid wordt van je werkruimte.",
    },
  },
  joinAnswer: {
    someone: "Iemand",
    joined: {
      subject: "Je verzoek om lid te worden is goedgekeurd",
      preheader: "Je bent binnen. Open de werkruimte om te beginnen.",
      headline: "Je bent binnen",
      body: (who, org, role) => [
        `${who} heeft je verzoek goedgekeurd. Je bent lid geworden van `,
        { b: org },
        ` als ${role}.`,
      ],
      button: "Werkruimte openen",
    },
    invited: {
      subject: "Je verzoek om lid te worden is goedgekeurd",
      preheader: "Nog één stap: accepteer de uitnodiging binnen 7 dagen.",
      headline: "Goedgekeurd: nog één stap",
      body: (who, org) => [`${who} heeft je verzoek om lid te worden van `, { b: org }, " goedgekeurd."],
      next: "Accepteer de uitnodiging binnen 7 dagen met dit e-mailadres.",
      button: "Uitnodiging accepteren",
    },
    denied: {
      subject: "Je verzoek om lid te worden is niet goedgekeurd",
      preheader: "Iemand van de werkruimte heeft het bekeken en niet goedgekeurd.",
      headline: "Je verzoek is niet goedgekeurd",
      body: (org) => ["Iemand bij ", { b: org }, " heeft je verzoek bekeken en niet goedgekeurd."],
      reason: (reason) => [{ b: "Hun bericht: " }, `‘${reason}’`],
      small: "Denk je dat het een vergissing is? Vraag iemand daar om je per e-mail uit te nodigen.",
    },
    why: (org) => `Je krijgt deze e-mail omdat dit adres heeft gevraagd om lid te worden van ${org} op agentes.chat.`,
    personal: {
      joined: { body: (who) => `${who} heeft je verzoek goedgekeurd. Je zit nu in de werkruimte.` },
      invited: { body: (who) => `${who} heeft je verzoek om lid te worden van de werkruimte goedgekeurd.` },
      denied: {
        preheader: "Diegene heeft het bekeken en niet goedgekeurd.",
        body: () => "De persoon aan wie je het vroeg, heeft je verzoek bekeken en niet goedgekeurd.",
        small: "Denk je dat het een vergissing is? Vraag diegene om je per e-mail uit te nodigen.",
      },
      why: () =>
        "Je krijgt deze e-mail omdat dit adres heeft gevraagd om lid te worden van een persoonlijke werkruimte op agentes.chat.",
    },
  },
  joinCode: {
    subject: (code) => `${code} is je code voor agentes.chat`,
    preheader: "Typ hem op de pagina om te vragen of je lid mag worden. Hij werkt 10 minuten.",
    headline: "Vragen om mee te doen",
    body: (org) => ["Typ deze code op de pagina om te vragen of je lid mag worden van ", { b: org }, "."],
    small: ["Hij werkt 10 minuten. Was jij het niet? ", { nobr: "Negeer deze e-mail." }],
    why: (org) =>
      `Je krijgt deze e-mail omdat iemand dit adres heeft ingevuld om lid te worden van ${org} op agentes.chat.`,
    personal: {
      body: () => "Typ deze code op de pagina om te vragen of je lid mag worden van deze werkruimte.",
      why: () =>
        "Je krijgt deze e-mail omdat iemand dit adres heeft ingevuld om lid te worden van een persoonlijke werkruimte op agentes.chat.",
    },
  },
  deletionCode: {
    subjectWorkspace: (code) => `${code} is je code om een werkruimte te verwijderen`,
    subjectAccount: (code) => `${code} is je code om je hele account te verwijderen`,
    subjectReset: (code) => `${code} is je code om een werkruimte te resetten`,
    reset: (org) => [
      "Typ deze code om de werkruimte ",
      { b: org },
      " te resetten. Agents, gesprekken, bestanden en geheugen worden meteen en definitief gewist, en hij begint opnieuw als een nieuwe werkruimte.",
    ],
    whyReset: (org) =>
      `Je krijgt deze e-mail omdat vanuit je account is gevraagd om ${org} op agentes.chat te resetten.`,
    preheader: "Typ hem in agentes.chat om te bevestigen. Hij werkt 10 minuten.",
    headline: {
      account: "Je account verwijderen",
      workspace: "Een werkruimte verwijderen",
      reset: "Een werkruimte resetten",
    },
    workspace: (org) => [
      "Typ deze code om de werkruimte ",
      { b: org },
      " te verwijderen. Hij wordt meteen voor iedereen alleen-lezen en 7 dagen later definitief verwijderd.",
    ],
    account: (email) => [
      "Typ deze code om het hele account ",
      { b: email },
      " te verwijderen, niet alleen één werkruimte. Het wordt meteen overal uitgelogd en 7 dagen later definitief verwijderd, en de werkruimtes waar alleen jij in zit gaan mee dicht.",
    ],
    whyWorkspace: (org) =>
      `Je krijgt deze e-mail omdat vanuit je account is gevraagd om ${org} op agentes.chat te verwijderen.`,
    whyAccount: "Je krijgt deze e-mail omdat vanuit je account is gevraagd om het van agentes.chat te verwijderen.",
    personal: {
      workspace: (org) => [
        "Typ deze code om je werkruimte ",
        { b: org },
        " te verwijderen. Hij wordt meteen alleen-lezen en 7 dagen later definitief verwijderd.",
      ],
    },
  },
  signInCode: {
    subject: (code) => `${code} is je code om in te loggen bij agentes.chat`,
    preheader: "Typ hem op de inlogpagina. Hij werkt 10 minuten.",
    headline: "Je inlogcode",
    body: (email) => ["Typ deze code op de inlogpagina om in te loggen op het account ", { b: email }, "."],
    support: (address) => [
      "Hij werkt 10 minuten. Was jij dit niet? Geef hem aan niemand en schrijf naar ",
      { mail: address },
      ".",
    ],
    noSupport:
      "Hij werkt 10 minuten. Was jij dit niet? Geef hem aan niemand en laat het weten aan wie deze server beheert.",
    why: "Je krijgt deze e-mail omdat iemand een code vroeg om in te loggen op je agentes.chat-account.",
  },
  emailChange: {
    code: {
      subject: (code) => `${code} is je code om je e-mailadres te wijzigen`,
      preheader: "Typ hem in agentes.chat om te bevestigen. Hij werkt 10 minuten.",
      headline: "Je e-mailadres wijzigen",
      body: (email, newEmail) => [
        "Typ deze code om het e-mailadres van het account ",
        { b: email },
        " te wijzigen in ",
        { b: newEmail },
        ".",
      ],
      why: "Je krijgt deze e-mail omdat vanuit je account is gevraagd om het e-mailadres op agentes.chat te wijzigen.",
    },
    link: {
      subject: "Bevestig je nieuwe e-mailadres voor agentes.chat",
      preheader: "Eén klik en je logt voortaan in met dit adres. De link werkt een uur.",
      headline: "Bevestig je nieuwe e-mailadres",
      body: "Nog één stap: bevestig dat dit adres van jou is. Daarna logt je account ermee in.",
      button: "Nieuw e-mailadres bevestigen",
      small: "De link werkt een uur. Was jij het niet? Negeer deze e-mail.",
      why: "Je krijgt deze e-mail omdat iemand dit adres wil gebruiken voor een agentes.chat-account.",
    },
    changed: {
      subject: "Het e-mailadres van je agentes.chat-account is gewijzigd",
      preheader: "Was jij het niet? Dan kun je dit adres 7 dagen lang terugzetten.",
      headline: "Je e-mailadres is gewijzigd",
      body: (email, newEmail) => ["Het account ", { b: email }, " logt nu in met ", { b: newEmail }, "."],
      notYou: "Was jij het niet? Druk binnen 7 dagen op de knop.",
      button: "Dit was ik niet",
      why: "Je krijgt deze e-mail omdat dit adres het e-mailadres van een agentes.chat-account was.",
    },
  },
  deleting: {
    subject: (day) => `Een werkruimte waar je in zit wordt op ${day} verwijderd`,
    preheader: "Hij is nu alleen-lezen. Tot dan kan een eigenaar hem nog herstellen.",
    headline: "Een werkruimte wordt verwijderd",
    body: (by, org, day, time) => [
      { b: by },
      " heeft de werkruimte ",
      { b: org },
      ` verwijderd. Hij is nu alleen-lezen en verdwijnt definitief op ${day} om ${time}.`,
    ],
    button: "Werkruimte herstellen",
    member: "Is het een vergissing? Vraag een eigenaar om hem te herstellen.",
    why: (org) => `Je krijgt deze e-mail omdat je in ${org} op agentes.chat zit.`,
    personal: {
      member: "Is het een vergissing? Vraag degene die hem verwijderde om hem te herstellen.",
      why: () => "Je krijgt deze e-mail omdat je in deze werkruimte op agentes.chat zit.",
    },
  },
  restored: {
    subject: "Een werkruimte waar je in zit is terug",
    preheader: "Een eigenaar heeft hem hersteld. Hij werkt weer.",
    headline: "De werkruimte is terug",
    body: (by, org) => [{ b: by }, " heeft ", { b: org }, " hersteld."],
    button: "Werkruimte openen",
    why: (org) => `Je krijgt deze e-mail omdat je in ${org} op agentes.chat zit.`,
    personal: {
      why: () => "Je krijgt deze e-mail omdat je in deze werkruimte op agentes.chat zit.",
    },
  },
  appConnected: {
    subject: "Er is een app gekoppeld aan je agentes.chat-account",
    preheader: "Hij kan in één werkruimte namens jou lezen en taken naar agents sturen.",
    headline: "Er is een app gekoppeld",
    body: (app, org) => [{ b: app }, " heeft nu toegang tot je account in ", { b: org }, "."],
    note: "Heb je hem niet gekoppeld? Ontkoppel hem nu en wijzig je wachtwoord.",
    button: "Gekoppelde apps bekijken",
    why: (org) => `Je krijgt deze e-mail omdat er een app is gekoppeld aan je account in ${org} op agentes.chat.`,
    personal: {
      body: (app) => [{ b: app }, " heeft nu toegang tot je account in je persoonlijke werkruimte."],
      why: () =>
        "Je krijgt deze e-mail omdat er een app is gekoppeld aan je account in je persoonlijke werkruimte op agentes.chat.",
    },
  },
  accountDeleting: {
    subject: (day) => `Je agentes.chat-account wordt op ${day} verwijderd`,
    preheader: "Je hebt 7 dagen om van gedachten te veranderen.",
    headline: "Je account wordt verwijderd",
    body: (email, day, time) => [
      "We verwijderen het account ",
      { b: email },
      ` op ${day} om ${time}. Het is overal uitgelogd en niemand kan je hier bereiken tot je terug bent.`,
    ],
    closes: (count, names) => [
      plural("nl", count, {
        one: "De werkruimte waar alleen jij in zat is nu gesloten en verdwijnt op dezelfde datum: ",
        other: "De werkruimtes waar alleen jij in zat zijn nu gesloten en verdwijnen op dezelfde datum: ",
      }),
      ...names,
      ".",
    ],
    undo: "Toch van gedachten veranderd? Log voor die datum in en druk op Herstellen.",
    button: "Inloggen om te herstellen",
    why: "Je krijgt deze e-mail omdat dit adres een account heeft op agentes.chat.",
  },
  accountDeleted: {
    subject: "Je agentes.chat-account is verwijderd",
    preheader: "Het is overal uitgelogd en kan niet meer inloggen.",
    headline: "Je account is verwijderd",
    body: (email) => ["We hebben het account ", { b: email }, " verwijderd."],
    closes: (count, day, names) => [
      plural("nl", count, {
        one: `De werkruimte waar alleen jij in zat is gesloten en wordt op ${day} definitief verwijderd: `,
        other: `De ${count} werkruimtes waar alleen jij in zat zijn gesloten en worden op ${day} definitief verwijderd: `,
      }),
      ...names,
      ".",
    ],
    support: (address) => ["Was jij het niet? Schrijf naar ", { mail: address }, "."],
    noSupport: "Was jij het niet? Laat het weten aan de mensen die deze server beheren.",
    why: "Je krijgt deze e-mail omdat dit adres een account had op agentes.chat.",
  },
  autonomy: {
    subject: (day, stalls, noise) => `Agents op ${day}: ${stalls} keer vastgelopen, ${noise} runs voor niets`,
    preheader: "Waar agents vastliepen en waar ze voor niets in actie kwamen, vergeleken met de 7 dagen ervoor.",
    headline: (day) => `Vastgelopen en voor niets op ${day}`,
    body: "Elke actieve werkruimte op deze server, over de UTC-dag. Alleen namen en aantallen.",
    stalls: "Vastgelopen",
    noise: "Voor niets",
    metric: {
      mentionNoRun: "Vermeldingen die niemand wekten",
      readOnly: "Runs die alleen konden lezen",
      promiseUnkept: "Gestopt met werk dat nog open stond",
      promiseIgnored: "Nog steeds open na het duwtje",
      handoffUnanswered: "Overdrachten zonder antwoord in 30 min",
      limitStops: "Gestopt door een limiet",
      personUnanswered: "Mensen zonder antwoord in 10 min",
      taskStartFailed: "Taken die bij de start mislukten",
      noiseRuns: "Runs voor niets",
      quietRuns: "Gestopt zonder een woord",
      ackReplies: "Antwoord op een bedankje of een oké",
      idleWakes: "Gewekt zonder iets te doen",
      noiseTokens: "Hun tokens",
      noiseCostNanoUsd: "Hun kosten",
    },
    average: (average) => `gemiddelde over 7 dagen ${average}`,
    topStalls: "Vaakst vastgelopen",
    topNoise: "Meeste runs voor niets, met hun kosten",
    table: (command) => ["De hele tabel: ", command],
    why: "Je krijgt deze e-mail omdat dit adres in OPS_REPORT_EMAIL op deze server staat.",
  },
  accountOpened: {
    subject: (plan) => `Meer mensen kunnen je ${plan}-account gebruiken`,
    preheader: (plan) => `Wat ze ermee doen, gebruikt je ${plan}-abonnement en de limieten ervan.`,
    headline: "Iemand heeft gewijzigd wie je AI-account mag gebruiken",
    body: (by, account, plan) => [
      { b: by },
      ` heeft gewijzigd wie je ${plan}-account `,
      { b: account },
      ` mag gebruiken. Wat ze ermee doen, gebruikt je abonnement en de limieten ervan.`,
    ],
    setting: "Recht",
    use: "Gebruiken in agents",
    reply: "Iedereen antwoorden",
    was: "Eerst",
    now: "Nu",
    everyone: "Iedereen in de workspace",
    admins: "Jij en beheerders",
    onlyYou: "Alleen jij",
    agentOwner: "Alleen de eigenaar van de agent",
    button: "AI-accounts openen",
    why: (org) =>
      `Je krijgt deze e-mail omdat je dit AI-account in ${org} hebt gekoppeld en iemand anders heeft gewijzigd wie het mag gebruiken.`,
    personal: {
      why: () =>
        "Je krijgt deze e-mail omdat je dit AI-account hebt gekoppeld en iemand anders heeft gewijzigd wie het mag gebruiken.",
    },
  },
  planOpened: {
    subject: (plan) => `Meer mensen kunnen met je agent praten via je ${plan}-abonnement`,
    preheader: (plan) => `Hun gesprekken gebruiken je ${plan}-abonnement en de limieten ervan.`,
    headline: "Meer mensen kunnen met je agent praten",
    body: (by, agent, plan) => [
      { b: by },
      " heeft meer mensen met ",
      { b: agent },
      ` laten praten. Hun gesprekken gebruiken je ${plan}-abonnement en de limieten ervan.`,
    ],
    was: "Eerst",
    now: "Nu",
    everyone: "Iedereen in de workspace",
    onlyYou: "Alleen jij",
    you: "Jij",
    button: "Bekijk wie mag praten",
    why: (org) =>
      `Je krijgt deze e-mail omdat een agent van jou in ${org} met je abonnement denkt en iemand anders heeft gewijzigd wie met hem mag praten.`,
    personal: {
      why: () =>
        "Je krijgt deze e-mail omdat een agent van jou met je abonnement denkt en iemand anders heeft gewijzigd wie met hem mag praten.",
    },
  },
  planWaiting: {
    subject: "Je team wacht",
    preheader: "Je werkruimte is klaar. Er is een agentes.chat-abonnement nodig om te beginnen.",
    headline: "Je team wacht",
    body: (agents, channels, routines) => {
      const a = plural("nl", agents, { one: `1 agent`, other: `${agents} agents` });
      const c = plural("nl", channels, { one: `1 kanaal`, other: `${channels} kanalen` });
      const r = plural("nl", routines, { one: `1 routine`, other: `${routines} routines` });
      return routines > 0
        ? `${a}, ${c} en ${r} staan klaar. Er is een agentes.chat-abonnement nodig om te beginnen.`
        : `${a} en ${c} staan klaar. Er is een agentes.chat-abonnement nodig om te beginnen.`;
    },
    button: "agentes.chat-abonnementen bekijken",
    why: (org) => `Je krijgt deze e-mail omdat je ${org} beheert op agentes.chat.`,
    personal: {
      subject: "Je agents wachten",
      headline: "Je agents wachten",
      body: (agents, _channels, routines) => {
        const a = plural("nl", agents, { one: `1 agent`, other: `${agents} agents` });
        const r = plural("nl", routines, { one: `1 routine`, other: `${routines} routines` });
        return `Klaar: ${routines > 0 ? `${a} en ${r}` : a}. Alleen een agentes.chat-abonnement ontbreekt nog.`;
      },
      why: () => "Je krijgt deze e-mail omdat deze werkruimte op agentes.chat van jou is.",
    },
    picked: {
      first: {
        subject: "Je eerste agent staat klaar en wacht op je",
        preheader: "Je AI heeft gevonden waar je begint. Je hoeft alleen nog aan te nemen.",
        headline: "Je eerste agent staat klaar",
        body: (ai, agent, _feminine, role, today) => [
          ai ? `Je ${ai} heeft gevonden waar je begint: ` : "Je AI heeft gevonden waar je begint: ",
          { b: agent },
          ...(role ? [` (${role})`] : []),
          ...(today > 0
            ? [
                plural("nl", today, {
                  one: ", met 1 resultaat klaar voor vandaag",
                  other: `, met ${today} resultaten klaar voor vandaag`,
                }),
              ]
            : []),
          ". Je hoeft alleen nog aan te nemen.",
        ],
        button: "Het team aannemen",
        personal: { subject: "Je eerste agent staat klaar en wacht op je", button: "Je agents aannemen" },
      },
      later: {
        subject: (today) =>
          today > 1
            ? `De eerste ${today} resultaten laten nog op zich wachten`
            : today === 1
              ? "Het eerste resultaat laat nog op zich wachten"
              : "Je eerste agent is nog niet begonnen",
        preheader: "Neem vandaag aan, dan begint het werk vandaag.",
        headline: (today) =>
          today > 1
            ? `De eerste ${today} resultaten laten nog op zich wachten`
            : today === 1
              ? "Het eerste resultaat laat nog op zich wachten"
              : "Je eerste agent is nog niet begonnen",
        body: (agent, _feminine, today, org) =>
          today > 0
            ? ["Wat ", { b: agent }, " op dag één levert bij ", { b: org }, ":"]
            : [{ b: agent }, " wacht nog op het abonnement van ", { b: org }, " om te beginnen."],
        button: "Het team aannemen",
        personal: {
          body: (agent, _feminine, today) =>
            today > 0
              ? ["Wat ", { b: agent }, " op dag één levert:"]
              : [{ b: agent }, " wacht nog op je abonnement om te beginnen."],
          button: "Je agents aannemen",
        },
      },
    },
  },
  githubLinked: {
    subject: "Er is een GitHub-account aan je agentes.chat-account gekoppeld",
    preheader: "Was jij het niet? Je kunt het 7 dagen lang ontkoppelen.",
    headline: "Er is een GitHub-account gekoppeld",
    body: (login, day, time) => [
      "Het GitHub-account ",
      { b: login },
      ` is op ${day} om ${time} aan je account gekoppeld. Reacties ervan op GitHub wekken nu agents namens jou.`,
    ],
    notYou:
      "Was jij het niet? Druk binnen 7 dagen op de knop. Het GitHub-account wordt ontkoppeld en elke sessie van je account wordt afgemeld.",
    button: "Dit was ik niet",
    why: "Je krijgt deze e-mail omdat er een GitHub-account aan je agentes.chat-account is gekoppeld.",
  },
  googleLinked: {
    subject: "Er is een Google-account aan je agentes.chat-account gekoppeld",
    headline: "Er is een Google-account gekoppeld",
    body: (login, day, time) => [
      "Het Google-account ",
      { b: login },
      ` is op ${day} om ${time} aan je account gekoppeld. Lodi herkent je er nu mee in Google Meet. Je kunt er niet mee inloggen op je account.`,
    ],
    notYou:
      "Was jij het niet? Druk binnen 7 dagen op de knop. Het Google-account wordt ontkoppeld en elke sessie van je account wordt afgemeld.",
    why: "Je krijgt deze e-mail omdat er een Google-account aan je agentes.chat-account is gekoppeld.",
  },
  surface: {
    linked: {
      subject: (surface) => `${surface} is gekoppeld aan je agentes.chat-account`,
      preheader: "Je assistent antwoordt je daar nu. Was jij het niet? Ontkoppel het.",
      headline: (surface) => `${surface} is gekoppeld`,
      body: (surface, display, org) => [
        { b: display },
        ` op ${surface} praat nu met je assistent in `,
        { b: org },
        ".",
      ],
      notYou: "Was jij het niet? Ontkoppel het. Berichten van daar bereiken je account dan meteen niet meer.",
      button: "Ontkoppelen",
      why: (surface) => `Je krijgt deze e-mail omdat ${surface} aan je agentes.chat-account is gekoppeld.`,
      picture: "Je assistent, nu ook op je telefoon",
    },
    unlinked: {
      subject: (surface) => `${surface} is ontkoppeld van je agentes.chat-account`,
      preheader: "De identiteit is veranderd. Was jij het? Koppel het opnieuw.",
      headline: (surface) => `${surface} is ontkoppeld`,
      body: (surface, display) => [{ b: display }, ` op ${surface} is ontkoppeld omdat de identiteit is veranderd.`],
      next: "Was jij het? Koppel het opnieuw.",
      button: "Opnieuw koppelen",
      why: (surface) => `Je krijgt deze e-mail omdat ${surface} aan je agentes.chat-account gekoppeld was.`,
      picture: "Je assistent, niet meer op je telefoon",
    },
    request: {
      subject: (surface) => `Iemand vroeg om ${surface} te koppelen aan je agentes.chat-account`,
      preheader: "Bevestig het in de app alleen als je er zojuist zelf om vroeg.",
      headline: (surface) => `${surface} koppelen aan je account?`,
      body: (surface, display) => [{ b: display }, ` op ${surface} vroeg om namens jou met je assistent te praten.`],
      onlyYou: (surface) =>
        `Bevestig alleen als jij dit bent en je nu op ${surface} zit. De chat daar toont twee cijfers. Typ ze in de app om te koppelen.`,
      button: "App openen om te bevestigen",
      small: "Het verzoek werkt 10 minuten, met één poging. Was jij het niet? Negeer deze e-mail.",
      why: (surface) =>
        `Je krijgt deze e-mail omdat iemand op ${surface} vroeg om je agentes.chat-account te koppelen.`,
    },
    shared: {
      subject: (surface) => `Er is nog een account gekoppeld aan je ${surface}`,
      preheader: "Je eigen koppeling werkt zoals voorheen. Was jij het niet? Ontkoppel die van jou.",
      headline: (surface) => `Nog een account op je ${surface}`,
      body: (surface, display) => [
        { b: display },
        ` op ${surface} praat met je assistent en is zojuist ook aan een ander agentes.chat-account gekoppeld. Wie van daaruit schrijft, kiest met welk account er wordt gepraat.`,
      ],
      notYou: "Was jij het niet? Ontkoppel die van jou. Berichten van daar bereiken je account dan meteen niet meer.",
      button: "Mijn koppeling verbreken",
      why: (surface) => `Je krijgt deze e-mail omdat ${surface} aan je agentes.chat-account is gekoppeld.`,
    },
    code: {
      headline: "Je account maken",
      preheader: "Typ hem in de chat om je account te maken. Hij werkt 10 minuten.",
      body: (surface, display) => [
        { b: display },
        ` op ${surface} vroeg om een agentes.chat-account te maken met dit adres. Ben jij dat? Typ deze code dan daar in de chat.`,
      ],
      small: "Hij werkt 10 minuten. Geef hem aan niemand. Was jij het niet? Negeer deze e-mail.",
      why: (surface) =>
        `Je krijgt deze e-mail omdat iemand op ${surface} dit adres heeft ingevuld om een agentes.chat-account te maken.`,
    },
    codeAccount: {
      headline: "Je account koppelen",
      preheader: "Typ hem in de chat om je account te koppelen. Hij werkt 10 minuten.",
      body: (surface, display) => [
        { b: display },
        ` op ${surface} vroeg om namens jou met je assistent te praten. Ben jij dat? Typ deze code dan daar in de chat.`,
      ],
      small: "Hij werkt 10 minuten. Geef hem aan niemand. Was jij het niet? Negeer deze e-mail.",
      why: (surface) =>
        `Je krijgt deze e-mail omdat iemand op ${surface} vroeg om je agentes.chat-account te koppelen.`,
    },
    unavailable: {
      subject: (surface) => `Je assistent kan nog niet met je praten op ${surface}`,
      preheader: "Er is niets gekoppeld. Een beheerder van je werkruimte kan dat veranderen.",
      headline: (surface) => `${surface} is niet gekoppeld`,
      body: (surface, display) => [
        { b: display },
        ` op ${surface} vroeg om namens jou met je assistent te praten. In je werkruimtes staat de assistent niet voor je open, dus er is niets gekoppeld.`,
      ],
      askAdmin:
        "Wil je hem gebruiken? Vraag een beheerder van je werkruimte om de assistent met je te laten praten. Vraag het daarna opnieuw vanuit de chat.",
      button: "agentes.chat openen",
      small: "Was jij het niet? Negeer deze e-mail.",
      why: (surface) =>
        `Je krijgt deze e-mail omdat iemand op ${surface} vroeg om je agentes.chat-account te koppelen.`,
      picture: "Je assistent, nog niet op je telefoon",
    },
  },
  supportReply: {
    subject: "Een antwoord op je hulpvraag",
    preheader: "Over de hulp die je vroeg op agentes.chat.",
    headline: "Een antwoord op je hulpvraag",
    answers: {
      received: "We hebben je vraag ontvangen en kijken ernaar.",
      need_more: "We hebben meer informatie nodig om je te helpen: wat je deed, wat je verwachtte en wat er gebeurde.",
      resolved: "Wat je meldde is opgelost.",
      handed_over: "Een persoon heeft je vraag nu en geeft je antwoord.",
    },
    from: (host, ai) =>
      host
        ? atHost(
            ai
              ? "Een AI-assistent schreef dit antwoord voor de beheerders van de agentes.chat-server"
              : "Beantwoord door de beheerders van de agentes.chat-server",
            "op",
            host,
          )
        : ai
          ? "Een AI-assistent van agentes.chat schreef dit antwoord."
          : "Beantwoord door agentes.chat.",
    reply: (address) => ["Wil je antwoorden? Schrijf naar ", { mail: address }, "."],
    why: "Je krijgt deze e-mail omdat je om hulp vroeg op agentes.chat.",
  },
};
