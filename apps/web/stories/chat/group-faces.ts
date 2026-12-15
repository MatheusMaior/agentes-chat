import { ADA_ID, ATLAS_ID, ENG_ID, type FakeState, GENERAL_ID, NOW } from "../../test/fake-api";

const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

/** The same people in groups of different sizes, with an unread count next to a member count. */
export function groupFaces(state: FakeState, personal = false) {
  const ada = state.agents.find((a) => a.id === ADA_ID);
  const atlas = state.agents.find((a) => a.id === ATLAS_ID);
  if (!ada || !atlas) return state;
  ada.appearance = { color: "amber", accessory: "antenna", eyes: "round" };
  atlas.appearance = { color: "green", accessory: "headphones", eyes: "wide" };
  const agents = [
    ada,
    atlas,
    { ...ada, id: "a-nilo", name: "Nilo", handle: "nilo", appearance: { color: "sky", eyes: "round" } },
    { ...ada, id: "a-liv", name: "Liv", handle: "liv", appearance: { color: "indigo", accessory: "beanie" } },
  ];
  if (personal) {
    const org = state.me?.organizations[0];
    if (org) org.mode = "personal";
    agents.push({ ...atlas, id: "a-sol", name: "Sol", handle: "sol", appearance: { color: "amber", eyes: "round" } });
  }
  state.agents = agents;
  const reader = { type: "person" as const, id: "u-walter" };
  const person = { type: "person" as const, id: "u-joao" };
  const faces = agents.map(({ id }) => ({ type: "agent" as const, id }));
  const groups = [
    { id: ENG_ID, name: "eng", members: personal ? faces : [...faces, person] },
    { id: GENERAL_ID, name: "product", members: faces.slice(0, 2) },
    { id: "c-design", name: "design", members: personal ? faces.slice(0, 3) : [...faces.slice(0, 2), person] },
    { id: "c-studio", name: "studio", members: faces.slice(0, 4) },
    ...(personal ? [] : [{ id: "c-coffee", name: "coffee", members: [...faces.slice(2, 3), person] }]),
  ];
  state.channels = groups.map(({ id, name, members }, i) => {
    state.channelMembers[id] = [reader, ...members];
    return {
      id,
      name,
      topic: "",
      visibility: "public",
      isMember: true,
      createdAt: ago(30 + i),
      unreadCount: i ? 0 : 2,
      lastMessage: {
        id: `m-${id}`,
        authorType: "agent",
        authorId: members[0]?.id ?? ada.id,
        authorName: i === 4 ? "Nilo" : ada.name,
        preview:
          [
            "The preview is ready.",
            "I sent the plan.",
            "I updated the icons.",
            "Here are the sketches.",
            "See you at three.",
          ][i] ?? "",
        createdAt: ago(i + 1),
      },
    };
  });
  return state;
}
