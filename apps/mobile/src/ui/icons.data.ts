/**
 * The phone app's line icons: 24×24, stroke 1.7, round caps and joins.
 * Pure data (react-native-svg draws it in ./Icon.tsx); `fill` marks the few filled dots and pixels
 * (`opacity` fades a pixel), `sw` a different stroke width.
 */
export type IconShape =
  | { t: "path"; d: string; sw?: number }
  | { t: "circle"; cx: number; cy: number; r: number; fill?: boolean }
  | { t: "rect"; x: number; y: number; w: number; h: number; rx: number; fill?: boolean; opacity?: number };

const p = (d: string, sw?: number): IconShape => (sw ? { t: "path", d, sw } : { t: "path", d });
const c = (cx: number, cy: number, r: number, fill?: boolean): IconShape =>
  fill ? { t: "circle", cx, cy, r, fill } : { t: "circle", cx, cy, r };
const r = (x: number, y: number, w: number, h: number, rx: number): IconShape => ({ t: "rect", x, y, w, h, rx });
/** A filled square pixel, faded to `opacity`. */
const px = (x: number, y: number, s: number, opacity: number): IconShape => ({
  t: "rect",
  x,
  y,
  w: s,
  h: s,
  rx: 0,
  fill: true,
  opacity,
});

export const ICONS = {
  home: [p("M4 10.5 12 4l8 6.5V19a1 1 0 0 1-1 1h-4.5v-5.5h-5V20H5a1 1 0 0 1-1-1Z")],
  chat: [
    p(
      "M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v8a2.5 2.5 0 0 1-2.5 2.5H10l-4.5 3.5V17h0A1.5 1.5 0 0 1 4 15.5Z",
    ),
  ],
  agent: [p("M7 4h7l5 5v8a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3Z"), p("M9.5 11v2.5M14.5 11v2.5")],
  bell: [p("M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15Z"), p("M10 20.5a2 2 0 0 0 4 0")],
  search: [c(11, 11, 6.5), p("m16 16 4 4")],
  plus: [p("M12 5v14M5 12h14")],
  send: [p("M12 19V5M6 11l6-6 6 6")],
  back: [p("m15 5-7 7 7 7")],
  more: [c(6, 12, 1.3, true), c(12, 12, 1.3, true), c(18, 12, 1.3, true)],
  check: [p("m5 12.5 4.5 4.5L19 7.5")],
  checks: [p("m2.5 12.5 3.5 3.5 7-8.5M12 15l1 1 8.5-9.5")],
  x: [p("M6 6l12 12M18 6 6 18")],
  clock: [c(12, 12, 8.5), p("M12 7.5V12l3 2")],
  /** Waits on you: three pixels burning out, the request's fuse in small (no shield). */
  wait: [px(2, 9.5, 5, 1), px(9.5, 9.5, 5, 0.6), px(17, 9.5, 5, 0.3)],
  shield: [p("M12 3.5 5 6.5v5c0 4.5 3 7.8 7 9 4-1.2 7-4.5 7-9v-5Z"), p("m9 12 2 2 4-4")],
  hash: [p("M5 9h14M5 15h14M10 4 8 20M16 4l-2 16")],
  chev: [p("m6 9 6 6 6-6")],
  right: [p("m9 6 6 6-6 6")],
  /** `right` mirrored (not `back`, which is a size larger): ‹ beside › matches it. */
  left: [p("m15 6-6 6 6 6")],
  image: [r(3.5, 5, 17, 14, 3), c(9, 10, 1.6), p("m4 17 5-4.5 4 3.5 3-2.5 4 3.5")],
  file: [p("M7 3.5h7l4.5 4.5v11a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2Z"), p("M14 3.5V8h4.5")],
  camera: [
    p(
      "M4 8.5A1.5 1.5 0 0 1 5.5 7h2l1.5-2h6l1.5 2h2A1.5 1.5 0 0 1 20 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5Z",
    ),
    c(12, 12.5, 3.5),
  ],
  mic: [r(9, 3.5, 6, 11, 3), p("M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v2.5")],
  sound: [p("M4 9.5v5h3.5l5 4.5V5L7.5 9.5Z"), p("M16 9a4.2 4.2 0 0 1 0 6M18.6 6.4a7.8 7.8 0 0 1 0 11.2")],
  target: [c(12, 12, 8), c(12, 12, 4), c(12, 12, 0.8, true)],
  list: [p("M9 6.5h11M9 12h11M9 17.5h11"), p("M4.5 6.5h.01M4.5 12h.01M4.5 17.5h.01", 2.6)],
  filter: [p("M4 7h16M7 12h10M10 17h4")],
  /** The menu at the screen's left: two lines from that side, the lower one shorter. */
  menu: [p("M4 8.5h16M4 15.5h10", 2)],
  /** Settings: the web's gear (kit `settings`) on this grid. */
  gear: [
    p(
      "M18.31 10.07L20.77 10.61L20.77 13.39L18.31 13.93L17.83 15.1L19.19 17.22L17.22 19.19L15.1 17.83L13.93 18.31L13.39 20.77L10.61 20.77L10.07 18.31L8.9 17.83L6.78 19.19L4.81 17.22L6.17 15.1L5.69 13.93L3.23 13.39L3.23 10.61L5.69 10.07L6.17 8.9L4.81 6.78L6.78 4.81L8.9 6.17L10.07 5.69L10.61 3.23L13.39 3.23L13.93 5.69L15.1 6.17L17.22 4.81L19.19 6.78L17.83 8.9Z",
    ),
    c(12, 12, 2.9),
  ],
  reply: [p("M4 5h16v9H11l-4 3.5V14H4Z"), p("M9 9h6")],
  copy: [r(8, 8, 11.5, 11.5, 2.5), p("M5 15.5V6.5A1.5 1.5 0 0 1 6.5 5h9")],
  link: [
    p(
      "M10.2 13.8a3.6 3.6 0 0 0 5.04 0l2.76-2.76a3.6 3.6 0 0 0-5.04-5.04l-1.2 1.2M13.8 10.2a3.6 3.6 0 0 0-5.04 0L6 12.96A3.6 3.6 0 0 0 11.04 18l1.2-1.2",
    ),
  ],
  expand: [p("M14 4h6v6M10 20H4v-6M20 4l-6.5 6.5M4 20l6.5-6.5")],
  pin: [p("M9 4h6l-1 5 3.5 3.5h-11L10 9Z"), p("M12 12.5V20")],
  eyeoff: [
    p("M4 4l16 16"),
    p(
      "M9.9 5.2A9.6 9.6 0 0 1 12 5c5 0 8.5 4.5 9 7a10.8 10.8 0 0 1-2.4 3.6M6.4 6.6C4.3 8 3.2 10.1 3 12c.5 2.5 4 7 9 7a9.3 9.3 0 0 0 4.2-1",
    ),
    p("M10 10.2a2.6 2.6 0 0 0 3.7 3.7"),
  ],
  moon: [p("M19 14.5A7.5 7.5 0 0 1 9.5 5a7.5 7.5 0 1 0 9.5 9.5Z")],
  sun: [c(12, 12, 4), p("M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6 7 7M17 17l1.4 1.4M5.6 18.4 7 17M17 7l1.4-1.4")],
  cloud: [p("M7.2 18.6a4.2 4.2 0 0 1-.48-8.4 5.4 5.4 0 0 1 10.44-1.08A4.2 4.2 0 0 1 16.8 18.6Z")],
  globe: [
    c(12, 12, 8.5),
    p("M3.5 12h17M12 3.5c2.5 2.6 3.5 5.4 3.5 8.5s-1 5.9-3.5 8.5c-2.5-2.6-3.5-5.4-3.5-8.5s1-5.9 3.5-8.5Z"),
  ],
  out: [p("M14 4.5h3.5A1.5 1.5 0 0 1 19 6v12a1.5 1.5 0 0 1-1.5 1.5H14"), p("M10 16l-4-4 4-4M6 12h9")],
  code: [p("m8.5 8-4 4 4 4M15.5 8l4 4-4 4")],
  terminal: [r(3, 4.5, 18, 15, 3), p("m7 9 3 3-3 3M13 15h4")],
  // The composer's formatting, the web's glyphs on this grid.
  bold: [p("M7.5 5h5.5a3.5 3.5 0 0 1 0 7H7.5zM7.5 12h6.5a3.5 3.5 0 0 1 0 7H7.5z")],
  italic: [p("M10.5 5h7M6.5 19h7M14 5l-4 14")],
  strike: [
    p(
      "M5 12h14M16 8c-.4-1.8-1.9-3-4-3-2.3 0-4 1.3-4 3.2 0 .7.2 1.3.6 1.8M8 16c.4 1.8 1.9 3 4 3 2.3 0 4-1.3 4-3.2 0-.3 0-.5-.1-.8",
    ),
  ],
  codeBlock: [r(3.5, 4.5, 17, 15, 3), p("m10 9.5-2.5 2.5 2.5 2.5M14 9.5l2.5 2.5-2.5 2.5")],
  bulletList: [p("M10 7h9M10 12h9M10 17h9"), p("M5.5 7h.01M5.5 12h.01M5.5 17h.01", 2.6)],
  numberedList: [
    p(
      "M11 7h8M11 12h8M11 17h8M4.8 6l1.4-1v4.5M4.6 14.3c.3-.5.8-.8 1.4-.8.7 0 1.3.5 1.3 1.2 0 .5-.3.9-.8 1.3l-1.9 1.5h2.8",
    ),
  ],
  quote: [p("M5.5 5.5v13M10 8h9M10 12h9M10 16h6")],
  server: [r(4, 4.5, 16, 6, 2), r(4, 13.5, 16, 6, 2), p("M7.5 7.5h.01M7.5 16.5h.01", 2.6)],
  mail: [r(3.5, 5.5, 17, 13, 2.5), p("m4.5 7 7.5 6 7.5-6")],
  chart: [p("M5 19.5V11M10 19.5V5M15 19.5v-6M20 19.5V8")],
  pen: [p("M4.5 19.5 5.5 15 15.5 5a2.1 2.1 0 0 1 3 3l-10 10Z"), p("m13.5 7 3 3")],
  doc: [p("M7 3.5h7l4.5 4.5v11a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2Z"), p("M8.5 12.5h7M8.5 16h5")],
  sparkle: [
    p("M12 4c.6 3.8 2.2 5.4 6 6-3.8.6-5.4 2.2-6 6-.6-3.8-2.2-5.4-6-6 3.8-.6 5.4-2.2 6-6Z"),
    p("M18.5 15.5c.3 1.5.9 2.1 2.4 2.4-1.5.3-2.1.9-2.4 2.4-.3-1.5-.9-2.1-2.4-2.4 1.5-.3 2.1-.9 2.4-2.4Z"),
  ],
  smile: [c(12, 12, 8.5), p("M8.5 14c.8 1.4 2 2 3.5 2s2.7-.6 3.5-2M9 9.5h.01M15 9.5h.01", 2)],
  // The web's sticker on this grid: its corner peeled (ADR 0091).
  sticker: [
    p("M19.8 12.6V7.2a3 3 0 0 0-3-3H7.2a3 3 0 0 0-3 3v9.6a3 3 0 0 0 3 3h5.4Z"),
    p("M19.8 12.6h-4.2a3 3 0 0 0-3 3v4.2"),
  ],
  laptop: [r(5, 5, 14, 10, 1.8), p("M3 18.5h18")],
  phone: [r(7, 3, 10, 18, 2.4), p("M10.5 17.5h3")],
  // Each computer's line icon (the small form of its portrait, `ComputerIcon`).
  computerMac: [
    r(4, 4.5, 16, 11, 2),
    p("M10.4 4.5h3.2v.7a.9.9 0 0 1-.9.9h-1.4a.9.9 0 0 1-.9-.9Z"),
    p("M2.5 18.2h19l-.9 1.1a1.6 1.6 0 0 1-1.2.6H4.6a1.6 1.6 0 0 1-1.2-.6Z"),
  ],
  computerWindows: [
    r(3, 3.8, 18, 12.7, 2),
    p("M9 20.2h6M12 16.5v3.7"),
    r(8.2, 7.2, 3.3, 2.6, 0.4),
    r(12.5, 7.2, 3.3, 2.6, 0.4),
    r(8.2, 10.6, 3.3, 2.6, 0.4),
    r(12.5, 10.6, 3.3, 2.6, 0.4),
  ],
  computerMacMini: [r(3, 7.5, 18, 10, 3), p("M3 13.5h18")],
  computerMacStudio: [r(5, 5, 14, 14, 3), p("M5 10.5h14"), p("M8.4 15.5h2M12.5 15.5h3")],
  computerImac: [r(3.5, 3, 17, 13, 2), p("M3.5 12.5h17"), p("M10.5 16 10 20.5h4L13.5 16")],
  computerLaptop: [r(4, 4.5, 16, 11, 2), p("M2.5 18.2h19l-.9 1.1a1.6 1.6 0 0 1-1.2.6H4.6a1.6 1.6 0 0 1-1.2-.6Z")],
  computerLinux: [r(3, 4.5, 18, 15, 2.5), p("M3 8.6h18"), p("m7.2 12 2.6 2.1-2.6 2.1M12 16.3h4.6")],
  archive: [r(3.5, 5, 17, 4, 1.2), p("M5 9v9a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 19 18V9M10 13h4")],
  circle: [c(12, 12, 7)],
  pause: [p("M9 6v12M15 6v12")],
  // The agent's browser card (Senha, the keys, Parar).
  lock: [r(5, 11, 14, 9.5, 2.5), p("M8.5 11V8a3.5 3.5 0 0 1 7 0v3")],
  // The Vault's keys (ADR 0144): the web's key on this grid, a round bow and a shaft with two teeth.
  key: [c(8.4, 15.6, 3.8), p("m11.1 12.9 8.4-8.4M16.8 7.2l2.6 2.6M14.6 9.4l2 2")],
  keyboard: [r(3, 6, 18, 12, 2.5), p("M7 10h.01M10.5 10h.01M14 10h.01M17 10h.01M7 14h.01M17 14h.01M10 14.5h4", 2)],
  stop: [r(7, 7, 10, 10, 2)],
  flag: [p("M6 21V4M6 4h11l-2 4 2 4H6")],
  // The question card, "Conversa com…" and "Livre".
  help: [c(12, 12, 8.5), p("M9.6 9.5a2.5 2.5 0 0 1 4.8.9c0 1.7-2.4 2.1-2.4 3.6M12 17h.01", 2)],
  // The ⓘ beside a label that shows its explanation (`InfoHint`).
  info: [c(12, 12, 8.5), p("M12 11v5M12 8h.01", 2)],
  compose: [
    p("M12 5H7a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5"),
    p("M16.5 4.5a2 2 0 0 1 3 3L12 15l-3.5.5L9 12Z"),
  ],
  checkc: [c(12, 12, 8.5), p("m8.5 12 2.5 2.5 4.5-5")],
  // The file viewer's actions.
  share: [
    p("M12 3.5v11M8 7.5l4-4 4 4"),
    p("M6.5 11H6a1.5 1.5 0 0 0-1.5 1.5v6A1.5 1.5 0 0 0 6 20h12a1.5 1.5 0 0 0 1.5-1.5v-6A1.5 1.5 0 0 0 18 11h-.5"),
  ],
  photos: [r(3.5, 5, 17, 14, 3), c(9, 10, 1.6), p("m4 17 5-4.5 4 3.5 3-2.5 4 3.5")],
  drive: [p("M3.5 7.5A2 2 0 0 1 5.5 5.5h4l2 2h7a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2Z")],
  // Caixa: a tray, what arrives resting in it (the web's `inbox` on this grid).
  inbox: [
    p("M3.6 13.8 6.24 5.4h11.52l2.64 8.4V18a1.2 1.2 0 0 1-1.2 1.2H4.8A1.2 1.2 0 0 1 3.6 18Z"),
    p("M3.6 13.8h4.8a3.6 3.6 0 0 0 7.2 0h4.8"),
  ],
  // Settings: the web's `cog` on this grid.
  cog: [
    p(
      "M18.3 10.1L20.8 10.6L20.8 13.4L18.3 13.9L17.8 15.1L19.2 17.2L17.2 19.2L15.1 17.8L13.9 18.3L13.4 20.8L10.6 20.8L10.1 18.3L8.9 17.8L6.8 19.2L4.8 17.2L6.2 15.1L5.7 13.9L3.2 13.4L3.2 10.6L5.7 10.1L6.2 8.9L4.8 6.8L6.8 4.8L8.9 6.2L10.1 5.7L10.6 3.2L13.4 3.2L13.9 5.7L15.1 6.2L17.2 4.8L19.2 6.8L17.8 8.9Z",
    ),
    c(12, 12, 2.9),
  ],
  // Recording a call: a ring round a filled dot, bigger than an issue's.
  record: [c(12, 12, 8.5), c(12, 12, 4.5, true)],
  // The receipts of what an agent did (Desfazer, issue, memory).
  undo: [p("M9 7 4.5 11.5 9 16"), p("M5 11.5h9.5a5 5 0 0 1 0 10H11")],
  issue: [c(12, 12, 8.5), c(12, 12, 2.2, true)],
  // The web's `gitPull` on this grid.
  gitPull: [
    c(6.6, 5.4, 2.3),
    c(6.6, 18.6, 2.3),
    c(17.4, 18.6, 2.3),
    p("M6.6 7.7v8.6M17.4 16.3V9.6a3 3 0 0 0-3-3h-3m2.4-2.4-2.4 2.4 2.4 2.4"),
  ],
  brain: [
    p(
      "M9 5.5a3 3 0 0 0-3 3v.5a3 3 0 0 0-1.5 5.3A3 3 0 0 0 9 18.5h1V5.5ZM15 5.5a3 3 0 0 1 3 3v.5a3 3 0 0 1 1.5 5.3A3 3 0 0 1 15 18.5h-1V5.5Z",
    ),
  ],
  // Talking to an agent while it works, the "↓ novas" pill and the connection banner.
  bolt: [p("M13 3 5 13.5h6L10 21l8-10.5h-6Z")],
  join: [p("M5 12h11M12 7l5 5-5 5"), p("M19 5v14")],
  play: [p("M8 5.5v13l10.5-6.5Z")],
  // The video player: a video that ended, the sound off, full screen.
  replay: [p("M5.5 12a6.5 6.5 0 1 0 2-4.7M6.5 3.5v4.5H11")],
  mute: [p("M4 9.5v5h3.5l5 4.5V5L7.5 9.5Z"), p("M16 9.5l5 5M21 9.5l-5 5")],
  fullscreen: [p("M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5")],
  trash: [p("M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 13h9l1-13M10 11v5.5M14 11v5.5")],
  text: [p("M5 7h14M5 12h14M5 17h9")],
  eye: [p("M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12Z"), c(12, 12, 2.6)],
  down: [p("M12 5v14M6 13l6 6 6-6")],
  download: [p("M12 4v11M7 10l5 5 5-5M5 20h14")],
  wifi: [p("M2 8.5a15 15 0 0 1 20 0M5.5 12a10 10 0 0 1 13 0M9 15.5a5 5 0 0 1 6 0"), p("M12 19h.01")],
  // The web's Membros icon on this grid: someone asking to join.
  members: [
    c(9.6, 8.4, 3.4),
    p("M3.6 19.2c.7-3.1 3-4.8 6-4.8s5.3 1.7 6 4.8M16.2 5.4a3.1 3.1 0 0 1 0 6M18 14.8c1.3.7 2.2 2.3 2.4 4.4"),
  ],
  // The web's person on this grid: the one person in a channel with an agent.
  person: [c(12, 8.4, 3.8), p("M5 20.4c.8-3.6 3.6-5.5 7-5.5s6.2 1.9 7 5.5")],
  // The web's reply arrow on this grid. `reply` here is the web's thread drawing.
  replyTo: [p("M9.6 6 4.8 10.8l4.8 4.8M4.8 10.8h8.4a6 6 0 0 1 6 6v1.8")],
  // The reply arrow the other way round, as the web's.
  forward: [p("m14.4 6 4.8 4.8-4.8 4.8M19.2 10.8h-8.4a6 6 0 0 0-6 6v1.8")],
  // The web's swap arrows on this grid: one agent asking another, between their faces.
  swap: [p("M4.8 8.4h13.8M15.6 5.4l3 3-3 3M19.2 15.6H5.4M8.4 12.6l-3 3 3 3")],
  // A menu's mark after a row's value (the system's pop-up button): a chevron up over a chevron down.
  updown: [p("m8 9.5 4-4 4 4M8 14.5l4 4 4-4")],
  /** The reorder handle at a row's end, as the system's own. */
  grip: [p("M5 8.5h14M5 12h14M5 15.5h14")],
  // `down` turned over: Ordenar's ▲ on a cargo.
  up: [p("M12 19V5M6 11l6-6 6 6")],
  // The cargos' icons (ADR 0085 `ROLE_ICONS`) the phone didn't draw yet, the web's on this grid, and Todos' and the
  // owners' marks. The rest of the sixteen (shield, code, mail, bolt, flag, chart, globe, eye, person) are above.
  wallet: [p("M4.2 7.8a2.4 2.4 0 0 1 2.4-2.4H18v3.6"), r(4.2, 9, 15.6, 10.8, 2.4), p("M16.2 14.4h.01")],
  book: [
    p(
      "M4.8 5.4h5.4A3 3 0 0 1 12 7.2v12a2.4 2.4 0 0 0-2.4-2.4H4.8zM19.2 5.4h-5.4A3 3 0 0 0 12 7.2v12a2.4 2.4 0 0 1 2.4-2.4h4.8z",
    ),
  ],
  bulb: [p("M9 18h6M9.96 21h4.08M12 3a6 6 0 0 0-3.48 10.92v2.04h6.96v-2.04A6 6 0 0 0 12 3z")],
  pullRequest: [
    c(6.6, 5.4, 2.3),
    c(6.6, 18.6, 2.3),
    c(17.4, 18.6, 2.3),
    p("M6.6 7.7v8.6M6.6 9.6a3.6 3.6 0 0 0 3.6 3.6h3.6a3.6 3.6 0 0 1 3.6 3.1"),
  ],
  calendar: [
    p("M7.2 4.2h9.6a3.6 3.6 0 0 1 3.6 3.6v9a3.6 3.6 0 0 1-3.6 3.6H3.6V7.8a3.6 3.6 0 0 1 3.6-3.6z"),
    p("M3.6 9.6h16.8M8.4 2.4V6M15.6 2.4V6"),
  ],
  message: [p("M7.8 4.8h9a3.6 3.6 0 0 1 3.6 3.6v4.8a3.6 3.6 0 0 1-3.6 3.6H3.6V9a4.2 4.2 0 0 1 4.2-4.2z")],
  // A conversation marked as read, and as not read: the message with a check, and with the dot of what is new.
  read: [
    p("M7.8 4.8h9a3.6 3.6 0 0 1 3.6 3.6v4.8a3.6 3.6 0 0 1-3.6 3.6H3.6V9a4.2 4.2 0 0 1 4.2-4.2z"),
    p("m8.8 10.9 2.2 2.2 4.2-4.3"),
  ],
  unread: [p("M13.8 4.8h-6A4.2 4.2 0 0 0 3.6 9v7.8h13.2a3.6 3.6 0 0 0 3.6-3.6v-2.4"), c(18.6, 6, 2.4, true)],
  plug: [p("M9 3.6v4.8M15 3.6v4.8M6 8.4h12v3a6 6 0 0 1-12 0zM12 17.4v3")],
  // The web's app store on this grid: three apps and the place of one more (a plus).
  apps: [
    r(4.2, 4.2, 6.6, 6.6, 1.92),
    r(4.2, 13.2, 6.6, 6.6, 1.92),
    r(13.2, 13.2, 6.6, 6.6, 1.92),
    p("M16.5 4.2v6.6M13.2 7.5h6.6"),
  ],
  audienceEveryone: [
    c(12, 8.7, 3),
    p("M6.6 19.2c.72-3.12 2.76-4.8 5.4-4.8s4.68 1.68 5.4 4.8"),
    c(5.7, 10.5, 2.1),
    p("M2.1 18c.36-1.86 1.5-3.06 3-3.42"),
    c(18.3, 10.5, 2.1),
    p("M21.9 18c-.36-1.86-1.5-3.06-3-3.42"),
  ],
  audienceOwner: [
    c(9.6, 8.4, 3.3),
    p("M3.6 19.5c.78-3.42 3-5.28 6-5.28 1.2 0 2.28.3 3.18.84"),
    r(14.7, 15.3, 6.6, 5.1, 1.2),
    p("M16.2 15.3v-1.32a1.8 1.8 0 0 1 3.6 0v1.32"),
  ],
  // Live files (ADR 0196), the web's drawings on this grid: a spreadsheet (cells under a header row), a presentation
  // (a slide on its stand), a canvas (a board with a round and a square shape on it).
  spreadsheet: [r(3.6, 4.2, 16.8, 15.6, 2.4), p("M3.6 9h16.8M3.6 14.4h16.8M9 4.2v15.6M14.7 9v10.8")],
  slides: [r(3, 4.2, 18, 12, 2.1), p("M12 16.2v3.6M8.4 19.8h7.2M7.2 8.7h6M7.2 12h9.6")],
  canvas: [r(3.6, 3.6, 16.8, 16.8, 3), c(9.3, 9.6, 2.4), r(12.9, 13.2, 4.5, 4.2, 0.9)],
  // A canvas's tools: a frame (the lines crossing at its corners), a note (its corner folded), a shape (a square and
  // a circle), text (a T).
  frame: [p("M7.8 3.6v16.8M16.2 3.6v16.8M3.6 7.8h16.8M3.6 16.2h16.8")],
  note: [
    p("M5.5 4.5h13a1 1 0 0 1 1 1V14l-5.5 5.5H5.5a1 1 0 0 1-1-1v-13a1 1 0 0 1 1-1Z"),
    p("M19.5 14H15a1 1 0 0 0-1 1v4.5"),
  ],
  shape: [r(3.6, 9.6, 10.2, 10.2, 1.8), p("M13.8 13.68a5.4 5.4 0 1 0-4.08-4.08")],
  textTool: [p("M5.4 7.2V5.4h13.2v1.8M12 5.4v13.2M9 18.6h6")],
  // Following someone in a file (a pointer going ahead, the lines it leaves), and presenting a deck.
  follow: [p("M10.8 4.8v12.24l3.12-2.88 2.16 4.8 2.04-.96-2.16-4.68h4.32ZM3.6 18.6h3.6M4.2 14.4h3M5.4 10.2h2.4")],
  present: [r(3, 4.2, 18, 12, 2.1), p("M12 16.2v3.6M8.4 19.8h7.2M10.2 7.8v4.8l3.9-2.4Z")],
  // `undo` mirrored, and a clipboard: a spreadsheet's Refazer and Colar.
  redo: [p("M15 7l4.5 4.5L15 16"), p("M19 11.5H9.5a5 5 0 0 0 0 10H13")],
  paste: [
    r(8.5, 2.5, 7, 4, 1.2),
    p("M15.5 4.5H17a2 2 0 0 1 2 2V19a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6.5a2 2 0 0 1 2-2h1.5"),
  ],
  // A canvas's dock (ADR 0196 §2): select (the pointer), an arrow, the shapes' menu (rectangle, ellipse, diamond,
  // triangle, star, line), a comment pinned on a spot, cropping a picture; a document's heading.
  pointer: [p("M6.5 4.5v13.8l3.7-3.4 2.5 5.4 2.3-1.05-2.45-5.3h5.15Z")],
  arrowTool: [p("M5.5 18.5 18 6"), p("M10.5 6H18v7.5")],
  rect: [r(4.2, 6, 15.6, 12, 1.8)],
  ellipse: [p("M12 6.5c4.4 0 8 2.46 8 5.5s-3.6 5.5-8 5.5-8-2.46-8-5.5 3.6-5.5 8-5.5Z")],
  diamond: [p("M12 3.8 20.2 12 12 20.2 3.8 12Z")],
  triangle: [p("M12 4.6 20.4 19H3.6Z")],
  star: [p("m12 3.8 2.45 5.1 5.55.75-4.05 3.85 1 5.5L12 16.3 7.05 19l1-5.5L4 9.65l5.55-.75Z")],
  line: [p("M5 19 19 5")],
  comment: [p("M12 4.2a7.2 7.2 0 0 1 0 14.4H5.4V12A7.8 7.8 0 0 1 12 4.2Z")],
  crop: [p("M7.2 3.3v13.5h13.5M3.3 7.2h13.5v13.5")],
  // The pen's highlighter, and an arrow's routes: a curve, right angles.
  marker: [p("M14.6 4.2 19.8 9.4 12 17.2H6.8V12Z"), p("M4.2 20.4h7.2")],
  curve: [p("M5 18.5C6.5 10 11 6 19 5.5")],
  elbow: [p("M5 18.5h7v-13h7")],
  heading: [p("M6 5.4v13.2M15.6 5.4v13.2M6 12h9.6")],
  // A call (ADR 0297): calling and hanging up, the microphone and the camera off, a person's video, captions.
  call: [
    p(
      "M6.6 4h2.6l1.3 3.6-1.8 1.4a11 11 0 0 0 6.3 6.3l1.4-1.8 3.6 1.3v2.6a2 2 0 0 1-2 2A15.6 15.6 0 0 1 4.6 6a2 2 0 0 1 2-2Z",
    ),
  ],
  callEnd: [p("M3.5 14.2c4.7-4.3 12.3-4.3 17 0l-1.6 2.6-3.4-1.1-.3-2.6a10.7 10.7 0 0 0-6.4 0l-.3 2.6-3.4 1.1Z")],
  micOff: [r(9, 3.5, 6, 11, 3), p("M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v2.5"), p("M4 4l16 16")],
  video: [r(3, 6.5, 12.5, 11, 2.5), p("M15.5 10.5 21 7.5v9l-5.5-3")],
  videoOff: [r(3, 6.5, 12.5, 11, 2.5), p("M15.5 10.5 21 7.5v9l-5.5-3"), p("M3 3.5l18 17")],
  captions: [r(3, 5.5, 18, 13, 2.5), p("M10.5 10.2a2.3 2.3 0 1 0 0 3.6M17 10.2a2.3 2.3 0 1 0 0 3.6")],
  // Where a call sounds: the loudspeaker (the phone sending its sound out), and headphones or earbuds.
  speakerphone: [r(7.5, 3, 9, 18, 2.2), p("M11 17.8h2"), p("M4.4 8.6a6 6 0 0 0 0 6.8M19.6 8.6a6 6 0 0 1 0 6.8")],
  headphones: [p("M4 16V12a8 8 0 0 1 16 0v4"), r(4, 14, 4, 6, 1.6), r(16, 14, 4, 6, 1.6)],
  // A raised hand in a call: the web's (kit `hand`) on this grid.
  hand: [
    p(
      "M8.4 12.6V6.3a1.5 1.5 0 0 1 3 0v5.1M11.4 10.8v-6a1.5 1.5 0 0 1 3 0v6M14.4 11.4V6.6a1.5 1.5 0 0 1 3 0v7.2c0 3.84-2.52 6.6-6.24 6.6-2.4 0-3.96-1.08-5.28-3l-1.92-3a1.44 1.44 0 0 1 2.4-1.68L8.4 14.4",
    ),
  ],
} satisfies Record<string, IconShape[]>;

export type IconName = keyof typeof ICONS;
export const ICON_NAMES = Object.keys(ICONS) as IconName[];
