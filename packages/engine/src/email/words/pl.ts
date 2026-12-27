import { plural } from "@agenteschat/i18n/format";
import { atHost, sentences } from "./en";
import type { EmailWords } from "./index";

/**
 * The emails in pl: whatever is here replaces English, word group by word group (`deepMerge`); write a count's
 * forms with `plural("pl", n, { one, few, many, other })` from `@agenteschat/i18n/format`.
 */
export const words: EmailWords = {
  sentBy: (host) =>
    host ? atHost("Wysłano z serwera agentes.chat pod", "adresem", host) : "Wysłano przez agentes.chat.",
  fallback: "Przycisk nie działa? Skopiuj ten adres do przeglądarki:",
  help: {
    replyOrApp: [
      "Masz pytania? Odpowiedz na tego maila lub użyj opcji ",
      { b: "Skontaktuj się z nami" },
      " w aplikacji.",
    ],
    app: ["Masz pytania? Użyj opcji ", { b: "Skontaktuj się z nami" }, " w aplikacji."],
    write: (email) => ["Masz pytania? Napisz na ", { mail: email }, "."],
  },
  role: { owner: "właściciel", member: "członek" },
  anAgent: "Agent",
  someone: "Ktoś",
  verify: {
    subject: "Potwierdź swój e-mail w agentes.chat",
    preheader: "Jedno kliknięcie, żeby potwierdzić ten adres. Link działa przez godzinę.",
    headline: "Potwierdź swój e-mail",
    body: "Został jeden krok: potwierdź, że ten adres należy do ciebie.",
    button: "Potwierdź e-mail",
    small: "Link działa przez godzinę. Jeśli to nie ty, zignoruj tę wiadomość.",
    why: (host) =>
      host
        ? atHost("Otrzymujesz tę wiadomość, ponieważ ten adres został użyty do założenia konta", "na", host)
        : "Otrzymujesz tę wiadomość, ponieważ ten adres został użyty do założenia konta w agentes.chat.",
  },
  reset: {
    subject: "Zresetuj hasło do agentes.chat",
    preheader: "Ustaw nowe hasło. Link działa przez godzinę.",
    headline: "Ustaw nowe hasło",
    body: "Otrzymaliśmy prośbę o zresetowanie hasła dla tego adresu.",
    button: "Ustaw nowe hasło",
    small: "Link działa przez godzinę. Jeśli to nie ty, zignoruj tę wiadomość.",
    why: (host) =>
      host
        ? atHost("Otrzymujesz tę wiadomość, ponieważ ktoś poprosił o zresetowanie hasła dla tego adresu", "na", host)
        : "Otrzymujesz tę wiadomość, ponieważ ktoś poprosił o zresetowanie hasła dla tego adresu w agentes.chat.",
  },
  invitation: {
    subject: "Masz zaproszenie do przestrzeni roboczej w agentes.chat",
    preheader: "Przyjmij je w ciągu 7 dni, z tego adresu e-mail.",
    headline: "Masz zaproszenie do przestrzeni roboczej",
    body: (inviter, email, org, role) =>
      inviter
        ? [
            { b: inviter },
            `${email ? ` (${email})` : ""} zaprasza cię do przestrzeni roboczej `,
            { b: org },
            ` jako ${role}.`,
          ]
        : ["Możesz dołączyć do ", { b: org }, ` jako ${role}.`],
    starts: (channels, agents, count) =>
      sentences(
        channels && ["Od razu dołączysz do ", ...channels, "."],
        agents && [`${count.agents === 1 ? "Będzie" : "Będą"} z tobą pracować `, ...agents, "."],
      ),
    more: (n) => plural("pl", n, { one: `${n} inny`, few: `${n} inne`, many: `${n} innych`, other: `${n} innych` }),
    arrive:
      "Po dołączeniu twoja AI znajduje zadanie, które zabiera ci najwięcej czasu, i proponuje agenta, który się nim zajmie.",
    noteFrom: (inviter, note) => [{ b: inviter ? `${inviter}: ` : "Wiadomość: " }, `„${note}”`],
    button: "Przyjmij zaproszenie",
    small: "Zaproszenie jest ważne przez 7 dni. Przyjmij je z tego adresu e-mail.",
    why: (org) => `Otrzymujesz tę wiadomość, ponieważ ktoś z przestrzeni roboczej ${org} zaprosił ten adres.`,
    personal: {
      body: (inviter, email) =>
        inviter
          ? [
              { b: inviter },
              `${email ? ` (${email})` : ""} zaprasza cię do swojej osobistej przestrzeni roboczej w agentes.chat.`,
            ]
          : "Masz zaproszenie do osobistej przestrzeni roboczej w agentes.chat.",
      why: () => "Otrzymujesz tę wiadomość, ponieważ ktoś zaprosił ten adres do swojej osobistej przestrzeni roboczej.",
    },
  },
  inviteRequest: {
    subject: "Ktoś prosi o nowe zaproszenie",
    preheader: "Zaproszenie wygasło. Możesz wysłać nowe.",
    headline: "Ktoś prosi o nowe zaproszenie",
    body: (email, org) =>
      email
        ? [
            "Z adresu ",
            { b: email },
            " otwarto wygasłe zaproszenie do przestrzeni roboczej ",
            { b: org },
            " i poproszono o nowe.",
          ]
        : ["Ktoś z wygasłym linkiem z zaproszeniem do przestrzeni roboczej ", { b: org }, " prosi o nowy."],
    next: "Jeśli spodziewasz się tej osoby, wyślij nowe zaproszenie.",
    button: "Wyślij nowe zaproszenie",
    why: (org) =>
      `Otrzymujesz tę wiadomość, ponieważ to zaproszenie pochodzi od ciebie albo zarządzasz członkami przestrzeni roboczej ${org}.`,
    personal: {
      body: (email) =>
        email
          ? [
              "Z adresu ",
              { b: email },
              " otwarto wygasłe zaproszenie do twojej przestrzeni roboczej i poproszono o nowe.",
            ]
          : "Ktoś z wygasłym linkiem z zaproszeniem do twojej przestrzeni roboczej prosi o nowy.",
      why: () =>
        "Otrzymujesz tę wiadomość, ponieważ to zaproszenie pochodzi od ciebie albo decydujesz, kto jest w twojej przestrzeni roboczej.",
    },
  },
  calendar: {
    subject: "Masz zaproszenie na wydarzenie",
    preheader: (when) => `${when}. Zobacz je w kalendarzu.`,
    headline: "Masz zaproszenie na wydarzenie",
    facts: { event: "Wydarzenie", when: "Kiedy", org: "Przestrzeń robocza", by: "Zaprasza" },
    someone: "Ktoś",
    button: "Zobacz wydarzenie",
    why: (org) => `Otrzymujesz tę wiadomość, ponieważ ktoś z przestrzeni roboczej ${org} zaprosił cię na wydarzenie.`,
    personal: {
      why: () => "Otrzymujesz tę wiadomość, ponieważ ktoś z twojej przestrzeni roboczej zaprosił cię na wydarzenie.",
    },
  },
  waitlist: {
    subject: "Potwierdź swoje miejsce na liście oczekujących agentes.chat",
    preheader: "Jedno kliknięcie i twoje miejsce jest zarezerwowane.",
    headline: "Potwierdź swoje miejsce na liście",
    body: (email) =>
      email
        ? ["Otrzymaliśmy prośbę o dopisanie adresu ", { b: email }, " do listy oczekujących agentes.chat."]
        : "Otrzymaliśmy prośbę o dopisanie tego adresu do listy oczekujących agentes.chat.",
    button: "Potwierdź mój e-mail",
    small: "Link działa przez 48 godzin. Jeśli to nie ty, zignoruj tę wiadomość.",
    why: "Otrzymujesz tę wiadomość, ponieważ ten adres został wpisany na listę oczekujących agentes.chat.",
  },
  partnerWaitlist: {
    subject: "Mamy twoje zgłoszenie do Programu Partnerskiego",
    preheader: "Damy znać, gdy ruszy nabór do pierwszej grupy.",
    headline: "Mamy twoje zgłoszenie",
    body: "Jesteś na liście oczekujących Programu Partnerskiego agentes.chat. Nabór do pierwszej grupy jeszcze nie ruszył i nie ma jeszcze daty.",
    next: "Przejrzymy twój profil. Gdy ruszy nabór do pierwszej grupy, damy znać na ten adres i na WhatsAppie.",
    why: "Otrzymujesz tę wiadomość, ponieważ ten adres został podany w zgłoszeniu do Programu Partnerskiego agentes.chat. Jeśli to nie ty, zignoruj tę wiadomość.",
  },
  earlyAccess: {
    subject: "Twoje zaproszenie do agentes.chat już jest",
    preheader: (days) =>
      `Załóż konto w ciągu ${plural("pl", days, { one: `${days} dnia`, few: `${days} dni`, many: `${days} dni`, other: `${days} dnia` })}, z tego adresu e-mail.`,
    headline: "Twój dostęp jest gotowy",
    body: (email) => ["Z adresu ", { b: email }, " możesz już założyć konto i przestrzeń roboczą w agentes.chat."],
    button: "Załóż konto",
    small: (days) =>
      `Link działa przez ${plural("pl", days, { one: `${days} dzień`, few: `${days} dni`, many: `${days} dni`, other: `${days} dnia` })}, tylko dla tego adresu.`,
    why: "Otrzymujesz tę wiadomość, ponieważ ten adres jest na liście oczekujących agentes.chat albo dostał zaproszenie do agentes.chat.",
  },
  earlyAccessAllowed: {
    subject: "Możesz już założyć własną przestrzeń roboczą",
    preheader: "Zaloguj się na konto, które już masz, i ją skonfiguruj.",
    headline: "Załóż własną przestrzeń roboczą",
    body: (email) => ["Na koncie ", { b: email }, " możesz już założyć własną przestrzeń roboczą."],
    button: "Załóż przestrzeń roboczą",
    why: "Otrzymujesz tę wiadomość, ponieważ to konto dostało wczesny dostęp do agentes.chat.",
  },
  budget: {
    subject: {
      warning: "Agent przekroczył 80% miesięcznego budżetu",
      exhausted: "Agent się zatrzymał: miesięczny budżet wyczerpany",
    },
    preheader: {
      warning: "Przy 100% zatrzyma się do początku nowego miesiąca albo do podniesienia limitu.",
      exhausted: "Nie odpowie do początku nowego miesiąca albo do podniesienia limitu.",
    },
    headline: { warning: "Agent przekroczył 80% budżetu", exhausted: "Agent wyczerpał budżet" },
    used: (pct, org) => `Wykorzystano ${pct} budżetu na ten miesiąc · ${org}`,
    warning: "Przy 100% zatrzyma się i napisze o tym na kanale. Administrator może zmienić limit na stronie agenta.",
    exhausted: "Nie odpowie do początku nowego miesiąca albo do czasu, aż administrator podniesie limit.",
    button: "Zobacz budżet",
    why: (org) =>
      `Otrzymujesz tę wiadomość, ponieważ jesteś właścicielem tego agenta albo administratorem przestrzeni roboczej ${org}.`,
    personal: {
      warning: "Przy 100% zatrzyma się i da ci znać. Limit możesz zmienić na stronie agenta.",
      exhausted: "Nie odpowie do początku nowego miesiąca albo do czasu, aż podniesiesz limit na stronie agenta.",
      why: () => "Otrzymujesz tę wiadomość, ponieważ to twój agent.",
    },
  },
  diskFull: {
    subject: { warning: "Dysk komputera jest zapełniony w 85%", last: "Dysk komputera jest prawie pełny" },
    preheader: "Poproś agenta, by usunął to, czego nikt już nie używa.",
    used: (used, size, computer, org) =>
      `${used} z ${size} zajęte na ${computer} (${org}). Gdy się zapełni, agenci nie zapiszą już niczego.`,
    fills: "Poproś agenta, by usunął pamięć podręczną i pliki, których nikt nie używa.",
    bigger: (gb) => `Inny plan ma ${gb} miejsca.`,
    button: "Zobacz, co zajmuje miejsce",
    why: (org) => `Dostajesz ten e-mail, bo jesteś właścicielem lub administratorem ${org}.`,
  },
  digest: {
    subject: (n) =>
      plural("pl", n, {
        one: "Prośba czeka na twoje zatwierdzenie",
        few: `${n} prośby czekają na twoje zatwierdzenie`,
        many: `${n} próśb czeka na twoje zatwierdzenie`,
        other: `${n} prośby czeka na twoje zatwierdzenie`,
      }),
    preheader: "Prośby wygasają po 24 godzinach, a bez decyzji nic się nie wykona.",
    headline: (n) =>
      plural("pl", n, {
        one: "Prośba czeka na ciebie",
        few: `${n} prośby czekają na ciebie`,
        many: `${n} próśb czeka na ciebie`,
        other: `${n} prośby czeka na ciebie`,
      }),
    body: (n, org) => [
      "W przestrzeni roboczej ",
      { b: org },
      plural("pl", n, {
        one: " agent prosi o coś, co może zatwierdzić tylko człowiek.",
        other: " agenci proszą o rzeczy, które może zatwierdzić tylko człowiek.",
      }),
    ],
    age: (h) => `${h} h temu`,
    more: (k) => `I jeszcze ${k}.`,
    button: (n) => plural("pl", n, { one: "Zobacz prośbę", other: "Otwórz zatwierdzenia" }),
    why: (org) => `Otrzymujesz tę wiadomość, ponieważ możesz zatwierdzać te prośby w przestrzeni roboczej ${org}.`,
    personal: {
      body: (n) =>
        plural("pl", n, {
          one: "Jeden z twoich agentów prosi o coś, co wymaga twojego zatwierdzenia.",
          other: "Twoi agenci proszą o rzeczy, które wymagają twojego zatwierdzenia.",
        }),
      why: (_org) => `Otrzymujesz tę wiadomość, ponieważ możesz zatwierdzać te prośby.`,
    },
  },
  ready: {
    subject: "Komputer twoich agentów jest gotowy",
    preheader: {
      ai: "Dalej: połącz AI, żeby agenci mogli myśleć.",
      task: "Dalej: daj agentom pierwsze zadanie.",
      create: "Dalej: utwórz pierwszego agenta.",
    },
    headline: "Komputer twoich agentów jest gotowy",
    computer: "Komputer twoich agentów",
    body: (org) => [
      "Komputer przestrzeni roboczej ",
      { b: org },
      " jest włączony i skonfigurowany, z osobnym użytkownikiem dla każdego agenta.",
    ],
    next: "Następne kroki",
    steps: {
      ai: [
        "Połącz AI.",
        "Zaloguj się kontem z planem Claude lub ChatGPT albo z planem do programowania innego AI, lub podaj klucz API. To dzięki temu agenci myślą.",
      ],
      task: ["Daj pierwsze zadanie.", "Na kanale #general zawołaj agenta przez @ i napisz, czego potrzebujesz."],
      watch: ["Zobacz, jak pracują.", "Na stronie agenta kliknij Otwórz, żeby zobaczyć jego komputer na żywo."],
      create: ["Utwórz agenta.", "Od początku pracuje na tym komputerze."],
    },
    button: { ai: "Połącz AI", task: "Daj pierwsze zadanie", create: "Utwórz agenta" },
    why: (org) => `Otrzymujesz tę wiadomość, ponieważ jesteś właścicielem przestrzeni roboczej ${org} w agentes.chat.`,
    personal: {
      body: () => "Komputer twoich agentów jest włączony i skonfigurowany, z osobnym użytkownikiem dla każdego agenta.",
      steps: {
        task: ["Daj pierwsze zadanie.", "Otwórz rozmowę z jednym ze swoich agentów i napisz, czego potrzebujesz."],
      },
      why: () => "Otrzymujesz tę wiadomość, ponieważ ta przestrzeń robocza w agentes.chat należy do ciebie.",
    },
  },
  joinRequest: {
    subject: "Ktoś prosi o dołączenie do twojej przestrzeni roboczej",
    preheader: "Zatwierdź lub odrzuć. Nic się nie stanie, dopóki nie odpowiesz.",
    headline: "Prośba o dołączenie czeka",
    body: (org) => [
      "Ta osoba otworzyła link z zaproszeniem do przestrzeni roboczej ",
      { b: org },
      " i prosi o dołączenie.",
    ],
    outside: (by) => [
      "Ta osoba pracuje dla ",
      { b: by },
      " i prosi o dołączenie jako współpracownik zewnętrzny. Nie zajmuje miejsca w twoim planie.",
    ],
    note: "Zatwierdzaj tylko osoby, których się spodziewasz.",
    approve: "Zatwierdź",
    deny: "Odrzuć",
    why: (org) =>
      `Otrzymujesz tę wiadomość, ponieważ jesteś właścicielem lub administratorem przestrzeni roboczej ${org}.`,
    personal: {
      body: () => "Ta osoba otworzyła link z zaproszeniem do twojej przestrzeni roboczej i prosi o dołączenie.",
      why: () => "Otrzymujesz tę wiadomość, ponieważ decydujesz, kto dołącza do twojej przestrzeni roboczej.",
    },
  },
  joinAnswer: {
    someone: "Ktoś",
    joined: {
      subject: "Twoja prośba o dołączenie została zatwierdzona",
      preheader: "Jesteś w środku. Otwórz przestrzeń roboczą i zaczynaj.",
      headline: "Jesteś w środku",
      body: (who, org, role) => [
        `${who} zatwierdza twoją prośbę. Jesteś teraz w przestrzeni roboczej `,
        { b: org },
        ` jako ${role}.`,
      ],
      button: "Otwórz przestrzeń roboczą",
    },
    invited: {
      subject: "Twoja prośba o dołączenie została zatwierdzona",
      preheader: "Został jeden krok: przyjmij zaproszenie w ciągu 7 dni.",
      headline: "Zatwierdzono: został jeden krok",
      body: (who, org) => [`${who} zatwierdza twoją prośbę o dołączenie do przestrzeni roboczej `, { b: org }, "."],
      next: "Przyjmij zaproszenie z tego adresu e-mail w ciągu 7 dni.",
      button: "Przyjmij zaproszenie",
    },
    denied: {
      subject: "Twoja prośba o dołączenie nie została zatwierdzona",
      preheader: "Ktoś z przestrzeni roboczej ją przejrzał i nie zatwierdził.",
      headline: "Twoja prośba nie została zatwierdzona",
      body: (org) => ["Ktoś z przestrzeni roboczej ", { b: org }, " przejrzał twoją prośbę i jej nie zatwierdził."],
      reason: (reason) => [{ b: "Wiadomość: " }, `„${reason}”`],
      small: "Jeśli to pomyłka, poproś kogoś z tej przestrzeni roboczej o zaproszenie e-mailem.",
    },
    why: (org) =>
      `Otrzymujesz tę wiadomość, ponieważ z tego adresu poproszono o dołączenie do przestrzeni roboczej ${org} w agentes.chat.`,
    personal: {
      joined: { body: (who) => `${who} zatwierdza twoją prośbę. Jesteś teraz w tej przestrzeni roboczej.` },
      invited: { body: (who) => `${who} zatwierdza twoją prośbę o dołączenie do tej przestrzeni roboczej.` },
      denied: {
        preheader: "Ta osoba ją przejrzała i nie zatwierdziła.",
        body: () => "Osoba, do której trafiła twoja prośba, przejrzała ją i nie zatwierdziła.",
        small: "Jeśli to pomyłka, poproś tę osobę o zaproszenie e-mailem.",
      },
      why: () =>
        "Otrzymujesz tę wiadomość, ponieważ z tego adresu poproszono o dołączenie do osobistej przestrzeni roboczej w agentes.chat.",
    },
  },
  joinCode: {
    subject: (code) => `${code} to twój kod do agentes.chat`,
    preheader: "Wpisz go na stronie, żeby poprosić o dołączenie. Działa przez 10 minut.",
    headline: "Prośba o dołączenie",
    body: (org) => ["Wpisz ten kod na stronie, żeby poprosić o dołączenie do przestrzeni roboczej ", { b: org }, "."],
    small: ["Działa przez 10 minut. Jeśli to nie ty, ", { nobr: "zignoruj tę wiadomość." }],
    why: (org) =>
      `Otrzymujesz tę wiadomość, ponieważ ktoś wpisał ten adres, żeby poprosić o dołączenie do przestrzeni roboczej ${org} w agentes.chat.`,
    personal: {
      body: () => "Wpisz ten kod na stronie, żeby poprosić o dołączenie do tej przestrzeni roboczej.",
      why: () =>
        "Otrzymujesz tę wiadomość, ponieważ ktoś wpisał ten adres, żeby poprosić o dołączenie do osobistej przestrzeni roboczej w agentes.chat.",
    },
  },
  deletionCode: {
    subjectWorkspace: (code) => `${code} to twój kod do usunięcia przestrzeni roboczej`,
    subjectAccount: (code) => `${code} to twój kod do usunięcia całego konta`,
    subjectReset: (code) => `${code} to twój kod do zresetowania przestrzeni roboczej`,
    reset: (org) => [
      "Wpisz ten kod, żeby zresetować przestrzeń roboczą ",
      { b: org },
      ". Jej agenci, rozmowy, pliki i pamięć zostaną od razu usunięte na dobre, a ona zacznie od nowa jak nowa przestrzeń.",
    ],
    whyReset: (org) =>
      `Otrzymujesz tę wiadomość, ponieważ z twojego konta poproszono o zresetowanie ${org} w agentes.chat.`,
    preheader: "Wpisz go w agentes.chat, żeby potwierdzić. Działa przez 10 minut.",
    headline: {
      account: "Usunięcie konta",
      workspace: "Usunięcie przestrzeni roboczej",
      reset: "Reset przestrzeni roboczej",
    },
    workspace: (org) => [
      "Wpisz ten kod, żeby usunąć przestrzeń roboczą ",
      { b: org },
      ". Od razu stanie się dla wszystkich tylko do odczytu, a po 7 dniach zostanie usunięta na dobre.",
    ],
    account: (email) => [
      "Wpisz ten kod, żeby usunąć całe konto ",
      { b: email },
      ", a nie tylko jedną przestrzeń roboczą. Od razu zostanie wylogowane wszędzie i po 7 dniach usunięte na dobre, a razem z nim zamkną się przestrzenie robocze, w których jesteś tylko ty.",
    ],
    whyWorkspace: (org) =>
      `Otrzymujesz tę wiadomość, ponieważ z twojego konta poproszono o usunięcie przestrzeni roboczej ${org} w agentes.chat.`,
    whyAccount: "Otrzymujesz tę wiadomość, ponieważ z twojego konta poproszono o jego usunięcie w agentes.chat.",
    personal: {
      workspace: (org) => [
        "Wpisz ten kod, żeby usunąć swoją przestrzeń roboczą ",
        { b: org },
        ". Od razu stanie się tylko do odczytu, a po 7 dniach zostanie usunięta na dobre.",
      ],
    },
  },
  signInCode: {
    subject: (code) => `${code} to Twój kod do logowania w agentes.chat`,
    preheader: "Wpisz go na stronie logowania. Działa przez 10 minut.",
    headline: "Twój kod do logowania",
    body: (email) => ["Wpisz ten kod na stronie logowania, aby zalogować się na konto ", { b: email }, "."],
    support: (address) => [
      "Działa przez 10 minut. Jeśli to nie Ty, nikomu go nie podawaj i napisz na ",
      { mail: address },
      ".",
    ],
    noSupport:
      "Działa przez 10 minut. Jeśli to nie Ty, nikomu go nie podawaj i daj znać osobom, które prowadzą ten serwer.",
    why: "Dostajesz tę wiadomość, bo ktoś poprosił o kod do logowania na Twoje konto agentes.chat.",
  },
  emailChange: {
    code: {
      subject: (code) => `${code} to twój kod do zmiany adresu e-mail`,
      preheader: "Wpisz go w agentes.chat, żeby potwierdzić. Działa przez 10 minut.",
      headline: "Zmiana adresu e-mail",
      body: (email, newEmail) => [
        "Wpisz ten kod, żeby zmienić adres e-mail konta ",
        { b: email },
        " na ",
        { b: newEmail },
        ".",
      ],
      why: "Otrzymujesz tę wiadomość, ponieważ z twojego konta poproszono o zmianę adresu e-mail w agentes.chat.",
    },
    link: {
      subject: "Potwierdź swój nowy e-mail w agentes.chat",
      preheader: "Jedno kliknięcie i od teraz logujesz się tym adresem. Link działa przez godzinę.",
      headline: "Potwierdź swój nowy e-mail",
      body: "Został jeden krok: potwierdź, że ten adres należy do ciebie. Potem twoje konto będzie się logować tym adresem.",
      button: "Potwierdź nowy e-mail",
      small: "Link działa przez godzinę. Jeśli to nie ty, zignoruj tę wiadomość.",
      why: "Otrzymujesz tę wiadomość, ponieważ ktoś chce użyć tego adresu w koncie agentes.chat.",
    },
    changed: {
      subject: "Adres e-mail twojego konta agentes.chat się zmienił",
      preheader: "Jeśli to nie ty, przez 7 dni możesz przywrócić ten adres.",
      headline: "Twój adres e-mail się zmienił",
      body: (email, newEmail) => ["Konto ", { b: email }, " loguje się teraz adresem ", { b: newEmail }, "."],
      notYou: "To nie ty? Naciśnij przycisk w ciągu 7 dni.",
      button: "To nie ja",
      why: "Otrzymujesz tę wiadomość, ponieważ ten adres był adresem e-mail konta agentes.chat.",
    },
  },
  deleting: {
    subject: (day) => `Przestrzeń robocza, w której jesteś, zostanie usunięta ${day}`,
    preheader: "Jest już tylko do odczytu. Do tego czasu właściciel może ją jeszcze przywrócić.",
    headline: "Przestrzeń robocza jest usuwana",
    body: (by, org, day, time) => [
      { b: by },
      " usuwa przestrzeń roboczą ",
      { b: org },
      `. Jest już tylko do odczytu i zniknie na dobre ${day} o ${time}.`,
    ],
    button: "Przywróć przestrzeń roboczą",
    member: "Jeśli to pomyłka, poproś właściciela o jej przywrócenie.",
    why: (org) => `Otrzymujesz tę wiadomość, ponieważ jesteś w przestrzeni roboczej ${org} w agentes.chat.`,
    personal: {
      member: "Jeśli to pomyłka, poproś osobę, która ją usunęła, o jej przywrócenie.",
      why: () => "Otrzymujesz tę wiadomość, ponieważ jesteś w tej przestrzeni roboczej w agentes.chat.",
    },
  },
  restored: {
    subject: "Przestrzeń robocza, w której jesteś, wróciła",
    preheader: "Właściciel ją przywrócił. Znów działa.",
    headline: "Przestrzeń robocza wróciła",
    body: (by, org) => [{ b: by }, " przywraca przestrzeń roboczą ", { b: org }, "."],
    button: "Otwórz przestrzeń roboczą",
    why: (org) => `Otrzymujesz tę wiadomość, ponieważ jesteś w przestrzeni roboczej ${org} w agentes.chat.`,
    personal: {
      why: () => "Otrzymujesz tę wiadomość, ponieważ jesteś w tej przestrzeni roboczej w agentes.chat.",
    },
  },
  appConnected: {
    subject: "Do twojego konta agentes.chat podłączono aplikację",
    preheader: "Może czytać i wysyłać zadania agentom w twoim imieniu w jednej przestrzeni roboczej.",
    headline: "Podłączono aplikację",
    body: (app, org) => [{ b: app }, " ma teraz dostęp do twojego konta w przestrzeni roboczej ", { b: org }, "."],
    note: "To nie ty? Odłącz ją teraz i zmień hasło.",
    button: "Zobacz podłączone aplikacje",
    why: (org) =>
      `Otrzymujesz tę wiadomość, ponieważ do twojego konta w przestrzeni roboczej ${org} w agentes.chat podłączono aplikację.`,
    personal: {
      body: (app) => [{ b: app }, " ma teraz dostęp do twojego konta w twojej osobistej przestrzeni roboczej."],
      why: () =>
        "Otrzymujesz tę wiadomość, ponieważ do twojego konta w twojej osobistej przestrzeni roboczej w agentes.chat podłączono aplikację.",
    },
  },
  accountDeleting: {
    subject: (day) => `Twoje konto agentes.chat zostanie usunięte ${day}`,
    preheader: "Masz 7 dni, żeby zmienić zdanie.",
    headline: "Twoje konto jest usuwane",
    body: (email, day, time) => [
      "Usuniemy konto ",
      { b: email },
      ` ${day} o ${time}. Zostało wylogowane wszędzie i nikt nie może się tu z tobą skontaktować, dopóki nie wrócisz.`,
    ],
    closes: (count, names) => [
      plural("pl", count, {
        one: "Przestrzeń robocza, w której nie było nikogo poza tobą, właśnie się zamknęła i zniknie tego samego dnia: ",
        other:
          "Przestrzenie robocze, w których nie było nikogo poza tobą, właśnie się zamknęły i znikną tego samego dnia: ",
      }),
      ...names,
      ".",
    ],
    undo: "Zmieniasz zdanie? Zaloguj się przed tą datą i naciśnij Przywróć.",
    button: "Zaloguj się, aby przywrócić",
    why: "Otrzymujesz tę wiadomość, ponieważ ten adres ma konto w agentes.chat.",
  },
  accountDeleted: {
    subject: "Twoje konto agentes.chat zostało usunięte",
    preheader: "Zostało wylogowane wszędzie i nie da się już na nie zalogować.",
    headline: "Twoje konto zostało usunięte",
    body: (email) => ["Usunęliśmy konto ", { b: email }, "."],
    closes: (count, day, names) => [
      plural("pl", count, {
        one: `Przestrzeń robocza, w której nie było nikogo poza tobą, jest zamknięta i zostanie usunięta na dobre ${day}: `,
        other: `Przestrzenie robocze, w których nie było nikogo poza tobą, są zamknięte i zostaną usunięte na dobre ${day}: `,
      }),
      ...names,
      ".",
    ],
    support: (address) => ["Jeśli to nie ty, napisz na ", { mail: address }, "."],
    noSupport: "Jeśli to nie ty, daj znać osobom, które prowadzą ten serwer.",
    why: "Otrzymujesz tę wiadomość, ponieważ ten adres miał konto w agentes.chat.",
  },
  autonomy: {
    subject: (day, stalls, noise) => `Agenci ${day}: zastoje ${stalls}, uruchomienia na próżno ${noise}`,
    preheader: "Gdzie agenci utknęli i gdzie działali na próżno, w porównaniu z 7 poprzednimi dniami.",
    headline: (day) => `Zastoje i szum ${day}`,
    body: "Każda aktywna przestrzeń robocza na tym serwerze, w dobie UTC. Tylko nazwy i liczby.",
    stalls: "Zastoje",
    noise: "Szum",
    metric: {
      mentionNoRun: "Wzmianki, które nikogo nie obudziły",
      readOnly: "Uruchomienia tylko do odczytu",
      promiseUnkept: "Zakończone z niedokończoną pracą",
      promiseIgnored: "Nadal niedokończone po przypomnieniu",
      handoffUnanswered: "Przekazania bez odpowiedzi w 30 min",
      limitStops: "Zatrzymane przez limit",
      personUnanswered: "Osoby bez odpowiedzi w 10 min",
      taskStartFailed: "Zadania nieudane na starcie",
      noiseRuns: "Uruchomienia na próżno",
      quietRuns: "Zakończone bez słowa",
      ackReplies: "Odpowiedzi na „dzięki” albo „ok”",
      idleWakes: "Wybudzone bez niczego do zrobienia",
      noiseTokens: "Ich tokeny",
      noiseCostNanoUsd: "Ich koszt",
    },
    average: (average) => `średnia z 7 dni ${average}`,
    topStalls: "Najwięcej zastojów",
    topNoise: "Najwięcej uruchomień na próżno, z kosztem",
    table: (command) => ["Cała tabela: ", command],
    why: "Otrzymujesz tę wiadomość, ponieważ ten adres jest w OPS_REPORT_EMAIL na tym serwerze.",
  },
  accountOpened: {
    subject: (plan) => `Więcej osób może korzystać z twojego konta ${plan}`,
    preheader: (plan) => `To, co z nim robią, korzysta z twojego planu ${plan} i jego limitów.`,
    headline: "Ktoś zmienił, kto może korzystać z twojego konta AI",
    body: (by, account, plan) => [
      { b: by },
      ` zmienił(a), kto może korzystać z twojego konta ${plan} `,
      { b: account },
      `. To, co z nim robią, korzysta z twojego planu i jego limitów.`,
    ],
    setting: "Uprawnienie",
    use: "Używanie w agentach",
    reply: "Odpowiadanie wszystkim",
    was: "Wcześniej",
    now: "Teraz",
    everyone: "Wszyscy w workspace",
    admins: "Ty i administratorzy",
    onlyYou: "Tylko ty",
    agentOwner: "Tylko właściciel agenta",
    button: "Otwórz konta AI",
    why: (org) =>
      `Otrzymujesz tę wiadomość, ponieważ połączyłeś(-aś) to konto AI w ${org}, a ktoś inny zmienił, kto może z niego korzystać.`,
    personal: {
      why: () =>
        "Otrzymujesz tę wiadomość, ponieważ połączyłeś(-aś) to konto AI, a ktoś inny zmienił, kto może z niego korzystać.",
    },
  },
  planOpened: {
    subject: (plan) => `Więcej osób może rozmawiać z twoim agentem w ramach twojego planu ${plan}`,
    preheader: (plan) => `Ich rozmowy korzystają z twojego planu ${plan} i jego limitów.`,
    headline: "Więcej osób może rozmawiać z twoim agentem",
    body: (by, agent, plan) => [
      { b: by },
      " pozwolił(a) większej liczbie osób rozmawiać z ",
      { b: agent },
      `. Ich rozmowy korzystają z twojego planu ${plan} i jego limitów.`,
    ],
    was: "Wcześniej",
    now: "Teraz",
    everyone: "Wszyscy w workspace",
    onlyYou: "Tylko ty",
    you: "Ty",
    button: "Zobacz, kto może rozmawiać",
    why: (org) =>
      `Otrzymujesz tę wiadomość, ponieważ twój agent w ${org} myśli w ramach twojego planu, a ktoś inny zmienił, kto może z nim rozmawiać.`,
    personal: {
      why: () =>
        "Otrzymujesz tę wiadomość, ponieważ twój agent myśli w ramach twojego planu, a ktoś inny zmienił, kto może z nim rozmawiać.",
    },
  },
  planWaiting: {
    subject: "Twój zespół czeka",
    preheader: "Twoja przestrzeń robocza jest gotowa. Do startu potrzebny jest plan agentes.chat.",
    headline: "Twój zespół czeka",
    body: (agents, channels, routines) => {
      const a = plural("pl", agents, {
        one: `1 agent`,
        few: `${agents} agenci`,
        many: `${agents} agentów`,
        other: `${agents} agenta`,
      });
      const c = plural("pl", channels, {
        one: `1 kanał`,
        few: `${channels} kanały`,
        many: `${channels} kanałów`,
        other: `${channels} kanału`,
      });
      const r = plural("pl", routines, {
        one: `1 rutyna`,
        few: `${routines} rutyny`,
        many: `${routines} rutyn`,
        other: `${routines} rutyny`,
      });
      return routines > 0
        ? `Gotowe: ${a}, ${c} i ${r}. Do startu potrzebny jest plan agentes.chat.`
        : `Gotowe: ${a} i ${c}. Do startu potrzebny jest plan agentes.chat.`;
    },
    button: "Zobacz plany agentes.chat",
    why: (org) => `Ten e-mail przyszedł, bo prowadzisz ${org} w agentes.chat.`,
    personal: {
      subject: "Twoi agenci czekają",
      headline: "Twoi agenci czekają",
      body: (agents, _channels, routines) => {
        const a = plural("pl", agents, {
          one: `1 agent`,
          few: `${agents} agenci`,
          many: `${agents} agentów`,
          other: `${agents} agenta`,
        });
        const r = plural("pl", routines, {
          one: `1 rutyna`,
          few: `${routines} rutyny`,
          many: `${routines} rutyn`,
          other: `${routines} rutyny`,
        });
        return `Gotowe: ${routines > 0 ? `${a} i ${r}` : a}. Brakuje tylko planu agentes.chat.`;
      },
      why: () => "Ten e-mail przyszedł, bo ta przestrzeń robocza w agentes.chat należy do ciebie.",
    },
    picked: {
      first: {
        subject: "Twój pierwszy agent jest gotowy i czeka na ciebie",
        preheader: "Twoja AI znalazła, od czego zacząć. Zostało tylko zatrudnić.",
        headline: "Twój pierwszy agent jest gotowy",
        body: (ai, agent, _feminine, role, today) => [
          ai ? `Twój ${ai} znalazł, od czego zacząć: ` : "Twoja AI znalazła, od czego zacząć: ",
          { b: agent },
          ...(role ? [` (${role})`] : []),
          ...(today > 0
            ? [
                plural("pl", today, {
                  one: ", z 1 wynikiem gotowym na dziś",
                  few: `, z ${today} wynikami gotowymi na dziś`,
                  many: `, z ${today} wynikami gotowymi na dziś`,
                  other: `, z ${today} wynikami gotowymi na dziś`,
                }),
              ]
            : []),
          ". Zostało tylko zatrudnić.",
        ],
        button: "Zatrudnij zespół",
        personal: { subject: "Twój pierwszy agent jest gotowy i czeka na ciebie", button: "Zatrudnij swoich agentów" },
      },
      later: {
        subject: (today) =>
          today > 1
            ? plural("pl", today, {
                one: `Pierwszy ${today} wynik jeszcze nie ruszył`,
                few: `Pierwsze ${today} wyniki jeszcze nie ruszyły`,
                many: `Pierwszych ${today} wyników jeszcze nie ruszyło`,
                other: `Pierwszych ${today} wyników jeszcze nie ruszyło`,
              })
            : today === 1
              ? "Pierwszy wynik jeszcze nie ruszył"
              : "Twój pierwszy agent jeszcze nie zaczął",
        preheader: "Zatrudnij dziś, a praca ruszy dziś.",
        headline: (today) =>
          today > 1
            ? plural("pl", today, {
                one: `Pierwszy ${today} wynik jeszcze nie ruszył`,
                few: `Pierwsze ${today} wyniki jeszcze nie ruszyły`,
                many: `Pierwszych ${today} wyników jeszcze nie ruszyło`,
                other: `Pierwszych ${today} wyników jeszcze nie ruszyło`,
              })
            : today === 1
              ? "Pierwszy wynik jeszcze nie ruszył"
              : "Twój pierwszy agent jeszcze nie zaczął",
        body: (agent, _feminine, today, org) =>
          today > 0
            ? ["Co ", { b: agent }, " dostarczy pierwszego dnia w ", { b: org }, ":"]
            : [{ b: agent }, " wciąż czeka na plan dla ", { b: org }, ", żeby zacząć."],
        button: "Zatrudnij zespół",
        personal: {
          body: (agent, _feminine, today) =>
            today > 0
              ? ["Co ", { b: agent }, " dostarczy pierwszego dnia:"]
              : [{ b: agent }, " wciąż czeka na twój plan, żeby zacząć."],
          button: "Zatrudnij swoich agentów",
        },
      },
    },
  },
  githubLinked: {
    subject: "Do twojego konta agentes.chat połączono konto GitHub",
    preheader: "Jeśli to nie ty, możesz je odłączyć przez 7 dni.",
    headline: "Połączono konto GitHub",
    body: (login, day, time) => [
      "Konto GitHub ",
      { b: login },
      ` zostało połączone z twoim kontem ${day} o ${time}. Jego komentarze na GitHubie budzą teraz agentów w twoim imieniu.`,
    ],
    notYou:
      "To nie ty? Naciśnij przycisk w ciągu 7 dni. Konto GitHub zostanie odłączone, a każda sesja twojego konta wylogowana.",
    button: "To nie ja",
    why: "Otrzymujesz tę wiadomość, ponieważ do twojego konta agentes.chat połączono konto GitHub.",
  },
  googleLinked: {
    subject: "Z twoim kontem agentes.chat połączono konto Google",
    headline: "Połączono konto Google",
    body: (login, day, time) => [
      "Konto Google ",
      { b: login },
      ` zostało połączone z twoim kontem ${day} o ${time}. Lodi rozpoznaje cię teraz po nim w Google Meet. Nie można się nim zalogować na twoje konto.`,
    ],
    notYou:
      "To nie ty? Naciśnij przycisk w ciągu 7 dni. Konto Google zostanie odłączone, a każda sesja twojego konta wylogowana.",
    why: "Otrzymujesz tę wiadomość, ponieważ z twoim kontem agentes.chat połączono konto Google.",
  },
  surface: {
    linked: {
      subject: (surface) => `${surface} połączono z Twoim kontem agentes.chat`,
      preheader: "Twój asystent odpowiada Ci teraz tam. Jeśli to nie Ty, odłącz to.",
      headline: (surface) => `${surface} połączono`,
      body: (surface, display, org) => [
        { b: display },
        ` w ${surface} rozmawia teraz z Twoim asystentem w `,
        { b: org },
        ".",
      ],
      notYou: "To nie Ty? Odłącz to. Wiadomości stamtąd od razu przestaną trafiać na Twoje konto.",
      button: "Odłącz",
      why: (surface) => `Otrzymujesz tego e-maila, bo ${surface} połączono z Twoim kontem agentes.chat.`,
      picture: "Twój asystent, teraz także w telefonie",
    },
    unlinked: {
      subject: (surface) => `${surface} odłączono od Twojego konta agentes.chat`,
      preheader: "Tożsamość się zmieniła. Jeśli to ty, połącz ponownie.",
      headline: (surface) => `${surface} odłączono`,
      body: (surface, display) => [{ b: display }, ` w ${surface} odłączono, bo zmieniła się tożsamość.`],
      next: "Jeśli to ty, połącz ponownie.",
      button: "Połącz ponownie",
      why: (surface) => `Otrzymujesz tego e-maila, bo ${surface} było połączone z Twoim kontem agentes.chat.`,
      picture: "Twój asystent, już nie w telefonie",
    },
    request: {
      subject: (surface) => `Ktoś poprosił o połączenie ${surface} z Twoim kontem agentes.chat`,
      preheader: "Potwierdź w aplikacji tylko wtedy, gdy ta prośba przed chwilą wyszła od Ciebie.",
      headline: (surface) => `Połączyć ${surface} z Twoim kontem?`,
      body: (surface, display) => [{ b: display }, ` w ${surface} prosi o rozmowę z Twoim asystentem w Twoim imieniu.`],
      onlyYou: (surface) =>
        `Potwierdź tylko wtedy, gdy to Ty i masz teraz otwarty ${surface}. Czat pokazuje tam dwie cyfry. Wpisz je w aplikacji, aby połączyć.`,
      button: "Otwórz aplikację i potwierdź",
      small: "Prośba jest ważna 10 minut i daje jedną próbę. Jeśli to nie Ty, zignoruj tego e-maila.",
      why: (surface) =>
        `Ten e-mail trafił do Ciebie, bo ktoś w ${surface} poprosił o połączenie Twojego konta agentes.chat.`,
    },
    shared: {
      subject: (surface) => `Z Twoim ${surface} połączono kolejne konto`,
      preheader: "Twoje połączenie działa jak dotąd. Jeśli to nie Ty, odłącz swoje.",
      headline: (surface) => `Kolejne konto w Twoim ${surface}`,
      body: (surface, display) => [
        { b: display },
        ` w ${surface} rozmawia z Twoim asystentem. Przed chwilą tego nadawcę połączono też z innym kontem agentes.chat. Kto pisze stamtąd, wybiera, z którym kontem rozmawia.`,
      ],
      notYou: "To nie Ty? Odłącz swoje. Wiadomości stamtąd od razu przestaną trafiać na Twoje konto.",
      button: "Odłącz moje",
      why: (surface) => `Otrzymujesz tego e-maila, bo ${surface} połączono z Twoim kontem agentes.chat.`,
    },
    code: {
      headline: "Utworzenie konta",
      preheader: "Wpisz go na czacie, aby utworzyć konto. Działa przez 10 minut.",
      body: (surface, display) => [
        { b: display },
        ` w ${surface} prosi o utworzenie konta agentes.chat z tym adresem. Jeśli to Ty, wpisz ten kod w tamtym czacie.`,
      ],
      small: "Działa przez 10 minut. Nie podawaj go nikomu. Jeśli to nie ty, zignoruj tę wiadomość.",
      why: (surface) =>
        `Ten e-mail trafił do Ciebie, bo ktoś w ${surface} wpisał ten adres, aby utworzyć konto agentes.chat.`,
    },
    codeAccount: {
      headline: "Połączenie konta",
      preheader: "Wpisz go na czacie, aby połączyć konto. Działa przez 10 minut.",
      body: (surface, display) => [
        { b: display },
        ` w ${surface} prosi o rozmowę z Twoim asystentem w Twoim imieniu. Jeśli to Ty, wpisz ten kod w tamtym czacie.`,
      ],
      small: "Działa przez 10 minut. Nie podawaj go nikomu. Jeśli to nie ty, zignoruj tę wiadomość.",
      why: (surface) =>
        `Ten e-mail trafił do Ciebie, bo ktoś w ${surface} poprosił o połączenie Twojego konta agentes.chat.`,
    },
    unavailable: {
      subject: (surface) => `Twój asystent nie może jeszcze rozmawiać z Tobą w ${surface}`,
      preheader: "Nic nie zostało połączone. Administrator Twojej przestrzeni roboczej może to zmienić.",
      headline: (surface) => `${surface} nie został połączony`,
      body: (surface, display) => [
        { b: display },
        ` w ${surface} prosi o rozmowę z Twoim asystentem w Twoim imieniu. W Twoich przestrzeniach roboczych asystent nie jest dla Ciebie otwarty, więc nic nie zostało połączone.`,
      ],
      askAdmin:
        "Aby z niego korzystać, poproś administratora swojej przestrzeni roboczej, żeby pozwolił asystentowi rozmawiać z Tobą. Potem poproś ponownie z czatu.",
      button: "Otwórz agentes.chat",
      small: "Jeśli to nie Ty, zignoruj tego e-maila.",
      why: (surface) =>
        `Ten e-mail trafił do Ciebie, bo ktoś w ${surface} poprosił o połączenie Twojego konta agentes.chat.`,
      picture: "Twój asystent, jeszcze nie w Twoim telefonie",
    },
  },
  supportReply: {
    subject: "Odpowiedź na twoją prośbę o pomoc",
    preheader: "W sprawie twojej prośby o pomoc w agentes.chat.",
    headline: "Odpowiedź na twoją prośbę o pomoc",
    answers: {
      received: "Dostaliśmy twoją prośbę i już się nią zajmujemy.",
      need_more: "Żeby pomóc, musimy wiedzieć więcej: jakie były twoje kroki, jaki miał być wynik i co się stało.",
      resolved: "Zgłoszony problem został naprawiony.",
      handed_over: "Twoją prośbą zajmuje się teraz człowiek, który ci odpowie.",
    },
    from: (host, ai) =>
      host
        ? atHost(
            ai
              ? "Tę odpowiedź napisał asystent AI dla osób, które prowadzą serwer agentes.chat pod"
              : "Odpowiedź od osób, które prowadzą serwer agentes.chat pod",
            "adresem",
            host,
          )
        : ai
          ? "Tę odpowiedź napisał asystent AI z agentes.chat."
          : "Odpowiedź od agentes.chat.",
    reply: (address) => ["Aby odpowiedzieć, napisz na ", { mail: address }, "."],
    why: "Otrzymujesz tę wiadomość w odpowiedzi na twoją prośbę o pomoc w agentes.chat.",
  },
};
