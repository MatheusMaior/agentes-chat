import { expect, test } from "bun:test";
import { session } from "./native";
import { show, until } from "./render";

const { PersonAvatar } = await import("../src/agent/PersonAvatar");
const { OrgAvatar } = await import("../src/features/shared/OrgAvatar");
const { usePersonPhoto } = await import("../src/features/shared/photo");
const { readCookie } = await import("../src/lib/auth");
const { serverUrl } = await import("../src/lib/server");

const OTHER = "https://team.example.com";
const LOGO = "/api/app/logos/o1/a.png";

/** What each picture on screen loads, and how. */
const pictures = () =>
  [...document.querySelectorAll<HTMLElement>("[data-picture]")].map((el) => JSON.parse(el.dataset.picture ?? ""));
const loading = () => pictures().map(({ source }) => [source.uri, source.headers?.Cookie]);

/** The cookie of `server` read from the phone's storage: `answer` ends the read. */
function slowCookie(server: string) {
  let answer = (_: string) => {};
  session.cookies[server] = new Promise<string>((resolve) => {
    answer = resolve;
  });
  void readCookie(server);
  return answer;
}

const Person = ({ url }: { url: string }) => <PersonAvatar name="Ana" size={30} photo={usePersonPhoto(url)} />;

test("a picture of ours waits for its server's own session and goes with that one, never another server's", async () => {
  const [here, there] = [slowCookie(serverUrl()), slowCookie(OTHER)];
  await show(
    <>
      <Person url="/api/app/avatars/u1/a.png" />
      <OrgAvatar logo={LOGO} />
      <OrgAvatar logo={LOGO} server={OTHER} />
    </>,
  );
  expect(loading()).toEqual([]);
  there("session=there");
  await until(() => expect(loading()).toEqual([[`${OTHER}${LOGO}`, "session=there"]]));
  here("session=here");
  await until(() =>
    expect(loading()).toEqual([
      [`${serverUrl()}/api/app/avatars/u1/a.png`, "session=here"],
      [`${serverUrl()}${LOGO}`, "session=here"],
      [`${OTHER}${LOGO}`, "session=there"],
    ]),
  );
});

test("a picture from elsewhere goes with no session", async () => {
  await show(
    <>
      <Person url="https://photos.example.org/a.png" />
      <OrgAvatar logo="https://photos.example.org/logo.png" />
    </>,
  );
  expect(pictures().map(({ source }) => source)).toEqual([
    { uri: "https://photos.example.org/a.png" },
    { uri: "https://photos.example.org/logo.png" },
  ]);
});

test("a face seen in every list is kept on the phone, never fades in, and a row used again never shows the last one's", async () => {
  await show(
    <>
      <Person url="https://photos.example.org/a.png" />
      <OrgAvatar logo="https://photos.example.org/logo.png" />
    </>,
  );
  const kept = (uri: string) => ({ source: { uri }, cachePolicy: "memory-disk", recyclingKey: uri, transition: 0 });
  expect(pictures()).toEqual([kept("https://photos.example.org/a.png"), kept("https://photos.example.org/logo.png")]);
});
