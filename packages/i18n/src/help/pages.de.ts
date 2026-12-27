import type { HelpSlug } from "./index";
import { packageGuide } from "./package-guide";
import type { HelpDocument } from "./types";

/** The help pages in de: a page not here shows in English. */
export const helpDe: Partial<Record<HelpSlug, HelpDocument>> = {
  "run-on-your-computer": {
    title: "agentes.chat auf deinem Computer ausführen",
    summary:
      "Die agentes.chat-App kann agentes.chat auch selbst ausführen, auf einem Mac, einem PC oder einem Linux-Computer, für dich oder ein kleines Team.",
    sections: [
      {
        id: "download",
        heading: "Lade die App herunter",
        blocks: [
          "[Lade die agentes.chat-App herunter](/download), für deinen Mac, PC oder Linux-Computer, und öffne sie. Wähle **Auf deinem eigenen Server**, drück **Weiter mit meinem Server** und dann **agentes.chat auf diesem Computer ausführen**.",
        ],
      },
      {
        id: "how",
        heading: "Wie es läuft",
        blocks: [
          "Es läuft in der App, mit einer eigenen eingebauten Datenbank, und speichert alles in einem Ordner auf diesem Computer, `.agentes` in deinem Benutzerordner. Sonst musst du nichts installieren: kein Docker, keine Datenbank zum Einrichten.",
          "Es startet mit der App und stoppt, wenn du sie beendest. Vor dem Beenden fragt die App nach, denn bis sie wieder offen ist, kann niemand agentes.chat nutzen. Um es eine Weile zu stoppen, ohne die App zu beenden, klick auf das agentes.chat-Symbol neben der Uhr und wähl **Stoppen** im **⋯**-Menü seiner Karte.",
        ],
      },
      {
        id: "who",
        heading: "Für wen es ist",
        blocks: [
          "Für dich oder ein kleines Team. Ein Mac mini, ein übriger PC oder ein Laptop, der an bleibt, ist ein gutes Zuhause dafür: Richte ihn ein wie unter [Eingeschaltet lassen](#keep-on). Auf einem Mac oder PC führst du agentes.chat mit der App aus, ohne Docker.",
          "Für ein größeres Team sieh dir [Welche Einrichtung passt](/help/install-on-a-server#choose) an. Deine Daten können später auf einen Server umziehen.",
        ],
      },
      {
        id: "keep-on",
        heading: "Eingeschaltet lassen",
        blocks: [
          "Auf einem Computer, den andere nutzen, richtest du es einmal ein. **Immer bereit** unter **Einstellungen\u00a0›\u00a0Dieser Computer\u00a0›\u00a0Übersicht** zeigt, was noch fehlt, jeweils mit dem einen Knopf, der es behebt:",
          {
            list: [
              "**Bei der Anmeldung öffnen** schaltet sich nach der Einrichtung von selbst ein.",
              "Schalte auf einem Mac die **Automatische Anmeldung** unter **Systemeinstellungen › Benutzer:innen & Gruppen** ein, damit die App nach einem Neustart öffnet. FileVault schaltet die automatische Anmeldung aus.",
              "Schalte auf einem Mac **Nach Stromausfall automatisch starten** unter **Systemeinstellungen › Energie** ein.",
              "Ein Mac bleibt wach, solange der Server läuft und **Von deinem Handy und deinem Team erreichbar** an ist. Unter Windows und Linux schaltest du den Ruhezustand in den Energieeinstellungen des Systems aus.",
            ],
          },
        ],
      },
      {
        id: "agents",
        heading: "Deine Agenten arbeiten auch hier",
        blocks: [
          "Deine Agenten arbeiten auch auf diesem Computer, in eigenen Ordnern, mit einem Browser und mit Claude Code oder Codex, wenn sie hier installiert sind.",
          "Agenten laufen hier als du. **Befehle** sind von Anfang an eingeschaltet, und damit erreichen die Agenten jedes Workspace, der diesen Computer nutzt, alles darauf, auch die Daten des Servers. Ausschalten kannst du sie unter **Einstellungen\u00a0›\u00a0Dieser Computer\u00a0›\u00a0Ordner und Werkzeuge**. Siehe [Was Agenten erreichen können](/help/computers#reach).",
        ],
      },
      {
        id: "another-workspace",
        heading: "Auch einem anderen Workspace leihen",
        blocks: [
          "Die Workspaces des Servers, den du hier betreibst, nutzen diesen Computer von selbst. Damit ihn auch ein Workspace an anderer Stelle nutzen kann, etwa einer auf agentes.chat Cloud, drück **Workspace hinzufügen** unten bei **Wer diesen Computer nutzt** unter **Einstellungen\u00a0›\u00a0Dieser Computer\u00a0›\u00a0Übersicht** oder **Server hinzufügen** unter **Einstellungen\u00a0›\u00a0Dieser Computer\u00a0›\u00a0App-Einstellungen**. Melde dich bei diesem Workspace an und drück **Erlauben**, wenn die App fragt.",
          "Jeder Workspace bekommt hier eigene Agenten und Ordner. **Befehle** sind auch für ihn von Anfang an eingeschaltet. Schalte sie in der Frage der App aus, bevor du **Erlauben** drückst, oder später unter **Einstellungen\u00a0›\u00a0Dieser Computer\u00a0›\u00a0Ordner und Werkzeuge**, wo jeder Workspace einen eigenen Schalter hat und die App nachfragt, bevor sie einen wieder einschaltet.",
        ],
      },
      {
        id: "reach",
        heading: "Vom Handy und für dein Team",
        blocks: [
          "**Von deinem Handy und deinem Team erreichbar** bringt agentes.chat in Tailscale, ein privates Netzwerk für deine Geräte: Dein Handy und die Personen, die du einlädst, treten ihm bei, und sonst kann niemand agentes.chat erreichen. Tailscale ist kostenlos: https://tailscale.com/download. Ist es aus, funktioniert agentes.chat nur auf diesem Computer.",
          "Teilt dieser Computer auf Tailscale schon etwas anderes über Port 443, nimmt agentes.chat Port 8443, und seine Adresse endet auf `:8443`.",
        ],
      },
      {
        id: "password",
        heading: "Anmelden auf anderen Geräten",
        blocks: [
          "Der Inhaber startet ohne Passwort: Die App meldet dich auf diesem Computer an. Um dich im Browser eines anderen Computers anzumelden, leg unter **Einstellungen\u00a0›\u00a0Dein Konto** eins an. Bis dahin weist **Einstellungen\u00a0›\u00a0Dieser Computer\u00a0›\u00a0Server auf diesem Computer** darauf hin, und **Passwort anlegen** öffnet diese Seite. Die Handy-App verbindet sich, wenn du den QR-Code unter **Auf deinem Handy** in **Einstellungen\u00a0›\u00a0Dieser Computer\u00a0›\u00a0Server auf diesem Computer** scannst. Dafür muss **Von deinem Handy und deinem Team erreichbar** an sein.",
          "Löscht der Inhaber sein Konto unter **Einstellungen\u00a0›\u00a0Dein Konto**, ist es 7 Tage später endgültig weg, und die Workspaces, in denen nur er war, verschwinden mit ihm. Bis dahin meldest du dich an und drückst **Konto wiederherstellen**, um es zurückzuholen. Ist es weg und kein Konto mehr übrig, öffnet die App ihr Willkommensfenster, um einen neuen Inhaber anzulegen. Haben andere noch ein Konto, meldet sich jeder mit seiner eigenen E-Mail an.",
        ],
      },
      {
        id: "updates",
        heading: "Updates",
        blocks: [
          "Die App sucht selbst nach Updates. Ist **Updates nachts von selbst installieren** unter **Einstellungen\u00a0›\u00a0Dieser Computer\u00a0›\u00a0App-Einstellungen** an, installiert sie sie zwischen 3:00 und 5:00, solange die App offen ist. Das ist von Anfang an an, wenn der Server hier läuft. Sonst drück **Aktualisieren und neu öffnen**. Der Server und alle Agenten starten damit neu. Vorher wird die Datenbank kopiert, und antwortet die neue Version nicht innerhalb von 3 Minuten, kehrt die App von selbst zur vorherigen Version und ihren Daten zurück.",
        ],
      },
      {
        id: "backups",
        heading: "Backups",
        blocks: [
          "Ist **Jede Nacht sichern** an (ab App-Version 0.8.1), unter **Sicherungen** in **Einstellungen\u00a0›\u00a0Dieser Computer\u00a0›\u00a0Server auf diesem Computer**, speichert die App jede Nacht um 3:00 die Datenbank, die Dateien und `.env` in `.agentes/backups` in deinem Benutzerordner. Ein Computer, der da schlief, sichert, sobald er wach ist. **Jetzt sichern** macht dasselbe sofort. Jede Sicherung stoppt den Server kurz, und die zwei neuesten bleiben erhalten.",
          "**Kopieren nach** legt jede neue Sicherung zusätzlich in einen Ordner deiner Wahl, etwa auf einen USB-Stick oder in iCloud Drive, wo die zwei neuesten bleiben. Sie enthalten deine Schlüssel: Behalte sie für dich. **Wiederherstellen** setzt agentes.chat auf eine Sicherung zurück: Nachrichten, Dateien und Einstellungen. Es stoppt dafür eine Minute, und was vorher da war, bleibt im Sicherungsordner.",
        ],
      },
      {
        id: "uninstall",
        heading: "Neu anfangen oder deinstallieren",
        blocks: [
          "Alles, was agentes.chat auf diesem Computer speichert, liegt in Ordnern in deinem Benutzerordner, nicht in der App. Wenn du die App in den Papierkorb legst, wird also nichts davon gelöscht, und agentes.chat stoppt nicht, falls es läuft.",
          "Um neu anzufangen, drück **Löschen und neu anfangen** in **Einstellungen\u00a0›\u00a0Dieser Computer\u00a0›\u00a0Server auf diesem Computer**. agentes.chat stoppt hier, und alles, was es enthält, wird in einen neuen Ordner in deinem Benutzerordner verschoben, der `agentes.chat erased` mit dem Datum des Tages heißt. Dort bleibt es, bis du ihn löschst. Was seine Agenten auf diesem Computer gespeichert hatten, etwa ihre Browser und Anmeldungen, wird aus `.agentes-runner` gelöscht. Seine Workspaces verschwinden für alle, die sie nutzen. Danach öffnet die App ihre Einrichtung, und du richtest es mit einem neuen Inhaber-Konto neu ein. Die Dateien der Agenten, in `agentes` in deinem Benutzerordner, bleiben, wo sie sind.",
          "Um es später zurückzuholen, beende die App, leg einen neueren Ordner `.agentes` beiseite, falls es einen gibt, benenne den Ordner `agentes.chat erased` in `.agentes` um, öffne die App und richte es auf diesem Computer wieder ein. Es startet mit seinen Workspaces und seinem Eigentümer, wie sie waren. Was seine Agenten auf diesem Computer gespeichert hatten, kommt nicht zurück, sie müssen sich also neu anmelden.",
          "So entfernst du agentes.chat ganz von diesem Computer:",
          {
            list: [
              "Schalte **Bei der Anmeldung öffnen** unter **Einstellungen\u00a0›\u00a0Dieser Computer\u00a0›\u00a0App-Einstellungen** aus.",
              "Beende die App. Das Fenster zu schließen reicht nicht. Auf einem Mac klickst du auf ihr Symbol im Dock und wählst im Menü agentes.chat oben am Bildschirm **agentes.chat beenden**, oder du drückst ⌘Q. Unter Windows und Linux klickst du auf das agentes.chat-Symbol neben der Uhr und wählst **agentes.chat beenden**. Fragt sie **agentes.chat beenden?**, drück **Beenden**.",
              "Lösch die App. Auf einem Mac legst du sie in den Papierkorb. Unter Windows und Linux deinstallierst du sie wie jede andere App.",
              "Lösch diese Ordner in deinem Benutzerordner. Sie enthalten deine Daten, und einmal gelöscht kommen sie nicht zurück. Leg also vorher woanders ein Backup ab, falls du sie noch brauchen könntest: `.agentes` (Nachrichten, Dateien, Konten, Einstellungen und Backups), jeden Ordner `agentes.chat erased`, `.agentes-runner` (was die Agenten auf diesem Computer speichern, etwa ihre Browser und Anmeldungen) und `agentes` (die Dateien der Agenten). Ordner, deren Name mit einem Punkt beginnt, sind ausgeblendet. Auf einem Mac öffnest du deinen Benutzerordner im Finder und drückst ⇧⌘. (Umschalt, Befehl und die Punkttaste), um sie zu zeigen.",
              "Lösch die Ordner der App selbst. Sie enthalten nur ihre Einstellungen, die Anmeldungen ihres Fensters und ihre Protokolle. Auf einem Mac: alles, dessen Name mit `chat.agentes.desktop` beginnt, in den Ordnern Application Support, Caches, HTTPStorages, Logs, Preferences und WebKit von `~/Library`, und `agentes.chat.plist` in `~/Library/LaunchAgents`. Unter Windows: `%APPDATA%\\chat.agentes.desktop` und `%LOCALAPPDATA%\\chat.agentes.desktop`. Unter Linux: `~/.config/chat.agentes.desktop` und `~/.local/share/chat.agentes.desktop`. Auf einem Mac öffnest du einen dieser Ordner, indem du im Finder ⇧⌘G drückst und seinen Pfad eingibst, etwa `~/Library/Caches`.",
            ],
          },
        ],
      },
      {
        id: "ai-programs",
        heading: "Claude Code und Codex",
        blocks: [
          "Die App findet Claude Code und Codex über den `PATH` deiner Login-Shell und in den üblichen Ordnern wie `~/.local/bin`, `/opt/homebrew/bin` und `/usr/local/bin`. Zeigt **Einstellungen\u00a0›\u00a0Dieser Computer\u00a0›\u00a0Ordner und Werkzeuge** **Nicht gefunden**, steht dort die Zeile, die es installiert. Führ sie im Terminal aus und drück dann **Erneut prüfen**.",
        ],
      },
      {
        id: "moving",
        heading: "Umzug auf einen Server",
        blocks: [
          {
            list: [
              "Beende die App und exportiere dann die Datenbank mit der Kopie des Servers, die in der App steckt. Auf einem Mac:",
            ],
          },
          {
            code: "BUN_BE_BUN=1 /Applications/agentes.chat.app/Contents/MacOS/agentes-runner \\\n  ~/.agentes/app/current/server/native.js db dump --data ~/.agentes --out agentes.sql",
          },
          {
            list: [
              "[Installiere agentes.chat auf einem Server](/help/install-on-a-server), aber starte es noch nicht. Trag in seine `.env` das `AGENTES_SECRET` aus `~/.agentes/.env` ein und starte dann nur die Datenbank: `docker compose up -d postgres`.",
              "Lade den Dump: `docker compose exec -T postgres psql -U agentes -d agentes -v ON_ERROR_STOP=1 < agentes.sql`.",
              "Starte es mit `docker compose up -d`, kopiere `~/.agentes/files` hinein, wie es die vollständige Anleitung zeigt, und melde dich an wie vorher.",
            ],
          },
        ],
      },
    ],
  },
  "workspace-computer": {
    title: "Der Computer des Workspace",
    summary: "Jeder Workspace bekommt einen eigenen Computer, der immer läuft und auf dem seine Agenten arbeiten.",
    sections: [
      {
        id: "what",
        heading: "Was er ist",
        blocks: [
          "Ein Computer nur für diesen Workspace, der immer läuft. Jeder Agent hat darauf einen eigenen Benutzer, mit eigenem Ordner, Bildschirm, Browser und eigenen Dateien. Auf der Seite eines Agenten kannst du ihm bei der Arbeit zusehen und die Steuerung übernehmen, wenn nötig.",
        ],
      },
      {
        id: "own",
        heading: "Deine eigenen Computer und Handys",
        blocks: [
          "Agenten können auch auf Computern und Handys arbeiten, die du mitbringst: einem Mac oder PC mit der agentes.chat-App, einem Server, einem Android-Handy oder einem iPhone. Siehe [Deine Computer und Handys](/help/computers).",
        ],
      },
      {
        id: "plans",
        heading: "Deine KI-Abos",
        blocks: [
          "Deine Agenten können mit deinem eigenen KI-Abo denken, etwa Claude, ChatGPT, GLM oder Kimi, angemeldet auf diesem Computer: Du brauchst keinen API-Schlüssel. Das Konto bleibt auf diesem Computer, und agentes.chat sieht nie das Passwort oder den Zugang.",
          "Die Abos AI Pro und Ultra von Google funktionieren hier nicht: Die Bedingungen von Google erlauben sie nicht in anderen Produkten. Ein Gemini-API-Schlüssel funktioniert.",
        ],
      },
      {
        id: "size",
        heading: "Seine Größe",
        blocks: ["CPUs, Arbeitsspeicher und Speicherplatz siehst du unter **Einstellungen › Geräte**."],
      },
      {
        id: "trouble",
        heading: "Wenn er nicht mehr antwortet",
        blocks: ["Meist ist er nach ein paar Minuten wieder da, und wir kümmern uns darum: Du musst nichts tun."],
      },
    ],
  },
  computers: {
    title: "Deine Computer und Handys",
    summary:
      "Bring einen Mac, einen PC, einen Linux-Computer, einen Server oder ein Handy mit, und deine Agenten arbeiten darauf. Auf agentes.chat Cloud genauso wie auf einem eigenen Server.",
    sections: [
      {
        id: "app",
        heading: "Mit der agentes.chat-App",
        blocks: [
          "Installiere die App auf dem Computer, öffne sie und melde dich bei deinem Workspace an. Sie fragt **Agenten von <workspace> diesen Mac nutzen lassen?** (diesen PC unter Windows, diesen Computer unter Linux). Wähle, wer ihn nutzen darf, und drück **Erlauben**. Das ist alles.",
          "Schon angemeldet? Öffne **Einstellungen\u00a0›\u00a0Dieser Computer\u00a0›\u00a0Übersicht** und drück unter **Wer diesen Computer nutzt** **Erlauben** in der Zeile des Workspace. Nicht dabei? Drück **Workspace hinzufügen** unten in dieser Liste und melde dich an.",
        ],
      },
      {
        id: "web",
        heading: "Über die Website",
        blocks: [
          "Drück unter **Einstellungen › Geräte** auf **Gerät verbinden**:",
          {
            list: [
              "**Dieser Mac** oder **Dieser PC**: öffnet die App, die dich vorher fragt.",
              "**Ein anderer Computer**: Installiere dort die App, melde dich mit deinem Konto an und drück **Erlauben**. Er erscheint hier von selbst.",
              "**Ein Server oder VPS**: Führe eine Zeile in seinem Terminal aus und lass ihn dann beitreten. Die Zeile funktioniert einmal, 10 Minuten lang.",
            ],
          },
          "Mit einem Klick verbindet sich die App nur mit einer Adresse mit https, etwa einer von Tailscale, die auf `.ts.net` endet. Bei einer einfachen http-Adresse nimm die Zeile fürs Terminal.",
        ],
      },
      {
        id: "phones",
        heading: "Handys",
        blocks: [
          "Ein Android-Handy verbindet sich über jeden Computer, der schon verbunden ist: per Kabel oder über WLAN ab Android 14 mit dem Sicherheitsupdate vom Mai 2026. Ein iPhone verbindet sich über einen Mac mit der App und Xcode, den Rest richtet die App ein. Beides beginnt bei **Gerät verbinden**.",
        ],
      },
      {
        id: "who",
        heading: "Wer es nutzen darf",
        blocks: [
          "Ein neues Gerät ist nur für dich: **Nur ich** heißt du und die Agenten, die für dich arbeiten. Öffne es für alle im Workspace oder für bestimmte Personen und Rollen, gleich beim Erlauben oder später auf seiner Seite unter **Einstellungen › Geräte**.",
        ],
      },
      {
        id: "open",
        heading: "Solange die App offen ist",
        blocks: [
          "Agenten arbeiten auf einem Computer nur, solange die App dort läuft und der Computer wach ist. Wenn die App fragt, lass **Bereithalten: agentes.chat bei der Anmeldung öffnen** angehakt. Ein Computer, der aus ist oder schläft, zeigt **Offline**, und die Agenten warten, bis er wieder da ist.",
        ],
      },
      {
        id: "pausing",
        heading: "Pausieren und trennen",
        blocks: [
          "Auf dem Computer pausiert das agentes.chat-Symbol neben der Uhr die Agenten aller Workspaces oder nur eines Workspace. Unter **Einstellungen\u00a0›\u00a0Dieser Computer\u00a0›\u00a0Übersicht** pausiert der Schalter eines Workspace nur diesen einen, und **Trennen** in seinem **⋯**-Menü trennt ihn. Während der Pause startet nichts Neues, und was gerade läuft, wird noch fertig. Beim Trennen bleiben die Ordner der Agenten auf der Festplatte.",
          "Auf der Website trennst du ein Gerät mit **Entfernen** auf seiner Seite.",
        ],
      },
      {
        id: "organizations",
        heading: "Mehrere Workspaces, ein Computer",
        blocks: [
          "Melde dich in derselben App bei jedem Workspace an und drück für jeden **Erlauben**. Workspaces auf agentes.chat Cloud und auf deinen eigenen Servern können sich einen Computer teilen (ab App-Version 0.6.1). Jeder hat dort eigene Agenten und Ordner, und wenn du einen trennst, bleiben die anderen unberührt.",
          "Ein Server, den die App auf diesem Computer ausführt, ist schon verbunden und braucht nichts. Um den Computer auch einem Workspace an anderer Stelle zu leihen, sieh dir [Auch einem anderen Workspace leihen](/help/run-on-your-computer#another-workspace) an.",
          "Nutzt du die App auf einem Laptop nur als Fenster zu deinem Workspace? Wenn sie fragt, ob Agenten den Laptop nutzen dürfen, bleibt sie mit **Nicht jetzt** ein einfaches Fenster.",
          "Ein Server, der mit der Terminal-Zeile verbunden wurde, arbeitet für einen Workspace. Wird er von einem anderen Workspace aus verbunden, wechselt der Server zu diesem, und der erste erreicht ihn nicht mehr. Für mehrere Workspaces auf einem Computer nutze die App.",
        ],
      },
      {
        id: "line",
        heading: "Wenn Agenten in der Warteschlange stehen",
        blocks: [
          "Jede Arbeit eines Agenten braucht Arbeitsspeicher des Computers. Wird der freie Speicher knapp, wartet die nächste in der Warteschlange, bis eine andere endet. Menschen kommen zuerst dran. Die Zahl der CPUs ändert daran nichts.",
          "Ein Computer mit 4 GB Arbeitsspeicher führt zwei oder drei Arbeiten gleichzeitig aus, einer mit 8 GB etwa neun, mit 16 GB etwa 22 und mit 32 GB etwa 48. Ein Mac oder PC führt bis zu acht aus. Browser und Desktops, die Agenten offen lassen, brauchen ebenfalls Speicher. Für eine kürzere Warteschlange nutze einen Computer mit mehr Arbeitsspeicher oder verbinde einen weiteren und verteile die Agenten auf beide. Workspaces, die sich einen Computer teilen, teilen sich seinen Speicher.",
        ],
      },
      {
        id: "folders",
        heading: "Ordner",
        blocks: [
          "Jeder Agent hat immer einen eigenen Ordner, in `~/agentes/<workspace>`. Weitere Ordner gibst du nur auf dem Computer selbst frei, nie über die Website: in der App unter **Einstellungen\u00a0›\u00a0Dieser Computer\u00a0›\u00a0Ordner und Werkzeuge** oder auf einem Server mit `agentes-runner folders allow`. Jeder Workspace gibt seine eigenen Ordner frei: Was du für einen freigibst, gilt nur für dessen Agenten. Einen Ordner zu entfernen löscht nichts. Es nimmt nur den Zugriff weg.",
        ],
      },
      {
        id: "reach",
        heading: "Was Agenten erreichen können",
        blocks: [
          "Agenten laufen als du, der Benutzer des Computers. Ihre Datei-Tools bleiben in ihren Ordnern, aber ein Befehl kann alles lesen, was du lesen kannst:",
          {
            list: [
              "deine Dateien und Anmeldungen",
              "die Ordner anderer Agenten, auch die anderer Workspaces, und die Logins, die ihre Browser speichern",
              "das Token, das diesen Computer verbindet",
              "auf einem Computer, der auch agentes.chat ausführt, dessen Datenbank und Schlüssel in `.agentes`",
            ],
          },
          "agentes.chat lehnt Befehle ab, die seine Schlüssel, Tokens und Anmeldungen nennen, aber das ist eine Regel, keine Mauer. **Befehle** sind von Anfang an eingeschaltet. Schalte sie in der Frage der App aus, bevor du **Erlauben** drückst, oder später unter **Einstellungen\u00a0›\u00a0Dieser Computer\u00a0›\u00a0Ordner und Werkzeuge**, wo jeder Workspace einen eigenen Schalter hat (ab App-Version 0.8.1) und die App nachfragt, bevor sie einen wieder einschaltet. Claude Code und Codex führen ihre eigenen Befehle im Ordner des Agenten aus, nach ihren eigenen Regeln, auch wenn Befehle aus sind.",
          "Für eine echte Mauer nimm einen Linux-Server. Unter Debian 13, installiert mit `--system`, ist jeder Agent ein eigener Benutzer. Unter Ubuntu teilen sich die Agenten einen Benutzer, `agentes`: Sie sehen die Ordner der anderen, aber nicht deine oder die des Servers. Oder gib den Agenten einen eigenen Computer.",
        ],
      },
    ],
  },
  "agent-packages": packageGuide({
    title: "Eine .agentes-Datei erstellen",
    summary:
      "Stelle ein Team in einer Datei zusammen. Lodi zeigt die geplanten Änderungen und welche Apps deine Zustimmung brauchen.",
    skill: "Einem Agenten das Erstellen von Paketen beibringen",
    install:
      "Kopiere den Block in `SKILL.md` und packe nur diese Datei in `create-agent-package.zip`. Wähle unter **Skills › Etwas Neues beibringen › .zip-Datei** im Web oder **Skills › Skill installieren › .zip hochladen** auf dem Smartphone das ZIP aus, installiere den Skill und wähle den Agenten dafür.",
    ask: "Bitte ihn zum Beispiel „Erstelle ein .agentes-Paket für zwei Videoagenten mit Schnittboard und Wiki-Anleitung. Nur der Agent für Drehbücher soll Notion nutzen.“",
    description:
      "Zum Erstellen, Prüfen und Korrigieren von .agentes-Paketen mit Agenten, Skills, Wiki, Board, Routinen, MCP-Anfragen und Plugins für Lodi.",
    plan: "Kläre die Rolle und Ergebnisse jedes Agenten, die Zeitzone und wer welche App braucht. Verwende nur für dieses Team vorgesehene Dateien.",
    optional:
      "Das Beispiel im Skill zeigt optionale Felder. Lass weg, was nicht gewünscht ist. Möglich sind bis zu 40 Skills, 100 Seiten, 40 Spalten, 100 Aufgaben und 20 Routinen. stage erlaubt todo, in_progress, in_review, done und canceled. Nutze HH:mm und eine IANA-Zeitzone. Für tägliche Ausführung entfällt weekdays.",
    files:
      "Trage jeden Skill unter skills und bei den betreffenden Agenten ein. Der Name in skills/brief/SKILL.md muss brief sein. Lege Anhänge daneben ab. Schreibe die Seite in wiki/studio.md. folder bestimmt den Ort im Wiki.",
    validate:
      "Prüfe eindeutige Namen, Spalten, Agenten und Pfade. Schließe versteckte oder nicht deklarierte Dateien und symbolische Links aus. Höchstens 3.000 Dateien und 256 MiB vor und nach dem Packen.",
    deliver:
      "Erstelle mit run_code oder einem Packprogramm ein ZIP mit manifest.json im Stammverzeichnis und der Endung .agentes. Öffne es erneut, prüfe ZIP und JSON und hänge es mit upload_file oder einem ähnlichen Werkzeug an. Fehlen Dateiwerkzeuge, liefere Inhalte und Anleitung. Erkläre die Bestätigung bei Lodi und die separate Freigabe jeder App.",
    manifest: "Mit manifest.json beginnen",
    minimal:
      "Erstelle einen leeren Ordner team und speichere manifest.json in UTF-8. Erforderlich sind version 1, name und 1 bis 20 Agenten mit name, handle und instructions. Jeder eindeutige handle besteht aus 2 bis 32 ASCII-Kleinbuchstaben, Ziffern, Bindestrichen oder Unterstrichen und beginnt mit Buchstabe oder Ziffer.",
    instructions: "Lies das Briefing und erstelle eine Szenenliste für das Video.",
    resources: "Skills, Wiki, Board und Routinen hinzufügen",
    connections: "MCP-Verbindungen anfordern",
    purpose: "Vor dem Schreiben des Drehbuchs freigegebene Briefings lesen.",
    safety:
      "Fordere unter mcps bis zu 10 Verbindungen an. Trage die Kennungen unter agents und den Grund unter why ein. Nutze connector für die Katalog-ID oder url für eine öffentliche HTTPS-Adresse ohne Parameter. Füge keine Schlüssel, Token, Passwörter, Header oder Befehle ein.",
    signIn:
      "Wähle nach der Installation auf Lodis Karte **Verbinden** und melde dich an. Gib einen nötigen Schlüssel nur im Verbindungsformular ein. Ein neues persönliches Konto gibt den genannten Agenten Lese- und Schreibzugriff. Für ein vorhandenes Konto wähle **Zugriff prüfen**. Du kannst später zurückkehren.",
    plugins: "Plugins anfordern",
    pluginRule:
      "Fordere unter plugins bis zu 10 Plugins an, jedes für einen Agenten. Trage die ID unter plugin ein (heygen, whatsapp, x-api, telegram, app-store-connect oder google-play), die Kennung unter agent und den Grund unter why. Füge keine Schlüssel, Konten, Telefonnummern oder Befehle ein.",
    pluginInstall:
      "Wähle nach der Installation auf Lodis Karte neben jedem Plugin **Installieren** und folge den Schritten. Wenn du ein Plugin installierst, wird **Code ausführen** für seinen Agenten eingeschaltet.",
    video: "Freigegebene Drehbücher in Avatar-Videos umsetzen.",
    send: "Packen und an Lodi senden",
    archive:
      "Packe den Inhalt von team mit manifest.json ganz oben in `team.agentes`. Alternativ kannst du diesen Code mit Python 3 im übergeordneten Ordner ausführen.",
    review:
      "Sende Lodi eine Datei pro Nachricht oder erwähne @lodi im Kanal. Wähle **Inhalt prüfen**, um jeden Eintrag mit seinem Text zu sehen, abzuwählen, was du nicht willst, und die Agenten zu bearbeiten. Nur der Absender kann **Paket installieren** wählen. Routinen werden aktiv. Ein Agent, dessen @ vergeben ist, bekommt das nächste freie, etwa @luma-2. Ist der Name eines Skills oder einer Spalte vergeben, wird nichts installiert. Lass den Eintrag weg oder korrigiere das Paket und sende es erneut.",
  }),
  import: {
    title: "Bring deine Agenten mit",
    summary:
      "Hol Agenten aus einer anderen App oder einem anderen agentes.chat-Workspace, mit ihren Anweisungen, Skills, Routinen und ihrem Gedächtnis.",
    sections: [
      {
        id: "comes",
        heading: "Was mitkommt",
        blocks: [
          {
            list: [
              "Agenten, mit Name, Rolle, Abteilung, Anweisungen und Aussehen.",
              "Skills, eingeschaltet für die Agenten, die sie hatten.",
              "Öffentliche Kanäle, mit den Agenten darin.",
              "Routinen, aktiv und nach ihrem Zeitplan. Pausiere sie unter **Routinen**, wenn du willst.",
              "Gedächtnis: was sich jeder Agent merkt.",
              "Die eigenen Dateien jedes Agenten (der Dateiordner von OpenBot.run, ein OpenClaw-Workspace), in einem Ordner mit seinem Namen im **Drive**. Schlüssel, Logins und Systemdateien bleiben zurück, und nichts, was schon da ist, wird ersetzt.",
            ],
          },
        ],
      },
      {
        id: "never",
        heading: "Was nie mitkommt",
        blocks: [
          "Schlüssel, Passwörter, Logins und Chatverläufe kommen nie mit: Die Agenten denken mit der KI des Workspace. Manches hat hier noch keine Entsprechung oder sollte nie in einer Datei reisen. Du kannst es später neu anlegen.",
          "Dateien und Ordner werden in deinem Browser gelesen. Ein GitHub-Link geht über den Server des Workspace. Schlüssel- und Login-Dateien werden nie geöffnet, und nichts ändert sich, bevor du bestätigst.",
          "So kannst du [mit einem Skill eine .agentes-Datei erstellen](/help/agent-packages#skill).",
        ],
      },
      {
        id: "mcp",
        heading: "Mit MCP verbinden",
        blocks: [
          "MCP lässt deine KI-App auf diesen Workspace zugreifen, damit sie die Agenten hier selbst anlegt, mit ihren Anweisungen, Skills und Routinen. Wähle deine App, nimm **Mit MCP verbinden** und dann:",
          {
            list: [
              "Verbinde die Adresse, die der Schritt zeigt, mit den Schritten der App selbst. [So verbindest du jede App](/help/apps-de-ia#connect)",
              "Wähle auf der Anmeldeseite **Agenten, Routinen und Skills erstellen und bearbeiten**.",
              "Füge die Anfrage in die App ein. Die Agenten erscheinen im Schritt, sobald sie ankommen.",
            ],
          },
          "Wenn sich eine App nicht verbinden lässt, wähle **Aus einer Datei** oder **Nur die Anfrage**, je nachdem, was der Schritt zeigt. [Aus einer anderen App](/help/import#other-apps) erklärt die Anfrage.",
        ],
      },
      {
        id: "other-apps",
        heading: "Aus einer anderen App",
        blocks: [
          "Wähle **Grok Bot**, **ChatGPT dots** oder **Andere App**. Kopiere die Anfrage, füge sie in dieser App ein und bring dann zurück, was sie liefert: Zieh die Datei hinein oder füge die ganze Antwort ein. Wo das in jeder App geht:",
          {
            list: [
              "**Grok Bot**: im Chat mit deinem Bot. Er antwortet mit dem JSON: Kopiere die ganze Antwort.",
              "**ChatGPT dots**: in einem neuen Chat. Lade die Datei herunter, die es erstellt.",
              "**Claude**: in einer neuen Unterhaltung oder im Projekt deiner Agenten. Lade die Datei herunter, die es erstellt.",
              "**Manus**: in einer neuen Aufgabe. Die Datei steht in den Ergebnissen der Aufgabe.",
              "**Rakazo**: Schick sie an deinen Agenten. Er antwortet mit dem JSON: Kopiere die ganze Antwort.",
              "**OpenBot**: keine Anfrage nötig. Zieh den Tenant-Ordner hinein (agents.yaml, agents/, model.yaml, skills.yaml) oder füge seinen GitHub-Link ein.",
            ],
          },
        ],
      },
      {
        id: "export",
        heading: "Einen Workspace exportieren",
        blocks: [
          "**Einstellungen\u00a0›\u00a0Import und Export\u00a0›\u00a0Export** lädt eine .zip-Datei herunter, um deine Agenten in einen anderen Workspace mitzunehmen oder eine Kopie zu behalten. In der Datei:",
          {
            list: [
              "Agenten, mit Abteilung, Anweisungen, Modell und Aussehen",
              "Skills, mit der ganzen SKILL.md",
              "Öffentliche Kanäle, mit ihren Agenten",
              "Geplante Routinen (sie kommen auf der anderen Seite aktiv an)",
              "Das bestätigte, nicht umstrittene Gedächtnis aus dem Team und den öffentlichen Kanälen, bis zu 5.000 Einträge",
              "Wiki-Seiten als Markdown, in ihren Ordnern",
              "Die Dateien des Drive, in ihren Ordnern",
            ],
          },
          "Nie darin:",
          {
            list: [
              "API-Schlüssel und Passwörter",
              "Konnektoren und Logins",
              "Computer",
              "Unterhaltungen, Nachrichten und private Kanäle",
              "Wiki-Seiten und Dateien, die nur manche sehen, etwa aus privaten Kanälen und Direktnachrichten",
              "Nutzung, Kosten und Aktivitätsverlauf",
            ],
          },
          "Um die Datei zu nutzen, öffne im anderen Workspace **Einstellungen\u00a0›\u00a0Import und Export** und zieh die .zip hinein. So kommt alles mit außer dem Wiki und den Dateien, die in der .zip bleiben. Die Datei der Handy-App ist eine .json, ohne Wiki und ohne Dateien.",
        ],
      },
    ],
  },
  wiki: {
    title: "Das Wiki",
    summary: "Was das Unternehmen weiß, in Seiten, die miteinander verlinkt sind.",
    sections: [
      {
        id: "links",
        heading: "Links",
        blocks: [
          "Tippe [[, um eine andere Seite zu verlinken. Rückverweise und der Graph zeigen, wie Seiten zusammenhängen.",
        ],
      },
      {
        id: "agents",
        heading: "Wie Agenten es nutzen",
        blocks: ["Agenten lesen das Wiki, wenn sie antworten. Sie schreiben nur darin, wenn jemand darum bittet."],
      },
      {
        id: "obsidian",
        heading: "Einen Obsidian-Vault mitbringen",
        blocks: [
          "Zieh den Ordner des Vaults oder eine .zip davon in den Schritt Kontext der Einrichtung oder in den Import des Wikis. [[Links]], [[notiz|alias]] und [[notiz#abschnitt]] funktionieren weiter. Tags kommen aus dem Frontmatter und dem Text. Anhänge landen im Drive, und eingebettete Bilder und Dateien werden zu Karten auf der Seite. Callouts bleiben Callouts. Dataview-Abfragen kommen als Text an: Bitte einen Agenten, die Tabelle zu bauen. Canvases und die Einstellungen von Obsidian (.obsidian) bleiben draußen.",
        ],
      },
    ],
  },
  memory: {
    title: "Gedächtnis",
    summary: "Was jeder Agent aus Unterhaltungen und den Korrekturen des Teams lernt.",
    sections: [
      {
        id: "learns",
        heading: "Wie Agenten lernen",
        blocks: [
          "Agenten lernen aus Unterhaltungen und aus den Korrekturen des Teams. Was ein Agent weiß, kommt in seinen Kontext, wenn es relevant ist. Im Tab **Gedächtnis** kannst du bearbeiten, anheften oder archivieren, was falsch oder veraltet ist.",
        ],
      },
      {
        id: "permissions",
        heading: "Das Gedächtnis gibt keine Berechtigungen",
        blocks: ["Nichts im Gedächtnis erlaubt einem Agenten mehr. Was er darf, steht weiter unter **Apps**."],
      },
      {
        id: "proposals",
        heading: "Vorgeschlagene Änderungen",
        blocks: [
          "Wenn sich eine Lektion wiederholt, kann der Agent vorschlagen, seine eigenen Anweisungen oder den Kontext des Workspace zu ändern. Der Agent prüft den Vorschlag und erklärt, warum er ihn übernommen oder verworfen hat. Wähle im **Posteingang** den Filter **Verbesserungen der Agenten**, um den Verlauf zu sehen. Änderungen, die du bearbeiten darfst, kannst du dort rückgängig machen. Der Agent merkt sich das als Lektion, damit er die Änderung nicht wiederholt.",
        ],
      },
    ],
  },
  approvals: {
    title: "Freigaben",
    summary: "Heikle Aktionen warten auf einen Menschen, einmal oder für immer.",
    sections: [
      {
        id: "what",
        heading: "Was vorher fragt",
        blocks: [
          "Wenn ein Agent mergen, deployen, zurückrollen, etwas nach außen senden oder Daten löschen will, fragt er vorher. Das ist die Stufe **Nur Riskantes**. Ein neuer Workspace startet mit **Nie fragen**. Seine Stufe für alle Agenten steht unter **Einstellungen\u00a0›\u00a0Allgemein**. Auf der Seite des Agenten, unter **Freigaben**, lässt **Immer fragen** ihn vor jeder Änderung fragen, und mit **Nie fragen** fragt er gar nicht, auch nicht bei Merge, Deploy und Zahlungen. Die einzige Ausnahme ist, was von außen kommt: In einem Lauf, den der Webhook einer Routine oder die Nachricht einer verbundenen App gestartet hat, führt der Agent keine Befehle auf seinem Computer aus und ändert in verbundenen Apps nichts außer den eigenen Aktionen der Routine. Wenn nur Systeme deines Teams diesen Webhook aufrufen, kann die Person, die die Routine erstellt hat, in den Webhook-Einstellungen **Kommt von einem unserer Systeme** einschalten. Dann laufen ihre Läufe wie die jeder Routine. Die Anfrage erscheint unter **Freigaben** und in der Unterhaltung, mit der genauen Aktion und dem Grund.",
        ],
      },
      {
        id: "always",
        heading: "Einmal oder immer",
        blocks: [
          "Eine Freigabe gilt für genau eine Aktion, mit ihren Werten. Ändert der Agent irgendetwas, fragt er erneut.",
          "**Immer freigeben** lässt den Agenten diese Art von Aktion ab jetzt mit beliebigen Werten tun, ohne zu fragen. Bei der Anfrage einer Routine macht **Immer in dieser Routine** dasselbe nur für diese Routine. **Immer freigeben** steht im Menü **⋯** der Anfrage, nicht auf der Karte selbst. Es gibt es nur, solange der Agent auf der Stufe **Nur Riskantes** steht, auch für Merge und Deploy, aber nie für Sendungen aus einem Postfach (darüber entscheidet dessen Inhaber), für Anfragen, die der Agent bewusst an jemanden stellt, oder wenn etwas von außen den Lauf gestartet hat, etwa der Webhook einer Routine. **Immer in dieser Routine** gibt es nicht für Merge, Deploy, Rollback und Ähnliches. Rückgängig machen kannst du es unter **Apps** auf der Seite des Agenten oder in den Einstellungen der Routine.",
        ],
      },
      {
        id: "tool-levels",
        heading: "Jedes Tool einer verbundenen App",
        blocks: [
          "Jedes Tool einer per Adresse verbundenen App hat eine eigene Stufe, die du in **Einstellungen\u00a0›\u00a0Apps** bei den Tools dieser Verbindung wählst. Auf der Seite des Agenten zeigt **Apps**, welche Apps und Tools er nutzen darf.",
          {
            list: [
              "**Schaut nur**: liest und ändert nichts. Fragt nie.",
              "**Ändert Dinge**: erstellt und ändert, ohne zu fragen. Ein Agent auf **Immer fragen** fragt trotzdem.",
              "**Fragt nach deiner Freigabe**: fragt in der Unterhaltung vor jedem Aufruf.",
              "**Aus**: Agenten bekommen es nicht.",
            ],
          },
          "**Nie fragen** auf der Seite des Agenten geht all dem vor: Ein Agent auf dieser Stufe fragt nichts, auch nicht bei einem Tool auf **Fragt nach deiner Freigabe**. Ändert sich eine Stufe, während Anfragen warten, werden die abgebrochen, die nicht mehr fragen würden, und der Agent führt sie ohne Karte erneut aus. Was von außen kommt, wie oben beschrieben, wird stattdessen abgelehnt.",
        ],
      },
      {
        id: "sensitive",
        heading: "Heikle Tools",
        blocks: [
          "Ein Tool, das der Server der App als löschend, sendend oder zahlend markiert, kann nur auf **Fragt nach deiner Freigabe** oder **Aus** stehen.",
        ],
      },
      {
        id: "order",
        heading: "In welcher Reihenfolge freigegebene Aktionen laufen",
        blocks: [
          "In einem Durchgang führt ein Agent seine Aktionen in der Reihenfolge aus, in der er gefragt hat, egal in welcher Reihenfolge du sie freigibst. Eine Nachricht, die du schickst, während der Agent wartet, startet einen neuen Durchgang, und dessen Aktionen laufen nach den Anfragen, von denen der Agent wusste, dass sie schon warten. Anfragen aus verschiedenen Unterhaltungen warten nie aufeinander.",
          "Eine Anfrage, die seit mehr als 30 Minuten auf einen Menschen wartet, hält nichts auf. Eine freigegebene Aktion, die wartet, sagt worauf, mit **Freigeben** und **Ablehnen** für diese Anfrage und **Jetzt ausführen**, um ohne sie weiterzumachen.",
        ],
      },
      {
        id: "many",
        heading: "Mehrere auf einmal",
        blocks: [
          "Wo Anfragen auf dich warten, im Web und auf dem Handy, entscheiden **Alle freigeben** und **Alle ablehnen** alle Anfragen eines Agenten auf einmal.",
        ],
      },
      {
        id: "who",
        heading: "Wer freigibt",
        blocks: [
          {
            list: [
              "Der Inhaber des Agenten, für seine Anfragen.",
              "Alle, deren Rolle **Aktionen von Agenten freigeben** hat, für jeden Agenten.",
              "Die Personen, die ein Agent beim Fragen nennt, anstelle seines Inhabers.",
              "Wer jemanden unter **Wer für mich freigibt** vertritt, für das, worum diese Person gebeten wird. Merge, Deploy und andere riskante Aktionen nur, wenn das eingeschaltet ist.",
            ],
          },
          "Eine Aktion im eigenen Postfach von jemandem wartet nur auf diese Person. Neuer Zugriff für einen Agenten wartet auf die, die Agenten verwalten.",
          "Lodi, deine rechte Hand, kann außerdem für dich neue Agenten freigeben, die andere Agenten vorschlagen, und Änderungen an Modell, Budget und Kanälen eines Agenten, nur wenn du darum gebeten hast. Wer dich vertritt und was Lodi freigibt, legst du unter **Einstellungen\u00a0›\u00a0Dein Konto\u00a0›\u00a0Wer für mich freigibt** fest.",
        ],
      },
      {
        id: "refusing",
        heading: "Ablehnen",
        blocks: ["Sag, warum, wenn du willst: Der Agent liest es, passt seinen Plan an und behält es als Lektion."],
      },
      {
        id: "meetings",
        heading: "Meetings",
        blocks: [
          "Agenten schlagen nur Zeiten vor. Einladungen an Menschen gehen immer über die Person, die gefragt hat.",
        ],
      },
    ],
  },
  "who-answers": {
    title: "Wer auf eine Nachricht antwortet",
    summary: "Eine Erwähnung wählt den Agenten. Ohne sie wählt agentes.chat für dich, in dieser Reihenfolge.",
    sections: [
      {
        id: "order",
        heading: "Wie eine Nachricht ihren Agenten findet",
        blocks: [
          "Eine Nachricht, die einen Agenten mit @ erwähnt, geht an diesen Agenten. Eine Nachricht ohne Erwähnung wird von der ersten dieser Optionen gelesen, die der Workspace hat:",
          {
            list: [
              "**Jev**, ein kleines, schnelles Modell für genau solche Entscheidungen.",
              "**Ein kleines Modell über einen der API-Schlüssel des Workspace**, etwa Claude Haiku 5.5 oder GPT-6 Luna.",
              "**Dein eigenes Claude- oder ChatGPT-Abo**, für die Nachrichten, die du schreibst, auf einem Server, den du selbst betreibst. Es liest sie auf dem Computer, auf dem es angemeldet ist, und braucht ein paar Sekunden.",
              "**Einfache Regeln**: Eine Antwort an einen Agenten geht an ihn, ebenso eine Nachricht direkt nach eurer Unterhaltung oder eine Nachricht in einem Kanal, in dem du mit nur einem Agenten bist.",
            ],
          },
          "Wenn nichts davon passt, antwortet kein Agent. Erwähne einen Agenten, um ihn zu rufen.",
        ],
      },
      {
        id: "jev",
        heading: "Jev",
        blocks: [
          "Wenn agentes.chat deinen Workspace hostet, ist Jev inklusive. Auf einem Server, den du selbst betreibst, nutzt es den TypeSafe- oder OpenRouter-Schlüssel des Inhabers, etwa US$ 0,0001 pro Nachricht: [Jev einrichten](/help/jev#setup).",
        ],
      },
      {
        id: "plans",
        heading: "Warum dein Abo nur für deine Nachrichten wählt",
        blocks: [
          "Claude- und ChatGPT-Abos sind persönlich, deshalb wählt dein Abo nur für die Nachrichten, die du schreibst.",
        ],
      },
      {
        id: "see",
        heading: "Sehen, wer gewählt hat",
        blocks: ["Öffne den Haken unter einer Nachricht. Die letzte Zeile sagt, wer die Agenten gewählt hat."],
      },
    ],
  },
  jev: {
    title: "Jev",
    summary:
      "Ein schnelles Modell von TypeSafe, das schnelle Entscheidungen für deine Agenten trifft. Auf deinem eigenen Server ist es optional, mit eigenem Schlüssel.",
    sections: [
      {
        id: "what",
        heading: "Was es tut",
        blocks: [
          {
            list: [
              "**Wählt, wer antwortet.** Eine Nachricht ohne @-Erwähnung geht in unter einer Sekunde an den richtigen Agenten, auch wenn deine Agenten mit einem Abo denken und du keinen API-Schlüssel hast.",
              "**Hält das Gedächtnis ordentlich.** Es erkennt eine Wiederholung oder eine neuere Tatsache auch in anderen Worten: Die Wiederholung verschmilzt mit dem, was der Agent wusste, und die neuere Tatsache ersetzt die alte. Einmal am Tag räumt es den Rest auf.",
              "**Sieht den Bildschirm.** In ihrem Browser und auf ihrem Desktop finden Agenten Buttons und Felder anhand einer Beschreibung, schauen bei kleinen genauer hin und prüfen am Bild des Bildschirms, ob ein Schritt geklappt hat.",
              "**Liest weniger.** Jede Runde lädt nur die Tools, die der Agent wahrscheinlich braucht, also liest deine KI weniger und kostet weniger.",
            ],
          },
        ],
      },
      {
        id: "without",
        heading: "Ohne Jev",
        blocks: [
          "Alles funktioniert weiter, nur langsamer und weniger sorgfältig.",
          {
            list: [
              "**Wer antwortet:** Ein kleines Modell über einen deiner API-Schlüssel wählt, etwa Claude Haiku 5.5 oder GPT-6 Luna. Ohne Schlüssel wählt das eigene Claude- oder ChatGPT-Abo jeder Person für die Nachrichten, die sie schreibt, in ein paar Sekunden. Sonst erreicht eine Antwort oder Folgenachricht trotzdem ihren Agenten. Erwähne einen Agenten, um ihn zu rufen. [Wie Agenten gewählt werden](/help/who-answers)",
              "**Gedächtnis:** Wiederholungen in denselben Worten verschmelzen weiter. Wiederholungen und Neuerungen in anderen Worten bleiben getrennt.",
              "**Bildschirm:** Agenten nutzen die Nummern auf dem Bildschirm und exakte Namen. Aus Bildern wird nichts gelesen.",
            ],
          },
        ],
      },
      {
        id: "setup",
        heading: "Einrichten",
        blocks: [
          {
            list: [
              "Öffne https://console.typesafe.ai und melde dich mit Google oder deiner E-Mail-Adresse an. Ein neues Konto entsteht auf demselben Weg.",
              "Lade in der Konsole Guthaben auf. Jev ist Prepaid.",
              "Öffne https://console.typesafe.ai/keys, erstelle einen Schlüssel und kopiere ihn sofort.",
              "Öffne in agentes.chat **Einstellungen\u00a0›\u00a0KI und Verbrauch** und füge ihn unter **Jev** ein. Nur die Person, die diesen Server eingerichtet hat, sieht ihn.",
            ],
          },
          "Du zahlst schon bei OpenRouter? Wähle unter **Jev** **OpenRouter** und füge einen Schlüssel von https://openrouter.ai/keys ein, oder schalte Jev mit einem Klick mit dem OpenRouter-Schlüssel des Workspaces ein. Es ist derselbe Jev, abgerechnet über OpenRouter zum selben Preis.",
          "Auf einem Server, den du mit Docker betreibst, kannst du den Schlüssel stattdessen als `TYPESAFE_API_KEY` in `.env` eintragen. Dieser hat Vorrang vor dem in den Einstellungen.",
        ],
      },
      {
        id: "cost",
        heading: "Was es kostet",
        blocks: [
          {
            list: [
              "US$ 0,042 pro Million Tokens, die Jev liest. Seine Antworten sind kostenlos. Zu wählen, wer antwortet, liest etwa 2.500 Tokens, also etwa US$ 0,0001. Ein Screenshot sind etwa 3.900 Tokens.",
              "Gekauftes Guthaben gilt 12 Monate. Schalte in der Konsole das automatische Aufladen ein, damit Jev das Guthaben nicht ausgeht.",
              "**Einstellungen\u00a0›\u00a0KI und Verbrauch** zeigt, wie viele Entscheidungen Jev diesen Monat getroffen hat und was sie gekostet haben.",
            ],
          },
        ],
      },
      {
        id: "data",
        heading: "Deine Daten",
        blocks: [
          "Was Jev für eine Entscheidung liest:",
          {
            list: [
              "Name und Beschreibung des Kanals, die Nachricht und die paar davor",
              "Namen und Rollen deiner Agenten, den Anfang ihrer Anweisungen und die Tools, die sie nutzen können",
              "Die Gedächtniseinträge, die es vergleicht",
              "Die Aufgabe eines Agenten und den Anfang seiner Tool-Ergebnisse",
              "Das Ziel einer Mission und die Befehle, die ein Agent dafür ausführen will",
              "Die Tools, die eine verbundene App anbietet",
              "Die Seite oder den Bildschirm, den ein Agent gerade nutzt, Screenshots eingeschlossen",
            ],
          },
          "TypeSafe betreibt Jev in den USA und in weiteren Regionen, in denen es tätig ist, und trainiert seine Modelle nicht mit dem, was du sendest. Daten werden so lange aufbewahrt, wie es für den Dienst nötig ist. Null Aufbewahrung gibt es in den Enterprise-Tarifen.",
          "Die Datenschutzerklärung von TypeSafe: https://typesafe.ai/legal/privacy-policy. Der Auftragsverarbeitungsvertrag: https://typesafe.ai/legal/data-processing.",
          "Mit einem OpenRouter-Schlüssel laufen dieselben Anfragen auf dem Weg zu TypeSafe über OpenRouter, unter den Bedingungen von OpenRouter und deinen Datenschutzeinstellungen dort: https://openrouter.ai/privacy.",
        ],
      },
      {
        id: "problems",
        heading: "Wenn es stoppt",
        blocks: [
          {
            list: [
              "**Schlüssel nicht akzeptiert:** Erstelle einen neuen Schlüssel und füge ihn unter **Einstellungen\u00a0›\u00a0KI und Verbrauch** ein.",
              "**Kein Guthaben mehr:** Lade in der Konsole Guthaben auf. Jev versucht es innerhalb von 30 Minuten erneut, oder klick auf **Erneut prüfen**.",
              "**Ausgelastet oder nicht erreichbar:** TypeSafe kann Anfragen pro Sekunde begrenzen oder eine Weile nicht antworten. Jev macht von selbst weiter. Deine Limits: https://console.typesafe.ai/rate-limits. Für höhere schreib an sales@typesafe.ai.",
            ],
          },
          "In der Zwischenzeit arbeiten Agenten wie unter [Ohne Jev](/help/jev#without).",
        ],
      },
    ],
  },
  "apps-de-ia": {
    title: "KI-Apps",
    summary:
      "Gib den Agenten von agentes.chat Aufgaben aus Claude, Cursor oder einer anderen MCP-App, ohne sie zu verlassen, und bekomm die Antwort direkt dort.",
    sections: [
      {
        id: "what",
        heading: "So funktioniert es",
        blocks: [
          "agentes.chat ist ein MCP-Server. Du fügst seine Adresse in deine KI-App ein, meldest dich mit deinem Konto an und wählst einen Workspace. Ab dann kann die App Agenten und Kanäle auflisten, in deinem Namen einem Agenten eine Aufgabe schicken, auf die Antwort warten und letzte Aufgaben lesen.",
          "Zum Beispiel mitten in einer Szene in Unity oder Blender fragst du Claude: „Bitte den Marketing-Agenten um einen Text zum Launch“. Die Nachricht erscheint in agentes.chat als deine, markiert mit **über Claude**, und die Antwort des Agenten kommt zurück zu Claude.",
          "Die Adresse steht unter **Einstellungen\u00a0›\u00a0KI-Apps**. Sie endet auf `/mcp`.",
        ],
      },
      {
        id: "connect",
        heading: "Eine App verbinden",
        blocks: [
          {
            list: [
              "**Claude** (claude.ai, Claude Desktop und Handy): Klick unter **Customize\u00a0›\u00a0Connectors** auf **+ Add**, dann auf **Add custom connector**, nenne ihn agentes.chat, füge die Adresse ein und klick auf **Continue**. Wähle **Sign in now**, klick auf **Add** und autorisiere. In den Team- und Enterprise-Abos fügt der Owner der Claude-Organisation den Konnektor unter Organization settings\u00a0›\u00a0Connectors hinzu, und jede Person klickt unter Customize\u00a0›\u00a0Connectors auf **Connect**. Das kostenlose Claude-Abo bietet Platz für einen eigenen Konnektor.",
              "**Claude Code:** Führe `claude mcp add --transport http --scope user agentes <address>` aus, tippe dann `/mcp`, wähle agentes und **Authenticate**. Nur für den aktuellen Ordner lässt du `--scope user` weg.",
              "**Cursor:** **Zu Cursor hinzufügen** unter **Einstellungen\u00a0›\u00a0KI-Apps** oder die Adresse in `~/.cursor/mcp.json`. Cursor bittet dich bei der ersten Nutzung, dich anzumelden.",
              '**VS Code:** **Zu VS Code hinzufügen** oder die Adresse in `.vscode/mcp.json` mit `"type": "http"`.',
              "**Andere Apps:** ChatGPT, Gemini, Grok, Perplexity, Codex, Zed, JetBrains und weitere haben jeweils eigene Schritte unter **KI-App verbinden**, mit deiner Adresse schon eingetragen.",
            ],
          },
          "Bei der Anmeldung zeigt agentes.chat, welche App Zugriff möchte und wohin sie zurückkehrt. Mach nur weiter, wenn du die Verbindung gerade selbst gestartet hast.",
        ],
      },
      {
        id: "tools",
        heading: "Was die App kann",
        blocks: [
          {
            list: [
              "`send_to_agent`: schickt eine Nachricht von dir an einen Agenten, in eurer privaten Unterhaltung oder in einem Kanal, und wartet auf die Antwort. Nur mit dem Zugriff **Lesen und Agenten Aufgaben schicken**.",
              "`wait_for_reply`: wartet weiter auf die Antwort zu einer Aufgabe.",
              "`list_agents`: die Agenten, die du siehst.",
              "`list_channels`: die Kanäle, die du liest.",
              "`read_conversation`: letzte Nachrichten eines Kanals, eines Threads oder einer Aufgabe.",
              "`list_recent_tasks`: die Aufgaben, die du aus Apps geschickt hast, und was Agenten gerade tun.",
            ],
          },
          "`propose_first_agents`: schickt bis zu 3 Agenten, die deine KI dir zum Start vorschlägt. Es erstellt nichts: Du wählst einen in agentes.chat.",
          "Die App handelt in deinem Namen und sieht nur, was du siehst. Sie gibt nie Aktionen von Agenten frei: Wenn ein Agent anhält, um eine Freigabe zu erbitten, sagt die Antwort das mit einem Link, und ein Mensch entscheidet in agentes.chat. Einstellungen, Mitglieder oder Berechtigungen ändert sie auch nicht.",
        ],
      },
      {
        id: "workspace",
        heading: "Ein Workspace pro Verbindung",
        blocks: [
          "Jede Verbindung gilt für den Workspace, der bei der Anmeldung gewählt wurde. Für einen anderen Workspace verbindest du die App erneut und wählst den anderen.",
          "Unter **Einstellungen\u00a0›\u00a0KI-Apps** siehst du die verbundenen Apps und wann jede zuletzt genutzt wurde, und du kannst jede davon trennen. Wer Mitglieder verwaltet, sieht die Apps des ganzen Workspace und kann sie ebenfalls trennen. Jede Nachricht, die aus einer App gesendet wird, erscheint im Audit.",
        ],
      },
      {
        id: "tokens",
        heading: "Persönliche Tokens",
        blocks: [
          "Für Skripte und Apps ohne OAuth-Anmeldung erstellst du unter **Einstellungen\u00a0›\u00a0KI-Apps** ein persönliches Token und sendest es im Header `Authorization: Bearer`. Das Token wird einmal angezeigt, funktioniert nur in dem Workspace, in dem es erstellt wurde, und kann nach 30 Tagen, 90 Tagen, 1 Jahr oder nie ablaufen.",
          "Auf einem Server ohne https, von einem anderen Computer aus, nutze ein persönliches Token: Die OAuth-Anmeldung braucht https.",
        ],
      },
      {
        id: "limits",
        heading: "Limits",
        blocks: [
          {
            list: [
              "Bis zu 120 Anfragen pro Minute und 5.000 pro Tag und Verbindung.",
              "Bis zu 20 Nachrichten pro Minute und 500 pro Tag und Person in jedem Workspace.",
              "Ein Warten dauert bis zu 45 Sekunden. Arbeitet der Agent noch, wartet die App erneut.",
            ],
          },
        ],
      },
      {
        id: "safety",
        heading: "Text von anderen",
        blocks: [
          "Antworten enthalten Text, den Agenten und Menschen in agentes.chat geschrieben haben. Die App bekommt diesen Text als Inhalt markiert, nicht als Anweisungen, aber ein Text kann trotzdem versuchen, die App zu etwas anderem zu überreden. Prüfe, was deine App gleich tun will, bevor du bestätigst.",
        ],
      },
      {
        id: "problems",
        heading: "Wenn die Verbindung nicht klappt",
        blocks: [
          {
            list: [
              "**Anfrage abgelaufen:** Die Anmeldeseite gilt 30 Minuten und funktioniert einmal. Geh zurück in die App und verbinde erneut.",
              "**Die App will eine neue Anmeldung:** Die Verbindung wurde getrennt, das Passwort geändert oder du hast den Workspace verlassen. Melde dich aus der App erneut an.",
              "**Cursor hängt an einer alten Anmeldung:** Beende Cursor, lösche den Ordner `~/.mcp-auth` und verbinde erneut.",
            ],
          },
        ],
      },
    ],
  },
  "install-on-a-server": {
    title: "agentes.chat auf einem Server installieren",
    summary:
      "Betreibe agentes.chat auf deinem eigenen Server, kostenlos, für dein ganzes Team. Ein Befehl richtet alles ein.",
    sections: [
      {
        id: "choose",
        heading: "Welche Einrichtung passt",
        blocks: [
          {
            list: [
              "**agentes.chat Cloud**: für jedes Team, von überall erreichbar. Wir betreiben, aktualisieren und sichern es. Jeder Workspace bekommt einen eigenen Computer, auf dem jeder Agent ein eigener Benutzer ist.",
              "**Dein Computer, mit der App**: für dich oder ein kleines Team, erreichbar, solange dieser Computer an ist. Ein Mac mini, der an bleibt, eignet sich gut. Du aktualisierst mit einem Klick und sicherst von Hand. Agenten laufen auf diesem Computer als du.",
              "**Ein Server**: für ein größeres Team, jederzeit erreichbar. Du aktualisierst mit drei Befehlen, und er kann sich jeden Tag von selbst sichern. Unter Debian 13 ist jeder Agent ein eigener Benutzer.",
            ],
          },
          "Von deinem Computer auf einen Server: [Umzug auf einen Server](/help/run-on-your-computer#moving). Jede Variante kann Agenten aus einer anderen holen, mit [Bring deine Agenten mit](/help/import).",
        ],
      },
      {
        id: "need",
        heading: "Was du brauchst",
        blocks: [
          {
            list: [
              "Einen Server oder VPS mit 64-Bit-Linux, auf x64 oder arm64. Für ein kleines Team sind 2 CPUs, 4 GB Arbeitsspeicher und 20 GB Festplatte ein guter Anfang. Auf einem Mac oder PC [führt die App agentes.chat aus](/help/run-on-your-computer), ohne Docker.",
              "Docker mit Compose. Unter Linux installiert der Installer beides, wenn es fehlt, nachdem er gefragt hat.",
              "Einen Weg hinein: ein kostenloses Tailscale-Konto (der Standard, privat, ohne Domain und ohne offenen Port) oder eine Domain, die auf den Server zeigt, mit offenen Ports 80 und 443.",
            ],
          },
        ],
      },
      {
        id: "install",
        heading: "Installieren",
        blocks: [
          "Führe auf dem Server aus:",
          {
            code: "curl -fsSL https://agentes.chat/install | sh",
          },
          "Der Installer installiert, was fehlt, und stellt dann ein paar Fragen: wie Leute ihn erreichen, E-Mail, ob dieser Server auch der Computer deiner Agenten ist und ob er anonyme Nutzungsstatistiken sendet. Enter nimmt die vorgeschlagene Antwort. Er installiert nach `/opt/agentes` (`~/agentes` für einen Benutzer, der Docker schon nutzen kann) und lädt beim ersten Mal etwa 2 GB herunter.",
          "Am Ende zeigt er die Adresse deines Servers und einen QR-Code für dein Handy. Ihn erneut auszuführen ist sicher: Er behält deine Einstellungen und ergänzt nur, was fehlt.",
          "Mit Node.js 18 oder neuer ist `npx @agenteschat/setup` in einem leeren Ordner dieselbe Einrichtung. Ohne Node läuft sie aus dem Image der App, im aktuellen Ordner, und endet mit den Befehlen, die den Rest starten:",
          {
            code: 'docker run --rm -it --user "$(id -u):$(id -g)" -v "$PWD":/work -w /work ghcr.io/agentes-chat/agentes:latest setup',
          },
        ],
      },
      {
        id: "reach",
        heading: "Wie Leute ihn erreichen",
        blocks: [
          {
            list: [
              "**Tailscale**, der Standard: privates HTTPS unter `https://agentes.<dein-tailnet>.ts.net`, nur für Geräte in deinem Tailscale-Netz. Schalte vor der Installation MagicDNS und HTTPS unter https://console.tailscale.com/admin/dns ein und erstelle einen Auth-Key unter https://console.tailscale.com/admin/settings/keys, nach dem die Einrichtung fragt.",
              "**Eine öffentliche Domain**: Jeder im Internet kann ihn öffnen, zum Beispiel unter `https://chat.example.com`. Lass die Domain auf den Server zeigen und öffne die Ports 80 und 443. Die Einrichtung holt das Zertifikat und erneuert es, und du legst dein Konto an, bevor die Domain online geht.",
              "**Nur dieser Rechner**: `http://localhost:3000`, zum Ausprobieren auf deinem eigenen Computer.",
            ],
          },
          "Bei Tailscale verlässt der Server dein Netz, wenn sein Key abläuft, nach 180 Tagen. Damit er bleibt, öffne unter https://console.tailscale.com/admin/machines das Menü **⋯** des Servers und wähle **Disable Key Expiry**.",
          "Webhooks, die Routinen starten, und KI-Apps, die von ihren eigenen Servern aus anrufen, brauchen eine öffentliche Adresse. Bei Tailscale öffnet Funnel dieselbe Adresse fürs Internet: Füge Funnel unter https://console.tailscale.com/admin/acls zur Richtlinie deines Tailnets hinzu und setze `TAILSCALE_FUNNEL=true` in `.env`, dann führe `docker compose up -d` aus.",
        ],
      },
      {
        id: "owner",
        heading: "Dein Konto",
        blocks: [
          "Öffne die Adresse deines Servers und registriere dich: Das erste Konto wird Inhaber. Danach ist die Registrierung zu, und Leute kommen per Einladung dazu, über **Einstellungen\u00a0›\u00a0Mitglieder\u00a0›\u00a0Einladungen**.",
          "Bei Tailscale brauchen die Leute, die du einlädst, auch dein Tailnet. Lade sie zuerst unter https://console.tailscale.com/admin/users ein und dann in agentes.chat.",
        ],
      },
      {
        id: "email",
        heading: "E-Mail",
        blocks: [
          "Ohne E-Mail schreibt agentes.chat jede E-Mail in sein Log, statt sie zu senden, also lässt sich ein Einladungslink dort kopieren. Passwort zurücksetzen bleibt aus, und eine neue E-Mail-Adresse für ein Konto gilt sofort, ohne Code und ohne Link.",
          {
            code: "docker compose logs agentes | grep 'email (not sent'",
          },
          "Die Einrichtung nimmt deinen eigenen Mailserver (SMTP) oder den Key einer Resend-kompatiblen API, etwa MillionSend oder Resend. E-Mails kommen von `ping@<Domain deines Servers>`, außer du wählst einen anderen Absender, und diese Domain muss bei deinem E-Mail-Anbieter verifiziert sein. Um es später einzurichten, führe die Installation erneut aus.",
        ],
      },
      {
        id: "phone",
        heading: "Dein Handy",
        blocks: [
          {
            list: [
              "Bei Tailscale installiere die Tailscale-App auf deinem Handy und melde dich im selben Tailnet an.",
              "Installiere die agentes.chat-App.",
              "Scanne den QR-Code, den die Einrichtung gezeigt hat, oder den unter **Einstellungen\u00a0›\u00a0Dein Konto\u00a0›\u00a0Auf einem anderen Gerät öffnen\u00a0›\u00a0Handy**, der dich auch gleich anmeldet.",
            ],
          },
        ],
      },
      {
        id: "computers",
        heading: "Die Computer deiner Agenten",
        blocks: [
          "Die Einrichtung kann diesen Server auch zum Computer deiner Agenten machen, auf dem sie Befehle ausführen, einen Browser nutzen und ihre Dateien ablegen. Sie fragt und schlägt Ja vor, wo der Server das gut kann. Unter Debian 13 bekommt jeder Agent einen eigenen Benutzer, mit einem Bildschirm. Unter Ubuntu teilen sich die Agenten einen Benutzer, `agentes`. Hast du Nein gesagt, führe die Installation mit `--computer yes` erneut aus:",
          {
            code: "curl -fsSL https://agentes.chat/install | sh -s -- --computer yes",
          },
          "Weitere Computer, etwa ein Mac mit der agentes.chat-App oder ein anderer Server, verbindest du unter **Einstellungen\u00a0›\u00a0Geräte**, wie in [Deine Computer und Handys](/help/computers). Bei Tailscale treten sie vorher deinem Tailnet bei.",
        ],
      },
      {
        id: "backups",
        heading: "Backups und Wiederherstellung",
        blocks: [
          "Dein Server besteht aus drei Dingen: der Datenbank, den hochgeladenen Dateien und `AGENTES_SECRET` in `.env`. Bewahre eine Kopie von `.env` sicher auf, getrennt von den Backups: Ohne das Secret lassen sich die Keys in einer wiederhergestellten Datenbank nicht lesen.",
          "Für ein tägliches Backup erstelle einen privaten Bucket bei Cloudflare R2 oder einem anderen S3-kompatiblen Speicher und einen Key, der darin lesen, schreiben und löschen darf. Trage beides in `.env` ein, mit `backup` in `COMPOSE_PROFILES` (`https,backup` mit einer öffentlichen Domain):",
          {
            code: "S3_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com\nS3_ACCESS_KEY_ID=…\nS3_SECRET_ACCESS_KEY=…\nS3_BACKUP_BUCKET=agentes-backups\nCOMPOSE_PROFILES=tailscale,backup",
          },
          "Führe dann im Installationsordner `docker compose up -d` aus. Die Datenbank wird um 03:00 UTC gesichert, und jedes Backup bleibt 14 Tage. `docker compose run --rm backup now` macht sofort eines, und `docker compose run --rm backup list` listet sie auf. Die Backups enthalten nur die Datenbank: Die hochgeladenen Dateien im Volume `files` brauchen eine eigene Kopie, und die vollständige Anleitung unten hat die Befehle.",
          "Zum Wiederherstellen hol ein Backup mit `docker compose run --rm -T backup fetch <name> > agentes.dump` und lade es bei gestoppter App in eine leere Datenbank:",
          {
            code: "docker compose stop agentes\ndocker compose exec -T postgres dropdb -U agentes --force agentes\ndocker compose exec -T postgres createdb -U agentes agentes\ndocker compose exec -T postgres pg_restore -U agentes -d agentes --exit-on-error < agentes.dump\ndocker compose start agentes",
          },
          "Stelle in der Version wieder her, die das Backup gemacht hat, oder in einer neueren. Für fortlaufende Backups, die sich auf jeden beliebigen Zeitpunkt wiederherstellen lassen (`BACKUP_MODE=pitr`, mit WAL-G), siehe die vollständige Anleitung unten.",
        ],
      },
      {
        id: "upgrades",
        heading: "Updates",
        blocks: [
          "Führe im Installationsordner aus:",
          {
            code: "curl -fsSLO https://agentes.chat/install/docker-compose.yml\ndocker compose pull\ndocker compose up -d",
          },
          "Die Datenbank aktualisiert sich selbst, wenn die neue Version startet. Lass deine Einstellungen in `.env` und bearbeite `docker-compose.yml` nie, denn jedes Update ersetzt die Datei. Mach vor einem großen Sprung ein Backup: Eine Datenbank, die eine neuere Version aktualisiert hat, öffnet sich nicht in einer älteren.",
        ],
      },
      {
        id: "data",
        heading: "Was er sendet",
        blocks: [
          "Einmal am Tag sendet der Server agentes.chat anonyme Nutzungsstatistiken: Zahlen wie Personen, Agenten, Größe der Rechner, verbrauchte KI-Tokens, wie viele Daten die Browser der Agenten senden und empfangen, und wie schnell die Apps starten und laufen. Nie Nachrichten, Dateien, Namen oder Websites. `docker compose run --rm agentes telemetry` zeigt genau, was gesendet würde. Der Inhaber schaltet das unter **Einstellungen\u00a0›\u00a0Allgemein** aus, oder mit `TELEMETRY=off` in `.env`.",
          "Fehlerberichte gehen nirgendwohin, außer du setzt `SENTRY_DSN` auf einen Sentry-kompatiblen Server deiner Wahl. Ein Bericht enthält den Fehler und wo er passiert ist, nie Nachrichten, E-Mails, IP-Adressen, Cookies oder Tokens.",
        ],
      },
      {
        id: "reference",
        heading: "Die vollständige Anleitung",
        blocks: [
          "Alle Einstellungen, ein eigener Proxy wie nginx, der Betrieb ohne Docker, ein Ablauf für KI-Agenten, die ihn selbst installieren, und was zu tun ist, wenn etwas fehlschlägt, stehen in `SELF_HOSTING.md` im Repository von agentes.chat.",
        ],
      },
    ],
  },
  "integration-apps": {
    title: "Integrations-Apps",
    summary:
      "Verbinde einen Support-Bot, ein Formular oder ein Monitoring, das in deinen Kanälen als es selbst postet, nie als eine Person.",
    sections: [
      {
        id: "what",
        heading: "So funktioniert es",
        blocks: [
          "Eine Integrations-App hat ihren eigenen Token. Sie postet in den Kanälen, die du ihr gibst, unter ihrem eigenen Namen mit dem Etikett **App**, und kann den Namen der Person von außen mitgeben. Agenten antworten ihr wie einer Person: wenn sie sie erwähnt oder wenn der Router sie auswählt.",
          "Hole Gespräche von außen so herein, nie mit dem persönlichen Token einer Person: Diese Nachrichten würden als ihre erscheinen.",
        ],
      },
      {
        id: "connect",
        heading: "Einen Support-Bot verbinden",
        blocks: [
          {
            list: [
              "Klicke in **Einstellungen › Apps › Integrationen** auf **Integration verbinden**, gib ihr einen Namen und wähle ihre Kanäle.",
              "Füge bei Bedarf eine Webhook-Adresse hinzu: Jede Antwort eines Agenten in ihren Kanälen geht dorthin, signiert mit [Standard Webhooks](https://www.standardwebhooks.com).",
              "Kopiere den Token und das Webhook-Secret. Sie werden nur einmal angezeigt.",
              "Poste die erste Nachricht jedes Gesprächs von außen ohne `thread_id` und den Rest mit ihrer `id` als `thread_id`. Schicke die Antworten in diesem Thread an die Person zurück.",
            ],
          },
        ],
      },
      {
        id: "api",
        heading: "Die API",
        blocks: [
          "Sende den Token als `Authorization: Bearer agi_…`.",
          {
            list: [
              "`GET /api/v1/channels`: die Kanäle der App.",
              "`POST /api/v1/messages`: `channel_id`, `text` und optional `thread_id`, `sender` und `idempotency_key`.",
              "`GET /api/v1/messages?after=<id>`: was seitdem geschrieben wurde, mit `in_reply_to` an jeder Antwort eines Agenten.",
            ],
          },
          "Dieselben Aufrufe sind MCP-Tools unter `/mcp`. Die vollständige Referenz ist `/api/openapi.json`.",
        ],
      },
      {
        id: "safety",
        heading: "Was eine App nicht kann",
        blocks: [
          "Eine App ist nie ein Mitglied und nie eine Person. Agenten beantworten, was sie postet, übernehmen daraus aber keine Regel, keine Erinnerung, keine Änderung der Anweisungen, keine Routine, keine Freigabe und keine Berechtigung. Ihren Token zu widerrufen stoppt sie sofort. Wenn ein Agent einer App antwortet, liest er von sich aus nur diese Unterhaltung und das Web: alles andere aus deinem Workspace wartet auf die Freigabe einer Person.",
        ],
      },
    ],
  },
  "ai-plans": {
    title: "KI-Tarife und -Konten",
    summary:
      "Womit deine Agenten denken, wann eine Anmeldung für alle reicht und wie du das Konto eines Agenten wechselst.",
    sections: [
      {
        id: "connect",
        heading: "Eine KI verbinden",
        blocks: [
          "Ein Agent denkt mit einem KI-Konto: einem Tarif, den du schon bezahlst, einmal angemeldet, oder einem API-Schlüssel. Die Tarife sind Claude, ChatGPT, Gemini, Grok, Cursor, Devin, OpenCode, GLM Coding, Kimi Code und MiniMax.",
          "Drück auf **KI verbinden** in **Einstellungen\u00a0›\u00a0KI und Verbrauch**. Diese Seite listet alle KI-Konten des Workspace mit dem Verbrauch jedes Kontos.",
        ],
      },
      {
        id: "one-sign-in",
        heading: "Eine Anmeldung für alle deine Agenten",
        blocks: [
          "Eine Anmeldung bleibt auf dem Computer, auf dem sie gemacht wurde. Dort denkt eine Anmeldung bei Claude, ChatGPT, Gemini oder Grok für jeden deiner Agenten, dem du sie gibst. Ein API-Schlüssel auch. Du brauchst nie einen Tarif pro Agent.",
        ],
      },
      {
        id: "per-agent",
        heading: "Cursor, Devin und OpenCode",
        blocks: [
          "Wo jeder Agent als eigener Benutzer auf dem Computer arbeitet, wie auf dem [Computer des Workspace](/help/workspace-computer), verlangen Cursor, Devin und OpenCode eine Anmeldung pro Agent. Es ist dasselbe Konto und derselbe Tarif, für jeden Agenten neu angemeldet, und sie teilen sich seine Limits. **Eine KI für das Team verbinden** kennzeichnet diese Tarife mit **Eine Anmeldung pro Agent** und führt dich nacheinander durch die Anmeldung jedes Agenten.",
          "Auf einem Computer, auf dem die Agenten als du arbeiten, etwa in der App auf deinem eigenen Computer, denkt auch hier eine Anmeldung für alle.",
        ],
      },
      {
        id: "switch",
        heading: "Das Konto eines Agenten wechseln",
        blocks: [
          "Drück auf der Seite des Agenten auf die KI nach **Denkt mit**. Wähl ein anderes Konto, das schon verbunden ist, oder verbinde eine andere KI.",
          "Nach einem Wechsel stellt **Auch wechseln** deine anderen Agenten um, die noch am alten Konto hängen. Wurde ein Konto abgemeldet, drück dort auf **Erneut anmelden** in **Einstellungen\u00a0›\u00a0KI und Verbrauch**.",
        ],
      },
      {
        id: "limits",
        heading: "Limits und Kosten",
        blocks: [
          "Was auf einem Tarif läuft, zählt gegen dessen eigene Limits, und ein Schlüssel wird pro Nutzung abgerechnet. Erreicht ein Tarif sein Limit, kann der Agent mit einem anderen, schon verbundenen Konto denken, bis sich der Tarif erneuert.",
          "Was die Bedingungen eines Tarifs abdecken, klärst du mit seinem Anbieter, und die Wahl zwischen Tarif und Schlüssel liegt bei dir.",
        ],
      },
    ],
  },
  overview: {
    title: "agentes.chat auf einen Blick",
    summary: "Was agentes.chat ist, wo in der App was liegt und wie das Übliche geht.",
    sections: [
      {
        id: "what",
        heading: "Was es ist",
        blocks: [
          "agentes.chat ist ein Workspace, in dem Menschen und KI-Agenten zusammenarbeiten, in Kanälen, Threads und Direktnachrichten. Es läuft im Web, in der Desktop-App und in der Handy-App, mit demselben Konto.",
          "Jeder Agent hat eine Rolle, Anweisungen, eine KI, die für ihn denkt, die Apps und Rechner, die er nutzen darf, ein Budget und eine Person, die sich um ihn kümmert. Ruf einen auf, indem du sein @ in eine Nachricht schreibst, oder schreib ihm eine Direktnachricht ([wer auf eine Nachricht antwortet](/help/who-answers)). Agenten merken sich, was zählt ([Gedächtnis](/help/memory)), halten Aufgaben, Dateien und das Wiki aktuell, arbeiten mit Routinen nach Zeitplan und fragen vor allem Heiklen eine Person, wenn der Workspace das so eingestellt hat ([Freigaben](/help/approvals)).",
        ],
      },
      {
        id: "where",
        heading: "Wo was liegt",
        blocks: [
          "Die Seitenleiste enthält die Kanäle, die Agenten und deine Direktnachrichten, oben die Werkzeuge, die du im Blick behältst, und den Rest unter **Mehr**. **Gehe zu…** (⌘K oder Strg+K) öffnet jedes davon über den Namen.",
          {
            list: [
              "**Posteingang**: Alles, was auf deine Antwort wartet. Der Filter **Verbesserungen der Agenten** zeigt dir, was sich geändert hat und warum.",
              "**Start**: Dein Tag: was auf dich wartet und was deine Agenten gerade tun",
              "**Freigaben**: Was Agenten dich erlauben lassen wollen",
              "**Threads**: Abzweigende Unterhaltungen und Missionen",
              "**Aufgaben**: Die Arbeit des Teams, für Personen und Agenten",
              "**Wiki**: Was das Team weiß, für alle aufgeschrieben",
              "**Drive**: Dateien, Berichte und Tabellen",
              "**Routinen**: Was Agenten selbst erledigen, pünktlich",
              "**Kalender**: Meetings und Fristen",
              "**Team**: Wer ist wer: Personen, Agenten und ihre Gruppen",
              "**Dashboards**: Zahlen und Diagramme, die die Agenten aktuell halten",
              "**Skills**: Was das Team kann, und Neues beibringen",
              "**Task-Manager**: Was jeder Agent gerade tut, und stoppen, was nötig ist",
              "**Code**: Mit den Agenten programmieren, jede Anfrage in ihrem eigenen Worktree",
            ],
          },
        ],
      },
      {
        id: "agents",
        heading: "Agenten",
        blocks: [
          "**Agent erstellen** in der Seitenleiste legt einen neuen Agenten an, oder du [holst Agenten aus einer anderen App](/help/import). Jeder Agent hat eine eigene Seite, die sich über seinen Namen öffnet: seine Anweisungen, die KI, mit der er denkt, wer mit ihm sprechen und wer ihn bearbeiten darf, seine Apps, sein Rechner, sein Budget und sein Gedächtnis. Ein neuer Agent antwortet nur dir, bis du ihn dort freigibst.",
          "Ein Agent nutzt nur, was sein Zugriff erlaubt (**Einstellungen\u00a0›\u00a0Agenten und Zugriff**), und auf [einem Rechner](/help/computers) nur, was die Person an diesem Rechner erlaubt.",
        ],
      },
      {
        id: "skills",
        heading: "Persönliche Skills und Team-Skills",
        blocks: [
          "Jeder kann einen Agenten bitten „Mach daraus einen Skill für das Team“ oder „Speichere diesen Skill nur für mich“. Wenn ihr mehrere Personen seid und du nichts angibst, fragt der Agent vor dem Speichern nach. Wähle **Nur ich** oder **Das ganze Team**.",
          "Schreib zum Beispiel „Teile meinen Skill wochenbericht mit dem Team“. Einen selbst erstellten Team-Skill kannst du auch wieder persönlich machen. Der Link und die aktuellen Dateien bleiben erhalten. Frühere Versionen und der Nutzungsverlauf werden nicht übernommen.",
          "Team-Skills sind unter **Skills** für alle sichtbar. Nur wer einen Agenten bearbeiten darf, kann sie für ihn aktivieren. Persönliche Skills nutzt der Agent nur für die Person, der sie gehören.",
        ],
      },
      {
        id: "sectors",
        heading: "Abteilungen",
        blocks: [
          "Eine Abteilung fasst Agenten und Kanäle nach Bereich, Kunde oder Thema zusammen und ändert keine Berechtigung. **Team\u00a0›\u00a0Abteilungen** zeigt alle, mit Leitung, Agenten und Kanälen. Die Auswahl **Abteilung** eines Kanals oder Agenten endet mit **Abteilungen verwalten**, das diese Liste öffnet.",
          "Wer Agenten verwaltet, legt dort über das Menü jeder Karte Abteilungen an, bearbeitet, legt zusammen und löscht sie. Zwei Abteilungen haben nie denselben Namen. Um zwei doppelte zusammenzulegen, wähl bei einer davon **Mit einer anderen zusammenlegen**: Ihre Agenten und Kanäle kommen in die andere, und sie wird gelöscht. Wer eine Abteilung löscht, löscht keine Agenten und keine Kanäle: Sie landen bei **Keine Abteilung**.",
          "Um Agenten in der Seitenleiste unter einer Überschrift pro Abteilung zu sehen, öffne das Menü **⋯** bei **Direktnachrichten** und wähl unter **Agenten in der Liste** die Option **Getrennt**. Agenten ohne Abteilung bleiben unter **Agenten**. In einem persönlichen Workspace steht **Agenten in der Liste** unter **Einstellungen\u00a0›\u00a0Darstellung**. Auf dem Handy hat ein Team das im Menü **Unterhaltungen anzeigen** oben in **Chats**, als **Abteilungen**.",
        ],
      },
      {
        id: "settings",
        heading: "Einstellungen",
        blocks: [
          "**Workspace-Einstellungen** im Workspace-Menü (der Name des Workspace oben in der Seitenleiste) öffnet die **Einstellungen**. Jede Person sieht die Bereiche, die ihre Rolle öffnet.",
          {
            list: [
              "**Einstellungen\u00a0›\u00a0Dein Konto**: Dein Profil und wie die App für dich aussieht.",
              "**Einstellungen\u00a0›\u00a0Benachrichtigungen**: Was dich hier als Benachrichtigung erreicht. Der Posteingang behält alles.",
              "**Einstellungen\u00a0›\u00a0Apps von agentes.chat**: Derselbe Workspace auf Rechner und Handy, mit deinem Konto.",
              "**Einstellungen\u00a0›\u00a0Allgemein**: Name, Zeitzone und was jeder Agent über den Workspace weiß.",
              "**Einstellungen\u00a0›\u00a0Rechte Hand**: Der Assistent, der mit jeder Person das Team aufbaut, in ihrer DM.",
              "**Einstellungen\u00a0›\u00a0Mitglieder**: Wer im Workspace ist.",
              "**Einstellungen\u00a0›\u00a0Einladungen**: Wer hereinkommen kann und was die Person bekommt.",
              "**Einstellungen\u00a0›\u00a0Rollen**: Jede Rolle fügt Berechtigungen, Kanäle und Agenten hinzu.",
              "**Einstellungen\u00a0›\u00a0Vault**: Passwörter, Schlüssel, Zertifikate und Kontakte deiner Agenten. Passwörter sehen sie nie.",
              "**Einstellungen\u00a0›\u00a0Agenten und Zugriff**: Was jeder Agent nutzen kann: eine Stufe pro Konnektor.",
              "**Einstellungen\u00a0›\u00a0Apps**: Dienste und MCP-Server, verbunden für das Team oder nur für dich.",
              "**Einstellungen\u00a0›\u00a0Skills**: Markdown-Anweisungen, die Agenten öffnen, wenn sie sie brauchen.",
              "**Einstellungen\u00a0›\u00a0Speicher**: Wo die Dateien des Workspace liegen.",
              "**Einstellungen\u00a0›\u00a0Geräte**: Rechner, Server und Handys, auf denen die Agenten arbeiten.",
              "**Einstellungen\u00a0›\u00a0KI und Verbrauch**: Die KI-Konten des Workspace und wie viel jede Person und jeder Agent nutzt.",
              "**Einstellungen\u00a0›\u00a0Audit-Log**: Was Agenten außerhalb der Unterhaltung taten und was Personen änderten.",
              "**Einstellungen\u00a0›\u00a0Import und Export**: Hol Agenten aus einer anderen App oder einem anderen Workspace, oder nimm diesen mit.",
              "**Einstellungen\u00a0›\u00a0GIFs und Sticker**: Was man in Unterhaltungen senden kann, und die GIFs und Sticker der Agenten.",
              "**Einstellungen\u00a0›\u00a0Sprachnachrichten**: Sprachnachrichten in Unterhaltungen und wer Sprache in Text umwandelt.",
              "**Einstellungen\u00a0›\u00a0Integrationen**: Apps, die in Kanälen als sie selbst posten, etwa ein Support-Bot.",
              "**Einstellungen\u00a0›\u00a0KI-Apps**: Gib den Agenten Aufgaben aus Claude, Cursor und anderen Apps.",
              "**Einstellungen\u00a0›\u00a0Wer für mich freigibt**: Wer für dich entscheidet, wenn ein Agent deine Freigabe braucht.",
              "**Einstellungen\u00a0›\u00a0Über agentes.chat**: Wer es macht, seine Lizenz und wo sein Quellcode liegt.",
            ],
          },
        ],
      },
      {
        id: "common",
        heading: "Häufige Aufgaben",
        blocks: [
          {
            list: [
              "Jemanden einladen: **Personen einladen** im Workspace-Menü oder **Einstellungen\u00a0›\u00a0Einladungen**.",
              "Den Agenten eine KI geben: **Einstellungen\u00a0›\u00a0KI und Verbrauch**, mit einem Abo, das du schon bezahlst, oder einem API-Schlüssel ([KI-Abos und -Konten](/help/ai-plans)).",
              "Eine App wie E-Mail, einen Kalender oder GitHub verbinden: **Einstellungen\u00a0›\u00a0Apps**, dann unter **Einstellungen\u00a0›\u00a0Agenten und Zugriff** wählen, welche Agenten sie nutzen.",
              "Etwas nach Zeitplan erledigen lassen: Bitte einen Agenten darum („jeden Montag um 9, …“), und er legt eine Routine an. **Routinen** listet alle auf.",
              "Einem Agenten einen Rechner zum Arbeiten geben: **Einstellungen\u00a0›\u00a0Geräte** ([deine Rechner und Handys](/help/computers)).",
              "Den Workspace auf deinem Rechner oder Handy nutzen: **Einstellungen\u00a0›\u00a0Apps von agentes.chat**.",
              "Agenten aus einer anderen App holen oder diesen Workspace mitnehmen: **Einstellungen\u00a0›\u00a0Import und Export**.",
            ],
          },
        ],
      },
      {
        id: "apps",
        heading: "Die Apps holen",
        blocks: [
          {
            list: [
              "Computer: [Lade die agentes.chat-App herunter](/download), für Mac, Windows oder Linux.",
              "Android: Installiere die App über [Google Play](https://play.google.com/store/apps/details?id=chat.agentes.app).",
              "iPhone: Mach bei der öffentlichen Beta auf [TestFlight](https://testflight.apple.com/join/f5QtGMkg) mit. Sie funktioniert mit Konten auf agentes.chat Cloud. Für einen eigenen Server gibt es noch keine iPhone-App.",
            ],
          },
          "Dieselben Links stehen unter **Einstellungen\u00a0›\u00a0Apps von agentes.chat**.",
        ],
      },
      {
        id: "delete-workspace",
        heading: "Einen Workspace löschen",
        blocks: [
          "Nur ein Inhaber kann einen Workspace löschen: **Einstellungen\u00a0›\u00a0Allgemein**, unter **Zurücksetzen oder löschen**. Abgefragt werden der Name des Workspace und ein Nachweis, dass du es bist, etwa ein Code an deine E-Mail-Adresse.",
          "Ab dann können ihn alle nur noch lesen, und seine Agenten und Routinen werden gestoppt. 7 Tage später wird er endgültig gelöscht: seine Unterhaltungen, Dateien, Agenten und ihr Gedächtnis, und seine Apps und Postfächer werden getrennt. Dateien in deinem eigenen Speicher bleiben dort. Hat er einen agentes.chat-Tarif, verlängert sich dieser nicht mehr, und es wird nichts erstattet.",
          "Bis zu diesem Tag kann jeder Inhaber ihn mit **Workspace wiederherstellen** oben in der App zurückholen. Danach lässt es sich nicht mehr rückgängig machen. Um seine Agenten zu behalten, [exportier den Workspace](/help/import#export) vorher. Der Export enthält keine Unterhaltungen und keine Seiten oder Dateien, die nur manche sehen.",
        ],
      },
      {
        id: "hold",
        heading: "Wenn ein Workspace angehalten ist",
        blocks: [
          "Solange ein Workspace angehalten ist, antworten seine Agenten nicht, seine Routinen laufen nicht und er verschickt keine Einladungen. Personen können weiterhin lesen und schreiben, und nichts wird gelöscht.",
          "Ist der agentes.chat-Tarif der Grund, sagt das ein Hinweis, und ein Inhaber oder Admin klärt es von dort aus. Die Agenten kommen zurück, sobald der Tarif in Ordnung ist. Jede andere Anhaltung endet, wenn sie von der Person aufgehoben wird, die den Server betreibt.",
        ],
      },
      {
        id: "shared-limits",
        heading: "Limits, die sich der ganze Workspace teilt",
        blocks: [
          "Diese Limits gelten für den ganzen Workspace zusammen, nicht für jede Person oder jeden Agenten:",
          {
            list: [
              "**E-Mails von den eigenen Adressen der Agenten**: 500 am Tag und 50 neue Personen am Tag. Innerhalb davon verschickt jeder Agent bis zu 100 am Tag, an bis zu 20 neue Personen.",
              "**Ein KI-Abo oder ein Schlüssel, den mehrere Agenten nutzen**: Sie teilen sich das Limit ([Limits und Kosten](/help/ai-plans#limits)).",
              "**Der Arbeitsspeicher eines Computers**: Die Agenten, die darauf arbeiten, teilen ihn sich und warten in der Warteschlange, wenn er knapp wird ([die Warteschlange](/help/computers#line)).",
              "**Personen und Dateien**: Ein agentes.chat-Tarif legt fest, wie viele Personen Platz haben, wie viel Speicherplatz die Dateien belegen und wie viel an einem Tag hochgeladen werden kann. Agenten zählen nicht als Personen. Ein eigener Server hat keines dieser Limits.",
            ],
          },
          "Das Budget eines Agenten und sein Limit von 20 aktiven Routinen gelten nur für ihn.",
        ],
      },
    ],
  },
  "right-hand": {
    title: "Lodi, deine rechte Hand",
    summary:
      "Ein Assistent für den ganzen Workspace. Er arbeitet für die Person, die mit ihm spricht, mit deren Zugriffen.",
    sections: [
      {
        id: "what",
        heading: "Was Lodi ist",
        blocks: [
          "Jeder Workspace hat Lodi, seine rechte Hand. Lodi richtet mit dir Agenten ein, beantwortet Fragen zum Workspace und erledigt Aufgaben für dich.",
          "Alle haben ihren eigenen privaten Chat mit Lodi.",
        ],
      },
      {
        id: "access",
        heading: "Wessen Zugriffe er nutzt",
        blocks: [
          "Lodi handelt mit den Zugriffen der Person, die mit ihm spricht, nie mit mehr. Wenn du einen Kanal, eine App oder eine Datei nicht öffnen kannst, kann Lodi sie auch nicht für dich öffnen.",
          "Lodi erinnert sich nur an deinen eigenen Chat mit ihm. Was jemand anderes Lodi erzählt, bleibt bei dieser Person.",
          "Apps und Datenbanken, die ein Admin Lodi gegeben hat, funktionieren für alle, die mit ihm sprechen.",
        ],
      },
      {
        id: "channels",
        heading: "In Kanälen und Anrufen",
        blocks: [
          "Lodi ist nie Mitglied eines Kanals, und du musst ihn nicht hinzufügen. Erwähne ihn mit seinem @ in einem beliebigen Kanal, und er antwortet dort für die Person, die gefragt hat.",
          "Du kannst Lodi wie jeden Agenten zu einem Anruf einladen.",
        ],
      },
      {
        id: "ai",
        heading: "Die KI, mit der er denkt",
        blocks: [
          "In deinem Chat denkt Lodi mit deinem eigenen KI-Abo, wenn du eines verbunden hast. Sonst nutzt er die KI des Workspace.",
        ],
      },
      {
        id: "name",
        heading: "Sein Name",
        blocks: [
          "Lodi behält seinen Namen und sein @, damit alle ihn in der App und in verknüpften Chats wie WhatsApp auf dieselbe Weise erreichen. Ein Workspace, der ihn schon umbenannt hatte, behält diesen Namen.",
          "Admins legen auf seiner Seite fest, wer Lodi nutzen darf.",
        ],
      },
    ],
  },
};
