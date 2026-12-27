import type { HelpSlug } from "./index";
import { packageGuide } from "./package-guide";
import type { HelpDocument } from "./types";

/** The help pages in nl: a page not here shows in English. */
export const helpNl: Partial<Record<HelpSlug, HelpDocument>> = {
  "run-on-your-computer": {
    title: "agentes.chat op je eigen computer draaien",
    summary:
      "De agentes.chat-app kan ook agentes.chat zelf draaien, op een Mac, een pc of een Linux-computer, voor jou of een klein team.",
    sections: [
      {
        id: "download",
        heading: "Download de app",
        blocks: [
          "[Download de agentes.chat-app](/download) voor je Mac, pc of Linux-computer en open hem. Kies **Op je eigen server**, druk op **Verder met mijn server** en dan op **agentes.chat draaien op deze computer**.",
        ],
      },
      {
        id: "how",
        heading: "Hoe het draait",
        blocks: [
          "Het draait in de app, met een eigen ingebouwde database, en bewaart alles in één map op deze computer: `.agentes` in je thuismap. Verder hoef je niets te installeren: geen Docker, geen database om in te richten.",
          "Het start met de app en stopt als je de app afsluit. Afsluiten vraagt eerst om bevestiging, want niemand kan agentes.chat gebruiken tot de app weer opent. Wil je het even stoppen zonder de app af te sluiten, klik dan op het agentes.chat-icoon bij de klok en kies **Stoppen** in het **⋯**-menu van de kaart.",
        ],
      },
      {
        id: "who",
        heading: "Voor wie het is",
        blocks: [
          "Voor jou of een klein team. Een Mac mini, een reserve-pc of een laptop die aan blijft, is een goed thuis: stel hem in zoals in [Aan laten staan](#keep-on). Op een Mac of een pc draai je agentes.chat met de app, zonder Docker.",
          "Voor een groter team, zie [Welke opzet je kiest](/help/install-on-a-server#choose). Je gegevens kunnen later naar een server verhuizen.",
        ],
      },
      {
        id: "keep-on",
        heading: "Aan laten staan",
        blocks: [
          "Op een computer die anderen gebruiken, stel je dit één keer in. **Altijd klaar**, in **Instellingen\u00a0›\u00a0Deze computer\u00a0›\u00a0Overzicht**, laat zien wat er nog ontbreekt, elk met de ene knop die het oplost:",
          {
            list: [
              "**Openen bij inloggen** gaat na de installatie vanzelf aan.",
              "Zet op een Mac **Automatisch inloggen** aan in **Systeeminstellingen › Gebruikers en groepen**, zodat de app na een herstart opent. FileVault zet automatisch inloggen uit.",
              "Zet op een Mac **Start automatisch op na een stroomstoring** aan in **Systeeminstellingen › Energie**.",
              "Een Mac blijft wakker zolang de server draait en **Bereik het vanaf je telefoon en je teamgenoten** aanstaat. Zet op Windows en Linux de slaapstand uit in de energie-instellingen van het systeem.",
            ],
          },
        ],
      },
      {
        id: "agents",
        heading: "Je agents werken hier ook",
        blocks: [
          "Je agents werken ook op deze computer, in hun eigen mappen, met een browser, en met Claude Code of Codex als die hier zijn geïnstalleerd.",
          "Agents draaien hier onder jouw naam. **Opdrachten** staan standaard aan, en daarmee kunnen de agents van elke werkruimte die deze computer gebruikt bij alles op deze computer, ook bij de gegevens van de server. Zet ze uit in **Instellingen\u00a0›\u00a0Deze computer\u00a0›\u00a0Mappen en tools**. Zie [Waar agents bij kunnen](/help/computers#reach).",
        ],
      },
      {
        id: "another-workspace",
        heading: "Leen hem ook uit aan een andere werkruimte",
        blocks: [
          "De werkruimtes van de server die je hier draait, gebruiken deze computer vanzelf. Wil je dat een werkruimte ergens anders hem ook gebruikt, zoals een op agentes.chat Cloud, druk dan op **Werkruimte toevoegen** onderaan **Wie deze computer gebruikt**, in **Instellingen\u00a0›\u00a0Deze computer\u00a0›\u00a0Overzicht**, of op **Een server toevoegen** in **Instellingen\u00a0›\u00a0Deze computer\u00a0›\u00a0App-instellingen**. Meld je aan bij die werkruimte en druk op **Toestaan** als de app het vraagt.",
          "Elke werkruimte krijgt hier eigen agents en mappen. Ook daar staan **Opdrachten** standaard aan. Zet ze uit in de vraag van de app voordat je op **Toestaan** drukt, of later in **Instellingen\u00a0›\u00a0Deze computer\u00a0›\u00a0Mappen en tools**, waar elke werkruimte een eigen schakelaar heeft en de app het eerst vraagt voordat er een weer aangaat.",
        ],
      },
      {
        id: "reach",
        heading: "Vanaf je telefoon en voor je team",
        blocks: [
          "**Bereik het vanaf je telefoon en je teamgenoten** zet agentes.chat op Tailscale, een privénetwerk voor je apparaten: je telefoon en de mensen die je uitnodigt doen mee, en verder kan niemand agentes.chat bereiken. Tailscale is gratis: https://tailscale.com/download. Staat het uit, dan werkt agentes.chat alleen op deze computer.",
          "Deelt deze computer al iets anders op poort 443 van Tailscale, dan neemt agentes.chat 8443, en eindigt het adres op `:8443`.",
        ],
      },
      {
        id: "password",
        heading: "Inloggen vanaf andere apparaten",
        blocks: [
          "De eigenaar begint zonder wachtwoord: de app logt je in op deze computer. Om in te loggen vanuit een browser op een andere computer, stel je er een in bij **Instellingen\u00a0›\u00a0Je account**. Tot je dat doet, meldt **Instellingen\u00a0›\u00a0Deze computer\u00a0›\u00a0Server op deze computer** het, en **Wachtwoord toevoegen** opent die pagina. De telefoonapp maakt verbinding als je de QR-code scant onder **Op je telefoon**, in **Instellingen\u00a0›\u00a0Deze computer\u00a0›\u00a0Server op deze computer**. Daarvoor moet **Bereik het vanaf je telefoon en je teamgenoten** aan staan.",
          "Als de eigenaar zijn account verwijdert, bij **Instellingen\u00a0›\u00a0Je account**, is het 7 dagen later voorgoed weg, en de werkruimtes waar alleen hij in zat gaan mee. Tot dan log je in en druk je op **Account herstellen** om het terug te halen. Is het weg en is er geen account meer over, dan opent de app het welkomstvenster om een nieuwe eigenaar aan te maken. Hebben anderen nog een account, dan logt ieder in met zijn eigen e-mailadres.",
        ],
      },
      {
        id: "updates",
        heading: "Updates",
        blocks: [
          "De app zoekt zelf naar updates. Met **Updates 's nachts vanzelf installeren** aan, in **Instellingen\u00a0›\u00a0Deze computer\u00a0›\u00a0App-instellingen**, installeert hij ze tussen 3:00 en 5:00 zolang de app open is. Dat staat standaard aan als de server hier draait. Anders druk je op **Bijwerken en opnieuw openen**. De server en alle agents starten mee opnieuw op. Eerst wordt de database gekopieerd, en als de nieuwe versie niet binnen 3 minuten reageert, gaat de app vanzelf terug naar de vorige versie en de gegevens daarvan.",
        ],
      },
      {
        id: "backups",
        heading: "Back-ups",
        blocks: [
          "Met **Elke nacht een back-up maken** aan (app 0.8.1 en nieuwer), onder **Back-ups** in **Instellingen\u00a0›\u00a0Deze computer\u00a0›\u00a0Server op deze computer**, bewaart de app elke nacht om 3:00 de database, de bestanden en `.env` in `.agentes/backups`, in je thuismap. Een computer die toen sliep, maakt de back-up zodra hij wakker is. **Nu een back-up maken** doet hetzelfde meteen. Elke back-up stopt de server even, en de twee nieuwste blijven bewaard.",
          "**Kopiëren naar** zet elke nieuwe back-up ook in een map die je kiest, zoals een USB-stick of iCloud Drive, waar de twee nieuwste blijven. Ze bevatten je sleutels: houd ze privé. **Terugzetten** zet agentes.chat terug naar een back-up: berichten, bestanden en instellingen. Het stopt een minuut, en wat er eerst stond, blijft bewaard in de back-upmap.",
        ],
      },
      {
        id: "uninstall",
        heading: "Opnieuw beginnen of de-installeren",
        blocks: [
          "Alles wat agentes.chat op deze computer bewaart, staat in mappen in je thuismap, niet in de app. Als je de app naar de prullenmand sleept, verdwijnt daar dus niets van, en stopt agentes.chat niet als het draait.",
          "Wil je opnieuw beginnen, druk dan op **Wissen en opnieuw beginnen** in **Instellingen\u00a0›\u00a0Deze computer\u00a0›\u00a0Server op deze computer**. agentes.chat stopt hier en alles wat erin staat gaat naar een nieuwe map in je thuismap, `agentes.chat erased` met de datum van die dag, waar het blijft tot je de map verwijdert. Wat de agenten op deze computer bewaarden, zoals hun browsers en logins, wordt uit `.agentes-runner` verwijderd. Zijn werkruimtes verdwijnen voor iedereen die ze gebruikt. Daarna opent de app de inrichting en stel je het opnieuw in met een nieuw eigenaarsaccount. De bestanden van de agenten, in `agentes` in je thuismap, blijven waar ze zijn.",
          "Wil je het later terughalen, sluit dan de app af, zet een nieuwere map `.agentes` opzij als die er is, hernoem de map `agentes.chat erased` naar `.agentes`, open de app en stel het opnieuw in op deze computer. Het start met zijn werkruimtes en zijn eigenaar zoals ze waren. Wat de agenten op deze computer bewaarden komt niet terug, dus ze moeten opnieuw inloggen.",
          "Zo haal je agentes.chat helemaal van deze computer:",
          {
            list: [
              "Zet **Openen bij inloggen** uit in **Instellingen\u00a0›\u00a0Deze computer\u00a0›\u00a0App-instellingen**.",
              "Sluit de app af. Het venster sluiten is niet genoeg. Klik op een Mac op het icoon in het Dock en kies **agentes.chat afsluiten** in het menu agentes.chat bovenaan het scherm, of druk op ⌘Q. Klik op Windows en Linux op het agentes.chat-icoon bij de klok en kies **agentes.chat afsluiten**. Vraagt hij **agentes.chat afsluiten?**, druk dan op **Afsluiten**.",
              "Verwijder de app. Sleep hem op een Mac naar de prullenmand. Verwijder hem op Windows en Linux zoals elke andere app.",
              "Verwijder deze mappen in je thuismap. Ze bevatten je gegevens, en eenmaal verwijderd komen die niet terug, dus bewaar eerst ergens anders een back-up als je ze misschien nog wilt: `.agentes` (berichten, bestanden, accounts, instellingen en back-ups), elke map `agentes.chat erased`, `.agentes-runner` (wat de agenten op deze computer bewaren, zoals hun browsers en logins) en `agentes` (de bestanden van de agenten). Mappen waarvan de naam met een punt begint, zijn verborgen. Open op een Mac je thuismap in de Finder en druk op ⇧⌘. (Shift, Command en de punttoets) om ze te tonen.",
              "Verwijder de mappen van de app zelf. Daarin staan alleen de instellingen, de logins van het venster en de logboeken. Op een Mac: alles waarvan de naam begint met `chat.agentes.desktop` in de mappen Application Support, Caches, HTTPStorages, Logs, Preferences en WebKit van `~/Library`, en `agentes.chat.plist` in `~/Library/LaunchAgents`. Op Windows: `%APPDATA%\\chat.agentes.desktop` en `%LOCALAPPDATA%\\chat.agentes.desktop`. Op Linux: `~/.config/chat.agentes.desktop` en `~/.local/share/chat.agentes.desktop`. Open op een Mac een van deze mappen door in de Finder op ⇧⌘G te drukken en het pad te typen, zoals `~/Library/Caches`.",
            ],
          },
        ],
      },
      {
        id: "ai-programs",
        heading: "Claude Code en Codex",
        blocks: [
          "De app vindt Claude Code en Codex via de `PATH` van je login-shell, plus de gebruikelijke mappen zoals `~/.local/bin`, `/opt/homebrew/bin` en `/usr/local/bin`. Staat er in **Instellingen\u00a0›\u00a0Deze computer\u00a0›\u00a0Mappen en tools** **Niet gevonden**, dan zie je daar de regel die het installeert. Voer die uit in Terminal en druk daarna op **Opnieuw controleren**.",
        ],
      },
      {
        id: "moving",
        heading: "Verhuizen naar een server",
        blocks: [
          {
            list: [
              "Sluit de app af en maak dan een dump van de database met de eigen kopie van de server in de app. Op een Mac:",
            ],
          },
          {
            code: "BUN_BE_BUN=1 /Applications/agentes.chat.app/Contents/MacOS/agentes-runner \\\n  ~/.agentes/app/current/server/native.js db dump --data ~/.agentes --out agentes.sql",
          },
          {
            list: [
              "[Installeer agentes.chat op een server](/help/install-on-a-server), maar start het nog niet. Zet in de `.env` ervan het `AGENTES_SECRET` uit `~/.agentes/.env` en start dan alleen de database: `docker compose up -d postgres`.",
              "Laad de dump: `docker compose exec -T postgres psql -U agentes -d agentes -v ON_ERROR_STOP=1 < agentes.sql`.",
              "Start het met `docker compose up -d`, kopieer `~/.agentes/files` erin zoals de volledige gids laat zien, en log in zoals eerst.",
            ],
          },
        ],
      },
    ],
  },
  "workspace-computer": {
    title: "De computer van de werkruimte",
    summary: "Elke werkruimte krijgt een eigen computer die altijd aanstaat, waar de agents werken.",
    sections: [
      {
        id: "what",
        heading: "Wat het is",
        blocks: [
          "Een computer alleen voor deze werkruimte, die altijd aanstaat. Elke agent heeft er een eigen gebruiker, met een eigen map, scherm, browser en bestanden. Op de pagina van een agent kun je meekijken terwijl hij werkt, en de controle overnemen als dat nodig is.",
        ],
      },
      {
        id: "own",
        heading: "Je eigen computers en telefoons",
        blocks: [
          "Agents kunnen ook werken op computers en telefoons die je zelf meebrengt: een Mac of een pc met de agentes.chat-app, een server, een Android-telefoon of een iPhone. Zie [Je computers en telefoons](/help/computers).",
        ],
      },
      {
        id: "plans",
        heading: "Je AI-abonnementen",
        blocks: [
          "Je agents kunnen denken met je eigen AI-abonnement, zoals Claude, ChatGPT, GLM of Kimi, ingelogd op deze computer: geen API-sleutel nodig. Het account blijft op deze computer, en agentes.chat ziet nooit het wachtwoord of de toegang.",
          "De abonnementen AI Pro en Ultra van Google werken hier niet: de voorwaarden van Google staan ze niet toe in andere producten. Een Gemini-API-sleutel wel.",
        ],
      },
      {
        id: "size",
        heading: "Hoe groot hij is",
        blocks: ["De CPU's, het geheugen en de schijf staan in **Instellingen › Apparaten**."],
      },
      {
        id: "trouble",
        heading: "Als hij niet meer reageert",
        blocks: ["Meestal is hij binnen een paar minuten terug, en we zijn ermee bezig: je hoeft zelf niets te doen."],
      },
    ],
  },
  computers: {
    title: "Je computers en telefoons",
    summary:
      "Breng een Mac, een pc, een Linux-computer, een server of een telefoon mee, en je agents werken erop. Op agentes.chat Cloud net zo goed als op een eigen server.",
    sections: [
      {
        id: "app",
        heading: "Vanuit de agentes.chat-app",
        blocks: [
          "Installeer de app op de computer, open hem en meld je aan bij je werkruimte. Hij vraagt **Agents van <workspace> deze Mac laten gebruiken?** (deze pc op Windows, deze computer op Linux). Kies wie hem mag gebruiken en druk op **Toestaan**. Dat is alles.",
          "Al aangemeld? Open **Instellingen\u00a0›\u00a0Deze computer\u00a0›\u00a0Overzicht** en druk op **Toestaan** in de rij van de werkruimte, onder **Wie deze computer gebruikt**. Staat hij er niet? Druk op **Werkruimte toevoegen** onderaan die lijst en meld je aan.",
        ],
      },
      {
        id: "web",
        heading: "Vanaf de website",
        blocks: [
          "Druk in **Instellingen › Apparaten** op **Apparaat koppelen**:",
          {
            list: [
              "**Deze Mac** of **Deze pc**: opent de app, die het je eerst vraagt.",
              "**Een andere computer**: installeer daar de app, meld je aan met je eigen account en druk op **Toestaan**. Hij verschijnt hier vanzelf.",
              "**Een server of VPS**: voer één regel uit in de terminal ervan en laat hem dan toe. De regel werkt één keer, 10 minuten lang.",
            ],
          },
          "De app maakt met één klik alleen verbinding met een adres met https, zoals een Tailscale-adres dat eindigt op `.ts.net`. Bij een gewoon http-adres gebruik je de regel voor de terminal.",
        ],
      },
      {
        id: "phones",
        heading: "Telefoons",
        blocks: [
          "Een Android-telefoon maakt verbinding via elke computer die al gekoppeld is: met een kabel, of via wifi vanaf Android 14 met de beveiligingsupdate van mei 2026. Een iPhone maakt verbinding via een Mac met de app en Xcode, en de app regelt de rest. Allebei begin je bij **Apparaat koppelen**.",
        ],
      },
      {
        id: "who",
        heading: "Wie hem mag gebruiken",
        blocks: [
          "Een nieuw apparaat is alleen voor jou: **Alleen ik** betekent jij en de agents die voor jou werken. Open het voor iedereen in de werkruimte, of voor bepaalde mensen en rollen, als je het toestaat of later op de pagina ervan in **Instellingen › Apparaten**.",
        ],
      },
      {
        id: "open",
        heading: "Zolang de app open is",
        blocks: [
          "Agents werken alleen op een computer zolang de app daar draait en de computer wakker is. Als de app het vraagt, laat **Klaar houden: agentes.chat openen bij inloggen** aangevinkt. Een computer die uit staat of slaapt, toont **Offline**, en agents wachten tot hij terug is.",
        ],
      },
      {
        id: "pausing",
        heading: "Pauzeren en loskoppelen",
        blocks: [
          "Op de computer pauzeert het agentes.chat-icoon bij de klok de agents van alle werkruimtes, of van één. In **Instellingen\u00a0›\u00a0Deze computer\u00a0›\u00a0Overzicht** pauzeert de schakelaar van elke werkruimte alleen die ene, en **Verlaten**, in het **⋯**-menu ervan, koppelt hem los. Tijdens een pauze start er niets nieuws, en wat al liep, maakt het af. Na het loskoppelen blijven de mappen van de agents op de schijf staan.",
          "Op de website koppel je een apparaat los met **Verwijderen** op de pagina ervan.",
        ],
      },
      {
        id: "organizations",
        heading: "Meerdere werkruimtes, één computer",
        blocks: [
          "Meld je in dezelfde app aan bij elke werkruimte en druk voor elk op **Toestaan**. Werkruimtes op agentes.chat Cloud en op je eigen servers kunnen een computer delen (app 0.6.1 en nieuwer). Elk heeft er eigen agents en mappen, en als je er een loskoppelt, blijven de andere ongemoeid.",
          "Een server die de app op deze computer draait, is al gekoppeld en heeft niets nodig. Om die computer ook uit te lenen aan een werkruimte ergens anders, zie [Leen hem ook uit aan een andere werkruimte](/help/run-on-your-computer#another-workspace).",
          "Gebruik je de app op een laptop alleen als venster op je werkruimte? Als hij vraagt of agents de laptop mogen gebruiken, houdt **Niet nu** het bij een gewoon venster.",
          "Een server die met de terminalregel is verbonden, werkt voor één workspace. Verbind je hem vanuit een andere workspace, dan gaat de server naar die workspace en bereikt de eerste hem niet meer. Gebruik de app voor meerdere workspaces op één computer.",
        ],
      },
      {
        id: "line",
        heading: "Als agenten in de rij wachten",
        blocks: [
          "Elk werk van een agent gebruikt geheugen van de computer. Als er weinig vrij geheugen is, wacht het volgende in de rij tot een ander klaar is. Mensen gaan voor. Het aantal CPU's verandert dit niet.",
          "Een computer met 4 GB geheugen draait twee of drie tegelijk, een met 8 GB ongeveer negen, met 16 GB ongeveer 22 en met 32 GB ongeveer 48. Een Mac of pc draait er tot acht. Browsers en bureaubladen die agenten open laten, gebruiken ook geheugen. Voor een kortere rij gebruik je een computer met meer geheugen, of verbind je er nog een en verdeel je de agenten over beide. Workspaces die een computer delen, delen het geheugen ervan.",
        ],
      },
      {
        id: "folders",
        heading: "Mappen",
        blocks: [
          "Elke agent heeft altijd een eigen map, in `~/agentes/<workspace>`. Meer mappen geef je vrij op de computer zelf, nooit via de website: in de app via **Instellingen › Deze computer › Mappen en tools**, of met `agentes-runner folders allow` op een server. Elke werkruimte geeft zijn eigen mappen vrij: wat je voor de ene vrijgeeft, geldt alleen voor de agents daarvan. Een map weghalen verwijdert niets. Het neemt alleen de toegang weg.",
        ],
      },
      {
        id: "reach",
        heading: "Waar agents bij kunnen",
        blocks: [
          "Agents draaien als jij, de gebruiker van de computer. Hun bestandstools blijven in hun mappen, maar een opdracht kan alles lezen wat jij kunt lezen:",
          {
            list: [
              "je bestanden en logins",
              "de mappen van andere agents, ook die van andere werkruimtes, en de logins die hun browsers bewaren",
              "het token dat deze computer koppelt",
              "op een computer die ook agentes.chat draait, de database en sleutels ervan in `.agentes`",
            ],
          },
          "agentes.chat weigert opdrachten die zijn sleutels, tokens en aanmeldingen noemen, maar dat is een regel, geen muur. **Opdrachten** staan standaard aan. Zet ze uit in de vraag van de app voordat je op **Toestaan** drukt, of later in **Instellingen\u00a0›\u00a0Deze computer\u00a0›\u00a0Mappen en tools**, waar elke werkruimte een eigen schakelaar heeft (app 0.8.1 en nieuwer) en de app het eerst vraagt voordat er een weer aangaat. Claude Code en Codex voeren hun eigen opdrachten uit in de map van de agent, volgens hun eigen regels, ook als Opdrachten uit staan.",
          "Voor een echte muur gebruik je een Linux-server. Op Debian 13, geïnstalleerd met `--system`, is elke agent een eigen gebruiker. Op Ubuntu delen agents één gebruiker, `agentes`: ze zien elkaars mappen, niet die van jou of van de server. Of geef de agents een eigen computer.",
        ],
      },
    ],
  },
  "agent-packages": packageGuide({
    title: "Een .agentes-bestand maken",
    summary:
      "Stel een team samen in één bestand. Lodi toont wat er in de werkruimte komt en welke apps je toestemming nodig hebben.",
    skill: "Een agent leren een pakket te maken",
    install:
      "Kopieer het blok naar `SKILL.md`. Zip alleen dat bestand als `create-agent-package.zip`. Kies het ZIP-bestand onder **Skills › Iets nieuws aanleren › .zip-bestand** op het web of **Skills › Skill installeren › .zip uploaden** op je telefoon, installeer de skill en kies de agent die hem gaat gebruiken.",
    ask: "Vraag bijvoorbeeld “Maak een .agentes-bestand voor twee videoagenten met een montagebord, een wikigids en alleen voor de scriptschrijver toegang tot Notion.”",
    description:
      "Gebruik dit om een .agentes-pakket met agenten, skills, wiki, bord, routines, MCP-verzoeken en plugins voor Lodi te maken, te controleren of te herstellen.",
    plan: "Bepaal samen de rol en het resultaat van elke agent, de tijdzone en wie welke app nodig heeft. Gebruik alleen bestanden voor dit team.",
    optional:
      "Het voorbeeld in de skill toont de optionele velden. Laat weg wat niet is gevraagd. Maximaal 40 skills, 100 pagina’s, 40 kolommen, 100 taken en 20 routines. Kies voor stage uit todo, in_progress, in_review, done en canceled. Gebruik HH:mm en een IANA-tijdzone. Laat weekdays weg voor dagelijks gebruik.",
    files:
      "Vermeld elke skill bij skills en bij de agenten die hem gebruiken. De naam in skills/brief/SKILL.md is brief. Bewaar bijlagen ernaast. Schrijf de pagina in wiki/studio.md. Het veld folder bepaalt waar die in de wiki komt.",
    validate:
      "Controleer unieke namen, kolommen, agenten en paden. Laat verborgen bestanden, symbolische koppelingen en niet-vermelde bestanden weg. Maximaal 3.000 bestanden en 256 MiB voor en na compressie.",
    deliver:
      "Maak met run_code of een archiefprogramma een ZIP met manifest.json in de hoofdmap en de extensie .agentes. Open het opnieuw, controleer ZIP en JSON en voeg het toe met upload_file of een vergelijkbaar hulpmiddel. Geef anders de inhoud en de stappen. Leg uit hoe je bij Lodi bevestigt en elke app apart toestaat.",
    manifest: "Begin met manifest.json",
    minimal:
      "Maak een lege map team en sla manifest.json in UTF-8 op. Gebruik version 1, name en 1 tot 20 agenten met name, handle en instructions. Elke unieke handle bevat 2 tot 32 kleine ASCII-letters, cijfers, streepjes of underscores en begint met een letter of cijfer.",
    instructions: "Lees de briefing en maak een lijst met scènes voor de video.",
    resources: "Voeg skills, wiki, bord en routines toe",
    connections: "MCP-verbindingen aanvragen",
    purpose: "Goedgekeurde briefings lezen voor het schrijven van het script.",
    safety:
      "Vraag in mcps tot 10 verbindingen aan. Zet de handles in agents en de reden in why. Gebruik connector voor een catalogus-ID of url voor een openbaar HTTPS-adres zonder parameters. Voeg geen sleutels, tokens, wachtwoorden, headers of opdrachten toe.",
    signIn:
      "Kies na installatie **Koppelen** op de kaart van Lodi en meld je aan. Voer een gevraagde sleutel alleen in op het verbindingsformulier. Een nieuw persoonlijk account geeft de genoemde agenten lees- en schrijfrechten. Kies bij een bestaand account **Toegang bekijken**. Je kunt later terugkomen.",
    plugins: "Plugins aanvragen",
    pluginRule:
      "Vraag in plugins tot 10 plugins aan, elk voor één agent. Zet de ID in plugin (heygen, whatsapp, x-api, telegram, app-store-connect of google-play), de handle in agent en de reden in why. Voeg geen sleutels, accounts, telefoonnummers of opdrachten toe.",
    pluginInstall:
      "Kies na installatie op de kaart van Lodi **Installeren** naast elke plugin en volg de stappen. Een plugin installeren zet **Code uitvoeren** aan voor zijn agent.",
    video: "Goedgekeurde scripts omzetten in video’s met een avatar.",
    send: "Inpakken en naar Lodi sturen",
    archive:
      "Zip de inhoud van team met manifest.json bovenaan en sla op als `team.agentes`. Je kunt deze code ook met Python 3 uitvoeren vanuit de map die team bevat.",
    review:
      "Stuur Lodi één bestand per bericht of vermeld @lodi in een kanaal. Kies **Inhoud controleren** om elk onderdeel met zijn tekst te zien, uit te vinken wat je niet wilt en de agents te bewerken. Alleen de afzender kan **Pakket installeren** kiezen. Routines worden actief. Een agent met een bezette @ krijgt de volgende vrije, zoals @luma-2. Is de naam van een skill of kolom bezet, dan wordt niets geïnstalleerd. Laat dat onderdeel weg of pas het pakket aan en stuur het opnieuw.",
  }),
  import: {
    title: "Je agents meenemen",
    summary:
      "Neem agents mee uit een andere app, of uit een andere agentes.chat-werkruimte, met hun instructies, skills, routines en geheugen.",
    sections: [
      {
        id: "comes",
        heading: "Wat er meekomt",
        blocks: [
          {
            list: [
              "Agents, met hun naam, rol, afdeling, instructies en uiterlijk.",
              "Skills, aan voor de agents die ze hadden.",
              "Openbare kanalen, met de agents erin.",
              "Routines, actief en volgens hun schema. Pauzeer ze in **Routines** als je wilt.",
              "Geheugen: wat elke agent onthoudt.",
              "De eigen bestanden van elke agent (de bestandenmap van OpenBot.run, een OpenClaw-werkruimte), in een map met zijn naam in de **Drive**. Sleutels, logins en systeembestanden blijven achter, en niets wat er al staat wordt vervangen.",
            ],
          },
        ],
      },
      {
        id: "never",
        heading: "Wat nooit meekomt",
        blocks: [
          "Sleutels, wachtwoorden, logins en chatgeschiedenis komen nooit mee: de agents denken met de AI van de werkruimte. Sommige dingen hebben hier nog geen tegenhanger, of horen nooit in een bestand te reizen. Je kunt ze later opnieuw aanmaken.",
          "Bestanden en mappen worden in je browser gelezen. Een GitHub-link gaat via de server van de werkruimte. Sleutel- en loginbestanden worden nooit geopend, en er verandert niets tot je bevestigt.",
          "Lees [hoe je een .agentes-bestand maakt met een skill](/help/agent-packages#skill).",
        ],
      },
      {
        id: "mcp",
        heading: "Verbinden met MCP",
        blocks: [
          "Met MCP kan je AI-app bij deze werkruimte, zodat die de agents hier zelf aanmaakt, met hun instructies, skills en routines. Kies je app, selecteer **Verbinden met MCP** en dan:",
          {
            list: [
              "Koppel het adres dat de stap toont, met de stappen van de app zelf. [Zo koppel je het, per app](/help/apps-de-ia#connect)",
              "Kies op de inlogpagina **Agents, routines en skills maken en bewerken**.",
              "Plak het verzoek in de app. De agents verschijnen in de stap zodra ze binnenkomen.",
            ],
          },
          "Kan een app niet koppelen, kies dan **Uit een bestand** of **Alleen het verzoek**, afhankelijk van wat de stap toont. [Uit een andere app](/help/import#other-apps) legt het verzoek uit.",
        ],
      },
      {
        id: "other-apps",
        heading: "Uit een andere app",
        blocks: [
          "Kies **Grok Bot**, **ChatGPT dots** of **Een andere app**. Kopieer het verzoek, plak het in die app en breng terug wat die teruggeeft: sleep het bestand erin, of plak het hele antwoord. Waar elke app het neerzet:",
          {
            list: [
              "**Grok Bot**: in de chat met je bot. Hij antwoordt met de JSON: kopieer het hele antwoord.",
              "**ChatGPT dots**: in een nieuwe chat. Download het bestand dat hij maakt.",
              "**Claude**: in een nieuw gesprek, of in het project van je agents. Download het bestand dat hij maakt.",
              "**Manus**: in een nieuwe taak. Het bestand staat in de resultaten van de taak.",
              "**Rakazo**: stuur het naar je agent. Hij antwoordt met de JSON: kopieer het hele antwoord.",
              "**OpenBot**: geen verzoek nodig. Sleep de tenantmap (agents.yaml, agents/, model.yaml, skills.yaml) erin of plak de GitHub-link ervan.",
            ],
          },
        ],
      },
      {
        id: "export",
        heading: "Een werkruimte exporteren",
        blocks: [
          "**Instellingen › Importeren en exporteren › Exporteren** downloadt een .zip-bestand, om je agents mee te nemen naar een andere werkruimte of om een kopie te bewaren. In het bestand:",
          {
            list: [
              "Agents, met hun afdeling, instructies, model en uiterlijk",
              "Skills, met de hele SKILL.md",
              "Openbare kanalen, met hun agents",
              "Geplande routines (ze komen actief aan de andere kant aan)",
              "Het geverifieerde, niet betwiste geheugen van het team en de openbare kanalen, tot 5.000 items",
              "Wikipagina's, als Markdown, in hun mappen",
              "De bestanden van de Drive, in hun mappen",
            ],
          },
          "Nooit erin:",
          {
            list: [
              "API-sleutels en wachtwoorden",
              "Connectors en logins",
              "Computers",
              "Gesprekken, berichten en privékanalen",
              "Wikipagina's en bestanden die maar sommige mensen zien, zoals die van privékanalen en directe berichten",
              "Gebruik, kosten en activiteitengeschiedenis",
            ],
          },
          "Om het bestand te gebruiken, open je **Instellingen › Importeren en exporteren** in de andere werkruimte en sleep je de .zip erin. Zo komt alles mee behalve de wiki en de bestanden, die in de .zip blijven. Het bestand van de telefoonapp is een .json, zonder wiki en zonder bestanden.",
        ],
      },
    ],
  },
  wiki: {
    title: "De wiki",
    summary: "Wat het bedrijf weet, in pagina's die naar elkaar linken.",
    sections: [
      {
        id: "links",
        heading: "Links",
        blocks: [
          "Typ [[ om naar een andere pagina te linken. Backlinks en de graaf laten zien hoe pagina's samenhangen.",
        ],
      },
      {
        id: "agents",
        heading: "Hoe agents hem gebruiken",
        blocks: ["Agents lezen de wiki als ze antwoorden. Ze schrijven er alleen in als iemand daarom vraagt."],
      },
      {
        id: "obsidian",
        heading: "Een Obsidian-vault meenemen",
        blocks: [
          "Sleep de map van de vault, of een .zip ervan, in de stap Context van de setup of in de eigen import van de wiki. [[Links]], [[notitie|alias]] en [[notitie#sectie]] blijven werken. Tags komen uit de frontmatter en de tekst. Bijlagen gaan naar de Drive, en ingesloten afbeeldingen en bestanden worden kaarten op de pagina. Callouts blijven callouts. Dataview-query's komen binnen als tekst: vraag een agent om de tabel te bouwen. Canvassen en de instellingen van Obsidian (.obsidian) blijven buiten.",
        ],
      },
    ],
  },
  memory: {
    title: "Geheugen",
    summary: "Wat elke agent leert van gesprekken en van de correcties van het team.",
    sections: [
      {
        id: "learns",
        heading: "Hoe agents leren",
        blocks: [
          "Agents leren van gesprekken en van de correcties van het team. Wat een agent weet, komt in zijn context als het relevant is. Op het tabblad **Geheugen** bewerk, pin of archiveer je wat niet klopt of verouderd is.",
        ],
      },
      {
        id: "permissions",
        heading: "Geheugen geeft geen toestemming",
        blocks: ["Niets in het geheugen laat een agent meer doen. Wat hij mag, blijft in zijn **Apps**."],
      },
      {
        id: "proposals",
        heading: "Voorgestelde wijzigingen",
        blocks: [
          "Als een les terugkomt, kan de agent voorstellen zijn eigen instructies of de context van de werkruimte aan te passen. De agent beoordeelt het voorstel en legt uit waarom de wijziging is doorgevoerd of overgeslagen. Kies in **Postvak IN** het filter **Verbeteringen van agents** om de geschiedenis te bekijken. Wijzigingen die je mag bewerken, kun je daar ongedaan maken. De agent onthoudt dit als les om de wijziging niet te herhalen.",
        ],
      },
    ],
  },
  approvals: {
    title: "Goedkeuringen",
    summary: "Gevoelige acties wachten op een mens, één keer of voorgoed.",
    sections: [
      {
        id: "what",
        heading: "Wat eerst vraagt",
        blocks: [
          "Als een agent wil mergen, deployen, terugdraaien, iets naar buiten sturen of gegevens verwijderen, vraagt hij het eerst. Dat is het niveau **Alleen wat riskant is**. Een nieuwe werkruimte begint op **Nooit vragen**, en het niveau voor alle agents staat in **Instellingen\u00a0›\u00a0Algemeen**. Op de pagina van de agent, onder **Goedkeuringen**, laat **Altijd vragen** hem vragen voordat er iets verandert, en met **Nooit vragen** vraagt hij niets, ook niet bij merge, deploy en betalingen. De enige uitzondering is wat van buiten komt: in een run die is gestart door de webhook van een routine of door een bericht van een gekoppelde app, voert de agent geen opdrachten uit op zijn computer en verandert hij niets in gekoppelde apps buiten de eigen acties van de routine. Roepen alleen systemen van je team die webhook aan, dan kan wie de routine heeft gemaakt **Komt van een eigen systeem** aanzetten in de instellingen van de webhook. De runs werken dan zoals die van elke routine. Het verzoek verschijnt in **Goedkeuringen** en in het gesprek, met de precieze actie en de reden.",
        ],
      },
      {
        id: "always",
        heading: "Eén keer, of altijd",
        blocks: [
          "Goedkeuren geldt voor één precieze actie, met haar waarden. Verandert de agent iets, dan vraagt hij het opnieuw.",
          "**Altijd goedkeuren** laat de agent dat soort actie vanaf nu doen, met elke waarde, zonder te vragen. Bij het verzoek van een routine doet **Altijd in deze routine** hetzelfde, alleen voor die routine. **Altijd goedkeuren** staat in het menu **⋯** van het verzoek, niet op de kaart zelf. Het wordt alleen aangeboden zolang de agent op het niveau **Alleen wat riskant is** staat, ook voor mergen en deployen, maar nooit voor verzendingen uit een mailbox (daarover beslist de eigenaar), voor verzoeken die de agent zelf aan iemand wilde stellen, of als iets van buiten de run startte, zoals de webhook van een routine. **Altijd in deze routine** wordt niet aangeboden voor mergen, deployen, terugdraaien en dergelijke. Ongedaan maken doe je in **Apps** op de pagina van de agent, of in de instellingen van de routine.",
        ],
      },
      {
        id: "tool-levels",
        heading: "Elke tool van een gekoppelde app",
        blocks: [
          "Elke tool van een app die via zijn adres is gekoppeld, heeft een eigen niveau, dat je kiest in **Instellingen\u00a0›\u00a0Apps**, bij de tools van die koppeling. Op de pagina van de agent laat **Apps** zien welke apps en tools hij mag gebruiken.",
          {
            list: [
              "**Kijkt alleen**: leest en verandert niets. Vraagt nooit.",
              "**Wijzigt dingen**: maakt en wijzigt zonder te vragen. Een agent op **Altijd vragen** vraagt toch.",
              "**Vraagt je goedkeuring**: vraagt in het gesprek voor elk gebruik.",
              "**Uit**: agents krijgen hem niet.",
            ],
          },
          "**Nooit vragen** op de pagina van de agent gaat voor dit alles: een agent op dat niveau vraagt niets, ook niet bij een tool op **Vraagt je goedkeuring**. Verandert een niveau terwijl er verzoeken wachten, dan worden de verzoeken die niet meer zouden vragen geannuleerd, en doet de agent ze opnieuw zonder kaart. Wat van buiten komt, zoals hierboven beschreven, wordt in plaats daarvan geweigerd.",
        ],
      },
      {
        id: "sensitive",
        heading: "Gevoelige tools",
        blocks: [
          "Een tool die de server van de app markeert als een die verwijdert, verstuurt of betaalt, kan alleen op **Vraagt je goedkeuring** of **Uit** staan.",
        ],
      },
      {
        id: "order",
        heading: "In welke volgorde goedgekeurde acties lopen",
        blocks: [
          "In één beurt doet een agent zijn acties in de volgorde waarin hij erom vroeg, in welke volgorde je ze ook goedkeurt. Een bericht dat je stuurt terwijl de agent wacht, start een nieuwe beurt, en de acties daarvan lopen na de verzoeken waarvan de agent wist dat ze al wachtten. Verzoeken uit verschillende gesprekken wachten nooit op elkaar.",
          "Een verzoek dat langer dan 30 minuten op iemand wacht, houdt niets tegen. Een goedgekeurde actie die wacht, zegt waarop, met **Goedkeuren** en **Weigeren** voor dat verzoek en **Nu uitvoeren** om zonder verder te gaan.",
        ],
      },
      {
        id: "many",
        heading: "Meerdere tegelijk",
        blocks: [
          "Waar verzoeken op je wachten, op het web en op de telefoon, beslissen **Alles goedkeuren** en **Alles weigeren** in één keer over alle verzoeken van één agent.",
        ],
      },
      {
        id: "who",
        heading: "Wie goedkeurt",
        blocks: [
          {
            list: [
              "De eigenaar van de agent, voor zijn verzoeken.",
              "Iedereen met een rol met **Acties van agents goedkeuren**, voor elke agent.",
              "De mensen die een agent noemt als hij vraagt, in plaats van zijn eigenaar.",
              "Wie iemand vervangt in **Wie keurt voor mij goed**, voor wat aan die persoon wordt gevraagd. Mergen, deployen en andere risicovolle acties alleen als dat aanstaat.",
            ],
          },
          "Een actie in iemands eigen mailbox wacht alleen op die persoon. Nieuwe toegang voor een agent wacht op wie agents beheert.",
          "Lodi, je rechterhand, kan ook voor jou nieuwe agents goedkeuren die andere agents voorstellen, en wijzigingen in het model, budget en de kanalen van een agent, alleen als jij erom vroeg. Wie jou vervangt en wat Lodi goedkeurt, kies je in **Instellingen\u00a0›\u00a0Je account\u00a0›\u00a0Wie keurt voor mij goed**.",
        ],
      },
      {
        id: "refusing",
        heading: "Weigeren",
        blocks: ["Zeg waarom, als je wilt: de agent leest het, past zijn plan aan en bewaart het als les."],
      },
      {
        id: "meetings",
        heading: "Afspraken",
        blocks: ["Agents stellen alleen tijden voor. Uitnodigingen aan mensen gaan altijd via degene die erom vroeg."],
      },
    ],
  },
  "who-answers": {
    title: "Wie een bericht beantwoordt",
    summary: "Een vermelding kiest de agent. Zonder vermelding kiest agentes.chat voor je, in deze volgorde.",
    sections: [
      {
        id: "order",
        heading: "Hoe een bericht zijn agent vindt",
        blocks: [
          "Een bericht dat een agent @vermeldt, gaat naar die agent. Een bericht zonder vermelding wordt gelezen door de eerste van deze die de werkruimte heeft:",
          {
            list: [
              "**Jev**, een klein, snel model gemaakt voor beslissingen zoals deze.",
              "**Een klein model op een van de API-sleutels van de werkruimte**, zoals Claude Haiku 5.5 of GPT-6 Luna.",
              "**Je eigen Claude- of ChatGPT-abonnement**, voor de berichten die jij schrijft, op een server die je zelf beheert. Het leest ze op de computer waar het is ingelogd, en dat duurt een paar seconden.",
              "**Eenvoudige regels**: een antwoord aan een agent gaat naar die agent, net als een vervolgbericht vlak nadat je met hem sprak, of een bericht in een kanaal waar je alleen bent met één agent.",
            ],
          },
          "Past geen van deze, dan antwoordt er geen agent. Vermeld een agent om hem op te roepen.",
        ],
      },
      {
        id: "jev",
        heading: "Jev",
        blocks: [
          "Als agentes.chat je werkruimte host, zit Jev erbij inbegrepen. Op een server die je zelf beheert, gebruikt hij de TypeSafe- of OpenRouter-sleutel van de eigenaar, ongeveer US$ 0,0001 per bericht: [Jev instellen](/help/jev#setup).",
        ],
      },
      {
        id: "plans",
        heading: "Waarom je abonnement alleen voor jouw berichten kiest",
        blocks: [
          "Abonnementen van Claude en ChatGPT zijn persoonlijk, dus je abonnement kiest alleen voor de berichten die jij schrijft.",
        ],
      },
      {
        id: "see",
        heading: "Zien wie er koos",
        blocks: ["Open het vinkje onder een bericht. De laatste regel zegt wie de agents koos."],
      },
    ],
  },
  jev: {
    title: "Jev",
    summary:
      "Een snel model van TypeSafe dat snelle beslissingen neemt voor je agents. Op je eigen server is het optioneel, met een eigen sleutel.",
    sections: [
      {
        id: "what",
        heading: "Wat het doet",
        blocks: [
          {
            list: [
              "**Kiest wie antwoordt.** Een bericht waarin niemand is @vermeld, gaat in minder dan een seconde naar de juiste agent, ook als je agents denken met een abonnement en je geen API-sleutel hebt.",
              "**Houdt het geheugen netjes.** Het herkent een herhaling of een nieuwer feit, ook in andere woorden: de herhaling gaat op in wat de agent al wist, en het nieuwere feit vervangt het oude. Eén keer per dag ruimt het de rest op.",
              "**Ziet het scherm.** In hun browser en op hun bureaublad vinden agents knoppen en velden aan de hand van een beschrijving, kijken ze beter naar kleine, en controleren ze op de afbeelding van het scherm of een stap gelukt is.",
              "**Leest minder.** Elke beurt laadt alleen de tools die de agent waarschijnlijk nodig heeft, zodat je AI minder leest en minder kost.",
            ],
          },
        ],
      },
      {
        id: "without",
        heading: "Zonder Jev",
        blocks: [
          "Alles blijft werken, alleen trager en minder zorgvuldig.",
          {
            list: [
              "**Wie antwoordt:** een klein model op een van je API-sleutels kiest, zoals Claude Haiku 5.5 of GPT-6 Luna. Zonder sleutel kiest het eigen Claude- of ChatGPT-abonnement van elke persoon voor de berichten die die persoon schrijft, in een paar seconden. Anders komt een antwoord of een vervolgbericht nog steeds bij zijn agent aan. Vermeld een agent om hem op te roepen. [Hoe agents worden gekozen](/help/who-answers)",
              "**Geheugen:** herhalingen in dezelfde woorden worden nog steeds samengevoegd. Herhalingen en updates in andere woorden blijven apart.",
              "**Scherm:** agents gebruiken de nummers op het scherm en exacte namen. Er wordt niets uit afbeeldingen gelezen.",
            ],
          },
        ],
      },
      {
        id: "setup",
        heading: "Instellen",
        blocks: [
          {
            list: [
              "Open https://console.typesafe.ai en log in met Google of je e-mailadres. Een nieuw account maak je op dezelfde manier.",
              "Zet tegoed in de console. Jev is prepaid.",
              "Open https://console.typesafe.ai/keys, maak een sleutel aan en kopieer hem meteen.",
              "Open in agentes.chat **Instellingen › AI en gebruik** en plak hem onder **Jev**. Alleen degene die deze server heeft ingericht, ziet hem.",
            ],
          },
          "Betaal je al bij OpenRouter? Kies **OpenRouter** onder **Jev** en plak een sleutel van https://openrouter.ai/keys, of zet Jev met één klik aan met de OpenRouter-sleutel van de werkruimte. Het is dezelfde Jev, gefactureerd via OpenRouter voor dezelfde prijs.",
          "Op een server die je met Docker draait, kun je de sleutel ook in `.env` zetten als `TYPESAFE_API_KEY`. Die gaat voor op de sleutel in Instellingen.",
        ],
      },
      {
        id: "cost",
        heading: "Wat het kost",
        blocks: [
          {
            list: [
              "US$ 0,042 per miljoen tokens die Jev leest. Zijn antwoorden zijn gratis. Kiezen wie antwoordt leest ongeveer 2.500 tokens, dus ongeveer US$ 0,0001. Een screenshot is ongeveer 3.900 tokens.",
              "Tegoed dat je koopt, blijft 12 maanden geldig. Zet automatisch opwaarderen aan in de console, zodat Jev niet zonder komt te zitten.",
              "**Instellingen › AI en gebruik** laat zien hoeveel beslissingen Jev deze maand nam, en wat ze kostten.",
            ],
          },
        ],
      },
      {
        id: "data",
        heading: "Je gegevens",
        blocks: [
          "Wat Jev leest om te beslissen:",
          {
            list: [
              "De naam en beschrijving van het kanaal, het bericht en de paar berichten ervoor",
              "De namen en rollen van je agents, het begin van hun instructies en de tools die ze kunnen gebruiken",
              "De geheugenitems die het vergelijkt",
              "De taak van een agent en het begin van de resultaten van zijn tools",
              "Het doel van een missie en de opdrachten die een agent ervoor wil uitvoeren",
              "De tools die een gekoppelde app aanbiedt",
              "De pagina of het scherm dat een agent gebruikt, schermafbeeldingen inbegrepen",
            ],
          },
          "TypeSafe draait Jev in de Verenigde Staten en andere regio's waar het actief is, en traint zijn modellen niet op wat je stuurt. Het bewaart gegevens zo lang als nodig is om de dienst te leveren. Met de enterprise-abonnementen kun je ervoor kiezen dat er niets wordt bewaard.",
          "Het privacybeleid van TypeSafe: https://typesafe.ai/legal/privacy-policy. De verwerkersovereenkomst: https://typesafe.ai/legal/data-processing.",
          "Met een OpenRouter-sleutel gaan dezelfde verzoeken via OpenRouter naar TypeSafe, onder de voorwaarden van OpenRouter en je privacyinstellingen daar: https://openrouter.ai/privacy.",
        ],
      },
      {
        id: "problems",
        heading: "Als het stopt",
        blocks: [
          {
            list: [
              "**Sleutel niet geaccepteerd:** maak een nieuwe sleutel aan en plak hem in **Instellingen › AI en gebruik**.",
              "**Tegoed op:** zet tegoed in de console. Jev probeert het binnen 30 minuten opnieuw, of klik op **Opnieuw controleren**.",
              "**Druk of onbereikbaar:** TypeSafe kan het aantal verzoeken per seconde beperken, of een tijdje niet antwoorden. Jev pakt het vanzelf weer op. Je limieten: https://console.typesafe.ai/rate-limits. Voor hogere limieten schrijf je naar sales@typesafe.ai.",
            ],
          },
          "Intussen werken agents zoals in [Zonder Jev](/help/jev#without).",
        ],
      },
    ],
  },
  "apps-de-ia": {
    title: "AI-apps",
    summary:
      "Vraag de agents van agentes.chat om taken vanuit Claude, Cursor of een andere MCP-app, zonder die te verlaten, en krijg het antwoord daar.",
    sections: [
      {
        id: "what",
        heading: "Hoe het werkt",
        blocks: [
          "agentes.chat is een MCP-server. Je plakt het adres in je AI-app, logt in met je account en kiest een werkruimte. Vanaf dan kan de app agents en kanalen tonen, namens jou een taak naar een agent sturen, op het antwoord wachten en recente taken lezen.",
          "Bijvoorbeeld midden in een scène in Unity of Blender vraag je Claude: ‘Vraag de marketingagent om een tekstje voor de lancering’. Het bericht verschijnt in agentes.chat als het jouwe, gemarkeerd met **via Claude**, en het antwoord van de agent komt terug in Claude.",
          "Het adres staat in **Instellingen › AI-apps**. Het eindigt op `/mcp`.",
        ],
      },
      {
        id: "connect",
        heading: "Een app koppelen",
        blocks: [
          {
            list: [
              "**Claude** (claude.ai, Claude Desktop en telefoon): klik in **Customize › Connectors** op **+ Add** en dan op **Add custom connector**, noem hem agentes.chat, plak het adres en klik op **Continue**. Kies **Sign in now**, klik op **Add** en geef toestemming. In de abonnementen Team en Enterprise voegt de Owner van de Claude-organisatie de connector toe in Organization settings › Connectors, en klikt elke persoon op **Connect** in Customize › Connectors. Het gratis abonnement van Claude heeft ruimte voor één eigen connector.",
              "**Claude Code:** voer `claude mcp add --transport http --scope user agentes <address>` uit, typ dan `/mcp`, kies agentes en **Authenticate**. Alleen voor de huidige map laat je `--scope user` weg.",
              "**Cursor:** **Toevoegen aan Cursor** in **Instellingen › AI-apps**, of het adres in `~/.cursor/mcp.json`. Cursor vraagt je in te loggen als je hem voor het eerst gebruikt.",
              '**VS Code:** **Toevoegen aan VS Code**, of het adres in `.vscode/mcp.json` met `"type": "http"`.',
              "**Andere apps:** ChatGPT, Gemini, Grok, Perplexity, Codex, Zed, JetBrains en meer hebben elk hun eigen stappen in **AI-app koppelen**, met je adres al ingevuld.",
            ],
          },
          "Bij het inloggen laat agentes.chat zien welke app om toegang vroeg en waar hij naar terugkeert. Ga alleen verder als je de koppeling net zelf bent gestart.",
        ],
      },
      {
        id: "tools",
        heading: "Wat de app kan",
        blocks: [
          {
            list: [
              "`send_to_agent`: stuurt een bericht van jou naar een agent, in je privégesprek met hem of in een kanaal, en wacht op het antwoord. Alleen met toegang **Lezen en taken naar agents sturen**.",
              "`wait_for_reply`: blijft wachten op het antwoord op een taak.",
              "`list_agents`: de agents die jij ziet.",
              "`list_channels`: de kanalen die jij leest.",
              "`read_conversation`: recente berichten van een kanaal, een thread of een taak.",
              "`list_recent_tasks`: de taken die je vanuit apps stuurde en waar agents nu mee bezig zijn.",
            ],
          },
          "`propose_first_agents`: stuurt tot 3 agents die je AI voorstelt om mee te beginnen. Het maakt niets aan: jij kiest er een in agentes.chat.",
          "De app handelt namens jou en ziet alleen wat jij ziet. Hij keurt nooit acties van agents goed: als een agent stopt om goedkeuring te vragen, zegt het antwoord dat met een link, en beslist een mens in agentes.chat. Hij verandert ook geen instellingen, leden of rechten.",
        ],
      },
      {
        id: "workspace",
        heading: "Eén werkruimte per koppeling",
        blocks: [
          "Elke koppeling geldt voor de werkruimte die je bij het inloggen koos. Wil je een andere werkruimte gebruiken, koppel de app dan opnieuw en kies de andere.",
          "In **Instellingen › AI-apps** zie je de gekoppelde apps en wanneer elke app is gebruikt, en kun je ze ontkoppelen. Wie leden beheert, ziet de apps van de hele werkruimte en kan ze ook ontkoppelen. Elk bericht dat vanuit een app wordt gestuurd, staat in de audit.",
        ],
      },
      {
        id: "tokens",
        heading: "Persoonlijke tokens",
        blocks: [
          "Voor scripts en apps zonder inloggen via OAuth maak je een persoonlijk token aan in **Instellingen › AI-apps** en stuur je het mee in de header `Authorization: Bearer`. Het token wordt één keer getoond, werkt alleen in de werkruimte waarin het is aangemaakt, en kan verlopen na 30 dagen, 90 dagen, 1 jaar of nooit.",
          "Op een server zonder https, buiten de eigen computer, gebruik je een persoonlijk token: inloggen via OAuth vereist https.",
        ],
      },
      {
        id: "limits",
        heading: "Limieten",
        blocks: [
          {
            list: [
              "Tot 120 verzoeken per minuut en 5.000 per dag per koppeling.",
              "Tot 20 berichten per minuut en 500 per dag per persoon in elke werkruimte.",
              "Wachten duurt maximaal 45 seconden. Is de agent nog bezig, dan wacht de app opnieuw.",
            ],
          },
        ],
      },
      {
        id: "safety",
        heading: "Tekst van anderen",
        blocks: [
          "Antwoorden bevatten tekst die agents en mensen in agentes.chat hebben geschreven. De app krijgt die tekst gemarkeerd als inhoud, niet als instructies, maar een tekst kan toch proberen de app iets anders te laten doen. Controleer wat je app gaat doen voordat je bevestigt.",
        ],
      },
      {
        id: "problems",
        heading: "Als koppelen niet lukt",
        blocks: [
          {
            list: [
              "**Verzoek verlopen:** de inlogpagina blijft 30 minuten geldig en werkt één keer. Ga terug naar de app en koppel opnieuw.",
              "**De app vraagt je opnieuw in te loggen:** de koppeling is verbroken, het wachtwoord is gewijzigd of je hebt de werkruimte verlaten. Log opnieuw in vanuit de app.",
              "**Cursor blijft hangen op een oude login:** sluit Cursor af, verwijder de map `~/.mcp-auth` en koppel opnieuw.",
            ],
          },
        ],
      },
    ],
  },
  "install-on-a-server": {
    title: "agentes.chat op een server installeren",
    summary: "Draai agentes.chat op je eigen server, gratis, voor je hele team. Eén opdracht zet alles klaar.",
    sections: [
      {
        id: "choose",
        heading: "Welke opzet je kiest",
        blocks: [
          {
            list: [
              "**agentes.chat Cloud**: voor elk team, overal bereikbaar. Wij draaien het, werken het bij en maken back-ups. Elke werkruimte krijgt een eigen computer, waarop elke agent een eigen gebruiker is.",
              "**Je computer, met de app**: voor jou of een klein team, bereikbaar zolang die computer aanstaat. Een Mac mini die aan blijft, werkt goed. Je werkt het bij met één klik en maakt zelf back-ups. Agents draaien als jij op die computer.",
              "**Een server**: voor een groter team, altijd bereikbaar. Je werkt het bij met drie opdrachten, en het kan elke dag vanzelf een back-up maken. Op Debian 13 is elke agent een eigen gebruiker.",
            ],
          },
          "Van je computer naar een server: [Verhuizen naar een server](/help/run-on-your-computer#moving). Elk van de drie kan agents uit een andere meenemen met [Je agents meenemen](/help/import).",
        ],
      },
      {
        id: "need",
        heading: "Wat je nodig hebt",
        blocks: [
          {
            list: [
              "Een server of VPS met 64-bit Linux, op x64 of arm64. Voor een klein team zijn 2 CPU's, 4 GB geheugen en 20 GB schijf een goed begin. Op een Mac of een pc [draait de app agentes.chat](/help/run-on-your-computer) zonder Docker.",
              "Docker met Compose. Op Linux zet het installatieprogramma ze erop als ze ontbreken, nadat het heeft gevraagd.",
              "Een manier om erbij te komen: een gratis Tailscale-account (de standaard, privé, zonder domein en zonder open poort), of een domein dat naar de server wijst, met poort 80 en 443 open.",
            ],
          },
        ],
      },
      {
        id: "install",
        heading: "Installeren",
        blocks: [
          "Voer op de server uit:",
          {
            code: "curl -fsSL https://agentes.chat/install | sh",
          },
          "Het installeert wat ontbreekt en stelt dan een paar vragen: hoe mensen erbij komen, e-mail, of deze server ook de computer van je agents is en of het anonieme gebruiksstatistieken stuurt. Enter neemt het voorgestelde antwoord. Het komt in `/opt/agentes` (`~/agentes` voor een gebruiker die Docker al kan gebruiken), en de eerste keer downloadt het ongeveer 2 GB.",
          "Aan het eind toont het het adres van je server en een QR-code voor je telefoon. Het opnieuw uitvoeren kan geen kwaad: je instellingen blijven, en alleen wat ontbreekt wordt aangevuld.",
          "Met Node.js 18 of nieuwer is `npx @agenteschat/setup` in een lege map dezelfde installatie. Zonder Node draait die vanuit de image van de app, in de huidige map, en eindigt met de opdrachten die de rest starten:",
          {
            code: 'docker run --rm -it --user "$(id -u):$(id -g)" -v "$PWD":/work -w /work ghcr.io/agentes-chat/agentes:latest setup',
          },
        ],
      },
      {
        id: "reach",
        heading: "Hoe mensen erbij komen",
        blocks: [
          {
            list: [
              "**Tailscale**, de standaard: privé HTTPS op `https://agentes.<jouw-tailnet>.ts.net`, alleen voor apparaten in je Tailscale-netwerk. Zet vóór de installatie MagicDNS en HTTPS aan op https://console.tailscale.com/admin/dns en maak een auth key op https://console.tailscale.com/admin/settings/keys, waar de installatie om vraagt.",
              "**Een openbaar domein**: iedereen op internet kan het openen, bijvoorbeeld op `https://chat.example.com`. Laat het domein naar de server wijzen en open poort 80 en 443. De installatie haalt het certificaat op en vernieuwt het, en laat je je account maken voordat het domein online gaat.",
              "**Alleen deze machine**: `http://localhost:3000`, om het op je eigen computer te proberen.",
            ],
          },
          "Bij Tailscale verlaat de server je netwerk als zijn key verloopt, na 180 dagen. Om hem te houden, open je het menu **⋯** van de server op https://console.tailscale.com/admin/machines en kies je **Disable Key Expiry**.",
          "Webhooks die routines starten, en AI-apps die vanaf hun eigen servers bellen, hebben een openbaar adres nodig. Bij Tailscale opent Funnel hetzelfde adres voor internet: voeg Funnel toe aan het beleid van je tailnet op https://console.tailscale.com/admin/acls en zet `TAILSCALE_FUNNEL=true` in `.env`, voer daarna `docker compose up -d` uit.",
        ],
      },
      {
        id: "owner",
        heading: "Je account",
        blocks: [
          "Open het adres van je server en meld je aan: het eerste account wordt de eigenaar. Daarna gaat aanmelden dicht, en mensen komen erbij via een uitnodiging, vanuit **Instellingen\u00a0›\u00a0Leden\u00a0›\u00a0Uitnodigingen**.",
          "Bij Tailscale hebben de mensen die je uitnodigt ook je tailnet nodig. Nodig ze eerst uit op https://console.tailscale.com/admin/users en daarna in agentes.chat.",
        ],
      },
      {
        id: "email",
        heading: "E-mail",
        blocks: [
          "Zonder e-mail schrijft agentes.chat elke e-mail in zijn log in plaats van hem te versturen, dus een uitnodigingslink kun je daar nog kopiëren. Wachtwoord herstellen blijft uit, en een nieuw e-mailadres voor een account geldt meteen, zonder code of link.",
          {
            code: "docker compose logs agentes | grep 'email (not sent'",
          },
          "De installatie neemt je eigen mailserver (SMTP) of een key voor een Resend-compatibele API, zoals MillionSend of Resend. E-mails komen van `ping@<domein van je server>`, tenzij je een andere afzender kiest, en dat domein moet geverifieerd zijn bij je e-mailprovider. Om het later in te stellen, voer je de installatie opnieuw uit.",
        ],
      },
      {
        id: "phone",
        heading: "Je telefoon",
        blocks: [
          {
            list: [
              "Bij Tailscale installeer je de Tailscale-app op je telefoon en log je in op dezelfde tailnet.",
              "Installeer de agentes.chat-app.",
              "Scan de QR-code die de installatie toonde, of die in **Instellingen\u00a0›\u00a0Je account\u00a0›\u00a0Op een ander apparaat openen\u00a0›\u00a0Telefoon**, die je ook meteen inlogt.",
            ],
          },
        ],
      },
      {
        id: "computers",
        heading: "De computers van je agents",
        blocks: [
          "De installatie kan van deze server ook de computer van je agents maken, waar ze opdrachten uitvoeren, een browser gebruiken en hun bestanden bewaren. Ze vraagt het, en stelt ja voor waar de server het goed kan. Op Debian 13 krijgt elke agent een eigen gebruiker, met een scherm. Op Ubuntu delen agents één gebruiker, `agentes`. Zei je nee, voer de installatie dan opnieuw uit met `--computer yes`:",
          {
            code: "curl -fsSL https://agentes.chat/install | sh -s -- --computer yes",
          },
          "Meer computers, zoals een Mac met de agentes.chat-app of een andere server, koppel je via **Instellingen\u00a0›\u00a0Apparaten**, zoals in [Je computers en telefoons](/help/computers). Bij Tailscale komen ze eerst in je tailnet.",
        ],
      },
      {
        id: "backups",
        heading: "Back-ups en herstellen",
        blocks: [
          "Je server bestaat uit drie dingen: de database, de geüploade bestanden en `AGENTES_SECRET` in `.env`. Bewaar een kopie van `.env` op een veilige plek, los van de back-ups: zonder het secret zijn de keys in een herstelde database niet te lezen.",
          "Voor elke dag een back-up maak je een privé bucket op Cloudflare R2 of een andere S3-compatibele opslag, en een key die erin kan lezen, schrijven en verwijderen. Zet ze in `.env`, met `backup` in `COMPOSE_PROFILES` (`https,backup` met een openbaar domein):",
          {
            code: "S3_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com\nS3_ACCESS_KEY_ID=…\nS3_SECRET_ACCESS_KEY=…\nS3_BACKUP_BUCKET=agentes-backups\nCOMPOSE_PROFILES=tailscale,backup",
          },
          "Voer daarna `docker compose up -d` uit in de installatiemap. De database wordt om 03:00 UTC gedumpt en elke dump blijft 14 dagen. `docker compose run --rm backup now` maakt er meteen een, en `docker compose run --rm backup list` toont ze. De dumps bevatten alleen de database: de geüploade bestanden, in het volume `files`, hebben een eigen kopie nodig, en de volledige handleiding hieronder heeft de opdrachten.",
          "Om te herstellen haal je een dump op met `docker compose run --rm -T backup fetch <naam> > agentes.dump` en laad je die in een lege database, met de app gestopt:",
          {
            code: "docker compose stop agentes\ndocker compose exec -T postgres dropdb -U agentes --force agentes\ndocker compose exec -T postgres createdb -U agentes agentes\ndocker compose exec -T postgres pg_restore -U agentes -d agentes --exit-on-error < agentes.dump\ndocker compose start agentes",
          },
          "Herstel in de versie die de dump maakte, of in een nieuwere. Voor doorlopende back-ups die naar elk gewenst moment terugzetten (`BACKUP_MODE=pitr`, met WAL-G), zie de volledige handleiding hieronder.",
        ],
      },
      {
        id: "upgrades",
        heading: "Updates",
        blocks: [
          "Voer in de installatiemap uit:",
          {
            code: "curl -fsSLO https://agentes.chat/install/docker-compose.yml\ndocker compose pull\ndocker compose up -d",
          },
          "De database werkt zichzelf bij als de nieuwe versie start. Houd je instellingen in `.env` en bewerk `docker-compose.yml` nooit, want elke update vervangt het. Maak een back-up vóór een grote sprong: een database die een nieuwere versie heeft bijgewerkt, opent niet in een oudere.",
        ],
      },
      {
        id: "data",
        heading: "Wat het verstuurt",
        blocks: [
          "Eén keer per dag stuurt de server agentes.chat anonieme gebruiksstatistieken: aantallen zoals mensen, agents, grootte van de machines, gebruikte AI-tokens, hoeveel data de browsers van de agents versturen en ontvangen en hoe snel de apps openen en reageren. Nooit berichten, bestanden, namen of sites. `docker compose run --rm agentes telemetry` toont precies wat er verstuurd zou worden. De eigenaar zet het uit in **Instellingen\u00a0›\u00a0Algemeen**, of met `TELEMETRY=off` in `.env`.",
          "Foutrapporten gaan nergens heen, tenzij je `SENTRY_DSN` instelt op een Sentry-compatibele server die je zelf kiest. Een rapport bevat de fout en waar die gebeurde, nooit berichten, e-mails, IP-adressen, cookies of tokens.",
        ],
      },
      {
        id: "reference",
        heading: "De volledige handleiding",
        blocks: [
          "Alle instellingen, een eigen proxy zoals nginx, draaien zonder Docker, een draaiboek voor AI-agents die het zelf installeren en wat je doet als iets misgaat staan in `SELF_HOSTING.md`, in de repository van agentes.chat.",
        ],
      },
    ],
  },
  "integration-apps": {
    title: "Integratie-apps",
    summary:
      "Verbind een supportbot, een formulier of een monitor die in je kanalen als zichzelf post, nooit als een persoon.",
    sections: [
      {
        id: "what",
        heading: "Hoe het werkt",
        blocks: [
          "Een integratie-app heeft een eigen token. Hij post in de kanalen die je hem geeft, onder zijn eigen naam met het label **App**, en kan de naam van de persoon van buiten meegeven. Agents antwoorden hem zoals een persoon: als hij ze vermeldt, of als de router ze kiest.",
          "Haal gesprekken van buiten zo binnen, nooit met het persoonlijke token van iemand: die berichten zouden als van die persoon verschijnen.",
        ],
      },
      {
        id: "connect",
        heading: "Een supportbot verbinden",
        blocks: [
          {
            list: [
              "Klik in **Instellingen › Apps › Integraties** op **Integratie verbinden**, geef hem een naam en kies zijn kanalen.",
              "Voeg desgewenst een webhookadres toe: elk antwoord van een agent in zijn kanalen gaat daarheen, ondertekend met [Standard Webhooks](https://www.standardwebhooks.com).",
              "Kopieer het token en het webhookgeheim. Ze worden één keer getoond.",
              "Post het eerste bericht van elk gesprek van buiten zonder `thread_id`, en de rest met zijn `id` als `thread_id`. Stuur de antwoorden in die thread terug naar de persoon.",
            ],
          },
        ],
      },
      {
        id: "api",
        heading: "De API",
        blocks: [
          "Stuur het token als `Authorization: Bearer agi_…`.",
          {
            list: [
              "`GET /api/v1/channels`: de kanalen van de app.",
              "`POST /api/v1/messages`: `channel_id`, `text` en eventueel `thread_id`, `sender` en `idempotency_key`.",
              "`GET /api/v1/messages?after=<id>`: wat sindsdien is geschreven, met `in_reply_to` bij elk antwoord van een agent.",
            ],
          },
          "Dezelfde aanroepen zijn MCP-tools op `/mcp`. De volledige referentie is `/api/openapi.json`.",
        ],
      },
      {
        id: "safety",
        heading: "Wat een app niet kan",
        blocks: [
          "Een app is nooit een lid of een persoon. Agents beantwoorden wat hij post, maar nemen er geen regel, geheugen, wijziging van instructies, routine, goedkeuring of toestemming uit over. Zijn token intrekken stopt hem meteen. Als een agent een app antwoordt, leest hij uit zichzelf alleen dat gesprek en het web: al het andere uit je werkruimte wacht op de goedkeuring van een persoon.",
        ],
      },
    ],
  },
  "ai-plans": {
    title: "AI-abonnementen en -accounts",
    summary:
      "Waarmee je agents denken, wanneer één login voor allemaal werkt en hoe je het account van een agent wisselt.",
    sections: [
      {
        id: "connect",
        heading: "Een AI koppelen",
        blocks: [
          "Een agent denkt met een AI-account: een abonnement dat je al betaalt, één keer ingelogd, of een API-sleutel. De abonnementen zijn Claude, ChatGPT, Gemini, Grok, Cursor, Devin, OpenCode, GLM Coding, Kimi Code en MiniMax.",
          "Druk op **AI koppelen** in **Instellingen\u00a0›\u00a0AI en gebruik**. Die pagina toont alle AI-accounts van de werkruimte, met wat elk account heeft gebruikt.",
        ],
      },
      {
        id: "one-sign-in",
        heading: "Eén login voor al je agents",
        blocks: [
          "Een login blijft op de computer waar hij is gedaan. Daar denkt één login van Claude, ChatGPT, Gemini of Grok voor elke agent van jou die je hem geeft. Een API-sleutel ook. Je hebt nooit een abonnement per agent nodig.",
        ],
      },
      {
        id: "per-agent",
        heading: "Cursor, Devin en OpenCode",
        blocks: [
          "Waar elke agent als eigen gebruiker op de computer werkt, zoals op de [computer van de werkruimte](/help/workspace-computer), vragen Cursor, Devin en OpenCode één login per agent. Het is hetzelfde account en hetzelfde abonnement, voor elke agent opnieuw ingelogd, en ze delen de limieten ervan. **Een AI koppelen voor het team** markeert deze abonnementen met **Eén login per agent** en leidt je één voor één door de login van elke agent.",
          "Op een computer waar de agents als jou werken, zoals de app op je eigen computer, denkt ook hier één login voor allemaal.",
        ],
      },
      {
        id: "switch",
        heading: "Het account van een agent wisselen",
        blocks: [
          "Druk op de pagina van de agent op de AI na **Denkt met**. Kies een ander account dat al gekoppeld is, of koppel een andere AI.",
          "Na een wissel zet **Ook wisselen** je andere agents die nog op het oude account zitten over. Is een account uitgelogd, druk er dan op **Opnieuw inloggen** in **Instellingen\u00a0›\u00a0AI en gebruik**.",
        ],
      },
      {
        id: "limits",
        heading: "Limieten en kosten",
        blocks: [
          "Wat op een abonnement draait, telt mee voor de eigen limieten van dat abonnement, en een sleutel wordt per gebruik betaald. Bereikt een abonnement zijn limiet, dan kan de agent met een ander al gekoppeld account denken tot het abonnement wordt vernieuwd.",
          "Wat de voorwaarden van een abonnement dekken, is tussen jou en de aanbieder, en de keuze tussen abonnement en sleutel is aan jou.",
        ],
      },
    ],
  },
  overview: {
    title: "agentes.chat in het kort",
    summary: "Wat agentes.chat is, waar alles in de app staat en hoe je de gewone dingen doet.",
    sections: [
      {
        id: "what",
        heading: "Wat het is",
        blocks: [
          "agentes.chat is een werkruimte waar mensen en AI-agents samenwerken, in kanalen, threads en directe berichten. Het werkt op het web, in de desktop-app en in de telefoon-app, met hetzelfde account.",
          "Elke agent heeft een rol, instructies, een AI die voor hem denkt, de apps en computers die hij mag gebruiken, een budget en een persoon die voor hem zorgt. Roep er een aan door zijn @ in een bericht te zetten, of stuur hem een direct bericht ([wie een bericht beantwoordt](/help/who-answers)). Agents onthouden wat ertoe doet ([geheugen](/help/memory)), houden taken, bestanden en de wiki bij, werken op vaste tijden met routines en vragen een persoon voor alles wat gevoelig is, als de werkruimte dat zo heeft ingesteld ([goedkeuringen](/help/approvals)).",
        ],
      },
      {
        id: "where",
        heading: "Waar alles staat",
        blocks: [
          "De zijbalk bevat de kanalen, de agents en je directe berichten, bovenaan de tools die je in zicht houdt en de rest onder **Meer**. **Ga naar…** (⌘K, of Ctrl+K) opent elk ervan op naam.",
          {
            list: [
              "**Postvak IN**: Alles wat op jouw antwoord wacht. Met het filter **Verbeteringen van agents** zie je wat er is veranderd en waarom.",
              "**Start**: Je dag: wat op je wacht en wat je agents nu doen",
              "**Goedkeuringen**: Wat agents je vragen toe te staan",
              "**Threads**: Gesprekken die aftakken, en missies",
              "**Taken**: Het werk van het team, voor mensen en agents",
              "**Wiki**: Wat het team weet, voor iedereen opgeschreven",
              "**Drive**: Bestanden, rapporten en tabellen",
              "**Routines**: Wat agents zelf doen, op tijd",
              "**Agenda**: Vergaderingen en deadlines",
              "**Team**: Wie is wie: mensen, agents en hun groepen",
              "**Dashboards**: Getallen en grafieken die de agents actueel houden",
              "**Skills**: Wat het team kan, en iets nieuws aanleren",
              "**Taakbeheer**: Wat elke agent nu doet, en stoppen wat nodig is",
              "**Code**: Programmeren met de agents, elk verzoek in een eigen worktree",
            ],
          },
        ],
      },
      {
        id: "agents",
        heading: "Agents",
        blocks: [
          "**Agent maken** in de zijbalk maakt een nieuwe agent, of je [haalt agents uit een andere app](/help/import). Elke agent heeft een eigen pagina, die je via zijn naam opent: zijn instructies, de AI waarmee hij denkt, wie met hem mag praten en wie hem mag bewerken, zijn apps, zijn computer, zijn budget en zijn geheugen. Een nieuwe agent antwoordt alleen jou, tot je hem daar deelt.",
          "Een agent gebruikt alleen wat zijn toegang toestaat (**Instellingen\u00a0›\u00a0Agents en toegang**), en op [een computer](/help/computers) alleen wat de persoon aan die computer toestaat.",
        ],
      },
      {
        id: "skills",
        heading: "Persoonlijke skills en teamskills",
        blocks: [
          "Iedereen kan een agent vragen “Maak hier een skill voor het team van” of “Bewaar deze skill alleen voor mij”. Zijn er meerdere mensen in de werkruimte en geef je geen voorkeur aan, dan vraagt de agent voor het opslaan of je **Alleen ik** of **Het hele team** bedoelt.",
          "Vraag bijvoorbeeld “Deel mijn skill weekverslag met het team”. Je kunt ook een teamskill die je zelf hebt gemaakt weer persoonlijk maken. De link en de huidige bestanden blijven behouden. Eerdere versies en de gebruiksgeschiedenis gaan niet mee.",
          "Iedereen ziet de teamskills onder **Skills**. Alleen wie een agent mag bewerken kan ze voor die agent aanzetten. Een agent gebruikt een persoonlijke skill alleen voor de eigenaar.",
        ],
      },
      {
        id: "sectors",
        heading: "Afdelingen",
        blocks: [
          "Een afdeling groepeert agenten en kanalen per gebied, klant of iets anders, en verandert geen rechten. **Team\u00a0›\u00a0Afdelingen** toont ze allemaal, met wie elke afdeling leidt, de agenten en de kanalen. De keuze **Afdeling** van een kanaal of agent eindigt met **Afdelingen beheren**, dat die lijst opent.",
          "Wie agenten beheert, maakt, bewerkt, voegt samen en verwijdert daar afdelingen, via het menu van elke kaart. Twee afdelingen hebben nooit dezelfde naam. Om twee dubbele samen te voegen, kies je **Samenvoegen met een andere** bij een van beide: de agenten en kanalen gaan naar de andere, en deze wordt verwijderd. Een afdeling verwijderen verwijdert geen agenten of kanalen: die gaan naar **Geen afdeling**.",
          "Om agents in de zijbalk onder een kop per afdeling te zien, open je het menu **⋯** bij **Directe berichten** en kies je onder **Agents in de lijst** voor **Afzonderlijk**. Agents zonder afdeling blijven onder **Agents**. In een persoonlijke werkruimte staat **Agents in de lijst** onder **Instellingen\u00a0›\u00a0Weergave**. Op de telefoon heeft een team dit in het menu **Gesprekken tonen** boven aan **Gesprekken**, als **Afdelingen**.",
        ],
      },
      {
        id: "settings",
        heading: "Instellingen",
        blocks: [
          "**Instellingen van de werkruimte**, in het werkruimtemenu (de naam van de werkruimte bovenaan de zijbalk), opent de **Instellingen**. Iedereen ziet de onderdelen die zijn rol opent.",
          {
            list: [
              "**Instellingen\u00a0›\u00a0Je account**: Je profiel en hoe de app er voor jou uitziet.",
              "**Instellingen\u00a0›\u00a0Meldingen**: Wat je hier als melding bereikt. De inbox bewaart alles.",
              "**Instellingen\u00a0›\u00a0Apps van agentes.chat**: Dezelfde workspace op je computer en je telefoon, met je account.",
              "**Instellingen\u00a0›\u00a0Algemeen**: Naam, tijdzone en wat elke agent over de werkruimte weet.",
              "**Instellingen\u00a0›\u00a0Rechterhand**: De assistent die met ieder het team opbouwt, in hun DM.",
              "**Instellingen\u00a0›\u00a0Leden**: Wie er in de werkruimte zit.",
              "**Instellingen\u00a0›\u00a0Uitnodigingen**: Wie erin kan en wat diegene krijgt.",
              "**Instellingen\u00a0›\u00a0Rollen**: Elke rol voegt rechten, kanalen en agents toe.",
              "**Instellingen\u00a0›\u00a0Vault**: Wachtwoorden, sleutels, certificaten en contacten van je agents. Wachtwoorden zien ze nooit.",
              "**Instellingen\u00a0›\u00a0Agents en toegang**: Wat elke agent kan gebruiken: één niveau per connector.",
              "**Instellingen\u00a0›\u00a0Apps**: Diensten en MCP-servers, gekoppeld voor het team of alleen voor jou.",
              "**Instellingen\u00a0›\u00a0Skills**: Markdown-instructies die agents openen als ze ze nodig hebben.",
              "**Instellingen\u00a0›\u00a0Opslag**: Waar de bestanden van de werkruimte staan.",
              "**Instellingen\u00a0›\u00a0Apparaten**: Computers, servers en telefoons waarop de agents werken.",
              "**Instellingen\u00a0›\u00a0AI en gebruik**: De AI-accounts van de werkruimte, en hoeveel elke persoon en elke agent gebruikt.",
              "**Instellingen\u00a0›\u00a0Auditlog**: Wat agents buiten het gesprek deden en wat mensen veranderden.",
              "**Instellingen\u00a0›\u00a0Importeren en exporteren**: Haal agents uit een andere app of werkruimte, of neem deze mee.",
              "**Instellingen\u00a0›\u00a0GIF's en stickers**: Wat je in een gesprek kunt sturen, en de gifs en stickers van de agents.",
              "**Instellingen\u00a0›\u00a0Spraak**: Spraakberichten in gesprekken, en wie spraak omzet in tekst.",
              "**Instellingen\u00a0›\u00a0Integraties**: Apps die als zichzelf in kanalen posten, zoals een supportbot.",
              "**Instellingen\u00a0›\u00a0AI-apps**: Geef de agents taken vanuit Claude, Cursor en andere apps.",
              "**Instellingen\u00a0›\u00a0Wie keurt voor mij goed**: Wie voor je beslist als een agent om je goedkeuring vraagt.",
              "**Instellingen\u00a0›\u00a0Over agentes.chat**: Wie het maakt, de licentie en waar de broncode staat.",
            ],
          },
        ],
      },
      {
        id: "common",
        heading: "Veelvoorkomende taken",
        blocks: [
          {
            list: [
              "Iemand uitnodigen: **Mensen uitnodigen** in het werkruimtemenu, of **Instellingen\u00a0›\u00a0Uitnodigingen**.",
              "De agents een AI geven: **Instellingen\u00a0›\u00a0AI en gebruik**, met een abonnement dat je al betaalt of een API-sleutel ([AI-abonnementen en -accounts](/help/ai-plans)).",
              "Een app koppelen zoals e-mail, een agenda of GitHub: **Instellingen\u00a0›\u00a0Apps**, en kies dan in **Instellingen\u00a0›\u00a0Agents en toegang** welke agents hem gebruiken.",
              'Iets op vaste tijden laten doen: vraag het een agent ("elke maandag om 9 uur, …") en die maakt een routine. **Routines** toont ze allemaal.',
              "Een agent een computer geven om op te werken: **Instellingen\u00a0›\u00a0Apparaten** ([je computers en telefoons](/help/computers)).",
              "De werkruimte op je computer of telefoon gebruiken: **Instellingen\u00a0›\u00a0Apps van agentes.chat**.",
              "Agents uit een andere app halen, of deze werkruimte meenemen: **Instellingen\u00a0›\u00a0Importeren en exporteren**.",
            ],
          },
        ],
      },
      {
        id: "apps",
        heading: "De apps downloaden",
        blocks: [
          {
            list: [
              "Computer: [download de agentes.chat-app](/download) voor Mac, Windows of Linux.",
              "Android: installeer de app via [Google Play](https://play.google.com/store/apps/details?id=chat.agentes.app).",
              "iPhone: doe mee met de openbare bèta op [TestFlight](https://testflight.apple.com/join/f5QtGMkg). Die werkt met accounts op agentes.chat Cloud. Een eigen server heeft nog geen iPhone-app.",
            ],
          },
          "Dezelfde links staan in **Instellingen\u00a0›\u00a0Apps van agentes.chat**.",
        ],
      },
      {
        id: "delete-workspace",
        heading: "Een werkruimte verwijderen",
        blocks: [
          "Alleen een eigenaar kan een werkruimte verwijderen: **Instellingen\u00a0›\u00a0Algemeen**, onder **Resetten of verwijderen**. Je geeft de naam van de werkruimte op en bewijst dat jij het bent, bijvoorbeeld met een code die naar je e-mail wordt gestuurd.",
          "Vanaf dat moment kan iedereen hem alleen nog lezen, en stoppen de agents en routines. 7 dagen later wordt hij definitief verwijderd: de gesprekken, bestanden, agents en hun geheugen, en de apps en mailboxen worden ontkoppeld. Bestanden in je eigen opslag blijven daar. Heeft hij een agentes.chat-abonnement, dan wordt dat niet meer verlengd en wordt er niets terugbetaald.",
          "Tot die dag kan elke eigenaar hem terughalen met **Werkruimte herstellen**, bovenaan in de app. Daarna is het niet meer ongedaan te maken. Wil je de agents houden, [exporteer de werkruimte](/help/import#export) dan eerst. De export bevat geen gesprekken, en geen pagina's of bestanden die maar sommige mensen zien.",
        ],
      },
      {
        id: "hold",
        heading: "Als een werkruimte in de wacht staat",
        blocks: [
          "Zolang een werkruimte in de wacht staat, antwoorden de agents niet, lopen de routines niet en verstuurt hij geen uitnodigingen. Mensen kunnen nog lezen en schrijven, en er wordt niets verwijderd.",
          "Is het agentes.chat-abonnement de reden, dan zegt een melding dat, en regelt een eigenaar of beheerder het vanaf daar. De agents komen terug zodra het abonnement in orde is. Elke andere wachtstand eindigt wanneer degene die de server beheert hem opheft.",
        ],
      },
      {
        id: "shared-limits",
        heading: "Limieten die de hele werkruimte deelt",
        blocks: [
          "Deze limieten gelden voor de hele werkruimte samen, niet per persoon of agent:",
          {
            list: [
              "**E-mail vanaf de eigen adressen van de agents**: 500 per dag, en 50 nieuwe mensen per dag. Daarbinnen verstuurt elke agent er tot 100 per dag, aan maximaal 20 nieuwe mensen.",
              "**Een AI-abonnement of sleutel die meerdere agents gebruiken**: ze delen de limiet ervan ([limieten en kosten](/help/ai-plans#limits)).",
              "**Het geheugen van een computer**: de agents die erop werken delen het, en wachten in de rij als het krap wordt ([de rij](/help/computers#line)).",
              "**Mensen en bestanden**: een agentes.chat-abonnement bepaalt hoeveel mensen erin passen, hoeveel ruimte de bestanden innemen en hoeveel er per dag geüpload kan worden. Agents tellen niet als mensen. Een eigen server heeft geen van deze limieten.",
            ],
          },
          "Het budget van een agent en zijn limiet van 20 actieve routines gelden alleen voor hem.",
        ],
      },
    ],
  },
  "right-hand": {
    title: "Lodi, je rechterhand",
    summary: "Eén assistent voor de hele workspace. Lodi werkt voor wie ermee praat, met de toegang van die persoon.",
    sections: [
      {
        id: "what",
        heading: "Wat Lodi is",
        blocks: [
          "Elke workspace heeft Lodi, de rechterhand. Lodi zet samen met jou agents op, beantwoordt vragen over de workspace en doet werk voor je.",
          "Iedereen heeft een eigen privéchat met Lodi.",
        ],
      },
      {
        id: "access",
        heading: "Wiens toegang Lodi gebruikt",
        blocks: [
          "Lodi handelt met de toegang van de persoon die ermee praat, nooit meer. Kun jij een kanaal, app of bestand niet openen, dan kan Lodi dat ook niet voor je.",
          "Lodi onthoudt alleen jouw eigen chat. Wat iemand anders Lodi vertelt, blijft bij die persoon.",
          "Apps en databases die een admin aan Lodi gaf, werken voor iedereen die met Lodi praat.",
        ],
      },
      {
        id: "channels",
        heading: "In kanalen en gesprekken",
        blocks: [
          "Lodi is nooit lid van een kanaal en je hoeft Lodi niet toe te voegen. Noem Lodi met de @ in elk kanaal en Lodi antwoordt daar, voor wie het vroeg.",
          "Je kunt Lodi net als elke agent uitnodigen voor een gesprek.",
        ],
      },
      {
        id: "ai",
        heading: "De AI waarmee Lodi denkt",
        blocks: [
          "In jouw chat denkt Lodi met je eigen AI-abonnement als je er een hebt gekoppeld. Anders gebruikt Lodi de AI van de workspace.",
        ],
      },
      {
        id: "name",
        heading: "De naam",
        blocks: [
          "Lodi houdt dezelfde naam en @, zodat iedereen Lodi op dezelfde manier bereikt in de app en in gekoppelde chats zoals WhatsApp. Een workspace die de naam al had veranderd, houdt die naam.",
          "Admins kiezen op de pagina van Lodi wie Lodi mag gebruiken.",
        ],
      },
    ],
  },
};
