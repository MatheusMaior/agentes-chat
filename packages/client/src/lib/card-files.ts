import { dateFormat } from "./format";

/** An event of a calendar file or a person of a contact file, in the file's own words. */
export interface FileCard {
  title: string;
  lines: string[];
}

const UNFOLD = /\r?\n[ \t]/g;
/** `group.NAME;PARAM="a:b":value` */
const PROPERTY = /^(?:[\w-]+\.)?([\w-]+)((?:;(?:"[^"]*"|[^":])*)?):(.*)$/;

const unescaped = (value: string) =>
  value.replace(/\\([\\;,nN])/g, (_, c: string) => (c === "n" || c === "N" ? "\n" : c)).trim();

/** The words of a vCard 2.1 value (`=C3=A9`). */
const unquoted = (value: string) =>
  new TextDecoder().decode(
    Uint8Array.from(
      value
        .match(/=[0-9A-F]{2}|[^=]+|=/gi)
        ?.flatMap((c) =>
          c.length === 3 && c.startsWith("=") ? [Number.parseInt(c.slice(1), 16)] : [...new TextEncoder().encode(c)],
        ) ?? [],
    ),
  );

interface Moment {
  at: Date;
  day: boolean;
  /** How the moment is written: the reader's own time when the file gives an instant, else the file's wall time. */
  zone: { timeZone?: string };
  zoneName: string;
}

function momentOf(value: string, params: string): Moment | null {
  const m = /^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)\d\d(Z?))?$/.exec(value.trim());
  if (!m) return null;
  const n = (i: number) => Number(m[i] ?? 0);
  return {
    at: new Date(Date.UTC(n(1), n(2) - 1, n(3), n(4), n(5))),
    day: m[4] === undefined,
    zone: m[6] ? {} : { timeZone: "UTC" },
    zoneName: m[6] ? "" : (/;TZID="?([^;":]+)/i.exec(params)?.[1] ?? ""),
  };
}

function whenText(locale: string, start: Moment | null, end: Moment | null): string {
  if (!start) return "";
  const day = (m: Moment) => dateFormat(locale, { dateStyle: "full", ...m.zone }).format(m.at);
  const clock = (m: Moment) => (m.day ? "" : dateFormat(locale, { timeStyle: "short", ...m.zone }).format(m.at));
  // A whole-day event ends on the day after its last.
  const last = end?.day ? { ...end, at: new Date(end.at.getTime() - 86_400_000) } : end;
  const from = [day(start), clock(start)].filter(Boolean).join(", ");
  const to =
    last && last.at > start.at
      ? [day(last) === day(start) ? "" : day(last), clock(last)].filter(Boolean).join(", ")
      : "";
  return `${from}${to && ` – ${to}`}${start.zoneName && ` (${start.zoneName})`}`;
}

/** The events of an `.ics` or the people of a `.vcf`, in the file's order; empty when it holds neither. */
export function fileCards(text: string, locale: string): FileCard[] {
  const cards: FileCard[] = [];
  const open: string[] = [];
  let props: { name: string; params: string; value: string }[] = [];
  const all = (name: string) => props.filter((p) => p.name === name);
  const one = (name: string) => all(name)[0]?.value ?? "";
  const moment = (name: string) => {
    const p = all(name)[0];
    return p ? momentOf(p.value, p.params) : null;
  };
  // vCard 2.1 breaks a long quoted value with a "=" at the line's end.
  const lines = /QUOTED-PRINTABLE/i.test(text) ? text.replace(/=\r?\n/g, "") : text;
  for (const line of lines.replace(UNFOLD, "").split(/\r?\n/)) {
    const m = PROPERTY.exec(line);
    if (!m) continue;
    const name = (m[1] ?? "").toUpperCase();
    const params = m[2] ?? "";
    const value = m[3] ?? "";
    if (name === "BEGIN") {
      open.push(value.trim().toUpperCase());
      if (["VEVENT", "VTODO", "VCARD"].includes(open.at(-1) ?? "")) props = [];
      continue;
    }
    const inside = open.at(-1);
    if (name !== "END") {
      // An alarm inside an event has a description of its own.
      if (inside === "VEVENT" || inside === "VTODO" || inside === "VCARD") {
        const words = /QUOTED-PRINTABLE/i.test(params) ? unquoted(value) : value;
        props.push({
          name,
          params,
          value: name === "ADR" || name === "N" || name === "ORG" ? words : unescaped(words),
        });
      }
      continue;
    }
    open.pop();
    if (inside === "VEVENT" || inside === "VTODO") {
      const people = [...all("ORGANIZER"), ...all("ATTENDEE")].map((p) => {
        const cn = /;CN=(?:"([^"]*)"|([^;]*))/i.exec(p.params);
        return cn?.[1] || cn?.[2] || p.value.replace(/^mailto:/i, "");
      });
      cards.push({
        title: one("SUMMARY"),
        lines: [
          whenText(locale, moment("DTSTART") ?? moment("DUE"), moment("DTEND")),
          one("LOCATION"),
          one("URL"),
          [...new Set(people)].join(", "),
          one("DESCRIPTION"),
        ].filter(Boolean),
      });
    } else if (inside === "VCARD") {
      const parts = (value: string, by: string) => value.split(";").map(unescaped).filter(Boolean).join(by);
      cards.push({
        title: one("FN") || parts(one("N"), " "),
        lines: [
          one("TITLE"),
          parts(one("ORG"), ", "),
          ...all("TEL").map((p) => p.value.replace(/^tel:/i, "")),
          ...all("EMAIL").map((p) => p.value),
          ...all("ADR").map((p) => parts(p.value, ", ")),
          one("URL"),
          one("NOTE"),
        ].filter(Boolean),
      });
    } else continue;
    // One closed again and again around the same lines would copy them all each time.
    props = [];
  }
  return cards;
}
