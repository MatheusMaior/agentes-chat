import { ENG_ID, type FakeState, withChatPrefs } from "../../test/fake-api";
import { lineOf } from "./open-page";

/** Distinct horizons and colors make out-of-order pictures and incorrect crops visible in the gallery. */
function scene(sky: string, sun: string, ridge: string, lake: string, x: number) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="720" height="450" viewBox="0 0 240 150">
    <defs><linearGradient id="sky" x2="0" y2="1"><stop stop-color="${sky}"/><stop offset="1" stop-color="${sun}"/></linearGradient></defs>
    <rect width="240" height="150" fill="url(#sky)"/>
    <circle cx="${x}" cy="54" r="22" fill="${sun}"/>
    <path d="M0 72L39 57L78 80L146 44L204 82L240 72V126H0Z" fill="${ridge}" opacity=".46"/>
    <path d="M0 84L34 73L57 80L90 54L155 92L203 65L240 83V115H0Z" fill="${ridge}"/>
    <path d="M0 99H240V150H0Z" fill="${lake}"/>
    <path d="M${x - 6} 102h16m-24 4h20m-12 5h19m-22 6h36" fill="none" stroke="${sun}" stroke-width="1.6" opacity=".7"/>
    <path d="M0 96L47 111L58 109L129 137L163 139L240 126V150H0Z" fill="${ridge}" opacity=".82"/>
  </svg>`;
}

export const views: Record<string, string> = {
  sunrise: scene("#de8f79", "#ffefbd", "#7f4449", "#df8f6c", 109),
  lake: scene("#85c5cf", "#fff8d5", "#265453", "#62a2a1", 141),
  valley: scene("#93addd", "#ffedca", "#273e64", "#758eb9", 87),
  dusk: scene("#775989", "#ffc493", "#492e52", "#aa6381", 134),
  pass: scene("#c5bf93", "#fff2ce", "#436346", "#90ae88", 111),
  morning: scene("#6da3c9", "#fce2d1", "#404b54", "#a8c2cc", 137),
  evening: scene("#e28252", "#ffe499", "#643840", "#bb6452", 120),
};

export const coverNotes = {
  id: "cover-notes",
  name: "Cover notes.txt",
  text: "Use the early morning palette for the first chapter, the lake for the second and the valley for the last.",
};

/** A scrolling capture eight screens of chart rows long, with different colors at each end. */
export const report = {
  report: `<svg xmlns="http://www.w3.org/2000/svg" width="360" height="2880">
    <rect width="360" height="2880" fill="#f4f5f8"/>
    ${Array.from({ length: 12 }, (_, i) => {
      const ink = ["#1467bd", "#18806b", "#8c56b3"][Math.floor(i / 4)];
      return `<g transform="translate(12 ${i * 240 + 8})">
        <rect width="336" height="224" rx="16" fill="#fff"/>
        <rect x="20" y="20" width="${100 + (i % 4) * 26}" height="12" rx="6" fill="#3f4b5e"/>
        <rect x="20" y="42" width="90" height="8" rx="4" fill="#bac5d1"/>
        ${Array.from({ length: 12 }, (_, n) => {
          const h = 28 + ((n * 19 + i * 43) % 100);
          return `<rect x="${20 + n * 25}" y="${200 - h}" width="20" height="${h}" rx="3" fill="${ink}"/>`;
        }).join("")}
      </g>`;
    }).join("")}
  </svg>`,
};

export function tallPhotoConversation(state: FakeState) {
  withChatPrefs(state, { channelStyle: "bubbles" });
  const me = { type: "person", id: "u-walter" } as const;
  const member = { type: "person", id: "u-joao" } as const;
  const photo = { id: "report", version: 1, title: "report.png", width: 360, height: 2880 };
  state.messages = state.messages.filter((m) => m.channelId !== ENG_ID);
  state.approvals = [];
  state.messages.push(
    lineOf("question", ENG_ID, member, "Can you send the full report?", 8),
    lineOf("report", ENG_ID, me, "All twelve months", 5, { meta: { artifacts: [photo] } }),
    lineOf("reply", ENG_ID, member, "Thanks, I’ll check the totals.", 1),
  );
  return state;
}

/** One conversation for the web and phone, with every distinct crop and the overflow count. */
export function albumConversation(state: FakeState) {
  withChatPrefs(state, { channelStyle: "bubbles" });
  const me = { type: "person", id: "u-walter" } as const;
  const member = { type: "person", id: "u-joao" } as const;
  state.messages = state.messages.filter((m) => m.channelId !== ENG_ID);
  state.approvals = [];
  const photos = Object.keys(views).map((id) => ({ id, version: 1, title: `${id}.png`, width: 720, height: 450 }));
  const notes = {
    id: coverNotes.id,
    version: 1,
    title: coverNotes.name,
    name: coverNotes.name,
    size: coverNotes.text.length,
    contentType: "text/plain",
  };
  const mixed = [...photos.slice(0, 1), notes, ...photos.slice(1)];
  state.messages.push(
    lineOf("pair", ENG_ID, member, "", 12, { meta: { artifacts: photos.slice(4, 6) } }),
    lineOf("trio", ENG_ID, me, "My three favorites", 6, { meta: { artifacts: photos.slice(2, 5) } }),
    lineOf("album", ENG_ID, member, "All seven covers and my notes", 1, { meta: { artifacts: mixed } }),
  );
  return state;
}
