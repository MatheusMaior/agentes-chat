import { afterEach, describe, expect, test } from "bun:test";
import { createECDH } from "node:crypto";
import {
  createFakePushSender,
  createFakeVoiceService,
  createFakeWebPushSender,
  createMemoryPresence,
  createPhonePushSender,
  fcmMessage,
  generateVapidKeys,
  type KeyWrapper,
  PushError,
  type PushSender,
  personTopic,
  type RealtimeEvent,
  userTopic,
} from "@agenteschat/adapters";
import { desc, eq, schema, sql } from "@agenteschat/db";
import { LOCALE_CODES } from "@agenteschat/i18n/locale";
import { unplainLeaves } from "../../i18n/test/plain-marks";
import {
  ANDROID_RINGS_ALONE_SINCE,
  addChannelMember,
  approvalIsHighRisk,
  type CallsEngine,
  callToken,
  createChannel,
  createJobHandlers,
  createLocalKeyWrapper,
  createOrganization,
  declineCall,
  deliverPush,
  deliverRingOver,
  drainOutbox,
  invitePerson,
  type JobHandler,
  leaveCall,
  listMembers,
  listPushDevices,
  machineNameIn,
  managedMachineName,
  markChannelRead,
  markNotificationDone,
  markNotificationRead,
  notePhoneJoinsCalls,
  noticeCategoryOf,
  noticeOn,
  noticePrefsOf,
  noticePrefsView,
  notify,
  notifyApproval,
  openDm,
  PUSH_ACTIVE_DELAY_MS,
  postPersonMessage,
  pushFrom,
  pushGrouping,
  pushIsQuiet,
  pushLocale,
  pushQuote,
  pushStandIn,
  pushStrings,
  RING_AGAIN_MS,
  RING_MS,
  ROUTINE_STALLED_GATHER_MS,
  registerPushDevice,
  remindNotifications,
  renderPush,
  ringTimedOut,
  sealSecret,
  setApprovalWording,
  setNoticePref,
  snoozeNotification,
  startOrJoinCall,
  unregisterPushDevice,
  VAPID_FALLBACK_SUBJECT,
  VAPID_KEEP_NEW_MS,
  VAPID_RECHECK_MS,
  vapidKeys,
  vapidSubject,
  wakeSnoozedNotifications,
} from "../src";
import { postWelcome } from "../src/right-hand-welcome";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const deps = () => ({ db: f.db, pubsub: f.pubsub });
/** An iPhone's APNs device token (ADR 0178). */
const TOKEN_BIA = "b1a0".repeat(16);
const TOKEN_BIA_EN = "b1a1".repeat(16);
/** An Android phone's FCM registration token (ADR 0152). */
const FCM_BIA = `bia-android:APA91b${"a".repeat(140)}`;

/** Bia in #general with a phone (pt-BR), and the fake sender wired into the job handlers. */
async function withPhone(options: { unregistered?: string[]; pushServer?: string } = {}) {
  const bia = await addMember(f.db, f.org.id, "member", "bia");
  await listMembers(f.db, f.org.id); // assigns handles
  await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: bia.id });
  await registerPushDevice(f.db, bia.id, { token: TOKEN_BIA, platform: "ios", locale: "pt-BR" });
  const push = createFakePushSender({ unregistered: options.unregistered });
  const handlers = createJobHandlers({ ...f.jobDeps, push, pushServer: options.pushServer });
  const drain = () => drainOutbox(f.db, handlers);
  return { bia, push, drain };
}

/** A session of this person, a week long unless said (a browser's pushes last as long as it does). */
async function signIn(userId: string, expiresAt = new Date(Date.now() + 7 * 86_400_000)) {
  const id = crypto.randomUUID();
  await f.db.insert(schema.sessions).values({ id, token: `token-${id}`, userId, expiresAt });
  return id;
}

/** A browser's Web Push subscription, turned on in that session. */
function webSubscription(endpoint: string, sessionId: string, locale = "pt-BR") {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return {
    platform: "web" as const,
    endpoint,
    keys: { p256dh: ecdh.getPublicKey().toString("base64url"), auth: Buffer.alloc(16, 3).toString("base64url") },
    locale,
    sessionId,
  };
}
const BROWSER = "https://fcm.googleapis.com/fcm/send/bia-laptop";
const BROWSER_OLD = "https://updates.push.services.mozilla.com/wpush/v2/bia-old";

/** A person's photo at a sign-in provider's address. */
const PHOTO = "https://photos.example.com/ana.png";

const pushJobs = async () =>
  (await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, "push.send"))).map((j) => j.payload);

describe("push text", () => {
  test("picks the language from the device locale", () => {
    expect(pushLocale("pt-BR")).toBe("pt-BR");
    expect(pushLocale("pt_PT")).toBe("pt-BR");
    expect(pushLocale("en-US")).toBe("en");
    expect(pushLocale(null)).toBe("en");
    expect(pushLocale("ja-JP")).toBe("ja");
    // The person's language first, then the device's.
    expect(pushLocale("fr", "pt-BR")).toBe("fr");
    expect(pushLocale(null, "pt-BR")).toBe("pt-BR");
  });

  test("who a push is from: their name, what the title said besides it, a photo only from outside (ADR 0071)", () => {
    const agent = { type: "agent" as const, id: "agent-1" };
    const person = { type: "user" as const, id: "user-1" };
    expect(pushFrom("pt-BR", { waiting: false, kind: "approval", actorName: "Dev" }, agent)).toEqual({
      id: "agent-1",
      kind: "agent",
      name: "Dev",
      line: "Precisa da sua aprovação",
    });
    expect(pushFrom("en", { waiting: false, kind: "mention", actorName: "Ana", text: "look" }, person, PHOTO)).toEqual({
      id: "user-1",
      kind: "person",
      name: "Ana",
      line: "Mentioned you",
      photo: PHOTO,
    });
    // A message or a reply speaks for itself. A photo kept here needs the session: the phone draws its own.
    const dm = pushFrom("pt-BR", { waiting: false, kind: "dm", actorName: "Ana", text: "oi" }, person, "/api/a.png");
    expect(dm).toEqual({ id: "user-1", kind: "person", name: "Ana" });
    const reply = pushFrom("pt-BR", { waiting: false, kind: "agent_reply", actorName: "Dev", text: "Pronto" }, agent);
    expect(reply).toEqual({ id: "agent-1", kind: "agent", name: "Dev" });
    // Where the name's particle binds what follows to it, the whole title.
    expect(pushFrom("ja", { waiting: false, kind: "approval", actorName: "Dev" }, agent)?.line).toBe(
      "Dev があなたの承認を待っています",
    );
    // A title naming nobody, the reminder of all that waits, no name, no actor: none, the app's icon.
    const routine = { waiting: false, kind: "routine_failed", actorName: "Dev", title: "Relatório" };
    expect(pushFrom("pt-BR", routine, agent)).toBeNull();
    expect(pushFrom("pt-BR", { waiting: false, kind: "approval", actorName: "Dev", still: 3 }, agent)).toBeNull();
    expect(pushFrom("pt-BR", { waiting: false, kind: "approval", actorName: " " }, agent)).toBeNull();
    expect(pushFrom("pt-BR", { waiting: false, kind: "approval", actorName: "Dev" }, undefined)).toBeNull();
    // A long name is cut where the phones' checks allow.
    expect(pushFrom("pt-BR", { waiting: false, kind: "dm", actorName: "A".repeat(200), text: "oi" }, agent)?.name).toBe(
      `${"A".repeat(79)}…`,
    );
  });

  test("no semicolon, no em dash in any push, as the phone shows it", () => {
    const shown = Object.fromEntries(
      LOCALE_CODES.map((locale) => [
        locale,
        Object.fromEntries(
          Object.entries(pushStrings(locale)).map(([key, w]) => [
            key,
            typeof w === "function" ? (w as (...a: string[]) => string)("Ana", "Acme") : w,
          ]),
        ),
      ]),
    );
    expect(unplainLeaves(shown)).toEqual([]);
  });

  test("kinds render short friendly text; high-risk approvals only say to open the app", () => {
    expect(renderPush("pt-BR", { kind: "mention", waiting: false, actorName: "Ana", text: "olha isso" })).toEqual({
      title: "Ana mencionou você",
      body: "olha isso",
    });
    const question = renderPush("en", { kind: "agent_question", waiting: true, actorName: "Dev", text: "Which?" });
    expect(question).toEqual({ title: "Dev has a question for you", body: "Which?" });
    const risky = renderPush("pt-BR", {
      kind: "approval",
      waiting: true,
      actorName: "Dev",
      title: "Deploy api to production",
      highRisk: true,
    });
    expect(risky.title).toBe("Dev precisa da sua aprovação");
    // The title is the tool's, in English: in another language the warning stands alone, never "Toque para ver".
    expect(risky.body).toBe("Pedido de alto risco. Abra o app para revisar com calma.");
    for (const locale of ["es", "de", "ja", "zh-Hans"] as const)
      expect(renderPush(locale, { kind: "approval", waiting: true, actorName: "Dev", highRisk: true }).body).toBe(
        pushStrings(locale).approvalHighRiskBody,
      );
    expect(
      renderPush("pt-BR", { kind: "approval", waiting: true, actorName: "Dev", highRisk: true, routine: "Deploys" })
        .body,
    ).toBe("Rotina «Deploys»: Pedido de alto risco. Abra o app para revisar com calma.");
    // Asked by a routine while nobody watched: the push names it.
    const fromRoutine = renderPush("en", {
      kind: "approval",
      waiting: true,
      actorName: "Dev",
      title: "Deploy api to production",
      highRisk: true,
      routine: "Deploys",
    });
    expect(fromRoutine.body).toBe("Routine “Deploys”: Deploy api to production. Open the app to review it.");
    // With the apps' words for the request, a device in any language reads what is asked, with its own risk line.
    const worded = { kind: "approval", waiting: true, actorName: "Dev", title: "Deploy api to production" } as const;
    const titleIn = (locale: string) => (locale === "pt-BR" ? "Publicar a api em produção" : "Deploy the api");
    expect(renderPush("pt-BR", { ...worded, titleIn }).body).toBe("Publicar a api em produção");
    expect(renderPush("pt-BR", { ...worded, titleIn, highRisk: true }).body).toBe(
      "Publicar a api em produção. Abra o app para revisar com calma.",
    );
    expect(renderPush("en", { ...worded, titleIn }).body).toBe("Deploy the api");
    expect(renderPush("en", { kind: "dm", waiting: false, actorType: "user", text: "hi" }).title).toBe("Someone");
    // An agent's DM sent for someone else says for whom, so it never reads as the agent's own.
    expect(
      renderPush("pt-BR", { kind: "dm", waiting: false, actorName: "Lodi", onBehalfOf: "Ana", text: "oi" }),
    ).toEqual({ title: "Lodi", body: "Em nome de Ana: oi" });
    expect(renderPush("pt-BR", { kind: "routine_waiting_plan", waiting: false, title: "Deploys" })).toEqual({
      title: "Uma rotina está esperando o plano renovar",
      body: "Deploys · Ela roda quando ele renovar.",
    });
    const long = renderPush("en", { kind: "mention", waiting: false, actorName: "Ana", text: "x".repeat(500) });
    expect(long.body.length).toBeLessThanOrEqual(180);
  });

  test("widgets and dashboards: the alert in the agent's words, why a widget didn't update, a board to publish", () => {
    const alert = renderPush("pt-BR", {
      kind: "widget_alert",
      waiting: false,
      actorName: "Theo",
      actorType: "agent",
      label: "Vendas hoje",
      title: "Vendas hoje",
      text: "As vendas caíram 25% abaixo de ontem.",
    });
    expect(alert).toEqual({ title: "Theo: Vendas hoje", body: "As vendas caíram 25% abaixo de ontem." });
    expect(
      renderPush("en", { kind: "widget_failed", waiting: false, title: "Open tickets", reason: "budget_exceeded" }),
    ).toEqual({ title: "“Open tickets” didn't update", body: "The agent reached its budget for the month." });
    // The agent said why itself: its words.
    expect(
      renderPush("pt-BR", {
        kind: "widget_failed",
        waiting: false,
        title: "Vendas",
        reason: "agent_reported",
        text: "O Stripe não está conectado.",
      }).body,
    ).toBe("O Stripe não está conectado.");
    expect(renderPush("en", { kind: "widget_failed", waiting: false, title: "X", reason: "something_new" }).body).toBe(
      "Tap to see why.",
    );
    expect(
      renderPush("pt-BR", { kind: "dashboard_proposal", waiting: true, actorName: "Theo", title: "Black Friday" }),
    ).toEqual({ title: "Theo quer publicar um painel", body: "“Black Friday” · Toque para decidir." });
  });

  test("a push quotes only what someone wrote: never a body the server wrote, nor a cut reply's English note", () => {
    expect(pushQuote({ text: "Te mandei o contrato" })).toBe("Te mandei o contrato");
    expect(pushQuote({ text: "Event proposal: Reunião", meta: { bodyCode: "calendar_proposal" } })).toBeNull();
    const note = "_Claude Code stopped before finishing (lost). Already done, not repeated: run_code._";
    expect(pushQuote({ text: note, meta: { brainInterrupted: { text: "", tools: ["run_code"] } } })).toBeNull();
    expect(
      pushQuote({ text: `Fiz metade\n\n${note}`, meta: { brainInterrupted: { text: "Fiz metade", tools: [] } } }),
    ).toBe("Fiz metade");
    expect(pushQuote({ text: "_Interrupted by a server restart._", meta: { interrupted: { text: "" } } })).toBeNull();
  });

  test("a reply with no words of the agent's still says something: why it stopped, or that it went on alone", () => {
    const cut = { text: "_Claude Code stopped before finishing._", meta: { brainInterrupted: { text: "" } } };
    const moved = { text: "This will take a while…", meta: { bodyCode: "work_auto_moved" } };
    expect(pushStandIn(cut)).toBe("cut");
    expect(pushStandIn(moved)).toBe("moved");
    expect(pushStandIn({ text: "Fiz metade", meta: { brainInterrupted: { text: "Fiz metade" } } })).toBeNull();
    expect(pushStandIn({ text: "Te mandei o contrato" })).toBeNull();
    const reply = (standIn: "cut" | "moved") =>
      renderPush("pt-BR", { kind: "agent_reply", waiting: false, actorName: "Ada", text: null, standIn });
    expect(reply("cut")).toEqual({
      title: "Ada respondeu",
      body: "Parou antes de terminar. Peça de novo para continuar.",
    });
    expect(reply("moved").body).toBe("Isso vai levar um tempo, então sigo em segundo plano.");
    // Any other body the server wrote: an English device reads its English, another language the way to open it.
    const proposal = { kind: "agent_reply", waiting: false, actorName: "Ada", serverText: "Event proposal: Sync" };
    expect(renderPush("en", proposal).body).toBe("Event proposal: Sync");
    expect(renderPush("pt-BR", proposal).body).toBe("Toque para abrir.");
  });

  test("high risk follows the approval card's rule", () => {
    expect(approvalIsHighRisk({ tool: "github.merge_pull_request", scope: "github:merge" })).toBe(false);
    expect(approvalIsHighRisk({ tool: "deploy", scope: "railway:deploy" })).toBe(true);
    expect(approvalIsHighRisk({ tool: "send_email", scope: "gmail:send" })).toBe(true);
    expect(approvalIsHighRisk({ tool: "post_message", scope: "chat:send" })).toBe(false);
    // The app's own message to a person of the workspace; a connected chat app's is still a send outside.
    expect(approvalIsHighRisk({ tool: "send_dm", scope: "" })).toBe(false);
    expect(approvalIsHighRisk({ tool: "slack_send_dm", scope: "" })).toBe(true);
    // Read in the tool's own name: a connection named for sending does not make its draft a send.
    const broadcast = { tool: "millionsend_create_broadcast", scope: "custom:c1:write" };
    expect(approvalIsHighRisk(broadcast)).toBe(true);
    expect(approvalIsHighRisk({ ...broadcast, prefix: "millionsend" })).toBe(false);
    expect(approvalIsHighRisk({ ...broadcast, tool: "millionsend_send_broadcast", prefix: "millionsend" })).toBe(true);
  });
});

describe("push delivery", () => {
  test("a mention pushes once to the person's phone with the deep link data", async () => {
    f = await setup();
    const { bia, push, drain } = await withPhone();
    const sent = await postPersonMessage(deps(), f.owner.id, f.org.id, f.general.id, { body: "@bia pode revisar?" });
    await drain();
    expect(push.sent).toHaveLength(1);
    const [n] = await f.db.select().from(schema.notifications).where(eq(schema.notifications.userId, bia.id));
    expect(push.sent[0]).toMatchObject({ to: TOKEN_BIA, title: "ana mencionou você", body: "@bia pode revisar?" });
    // The message itself, so the tap opens at it.
    expect(push.sent[0]?.data).toEqual({
      orgId: f.org.id,
      kind: "mention",
      notificationId: n?.id,
      channelId: f.general.id,
      messageId: sent.id,
      // Whose it is: a device signed in with several accounts opens it as theirs (ADR 0183).
      user: bia.id,
    });
    // Who it is from, for the phone to show their face and name (ADR 0071, addendum of 2026-12-10).
    expect(push.sent[0]?.from).toEqual({ id: f.owner.id, kind: "person", name: "ana", line: "Mencionou você" });
    // A retried job sends nothing new (one job per notification).
    await drain();
    expect(push.sent).toHaveLength(1);
  });

  test("a token moves to whoever registers it; nobody named in `sharedWith` gains one (ADR 0183)", async () => {
    f = await setup();
    const { bia } = await withPhone();
    const eve = await addMember(f.db, f.org.id, "member", "eve");
    const dan = await addMember(f.db, f.org.id, "member", "dan");
    // The same phone signed in as Eve beside Bia. While a token is one person's in the database, it is the last
    // one to register who hears it; naming someone who never registered it gives them nothing either way.
    await registerPushDevice(f.db, eve.id, {
      token: TOKEN_BIA,
      platform: "ios",
      locale: "en",
      sharedWith: [bia.id, dan.id],
    });
    expect((await listPushDevices(f.db, eve.id)).map((d) => d.token)).toEqual([TOKEN_BIA]);
    expect(await listPushDevices(f.db, dan.id)).toEqual([]);
    // Registered again: still one row, refreshed.
    await registerPushDevice(f.db, eve.id, {
      token: TOKEN_BIA,
      platform: "ios",
      locale: "pt-BR",
      sharedWith: [bia.id],
    });
    expect((await listPushDevices(f.db, eve.id)).map((d) => d.locale)).toEqual(["pt-BR"]);
    // The phone changed hands: Bia alone now, and Eve stops hearing it.
    await registerPushDevice(f.db, bia.id, { token: TOKEN_BIA, platform: "ios", locale: "pt-BR" });
    expect(await listPushDevices(f.db, eve.id)).toEqual([]);
    expect(await listPushDevices(f.db, bia.id)).toHaveLength(1);
  });

  test("what the right hand writes by itself pushes its own words under its name, never as a reply", async () => {
    f = await setup({ rightHand: true });
    const { bia, push, drain } = await withPhone();
    const eve = await addMember(f.db, f.org.id, "member", "eve");
    await f.db.update(schema.users).set({ locale: "en" }).where(eq(schema.users.id, eve.id));
    await registerPushDevice(f.db, eve.id, { token: TOKEN_BIA_EN, platform: "ios", locale: "en" });
    await postWelcome(f.jobDeps, f.org.id, { userId: bia.id });
    await postWelcome(f.jobDeps, f.org.id, { userId: eve.id });
    await drain();
    const sent = (to: string) => push.sent.filter((p) => p.to === to).map((p) => [p.title, p.body, p.data?.kind]);
    expect(sent(TOKEN_BIA)).toEqual([
      [
        "Lodi",
        "Você acabou de entrar na Acme. Do que você cuida por aqui? Me conta e eu monto seu primeiro agente com você.",
        "dm",
      ],
    ]);
    expect(sent(TOKEN_BIA_EN)).toEqual([
      [
        "Lodi",
        "You just joined Acme. What do you look after here? Tell me and I set up your first agent with you.",
        "dm",
      ],
    ]);
    // Its face over its words, in place of the app's icon (ADR 0071, addendum of 2026-12-10).
    expect(push.sent.map((p) => [p.from?.kind, p.from?.name, p.from?.line])).toEqual([
      ["agent", "Lodi", undefined],
      ["agent", "Lodi", undefined],
    ]);
    // Reading the conversation takes it out of the inbox, as it does an agent's reply there.
    const [row] = await f.db.select().from(schema.notifications).where(eq(schema.notifications.userId, bia.id));
    expect(row?.doneAt).toBeNull();
    await markChannelRead(f.db, bia.id, f.org.id, String(row?.source.channelId));
    const [read] = await f.db.select().from(schema.notifications).where(eq(schema.notifications.userId, bia.id));
    expect(read?.doneAt).not.toBeNull();
  });

  test("each push names the server it came from, so a phone on several servers opens the right one", async () => {
    f = await setup();
    const { push, drain } = await withPhone({ pushServer: "https://agentes.exemplo.com.br" });
    await postPersonMessage(deps(), f.owner.id, f.org.id, f.general.id, { body: "@bia olha isso" });
    await drain();
    expect(push.sent[0]?.data).toMatchObject({ orgId: f.org.id, server: "https://agentes.exemplo.com.br" });
  });

  test("a DM from a person pushes; each device gets its own language", async () => {
    f = await setup();
    const { bia, push, drain } = await withPhone();
    await registerPushDevice(f.db, bia.id, { token: TOKEN_BIA_EN, platform: "android", locale: "en" });
    await f.db.update(schema.users).set({ image: PHOTO }).where(eq(schema.users.id, f.owner.id));
    const dm = await openDm(f.db, f.owner.id, f.org.id, { userId: bia.id });
    await postPersonMessage(deps(), f.owner.id, f.org.id, dm.id, { body: "Te mandei o contrato" });
    await drain();
    expect(push.sent.map((m) => [m.to, m.title, m.body]).sort()).toEqual([
      [TOKEN_BIA, "ana", "Te mandei o contrato"],
      [TOKEN_BIA_EN, "ana", "Te mandei o contrato"],
    ]);
    expect(push.sent[0]?.data).toMatchObject({ kind: "dm", channelId: dm.id, dmId: dm.id });
    // Their name over what they said, and a photo from a sign-in provider, for a phone that saved no face for them.
    expect(push.sent.map((m) => m.from)).toEqual([
      { id: f.owner.id, kind: "person", name: "ana", photo: PHOTO },
      { id: f.owner.id, kind: "person", name: "ana", photo: PHOTO },
    ]);
  });

  test("Lembrar depois reaches the person's phone when its time comes, even read before or merged", async () => {
    f = await setup();
    const { bia, push, drain } = await withPhone();
    const reply = (text: string) =>
      notify(deps(), {
        orgId: f.org.id,
        userIds: [bia.id],
        kind: "agent_reply",
        groupKey: "agent_reply:release",
        actor: { type: "agent", id: f.agent.id },
        source: { channelId: f.general.id },
        latest: { text },
      });
    await reply("Deploy feito");
    await reply("Os testes passaram");
    await postPersonMessage(deps(), f.owner.id, f.org.id, f.general.id, { body: "@bia pode revisar?" });
    await drain();
    expect(push.sent.map((m) => m.data?.kind).sort()).toEqual(["agent_reply", "mention"]);
    const rows = await f.db.select().from(schema.notifications).where(eq(schema.notifications.userId, bia.id));
    const merged = rows.find((r) => r.kind === "agent_reply");
    const read = rows.find((r) => r.kind === "mention");
    expect(merged?.count).toBe(2);
    // The first tap on a narrow screen reads it; then "Lembrar depois".
    await markNotificationRead(deps(), bia.id, f.org.id, read?.id ?? "", true);
    const until = new Date(Date.now() + 3600_000);
    for (const n of [merged, read]) await snoozeNotification(deps(), bia.id, f.org.id, n?.id ?? "", until);
    const events: RealtimeEvent[] = [];
    f.pubsub.subscribe(userTopic(f.org.id, bia.id), (e) => events.push(e));

    expect(await wakeSnoozedNotifications({ ...deps(), now: () => new Date(until.getTime() + 1000) })).toBe(2);
    await drain();
    expect(
      push.sent
        .slice(2)
        .map((m) => m.data?.kind)
        .sort(),
    ).toEqual(["agent_reply", "mention"]);
    const woke = events.filter((e) => e.type === "notification.upserted");
    expect(woke.map((e) => ("alert" in e ? e.alert : null))).toEqual([true, true]);
    const back = await f.db.select().from(schema.notifications).where(eq(schema.notifications.userId, bia.id));
    expect(back.map((r) => [r.kind, r.readAt, r.snoozedUntil])).toEqual(
      expect.arrayContaining([
        ["agent_reply", null, null],
        ["mention", null, null],
      ]),
    );
    // Once per reminder.
    await drain();
    expect(push.sent).toHaveLength(4);
  });

  test("thread replies and other non-pushing kinds don't push", async () => {
    f = await setup();
    const { bia, push, drain } = await withPhone();
    const root = await postPersonMessage(deps(), bia.id, f.org.id, f.general.id, { body: "Release checklist" });
    await postPersonMessage(deps(), f.owner.id, f.org.id, f.general.id, { body: "done", threadId: root.id });
    await drain();
    const [n] = await f.db.select().from(schema.notifications).where(eq(schema.notifications.userId, bia.id));
    expect(n?.kind).toBe("thread_reply");
    expect(push.sent).toHaveLength(0);
    expect(await pushJobs()).toEqual([]);
  });

  test("the person's choices decide: threads turned on push, mentions turned off don't (ADR 0071 §8)", async () => {
    f = await setup();
    const { bia, push, drain } = await withPhone();
    const before = await noticePrefsView(f.db, f.org.id, bia.id);
    expect(before.phones).toBe(1);
    expect(before.categories.filter((c) => c.on).map((c) => c.id)).toEqual([
      "waiting",
      "waitingEmail",
      "replies",
      "mentions",
      "agentMentions",
      "agentCalls",
      "routines",
      "computers",
    ]);
    await setNoticePref(f.db, f.org.id, bia.id, "threads", true);
    const after = await setNoticePref(f.db, f.org.id, bia.id, "mentions", false);
    expect(after.categories.find((c) => c.id === "mentions")?.on).toBe(false);

    const root = await postPersonMessage(deps(), bia.id, f.org.id, f.general.id, { body: "Release checklist" });
    await postPersonMessage(deps(), f.owner.id, f.org.id, f.general.id, { body: "done", threadId: root.id });
    await postPersonMessage(deps(), f.owner.id, f.org.id, f.general.id, { body: "@bia pode revisar?" });
    await drain();
    expect(push.sent.map((m) => m.data?.kind)).toEqual(["thread_reply"]);
    // The inbox keeps both either way.
    const rows = await f.db.select().from(schema.notifications).where(eq(schema.notifications.userId, bia.id));
    expect(rows.map((r) => r.kind).sort()).toEqual(["mention", "thread_reply"]);
  });

  test("agents' mentions and DMs have a choice of their own, and never change with people's", async () => {
    f = await setup();
    const { bia, push, drain } = await withPhone();
    const mention = (actor: { type: "agent" | "user"; id: string }, waiting = false) =>
      notify(deps(), {
        orgId: f.org.id,
        userIds: [bia.id],
        kind: "mention",
        groupKey: `mention:${crypto.randomUUID()}`,
        waiting,
        actor,
        source: { channelId: f.general.id },
        latest: { text: actor.type },
      });
    const agent = { type: "agent", id: f.agent.id } as const;
    const person = { type: "user", id: f.owner.id } as const;
    await setNoticePref(f.db, f.org.id, bia.id, "agentMentions", false);
    await mention(agent);
    await mention(person);
    await mention(agent, true);
    await drain();
    expect(push.sent).toHaveLength(2);

    await setNoticePref(f.db, f.org.id, bia.id, "agentMentions", true);
    await setNoticePref(f.db, f.org.id, bia.id, "mentions", false);
    await mention(person);
    await mention(agent);
    await drain();
    expect(push.sent).toHaveLength(3);
    expect(noticeCategoryOf("dm", false, [agent, person])).toBe("agentMentions");
    expect(noticeCategoryOf("dm", false, [person])).toBe("mentions");
    // Sent for a person through their agent: it is that person's message.
    expect(noticeCategoryOf("dm", false, [agent], { onBehalfOf: "Ana" })).toBe("mentions");
    expect(
      noticeOn(
        { agentMentions: false },
        { kind: "dm", waiting: false, actors: [agent], latest: { onBehalfOf: "Ana" } },
      ),
    ).toBe(true);
    // Mentions turned off while they held the agents' too: neither notifies.
    expect(noticeOn({ mentions: false }, { kind: "mention", waiting: false, actors: [agent] })).toBe(false);
  });

  test("turning people's mentions off leaves the agents' on", async () => {
    f = await setup();
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    const after = await setNoticePref(f.db, f.org.id, bia.id, "mentions", false);
    expect(after.categories.filter((c) => /mentions/i.test(c.id))).toEqual([
      { id: "mentions", on: false },
      { id: "agentMentions", on: true },
    ]);
  });

  test("categories: anything waiting is `waiting`; unknown kinds and stored junk notify nothing", () => {
    expect(noticeCategoryOf("approval", true)).toBe("waiting");
    expect(noticeCategoryOf("thread_reply", true)).toBe("waiting");
    expect(noticeCategoryOf("agent_reply", false)).toBe("replies");
    expect(noticeCategoryOf("no_such_kind", false)).toBeNull();
    expect(noticePrefsOf({ threads: true, mentions: "no", junk: true })).toEqual({ threads: true });
    expect(noticePrefsOf(null)).toEqual({});
  });

  test("waiting items push with high priority; read before delivery means no push", async () => {
    f = await setup();
    const { bia, push, drain } = await withPhone();
    const [question] = await notify(deps(), {
      orgId: f.org.id,
      userIds: [bia.id],
      kind: "agent_question",
      groupKey: "agent_question:q1",
      waiting: true,
      actor: { type: "agent", id: f.agent.id },
      source: { channelId: f.general.id },
      latest: { text: "Qual branch?" },
    });
    const [read] = await notify(deps(), {
      orgId: f.org.id,
      userIds: [bia.id],
      kind: "mention",
      groupKey: "mention:m1",
      actor: { type: "agent", id: f.agent.id },
      source: { channelId: f.general.id },
      latest: { text: "seen already" },
    });
    await markNotificationRead(deps(), bia.id, f.org.id, read?.id ?? "", true);
    await drain();
    expect(push.sent).toHaveLength(1);
    expect(push.sent[0]).toMatchObject({
      title: "Dev tem uma pergunta para você",
      body: "Qual branch?",
      priority: "high",
      data: { kind: "agent_question", notificationId: question?.id },
    });
  });

  test("a push names its workspace once the person has another one, or the phone another account or server", async () => {
    f = await setup();
    const { bia, push, drain } = await withPhone();
    const mention = async (body: string) => {
      await postPersonMessage(deps(), f.owner.id, f.org.id, f.general.id, { body: `@bia ${body}` });
      await drain();
      const sent = push.sent.splice(0);
      return Object.fromEntries(sent.map((m) => [m.platform, m.workspace]));
    };
    // The only workspace there is: its name would say nothing.
    expect(await mention("um")).toEqual({ ios: undefined });
    // Another server, which only that phone knows.
    await registerPushDevice(f.db, bia.id, { token: FCM_BIA, platform: "android", locale: "pt-BR", elsewhere: true });
    expect(await mention("dois")).toEqual({ ios: undefined, android: f.org.name });
    // Signed out there: the phone says so as it registers again.
    await registerPushDevice(f.db, bia.id, { token: FCM_BIA, platform: "android", locale: "pt-BR" });
    expect(await mention("três")).toEqual({ ios: undefined, android: undefined });
    // Another account on this server.
    await registerPushDevice(f.db, bia.id, {
      token: FCM_BIA,
      platform: "android",
      locale: "pt-BR",
      sharedWith: [f.owner.id],
    });
    expect(await mention("quatro")).toEqual({ ios: undefined, android: f.org.name });
    await createOrganization(f.db, bia.id, { name: "Padaria do Zé" });
    expect(await mention("cinco")).toEqual({ ios: f.org.name, android: f.org.name });
  });

  test("the day's one reminder reaches the phone saying how many things still wait", async () => {
    f = await setup();
    const { bia, push, drain } = await withPhone();
    await notify(deps(), {
      orgId: f.org.id,
      userIds: [bia.id],
      kind: "agent_question",
      groupKey: "agent_question:q1",
      waiting: true,
      actor: { type: "agent", id: f.agent.id },
      source: { channelId: f.general.id },
      latest: { text: "Qual branch?" },
    });
    await drain();
    expect(
      await remindNotifications(deps(), f.org.id, "agent_question:q1", { reminder: true, still: 3 }, "day-1", [bia.id]),
    ).toBe(1);
    await drain();
    expect(push.sent).toHaveLength(2);
    expect(push.sent[1]?.title).toBe(renderPush("pt-BR", { kind: "agent_question", waiting: true, still: 3 }).title);
    expect(push.sent[1]?.title).toContain("3");
  });

  test("an approval a routine asked: its why and origin in the inbox, the routine's name in the push", async () => {
    f = await setup();
    const { bia, push, drain } = await withPhone();
    const origin = { kind: "routine", routineId: crypto.randomUUID(), routineName: "Revisar PRs" };
    const [approval] = await f.db
      .insert(schema.approvals)
      .values({
        orgId: f.org.id,
        agentId: f.agent.id,
        channelId: f.general.id,
        threadRootId: crypto.randomUUID(),
        toolUseId: "toolu_1",
        tool: "github.merge_pull_request",
        scope: "github:merge",
        params: { pr: 42 },
        actionHash: "hash",
        title: "Merge PR #42",
        detail: '{"pr":42}',
        why: "Os testes passaram e a correção do login é pequena.",
        origin,
        expiresAt: new Date(Date.now() + 3600_000),
      })
      .returning();
    if (!approval) throw new Error("no approval");
    await notifyApproval(deps(), approval, [bia.id]);
    const [n] = await f.db.select().from(schema.notifications).where(eq(schema.notifications.userId, bia.id));
    // The why instead of the raw detail; where it came from, for the card and the push.
    expect(n?.latest).toEqual({
      title: "Merge PR #42",
      text: "Os testes passaram e a correção do login é pequena.",
      origin,
      expiresAt: approval.expiresAt.toISOString(),
    });
    await drain();
    expect(push.sent[0]).toMatchObject({
      to: TOKEN_BIA,
      title: "Dev precisa da sua aprovação",
      body: "Rotina «Revisar PRs»: Toque para ver o pedido.",
    });
  });

  test("an approval's push says what is asked in the device's language once the apps' words are handed in", async () => {
    f = await setup();
    const { bia, push, drain } = await withPhone();
    setApprovalWording((locale, approval) => `[${locale}] ${approval.tool}`);
    try {
      const [approval] = await f.db
        .insert(schema.approvals)
        .values({
          orgId: f.org.id,
          agentId: f.agent.id,
          channelId: f.general.id,
          threadRootId: crypto.randomUUID(),
          toolUseId: "toolu_worded",
          tool: "github.merge_pull_request",
          scope: "github:merge",
          params: { pr: 42 },
          actionHash: "hash-worded",
          title: "Merge PR #42",
          detail: '{"pr":42}',
          expiresAt: new Date(Date.now() + 3600_000),
        })
        .returning();
      if (!approval) throw new Error("no approval");
      await notifyApproval(deps(), approval, [bia.id]);
      await drain();
      expect(push.sent[0]).toMatchObject({
        to: TOKEN_BIA,
        title: "Dev precisa da sua aprovação",
        body: "[pt-BR] github.merge_pull_request",
      });
    } finally {
      setApprovalWording(null);
    }
  });

  test("an unregistered token is deleted", async () => {
    f = await setup();
    const { bia, push, drain } = await withPhone({ unregistered: [TOKEN_BIA] });
    await postPersonMessage(deps(), f.owner.id, f.org.id, f.general.id, { body: "@bia oi" });
    await drain();
    expect(push.sent).toHaveLength(0);
    expect(await listPushDevices(f.db, bia.id)).toEqual([]);
  });

  test("an iPhone is pushed as the app and the environment it registered with", async () => {
    f = await setup();
    const { bia, push, drain } = await withPhone();
    // The phone's own token again, now saying which build it is; an Android phone says neither.
    await registerPushDevice(f.db, bia.id, {
      token: TOKEN_BIA,
      platform: "ios",
      locale: "pt-BR",
      appId: "chat.agentes.app.preview",
      sandbox: true,
    });
    await registerPushDevice(f.db, bia.id, {
      token: FCM_BIA,
      platform: "android",
      locale: "en",
      appId: "chat.agentes.app",
      sandbox: true,
    });
    const devices = await listPushDevices(f.db, bia.id);
    expect(devices.map((d) => [d.platform, d.appId, d.apnsSandbox])).toEqual([
      ["ios", "chat.agentes.app.preview", true],
      ["android", null, false],
    ]);
    await postPersonMessage(deps(), f.owner.id, f.org.id, f.general.id, { body: "@bia oi" });
    await drain();
    expect(push.sent.map((m) => [m.platform, m.apns])).toEqual([
      ["ios", { topic: "chat.agentes.app.preview", sandbox: true }],
      ["android", undefined],
    ]);

    // Registered again without them (a store build that read no profile): the sender's first app, production.
    await registerPushDevice(f.db, bia.id, { token: TOKEN_BIA, platform: "ios", locale: "pt-BR" });
    push.sent.length = 0;
    await postPersonMessage(deps(), f.owner.id, f.org.id, f.general.id, { body: "@bia de novo" });
    await drain();
    expect(push.sent.find((m) => m.platform === "ios")?.apns).toEqual({});
  });

  test("on an iPhone, news nobody acts on comes quietly; pushes group by conversation and an agent's answers replace each other", async () => {
    // ADR 0071, addendum of 2026-12-07.
    const quiet = ["routine_failed", "mission_stopped", "issue_comment", "reaction", "plan_reset_unknown"];
    for (const kind of quiet) expect([kind, pushIsQuiet(kind, false)]).toEqual([kind, true]);
    const loud = ["mention", "dm", "agent_reply", "thread_reply", "run_failed", "machine_connected", "device.in_use"];
    for (const kind of loud) expect([kind, pushIsQuiet(kind, false)]).toEqual([kind, false]);
    // Whatever waits on the person rings, its kind aside.
    expect(pushIsQuiet("routine_paused", true)).toBe(false);
    const id = crypto.randomUUID();
    const channelId = crypto.randomUUID();
    const threadId = crypto.randomUUID();
    expect(pushGrouping({ id, kind: "agent_reply" }, { channelId, threadId })).toEqual({
      thread: `t:${threadId}`,
      collapseId: `reply:${threadId}`,
    });
    expect(pushGrouping({ id, kind: "mention" }, { channelId })).toEqual({ thread: `c:${channelId}`, collapseId: id });
    expect(pushGrouping({ id, kind: "routine_failed" }, {})).toEqual({ thread: "k:routine_failed", collapseId: id });
    expect(pushGrouping({ id, kind: "call_missed" }, { channelId }, "ring-1").collapseId).toBe("ring-1");

    f = await setup();
    const { bia, push, drain } = await withPhone();
    await registerPushDevice(f.db, bia.id, { token: FCM_BIA, platform: "android", locale: "pt-BR" });
    await postPersonMessage(deps(), f.owner.id, f.org.id, f.general.id, { body: "@bia oi" });
    await drain();
    const ios = push.sent.find((m) => m.platform === "ios");
    expect(ios).toMatchObject({ thread: `c:${f.general.id}`, collapseId: ios?.data.notificationId });
    expect(ios?.quiet).toBeUndefined();
    const android = push.sent.find((m) => m.platform === "android");
    expect([android?.thread, android?.collapseId, android?.quiet]).toEqual([undefined, undefined, undefined]);

    // A routine that failed: quiet on her iPhone.
    push.sent.length = 0;
    await notify(deps(), {
      orgId: f.org.id,
      userIds: [bia.id],
      kind: "routine_failed",
      groupKey: "routine_failed:r1",
      source: { routineId: crypto.randomUUID() },
      latest: { title: "Relatório" },
    });
    await drain();
    expect(push.sent.find((m) => m.platform === "ios")).toMatchObject({ quiet: true, thread: "k:routine_failed" });
  });

  test("no phone, no job", async () => {
    f = await setup();
    const caio = await addMember(f.db, f.org.id, "member", "caio");
    await notify(deps(), {
      orgId: f.org.id,
      userIds: [caio.id],
      kind: "mention",
      groupKey: "mention:x",
      actor: { type: "agent", id: f.agent.id },
      source: { channelId: f.general.id },
    });
    expect(await pushJobs()).toEqual([]);
  });

  test("routines waiting for one computer: one push says how many, naming it in the device's language", async () => {
    f = await setup();
    const { bia, push, drain } = await withPhone();
    // The workspace's own computer, named in its first owner's English.
    const [machine] = await f.db
      .insert(schema.machines)
      .values({ orgId: f.org.id, kind: "managed", name: managedMachineName(f.org.name, "en") })
      .returning();
    const stalled = (routineId: string) =>
      notify(deps(), {
        orgId: f.org.id,
        userIds: [bia.id],
        kind: "routine_stalled",
        groupKey: `routine_stalled:${routineId}:${machine?.id}:none`,
        source: { routineId, machineId: machine?.id, label: routineId },
        latest: { title: routineId, text: machine?.name },
      });
    const later = (ms: number) =>
      drain().then(() =>
        drainOutbox(f.db, createJobHandlers({ ...f.jobDeps, push }), { now: new Date(Date.now() + ms) }),
      );
    await stalled("Backup check");
    await stalled("Price watch");
    await drain();
    expect(push.sent).toEqual([]);
    await later(ROUTINE_STALLED_GATHER_MS + 1_000);
    expect(push.sent.map((p) => [p.to, p.title, p.body])).toEqual([
      [TOKEN_BIA, "2 rotinas estão esperando o computador", "Elas rodam quando Computador da Acme voltar."],
    ]);
    // Another one while those still wait: no new push.
    await stalled("Lunch poll");
    await later(ROUTINE_STALLED_GATHER_MS + 1_000);
    expect(push.sent).toHaveLength(1);
    // Still open from an earlier outage (their runs never ended well): they don't silence a new one.
    await f.db.update(schema.notifications).set({ createdAt: new Date(Date.now() - 3_600_000) });
    // A name someone gave it stays as they wrote it.
    await f.db.update(schema.machines).set({ name: "Build box" });
    await stalled("Plant watering");
    await later(ROUTINE_STALLED_GATHER_MS + 1_000);
    expect(push.sent.slice(1).map((p) => [p.title, p.body])).toEqual([
      ["Uma rotina está esperando o computador", "Ela roda quando Build box voltar."],
    ]);
    // The computer is there and the agent's AI can't run on it: a push of its own, which never says the computer is away.
    await notify(deps(), {
      orgId: f.org.id,
      userIds: [bia.id],
      kind: "routine_stalled",
      groupKey: `routine_stalled:Weekly digest:${machine?.id}:none`,
      source: { routineId: "Weekly digest", machineId: machine?.id, label: "Weekly digest" },
      latest: { title: "Weekly digest", text: "Build box", reason: "waiting_ai" },
    });
    await later(ROUTINE_STALLED_GATHER_MS + 1_000);
    expect(push.sent.slice(2).map((p) => [p.title, p.body])).toEqual([
      ["Esperando: a IA do agente não consegue rodar no computador", "Weekly digest · Build box"],
    ]);
    // In English, the workspace's own reads as an English reader calls it, in a personal workspace as its person's.
    const given = { kind: "managed", name: managedMachineName("Acme", "pt-BR") };
    expect(machineNameIn(given, "Acme", "en")).toBe("Acme's computer");
    expect(machineNameIn(given, "Acme", "en", true)).toBe("Your agents' computer");
    expect(machineNameIn({ kind: "connected", name: "Acme's computer" }, "Acme", "pt-BR")).toBe("Acme's computer");
  });
});

describe("Android push (FCM)", () => {
  test("each phone's push says its platform; nothing taken and FCM busy: the job is tried again", async () => {
    f = await setup();
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    await registerPushDevice(f.db, bia.id, { token: FCM_BIA, platform: "android", locale: "pt-BR" });
    const [n] = await notify(deps(), {
      orgId: f.org.id,
      userIds: [bia.id],
      kind: "mention",
      groupKey: "mention:android",
      actor: { type: "agent", id: f.agent.id },
      source: { channelId: f.general.id },
      latest: { text: "oi" },
    });
    const id = n?.id ?? "";
    const push = createFakePushSender({ failing: [FCM_BIA] });
    await expect(deliverPush({ db: f.db, push }, id)).rejects.toMatchObject({ retryable: true });
    expect((await listPushDevices(f.db, bia.id)).map((d) => d.token)).toEqual([FCM_BIA]);

    // Her iPhone took it: the Android failure is left alone, so the iPhone is never pushed twice.
    await registerPushDevice(f.db, bia.id, { token: TOKEN_BIA, platform: "ios", locale: "pt-BR" });
    expect(await deliverPush({ db: f.db, push }, id)).toEqual({ sent: 1, removed: 0, failed: 1 });

    push.failing.clear();
    expect(await deliverPush({ db: f.db, push }, id)).toEqual({ sent: 2, removed: 0, failed: 0 });
    const sent = push.sent.map((m) => `${m.platform} ${m.to}`);
    expect(sent.slice(1).sort()).toEqual([`android ${FCM_BIA}`, `ios ${TOKEN_BIA}`]);
    expect(push.sent[1]).toMatchObject({ data: { orgId: f.org.id, kind: "mention", notificationId: id } });
  });

  test("a call that rings: Android's calls channel, an iPhone's Decline and Answer; a missed one is any push", async () => {
    f = await setup();
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    await registerPushDevice(f.db, bia.id, { token: FCM_BIA, platform: "android", locale: "en", appVersion: "0.1.30" });
    await registerPushDevice(f.db, bia.id, { token: TOKEN_BIA, platform: "ios", locale: "en", appVersion: "0.1.34" });
    // A phone app too old to join calls (or from before it sent its version) never rings: only told it missed one.
    await registerPushDevice(f.db, bia.id, {
      token: TOKEN_BIA_EN,
      platform: "ios",
      locale: "en",
      appVersion: "0.1.29",
    });
    await registerPushDevice(f.db, bia.id, { token: `${FCM_BIA}-old`, platform: "android", locale: "en" });
    const push = createFakePushSender();
    const ringing = async (kind: "call_incoming" | "call_missed") => {
      const [n] = await notify(deps(), {
        orgId: f.org.id,
        userIds: [bia.id],
        kind,
        groupKey: `${kind}:${crypto.randomUUID()}`,
        waiting: kind === "call_incoming",
        actor: { type: "user", id: f.owner.id },
        source: { callId: crypto.randomUUID(), channelId: f.general.id },
      });
      push.sent.length = 0;
      await deliverPush({ db: f.db, push }, n?.id ?? "");
      return Object.fromEntries(push.sent.map((m) => [m.platform, m]));
    };
    const rung = await ringing("call_incoming");
    expect(push.sent.map((m) => m.to).sort()).toEqual([FCM_BIA, TOKEN_BIA].sort());
    expect(rung.android).toMatchObject({ ring: true, priority: "high" });
    expect(rung.ios).toMatchObject({ category: "call_incoming", priority: "high" });
    expect(rung.ios).not.toHaveProperty("ring");
    const missed = await ringing("call_missed");
    expect(push.sent).toHaveLength(4);
    expect(missed.android).not.toHaveProperty("ring");
    expect(missed.ios).not.toHaveProperty("category");

    // Her phone app, updated since it last registered, asks something: every phone of hers rings again. None of them
    // counts as the asking app's version, which her other phones may not have.
    await notePhoneJoinsCalls(f.db, bia.id);
    await ringing("call_incoming");
    expect(push.sent).toHaveLength(4);
    const versions = (await listPushDevices(f.db, bia.id)).map((d) => d.appVersion);
    expect(versions.sort()).toEqual(["0.1.30", "0.1.30", "0.1.30", "0.1.34"]);
  });

  test("a call rings the phones again every 5 s until it is answered or over; a browser hears it once", async () => {
    f = await setup();
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    const phone = { locale: "en", appVersion: "0.1.30" };
    await registerPushDevice(f.db, bia.id, { ...phone, token: FCM_BIA, platform: "android" });
    await registerPushDevice(f.db, bia.id, { ...phone, token: TOKEN_BIA, platform: "ios" });
    await registerPushDevice(f.db, bia.id, webSubscription(BROWSER, await signIn(bia.id)));
    const push = createFakePushSender();
    const webPush = createFakeWebPushSender();
    const ring = async () => {
      const [n] = await notify(deps(), {
        orgId: f.org.id,
        userIds: [bia.id],
        kind: "call_incoming",
        groupKey: `call:${crypto.randomUUID()}`,
        waiting: true,
        actor: { type: "user", id: f.owner.id },
        source: { callId: crypto.randomUUID(), channelId: f.general.id },
      });
      const id = n?.id ?? "";
      const began = new Date(n?.createdAt ?? 0).getTime();
      const jobs = async () =>
        (await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, "push.send")))
          .filter((j) => j.payload.notificationId === id && j.payload.ring)
          .sort((a, b) => a.nextAttemptAt.getTime() - b.nextAttemptAt.getTime());
      /** The push due `afterMs` into the ring, the `nth` again (0: the first). */
      const at = (afterMs: number, nth: number, sender: PushSender = push) =>
        deliverPush({ db: f.db, push: sender, webPush, now: () => new Date(began + afterMs) }, id, { ring: nth });
      return { id, began, jobs, at };
    };

    const rung = await ring();
    await rung.at(0, 0);
    expect(push.sent.map((m) => m.ttlSeconds)).toEqual([RING_MS / 1000, RING_MS / 1000]);
    // Tried again by the outbox: the next one is still one.
    await rung.at(0, 0);
    const [next, ...more] = await rung.jobs();
    expect(more).toEqual([]);
    expect(next).toMatchObject({ payload: { notificationId: rung.id, ring: 1 }, maxAttempts: 1 });
    expect(next?.nextAttemptAt.getTime()).toBe(rung.began + RING_AGAIN_MS);
    expect(webPush.sent.map((m) => m.ttlSeconds)).toEqual([45, 45]);

    push.sent.length = 0;
    webPush.sent.length = 0;
    for (let n = 1; n * RING_AGAIN_MS < RING_MS; n++) await rung.at(n * RING_AGAIN_MS, n);
    expect(push.sent).toHaveLength(16);
    expect(push.sent.at(-1)?.ttlSeconds).toBe(5);
    expect(webPush.sent).toEqual([]);
    expect((await rung.jobs()).map((j) => j.payload.ring)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    // Over, whoever comes late with it.
    expect(await rung.at(RING_MS, 9)).toEqual({ sent: 0, removed: 0, failed: 0 });
    expect(push.sent).toHaveLength(16);

    // One the phones' senders fail isn't tried again by itself: the next one is on its way.
    const second = await ring();
    const down: PushSender = { id: "down", send: () => Promise.reject(new PushError("busy", true, 503)) };
    expect(await second.at(5000, 1, down)).toMatchObject({ sent: 0, failed: 1 });
    expect((await second.jobs()).map((j) => j.payload.ring)).toEqual([2]);

    // As the outbox runs it: the phones alone, and the one after it.
    await f.db
      .update(schema.outbox)
      .set({ nextAttemptAt: new Date(0) })
      .where(eq(schema.outbox.dedupeKey, `push.send:${second.id}:ring:2`));
    await f.db.delete(schema.outbox).where(sql`not ${schema.outbox.payload} ? 'ring'`);
    await drainOutbox(f.db, createJobHandlers({ ...f.jobDeps, push, webPush }));
    expect(push.sent).toHaveLength(18);
    expect(webPush.sent).toEqual([]);
    expect((await second.jobs()).map((j) => j.payload.ring)).toEqual(expect.arrayContaining([2, 3]));

    // Answered: nothing more, nor another to come.
    await f.db.update(schema.notifications).set({ doneAt: new Date() }).where(eq(schema.notifications.id, second.id));
    push.sent.length = 0;
    await second.at(10_000, 2);
    expect(push.sent).toEqual([]);
    expect(await second.jobs()).toHaveLength(2);
  });

  /** Bia, called by the owner for real; `drain` runs the pushes due now as the server does. */
  async function called() {
    f = await setup();
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: bia.id });
    const calls: CallsEngine = {
      ...deps(),
      voice: createFakeVoiceService({ ownAiOrgs: [] }),
      gateway: f.gateway,
      replyModel: async () => f.agent.model,
      recapModel: async () => f.agent.model,
    };
    const push = createFakePushSender();
    const presence = createMemoryPresence();
    const send = createJobHandlers({ ...f.jobDeps, push, presence })["push.send"] as JobHandler;
    const sent = () => push.sent.map((m) => `${m.to === TOKEN_BIA ? "ios" : m.to.slice(-3)} ${m.data.kind}`);
    const drain = async () => {
      push.sent.length = 0;
      await drainOutbox(f.db, { "push.send": send });
      return sent().sort();
    };
    const phone = (token: string, appVersion: string) =>
      registerPushDevice(f.db, bia.id, {
        token,
        platform: token === TOKEN_BIA ? "ios" : "android",
        locale: "en",
        appVersion,
      });
    /** The owner's call in #general, which rings nobody until someone is invited. */
    const start = async () => (await startOrJoinCall(calls, f.owner.id, f.org.id, f.general.id)).call.id;
    const invite = (callId: string) => invitePerson(calls, f.owner.id, f.org.id, callId, bia.id);
    return { bia, calls, push, presence, sent, drain, phone, start, invite };
  }
  const RINGS_ALONE = `alone:APA91b${"b".repeat(140)}new`;
  const RINGS_AGAIN = `again:APA91b${"b".repeat(140)}old`;

  test("a missed call takes its ring's place at once, with the app open and in another call, each time it is missed", async () => {
    const { bia, calls, push, presence, drain, phone, start, invite } = await called();
    await phone(RINGS_AGAIN, "0.1.36");
    await phone(TOKEN_BIA, "0.1.36");
    await presence.connect(f.org.id, bia.id, "tab-1");
    const other = await createChannel(f.db, bia.id, f.org.id, { name: "other-room", visibility: "public" }, deps());
    const elsewhere = await startOrJoinCall(calls, bia.id, f.org.id, other.id);
    await f.db
      .update(schema.callParticipants)
      .set({ state: "in" })
      .where(eq(schema.callParticipants.callId, elsewhere.call.id));
    const callId = await start();
    const lines = () => f.db.select().from(schema.notifications).where(eq(schema.notifications.kind, "call_missed"));
    /** What each push replaces on its phone. */
    const keys = () => push.sent.map((m) => (m.platform === "ios" ? m.collapseId : fcmMessage(m).message.data.tag));
    let woken = 0;
    calls.wake = () => {
      woken++;
    };

    const rings = new Set<string>();
    for (const round of [1, 2]) {
      await invite(callId);
      expect(await drain()).toEqual(["ios call_incoming", "old call_incoming"]);
      // Its own, never the last ring's: a released app opens each key once, so Answer would do nothing.
      const ring = String(push.sent[0]?.data.notificationId);
      expect(keys()).toEqual([ring, ring]);
      rings.add(ring);
      woken = 0;
      await ringTimedOut(calls, callId, bia.id);
      expect(woken).toBeGreaterThan(0);
      expect(await drain()).toEqual(["ios call_missed", "old call_missed"]);
      expect(keys()).toEqual([ring, ring]);
      // Not a phone's next good moment: until it comes, the ring's line says someone is calling.
      expect(push.sent.map((m) => m.priority)).toEqual(["high", "high"]);
      // One line in Activity, news again each time, whatever she did with it.
      const [line, ...more] = await lines();
      expect([more.length, line?.readAt, line?.doneAt]).toEqual([0, null, null]);
      if (round === 1) await markNotificationDone(calls, bia.id, f.org.id, line?.id as string, true);
    }
    expect(rings.size).toBe(2);
    // The same miss handled twice is one.
    await ringTimedOut(calls, callId, bia.id);
    expect(await drain()).toEqual([]);
  });

  test("a ring still on its way as the call is missed doesn't stay on the phone: the missed call follows it", async () => {
    const { bia, calls, push, sent, drain, phone, start, invite } = await called();
    await phone(RINGS_AGAIN, "0.1.36");
    const callId = await start();
    await invite(callId);
    await drain();
    const [ring] = await f.db.select().from(schema.notifications).where(eq(schema.notifications.kind, "call_incoming"));
    push.sent.length = 0;
    // The missed call's push is made and sent while the ring's waits on Firebase.
    const slow: PushSender = {
      id: "slow",
      send: async (messages) => {
        await ringTimedOut(calls, callId, bia.id);
        await drainOutbox(f.db, {
          "push.send": async (job) => void (await deliverPush({ db: f.db, push }, String(job.payload.notificationId))),
        });
        return push.send(messages);
      },
    };
    await deliverPush({ db: f.db, push: slow }, ring?.id ?? "", { ring: 1 });
    expect(sent()).toEqual(["old call_missed", "old call_incoming"]);
    expect(await drain()).toEqual(["old call_missed"]);
    expect(push.sent[0]?.data.line).toBe(ring?.id);
    expect(await drain()).toEqual([]);
  });

  test("a missed call sent late takes the place of its own ring, never of a newer one of the same call", async () => {
    const { bia, calls, push, drain, phone, start, invite } = await called();
    await phone(RINGS_AGAIN, "0.1.36");
    const callId = await start();
    await invite(callId);
    await drain();
    const first = push.sent[0]?.data.notificationId;
    push.failing.add(RINGS_AGAIN);
    await ringTimedOut(calls, callId, bia.id);
    expect(await drain()).toEqual([]);
    push.failing.clear();
    await invite(callId);
    expect(await drain()).toEqual(["old call_incoming"]);
    const second = push.sent[0]?.data.notificationId;
    // The outbox tries the first miss again, while the second ring goes on.
    const late = sql`${schema.outbox.payload}->>'ring' is null and ${schema.outbox.status} = 'pending'`;
    const due = await f.db
      .update(schema.outbox)
      .set({ nextAttemptAt: new Date(0) })
      .where(late)
      .returning();
    expect(due.filter((j) => j.kind === "push.send")).toHaveLength(1);
    expect(await drain()).toEqual(["old call_missed"]);
    expect(push.sent[0]?.data.line).toBe(first);
    await ringTimedOut(calls, callId, bia.id);
    expect(await drain()).toEqual(["old call_missed"]);
    expect(push.sent[0]?.data.line).toBe(second);
  });

  test("a phone that rings by itself is told once, until when, and when it is over; released apps get what they did", async () => {
    const { bia, calls, push, drain, phone, start, invite } = await called();
    await phone(RINGS_ALONE, ANDROID_RINGS_ALONE_SINCE);
    await phone(RINGS_AGAIN, "0.1.36");
    // An iPhone never rings by itself this way, whatever its version.
    await phone(TOKEN_BIA, ANDROID_RINGS_ALONE_SINCE);
    const callId = await start();
    const ring = async () =>
      (
        await f.db
          .select()
          .from(schema.notifications)
          .where(eq(schema.notifications.kind, "call_incoming"))
          .orderBy(desc(schema.notifications.createdAt))
      )[0] as { id: string; createdAt: Date };
    const over = async (id: string, afterMs: number, began: Date) => {
      push.sent.length = 0;
      await deliverRingOver({ db: f.db, push, now: () => new Date(began.getTime() + afterMs) }, id);
      return push.sent;
    };

    await invite(callId);
    const first = await ring();
    expect(await drain()).toEqual(["ios call_incoming", "new call_incoming", "old call_incoming"]);
    const endsAt = new Date(first.createdAt.getTime() + RING_MS).toISOString();
    expect(Object.fromEntries(push.sent.map((m) => [m.to, m.data.endsAt]))).toEqual({
      [RINGS_ALONE]: endsAt,
      [RINGS_AGAIN]: undefined,
      [TOKEN_BIA]: undefined,
    });
    push.sent.length = 0;
    const again = new Date(first.createdAt.getTime() + RING_AGAIN_MS);
    await deliverPush({ db: f.db, push, now: () => again }, first.id, { ring: 1 });
    expect(push.sent.map((m) => m.to).sort()).toEqual([RINGS_AGAIN, TOKEN_BIA].sort());

    // Declined on another device: that ring, and only that one, comes down.
    await declineCall(calls, bia.id, f.org.id, callId);
    expect(await drain()).toEqual(["new call_ring_over"]);
    expect(push.sent[0]).toMatchObject({
      to: RINGS_ALONE,
      title: "",
      body: "",
      priority: "high",
      data: { orgId: f.org.id, kind: "call_ring_over", ringId: first.id, callId, reason: "declined", user: bia.id },
    });
    await invite(callId);
    const second = await ring();
    expect(second.id).not.toBe(first.id);
    expect((await over(first.id, 40_000, first.createdAt)).map((m) => m.data.ringId)).toEqual([first.id]);
    // Its time is up: the phone stopped by itself.
    expect(await over(first.id, RING_MS, first.createdAt)).toEqual([]);

    // Answered: joining again ends no ring, so nothing more is said.
    await drain();
    await callToken(calls, bia.id, f.org.id, callId);
    expect(await drain()).toEqual(["new call_ring_over"]);
    expect(push.sent[0]?.data).toMatchObject({ ringId: second.id, reason: "answered" });
    await callToken(calls, bia.id, f.org.id, callId);
    expect(await drain()).toEqual([]);

    // One the sender may take later is tried again by the outbox.
    push.failing.add(RINGS_ALONE);
    await expect(over(second.id, 1000, second.createdAt)).rejects.toMatchObject({ retryable: true });

    // With no such phone, a ring's end queues nothing.
    await unregisterPushDevice(f.db, bia.id, RINGS_ALONE);
    await f.db.delete(schema.outbox);
    await leaveCall(calls, bia.id, f.org.id, callId);
    await invite(callId);
    await declineCall(calls, bia.id, f.org.id, callId);
    expect((await pushJobs()).filter((p) => p.over)).toEqual([]);

    // Nor does one whose time ran out: the phone stopped by itself.
    await phone(RINGS_ALONE, ANDROID_RINGS_ALONE_SINCE);
    await invite(callId);
    await ringTimedOut(calls, callId, bia.id);
    expect((await pushJobs()).filter((p) => p.over)).toEqual([]);
  });

  test("no repeats for a person whose phones all ring by themselves; one its sender missed is tried again alone", async () => {
    const { bia, push, drain, phone, start, invite } = await called();
    await phone(RINGS_ALONE, ANDROID_RINGS_ALONE_SINCE);
    const callId = await start();
    await invite(callId);
    expect(await drain()).toEqual(["new call_incoming"]);
    expect((await pushJobs()).filter((p) => p.ring || p.only)).toEqual([]);

    // Her other phone took it: only the one that didn't hears it again, and once it did nothing more is queued.
    await f.db.delete(schema.outbox);
    await phone(`${RINGS_ALONE}2`, ANDROID_RINGS_ALONE_SINCE);
    const [ring] = await f.db.select().from(schema.notifications).where(eq(schema.notifications.kind, "call_incoming"));
    push.failing.add(RINGS_ALONE);
    expect(await deliverPush({ db: f.db, push }, ring?.id ?? "")).toMatchObject({ sent: 1, failed: 1 });
    const [retry, ...more] = await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, "push.send"));
    expect(more).toEqual([]);
    expect(retry?.payload).toEqual({ notificationId: ring?.id, only: [expect.any(String)] });
    push.failing.clear();
    await f.db.update(schema.outbox).set({ nextAttemptAt: new Date(0) });
    expect(await drain()).toEqual(["new call_incoming"]);
    expect(await drain()).toEqual([]);

    // Two missed it and only one takes it the next time: the outbox tries that push again, for the other.
    await phone(`${RINGS_ALONE}3`, ANDROID_RINGS_ALONE_SINCE);
    const only = (await listPushDevices(f.db, bia.id)).map((d) => d.id);
    push.failing.add(RINGS_ALONE);
    await expect(deliverPush({ db: f.db, push }, ring?.id ?? "", { only })).rejects.toMatchObject({ retryable: true });
  });

  test("a server that sends no Android push: the phone stays registered, and it is no failure", async () => {
    f = await setup();
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    await registerPushDevice(f.db, bia.id, { token: FCM_BIA, platform: "android", locale: "pt-BR" });
    const [n] = await notify(deps(), {
      orgId: f.org.id,
      userIds: [bia.id],
      kind: "mention",
      groupKey: "mention:no-fcm",
      actor: { type: "agent", id: f.agent.id },
      source: { channelId: f.general.id },
      latest: { text: "oi" },
    });
    const push = createPhonePushSender({ android: null, ios: createFakePushSender() });
    expect(await deliverPush({ db: f.db, push }, n?.id ?? "")).toEqual({ sent: 0, removed: 0, failed: 0 });
    expect(await listPushDevices(f.db, bia.id)).toHaveLength(1);

    // So a browser's failure that may work later is still tried again.
    const webPush = createFakeWebPushSender({ failing: [BROWSER] });
    await registerPushDevice(f.db, bia.id, webSubscription(BROWSER, await signIn(bia.id)));
    await expect(deliverPush({ db: f.db, push, webPush }, n?.id ?? "")).rejects.toMatchObject({ retryable: true });
  });

  test("a server with no Apple key: the iPhone stays registered, no retry, and it is pushed once the key is there", async () => {
    f = await setup();
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    await registerPushDevice(f.db, bia.id, { token: TOKEN_BIA, platform: "ios", locale: "pt-BR" });
    await registerPushDevice(f.db, bia.id, { token: FCM_BIA, platform: "android", locale: "pt-BR" });
    const [n] = await notify(deps(), {
      orgId: f.org.id,
      userIds: [bia.id],
      kind: "mention",
      groupKey: "mention:no-apns",
      actor: { type: "agent", id: f.agent.id },
      source: { channelId: f.general.id },
      latest: { text: "oi" },
    });
    const fcm = createFakePushSender();
    const keyless = createPhonePushSender({ android: fcm, ios: null });
    expect(await deliverPush({ db: f.db, push: keyless }, n?.id ?? "")).toEqual({ sent: 1, removed: 0, failed: 0 });
    expect(fcm.sent.map((m) => m.to)).toEqual([FCM_BIA]);
    expect(await listPushDevices(f.db, bia.id)).toHaveLength(2);

    // Only the iPhone: nothing sent is still no failure, so the outbox doesn't try again.
    const onlyIos = createPhonePushSender({ android: null, ios: null });
    expect(await deliverPush({ db: f.db, push: onlyIos }, n?.id ?? "")).toEqual({ sent: 0, removed: 0, failed: 0 });
    expect(await listPushDevices(f.db, bia.id)).toHaveLength(2);

    // The key arrives: the same registration is pushed, with no new build and no new sign-in.
    const apns = createFakePushSender();
    const keyed = createPhonePushSender({ android: createFakePushSender(), ios: apns });
    expect((await deliverPush({ db: f.db, push: keyed }, n?.id ?? "")).sent).toBe(2);
    expect(apns.sent.map((m) => m.to)).toEqual([TOKEN_BIA]);
  });
});

describe("push devices", () => {
  test("a token moves to whoever registers it; only the owner can remove it", async () => {
    f = await setup();
    const { bia } = await withPhone();
    await registerPushDevice(f.db, f.owner.id, { token: TOKEN_BIA, platform: "ios", locale: "en" });
    expect(await listPushDevices(f.db, bia.id)).toEqual([]);
    expect(await unregisterPushDevice(f.db, bia.id, TOKEN_BIA)).toBe(false);
    expect((await listPushDevices(f.db, f.owner.id)).map((d) => [d.token, d.locale])).toEqual([[TOKEN_BIA, "en"]]);
    expect(await unregisterPushDevice(f.db, f.owner.id, TOKEN_BIA)).toBe(true);
    expect(await listPushDevices(f.db, f.owner.id)).toEqual([]);
  });

  test("keeps the newest 10 per person", async () => {
    f = await setup();
    const base = Date.now();
    for (let i = 0; i < 12; i++) {
      await registerPushDevice(
        f.db,
        f.owner.id,
        { token: `ExponentPushToken[device-${String(i).padStart(4, "0")}]`, platform: "android", locale: "en" },
        new Date(base + i * 1000),
      );
    }
    const tokens = (await listPushDevices(f.db, f.owner.id)).map((d) => d.token);
    expect(tokens).toHaveLength(10);
    expect(tokens).not.toContain("ExponentPushToken[device-0000]");
    expect(tokens).not.toContain("ExponentPushToken[device-0001]");
  });
});

describe("web push devices", () => {
  test("a browser registers with its endpoint and keys; it counts toward the 10 per person", async () => {
    f = await setup();
    const session = await signIn(f.owner.id);
    const sub = webSubscription(BROWSER, session);
    expect(await registerPushDevice(f.db, f.owner.id, sub)).toBe(true);
    const [row] = await listPushDevices(f.db, f.owner.id);
    expect(row).toMatchObject({
      token: BROWSER,
      platform: "web",
      webKeys: sub.keys,
      sessionId: session,
      locale: "pt-BR",
    });
    // A phone token that later shows up again as itself keeps no browser keys.
    await registerPushDevice(f.db, f.owner.id, { token: TOKEN_BIA, platform: "android", locale: "en" });
    const phone = (await listPushDevices(f.db, f.owner.id)).find((d) => d.token === TOKEN_BIA);
    expect(phone?.webKeys).toBeNull();
    expect(phone?.sessionId).toBeNull();

    const base = Date.now() + 1000;
    for (let i = 0; i < 10; i++) {
      await registerPushDevice(
        f.db,
        f.owner.id,
        webSubscription(`https://fcm.googleapis.com/fcm/send/device-${i}`, session),
        new Date(base + i * 1000),
      );
    }
    const tokens = (await listPushDevices(f.db, f.owner.id)).map((d) => d.token);
    expect(tokens).toHaveLength(10);
    expect(tokens).not.toContain(BROWSER);
    expect(tokens).not.toContain(TOKEN_BIA);
  });

  test("a browser belongs to a live session of its person; signing out takes it away", async () => {
    f = await setup();
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    // A session that ran out, or someone else's: nothing is registered.
    const ended = await signIn(f.owner.id, new Date(Date.now() - 1000));
    expect(await registerPushDevice(f.db, f.owner.id, webSubscription(BROWSER, ended))).toBe(false);
    expect(await registerPushDevice(f.db, f.owner.id, webSubscription(BROWSER, await signIn(bia.id)))).toBe(false);
    expect(await listPushDevices(f.db, f.owner.id)).toEqual([]);

    // Signed in: on. Signing out (here, everywhere, or the session cleaned up) deletes it with the session.
    const session = await signIn(f.owner.id);
    expect(await registerPushDevice(f.db, f.owner.id, webSubscription(BROWSER, session))).toBe(true);
    await registerPushDevice(f.db, f.owner.id, { token: TOKEN_BIA, platform: "ios", locale: "en" });
    await f.db.delete(schema.sessions).where(eq(schema.sessions.id, session));
    expect((await listPushDevices(f.db, f.owner.id)).map((d) => d.token)).toEqual([TOKEN_BIA]);
  });
});

describe("web push delivery", () => {
  async function withBrowser(
    options: { gone?: string[]; failing?: string[]; refused?: string[]; unauthorized?: string[] } = {},
  ) {
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    await listMembers(f.db, f.org.id);
    await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: bia.id });
    const session = await signIn(bia.id);
    await registerPushDevice(f.db, bia.id, webSubscription(BROWSER, session));
    const webPush = createFakeWebPushSender(options);
    return { bia, webPush, session };
  }

  test("a mention goes to the browser encrypted to it: full text, the page to open, the tag", async () => {
    f = await setup();
    const { bia, webPush } = await withBrowser();
    await postPersonMessage(deps(), f.owner.id, f.org.id, f.general.id, { body: "@bia pode revisar?" });
    await drainOutbox(f.db, createJobHandlers({ ...f.jobDeps, webPush }));
    const [n] = await f.db.select().from(schema.notifications).where(eq(schema.notifications.userId, bia.id));
    expect(webPush.sent).toHaveLength(1);
    expect(webPush.sent[0]).toMatchObject({
      endpoint: BROWSER,
      urgency: "normal",
      topic: n?.id.replace(/-/g, ""),
      payload: {
        title: "ana mencionou você",
        body: "@bia pode revisar?",
        tag: n?.id,
        url: `/org/${f.org.id}/notifications`,
        data: { orgId: f.org.id, kind: "mention", notificationId: n?.id, channelId: f.general.id },
      },
    });
  });

  test("in more than one workspace, the title ends with the one it is from", async () => {
    f = await setup();
    const { bia, webPush } = await withBrowser();
    await createOrganization(f.db, bia.id, { name: "Padaria do Zé" });
    await postPersonMessage(deps(), f.owner.id, f.org.id, f.general.id, { body: "@bia pode revisar?" });
    await drainOutbox(f.db, createJobHandlers({ ...f.jobDeps, webPush }));
    expect(webPush.sent[0]).toMatchObject({ payload: { title: `ana mencionou você · ${f.org.name}` } });
  });

  test("a subscription its push service says is gone is deleted; the phone still gets it", async () => {
    f = await setup();
    const { bia, webPush } = await withBrowser({ gone: [BROWSER_OLD] });
    await registerPushDevice(f.db, bia.id, webSubscription(BROWSER_OLD, await signIn(bia.id)));
    await registerPushDevice(f.db, bia.id, { token: TOKEN_BIA, platform: "ios", locale: "pt-BR" });
    const push = createFakePushSender();
    await postPersonMessage(deps(), f.owner.id, f.org.id, f.general.id, { body: "@bia oi" });
    await drainOutbox(f.db, createJobHandlers({ ...f.jobDeps, push, webPush }));
    expect(webPush.sent.map((m) => m.endpoint)).toEqual([BROWSER]);
    expect(push.sent).toHaveLength(1);
    expect((await listPushDevices(f.db, bia.id)).map((d) => d.token).sort()).toEqual([TOKEN_BIA, BROWSER].sort());
  });

  test("a refused signature (401/403) keeps the subscription: our own key or contact may be what's wrong", async () => {
    f = await setup();
    const { bia, webPush } = await withBrowser({ unauthorized: [BROWSER] });
    const [n] = await notify(deps(), {
      orgId: f.org.id,
      userIds: [bia.id],
      kind: "mention",
      groupKey: "mention:refused",
      actor: { type: "agent", id: f.agent.id },
      source: { channelId: f.general.id },
      latest: { text: "oi" },
    });
    // Not retried either: the same signature would be refused again.
    expect(await deliverPush({ db: f.db, webPush }, n?.id ?? "")).toEqual({ sent: 0, removed: 0, failed: 1 });
    expect((await listPushDevices(f.db, bia.id)).map((d) => d.token)).toEqual([BROWSER]);
  });

  test("a browser whose session ran out gets nothing and is forgotten; the phone still gets it", async () => {
    f = await setup();
    const { bia, webPush, session } = await withBrowser();
    await registerPushDevice(f.db, bia.id, { token: TOKEN_BIA, platform: "ios", locale: "pt-BR" });
    await f.db
      .update(schema.sessions)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(schema.sessions.id, session));
    const push = createFakePushSender();
    await postPersonMessage(deps(), f.owner.id, f.org.id, f.general.id, { body: "@bia ainda aí?" });
    await drainOutbox(f.db, createJobHandlers({ ...f.jobDeps, push, webPush }));
    expect(webPush.sent).toEqual([]);
    expect(push.sent).toHaveLength(1);
    expect((await listPushDevices(f.db, bia.id)).map((d) => d.token)).toEqual([TOKEN_BIA]);
  });

  test("nothing taken and every failure retryable: the job is tried again; something taken: no retry", async () => {
    f = await setup();
    const { bia, webPush } = await withBrowser({ failing: [BROWSER] });
    const [n] = await notify(deps(), {
      orgId: f.org.id,
      userIds: [bia.id],
      kind: "mention",
      groupKey: "mention:retry",
      actor: { type: "agent", id: f.agent.id },
      source: { channelId: f.general.id },
      latest: { text: "oi" },
    });
    const id = n?.id ?? "";
    await expect(deliverPush({ db: f.db, webPush }, id)).rejects.toMatchObject({ retryable: true });

    // A phone took it: the browser's failure is left alone, so the phone is never pushed twice.
    await registerPushDevice(f.db, bia.id, { token: TOKEN_BIA, platform: "ios", locale: "pt-BR" });
    const push = createFakePushSender();
    expect(await deliverPush({ db: f.db, push, webPush }, id)).toEqual({ sent: 1, removed: 0, failed: 1 });

    // A refused message (400) isn't retried either.
    webPush.failing.clear();
    webPush.refused.add(BROWSER);
    expect(await deliverPush({ db: f.db, webPush }, id)).toEqual({ sent: 0, removed: 0, failed: 1 });
  });

  test("a phone request that can't be retried fails the job, unless a browser took it", async () => {
    f = await setup();
    const { bia, webPush } = await withBrowser();
    await registerPushDevice(f.db, bia.id, { token: TOKEN_BIA, platform: "ios", locale: "pt-BR" });
    const [n] = await notify(deps(), {
      orgId: f.org.id,
      userIds: [bia.id],
      kind: "dm",
      groupKey: "dm:x",
      actor: { type: "user", id: f.owner.id },
      source: { channelId: f.general.id },
      latest: { text: "oi" },
    });
    const broken: PushSender = {
      id: "broken",
      send: async () => {
        throw new PushError("refused", false, 400);
      },
    };
    await expect(deliverPush({ db: f.db, push: broken }, n?.id ?? "")).rejects.toMatchObject({ retryable: false });
    expect(await deliverPush({ db: f.db, push: broken, webPush }, n?.id ?? "")).toEqual({
      sent: 1,
      removed: 0,
      failed: 1,
    });
  });

  test("a phone that refuses its push for good (FCM's 400) fails the job with the status, unless a browser took it", async () => {
    f = await setup();
    const { bia, webPush } = await withBrowser();
    await registerPushDevice(f.db, bia.id, { token: FCM_BIA, platform: "android", locale: "pt-BR" });
    const [n] = await notify(deps(), {
      orgId: f.org.id,
      userIds: [bia.id],
      kind: "dm",
      groupKey: "dm:refused",
      actor: { type: "user", id: f.owner.id },
      source: { channelId: f.general.id },
      latest: { text: "oi" },
    });
    const refusing: PushSender = {
      id: "refusing",
      send: async (messages) =>
        messages.map((m) => ({
          token: m.to,
          ok: false,
          unregistered: false,
          retryable: false,
          status: 400,
          error: "FCM answered 400 INVALID_ARGUMENT",
        })),
    };
    await expect(deliverPush({ db: f.db, push: refusing }, n?.id ?? "")).rejects.toMatchObject({
      retryable: false,
      status: 400,
      message: expect.stringContaining("INVALID_ARGUMENT"),
    });
    expect((await listPushDevices(f.db, bia.id)).map((d) => d.token)).toContain(FCM_BIA);
    expect(await deliverPush({ db: f.db, push: refusing, webPush }, n?.id ?? "")).toEqual({
      sent: 1,
      removed: 0,
      failed: 1,
    });
  });

  test("a push not delivered carries its sender's status only when that is its one failure", async () => {
    f = await setup();
    const { bia, webPush } = await withBrowser({ failing: [BROWSER] });
    await registerPushDevice(f.db, bia.id, { token: TOKEN_BIA, platform: "ios", locale: "pt-BR" });
    const [n] = await notify(deps(), {
      orgId: f.org.id,
      userIds: [bia.id],
      kind: "dm",
      groupKey: "dm:status",
      actor: { type: "user", id: f.owner.id },
      source: { channelId: f.general.id },
      latest: { text: "oi" },
    });
    const refused: PushSender = {
      id: "refused",
      send: async () => {
        throw new PushError("refused", false, 403);
      },
    };
    await expect(deliverPush({ db: f.db, push: refused }, n?.id ?? "")).rejects.toMatchObject({
      retryable: false,
      status: 403,
    });
    // The browser failed beside it, another way: no one number says how this push failed.
    const both = await deliverPush({ db: f.db, push: refused, webPush }, n?.id ?? "").catch((error: unknown) => error);
    expect(both).toBeInstanceOf(PushError);
    expect((both as PushError).status).toBeUndefined();
  });

  test("someone with the app open: a mention waits 45 s and goes only if still unread", async () => {
    f = await setup();
    const { bia, webPush } = await withBrowser();
    const presence = createMemoryPresence();
    await presence.connect(f.org.id, bia.id, "tab-1");
    const handlers = createJobHandlers({ ...f.jobDeps, webPush, presence });
    await postPersonMessage(deps(), f.owner.id, f.org.id, f.general.id, { body: "@bia primeira" });
    await drainOutbox(f.db, handlers);
    expect(webPush.sent).toHaveLength(0);
    const held = (await pushJobs()).filter((p) => p.held === true);
    expect(held).toHaveLength(1);
    const heldKey = `push.send:${held[0]?.notificationId}:held`;
    const [job] = await f.db.select().from(schema.outbox).where(eq(schema.outbox.dedupeKey, heldKey));
    expect(job?.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + PUSH_ACTIVE_DELAY_MS - 5_000);

    // Still unread 45 s later: it goes, even though the app is still open.
    await drainOutbox(f.db, handlers, { now: new Date(Date.now() + PUSH_ACTIVE_DELAY_MS + 1000) });
    expect(webPush.sent).toHaveLength(1);
  });

  test("read in the app meanwhile: no push; waiting things go at once", async () => {
    f = await setup();
    const { bia, webPush } = await withBrowser();
    const presence = createMemoryPresence();
    await presence.connect(f.org.id, bia.id, "tab-1");
    const handlers = createJobHandlers({ ...f.jobDeps, webPush, presence });
    const [mention] = await notify(deps(), {
      orgId: f.org.id,
      userIds: [bia.id],
      kind: "mention",
      groupKey: "mention:seen",
      actor: { type: "agent", id: f.agent.id },
      source: { channelId: f.general.id },
      latest: { text: "olha" },
    });
    await notify(deps(), {
      orgId: f.org.id,
      userIds: [bia.id],
      kind: "agent_question",
      groupKey: "agent_question:now",
      waiting: true,
      actor: { type: "agent", id: f.agent.id },
      source: { channelId: f.general.id },
      latest: { text: "Qual branch?" },
    });
    await drainOutbox(f.db, handlers);
    expect(webPush.sent.map((m) => (m.payload as { body: string }).body)).toEqual(["Qual branch?"]);
    expect(webPush.sent[0]?.urgency).toBe("high");
    await markNotificationRead(deps(), bia.id, f.org.id, mention?.id ?? "", true);
    await drainOutbox(f.db, handlers, { now: new Date(Date.now() + PUSH_ACTIVE_DELAY_MS + 1000) });
    expect(webPush.sent).toHaveLength(1);
  });
});

describe("the person's apps open in another workspace", () => {
  /** Bia, of Acme and of a bakery, with no device: what her apps hear wherever they are, and Ana's mention of her. */
  async function inTwo({ bakery = true } = {}) {
    f = await setup();
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    await listMembers(f.db, f.org.id);
    await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: bia.id });
    if (bakery) await createOrganization(f.db, bia.id, { name: "Padaria do Zé" });
    const heard: RealtimeEvent[] = [];
    f.pubsub.subscribe(personTopic(bia.id), (event) => heard.push(event));
    const mention = (body = "@bia pode revisar?") =>
      postPersonMessage(deps(), f.owner.id, f.org.id, f.general.id, { body });
    const drain = (push?: PushSender) => drainOutbox(f.db, createJobHandlers({ ...f.jobDeps, push }));
    const row = async () => {
      const rows = await f.db.select().from(schema.notifications).where(eq(schema.notifications.userId, bia.id));
      return rows[0];
    };
    return { bia, heard, mention, drain, row };
  }

  test("hear it once, in the words of its push and named after its workspace", async () => {
    const { heard, mention, drain, row } = await inTwo();
    await mention();
    await drain();
    const n = await row();
    expect(heard).toEqual([
      {
        type: "notice.elsewhere",
        orgId: f.org.id,
        orgName: f.org.name,
        notificationId: n?.id ?? "",
        at: n?.updatedAt.toISOString() ?? "",
        kind: "mention",
        waiting: false,
        title: "ana mencionou você",
        body: "@bia pode revisar?",
      },
    ]);
  });

  test("at once while the push itself waits for them to read it, and not again when it goes", async () => {
    const { bia, heard, mention, row } = await inTwo();
    await registerPushDevice(f.db, bia.id, { token: TOKEN_BIA, platform: "ios", locale: "pt-BR" });
    const presence = createMemoryPresence();
    await presence.connect(f.org.id, bia.id, "socket-1");
    const push = createFakePushSender();
    await mention();
    await drainOutbox(f.db, createJobHandlers({ ...f.jobDeps, push, presence }));
    expect([heard.length, push.sent.length]).toEqual([1, 0]);
    await deliverPush({ db: f.db, push, presence, pubsub: f.pubsub }, (await row())?.id ?? "", { held: true });
    expect([heard.length, push.sent.length]).toEqual([1, 1]);
  });

  test("a job tried again names the same news, though a reply merged into it meanwhile", async () => {
    const { bia, heard, row } = await inTwo();
    await registerPushDevice(f.db, bia.id, { token: TOKEN_BIA, platform: "ios", locale: "pt-BR" });
    const replied = (text: string, now: Date) =>
      notify(
        { ...deps(), now: () => now },
        {
          orgId: f.org.id,
          userIds: [bia.id],
          kind: "agent_reply",
          groupKey: "reply:1",
          actor: { type: "agent", id: f.agent.id },
          source: { channelId: f.general.id },
          latest: { text },
        },
      );
    const first = new Date();
    await replied("O relatório está pronto.", first);
    const push = createFakePushSender({ failing: [TOKEN_BIA] });
    await drainOutbox(f.db, createJobHandlers({ ...f.jobDeps, push }));
    await replied("E a planilha também.", new Date(first.getTime() + 1000));
    push.failing.clear();
    await f.db
      .update(schema.outbox)
      .set({ nextAttemptAt: new Date(0) })
      .where(eq(schema.outbox.kind, "push.send"));
    await drainOutbox(f.db, createJobHandlers({ ...f.jobDeps, push }));
    expect(push.sent).toHaveLength(1);
    expect((await row())?.count).toBe(2);
    const at = first.toISOString();
    expect(heard).toMatchObject([
      { notificationId: (await row())?.id, at },
      { notificationId: (await row())?.id, at },
    ]);
  });

  test("a phone of theirs in use is named, for the app's Stop", async () => {
    const { bia, heard, drain } = await inTwo();
    await notify(deps(), {
      orgId: f.org.id,
      userIds: [bia.id],
      kind: "device.in_use",
      groupKey: "device-in-use:1",
      actor: { type: "agent", id: f.agent.id },
      source: { phoneId: "phone-1", label: "Pixel 8" },
    });
    await drain();
    expect(heard).toMatchObject([{ kind: "device.in_use", phoneId: "phone-1" }]);
  });

  test("nothing with one workspace, a kind turned off there, or what was read before it went", async () => {
    const alone = await inTwo({ bakery: false });
    await alone.mention();
    expect(await pushJobs()).toEqual([]);
    await f.close();

    const off = await inTwo();
    await setNoticePref(f.db, f.org.id, off.bia.id, "mentions", false);
    await off.mention();
    await off.drain();
    expect(off.heard).toEqual([]);
    await f.close();

    const read = await inTwo();
    await read.mention();
    await drainOutbox(f.db, {
      "notifications.message": createJobHandlers(f.jobDeps)["notifications.message"] as JobHandler,
    });
    await markNotificationRead(deps(), read.bia.id, f.org.id, (await read.row())?.id ?? "", true);
    await read.drain();
    expect(read.heard).toEqual([]);
  });

  test("nor from a workspace they may not read as it goes: suspended, their account blocked, or no longer theirs", async () => {
    for (const closes of ["suspended", "blocked", "left"] as const) {
      const { bia, heard, mention, drain, row } = await inTwo();
      await registerPushDevice(f.db, bia.id, { token: TOKEN_BIA, platform: "ios", locale: "pt-BR" });
      const push = createFakePushSender();
      await mention();
      await drainOutbox(f.db, {
        "notifications.message": createJobHandlers(f.jobDeps)["notifications.message"] as JobHandler,
      });
      expect(await row()).toBeTruthy();
      if (closes === "suspended")
        await f.db
          .update(schema.organizations)
          .set({ standing: "suspended" })
          .where(eq(schema.organizations.id, f.org.id));
      else if (closes === "blocked")
        await f.db.update(schema.users).set({ blockedAt: new Date() }).where(eq(schema.users.id, bia.id));
      else await f.db.delete(schema.organizationMembers).where(eq(schema.organizationMembers.userId, bia.id));
      await drain(push);
      expect([closes, heard.length, push.sent.length]).toEqual([closes, 0, 0]);
      if (closes !== "left") await f.close();
    }
  });

  test("a call's ring has its own event: no notice, and no job with no device to ring", async () => {
    const { bia, heard, drain } = await inTwo();
    const ring = () =>
      notify(deps(), {
        orgId: f.org.id,
        userIds: [bia.id],
        kind: "call_incoming",
        groupKey: `call:${crypto.randomUUID()}`,
        waiting: true,
        actor: { type: "user", id: f.owner.id },
        source: { channelId: f.general.id },
      });
    await ring();
    expect(await pushJobs()).toEqual([]);
    await registerPushDevice(f.db, bia.id, { token: TOKEN_BIA, platform: "ios", locale: "pt-BR" });
    await ring();
    await drain(createFakePushSender());
    expect(heard).toEqual([]);
  });
});

describe("VAPID keys", () => {
  const config = { PUBLIC_URL: "https://chat.example.com" };

  test("made once, sealed, and the same pair on every call", async () => {
    f = await setup();
    const first = await vapidKeys(f.db, [f.keyWrapper], config);
    expect(first.subject).toBe("https://chat.example.com");
    expect(Buffer.from(first.publicKey, "base64url").length).toBe(65);
    const [row] = await f.db.select().from(schema.instancePush);
    expect(row?.vapidPublicKey).toBe(first.publicKey);
    expect(row?.vapidPrivateKey).not.toContain(first.privateKey);
    expect(await vapidKeys(f.db, [f.keyWrapper], config)).toEqual(first);
  });

  test("a stored key this server can never open (another secret) is replaced, unless it was just made", async () => {
    f = await setup();
    const old = generateVapidKeys();
    const other = createLocalKeyWrapper("another-secret-".padEnd(48, "y"));
    await f.db.insert(schema.instancePush).values({
      id: 1,
      vapidPublicKey: old.publicKey,
      vapidPrivateKey: JSON.stringify(await sealSecret(other, old.privateKey, "instance_push:vapid")),
    });
    // Made a moment ago by a server with another AGENTES_SECRET: an error, so two servers never take turns.
    await expect(vapidKeys(f.db, [f.keyWrapper], config)).rejects.toThrow("AGENTES_SECRET");
    expect((await f.db.select().from(schema.instancePush))[0]?.vapidPublicKey).toBe(old.publicKey);

    const later = new Date(Date.now() + VAPID_KEEP_NEW_MS + 1000);
    const now = await vapidKeys(f.db, [f.keyWrapper], config, later);
    expect(now.publicKey).not.toBe(old.publicKey);
    const [stored] = await f.db.select().from(schema.instancePush);
    expect(stored?.vapidPublicKey).toBe(now.publicKey);
  });

  test("a key service that doesn't answer is an error to retry, never a new pair", async () => {
    f = await setup();
    const local = f.keyWrapper;
    let answering = false;
    const kms: KeyWrapper = {
      id: "kms:test",
      wrap: (key, aad) => local.wrap(key, aad),
      unwrap: async (wrapped, aad) => {
        if (!answering) throw new Error("key service timed out");
        return local.unwrap(wrapped, aad);
      },
    };
    const old = generateVapidKeys();
    await f.db.insert(schema.instancePush).values({
      id: 1,
      vapidPublicKey: old.publicKey,
      vapidPrivateKey: JSON.stringify(await sealSecret(kms, old.privateKey, "instance_push:vapid")),
      updatedAt: new Date(Date.now() - 86_400_000),
    });
    await expect(vapidKeys(f.db, [kms], config)).rejects.toThrow("timed out");
    expect((await f.db.select().from(schema.instancePush))[0]?.vapidPublicKey).toBe(old.publicKey);
    answering = true;
    expect(await vapidKeys(f.db, [kms], config)).toEqual({ ...old, subject: config.PUBLIC_URL });
  });

  test("another server replaced the pair: this one signs with the new one within a minute", async () => {
    f = await setup();
    const first = await vapidKeys(f.db, [f.keyWrapper], config);
    const next = generateVapidKeys();
    await f.db.update(schema.instancePush).set({
      vapidPublicKey: next.publicKey,
      vapidPrivateKey: JSON.stringify(await sealSecret(f.keyWrapper, next.privateKey, "instance_push:vapid")),
    });
    expect((await vapidKeys(f.db, [f.keyWrapper], config)).publicKey).toBe(first.publicKey);
    const later = new Date(Date.now() + VAPID_RECHECK_MS + 1000);
    expect(await vapidKeys(f.db, [f.keyWrapper], config, later)).toEqual({ ...next, subject: config.PUBLIC_URL });
  });

  test("pinned keys win and aren't stored; the subject falls back to the sender's address", async () => {
    f = await setup();
    const pinned = await vapidKeys(f.db, [f.keyWrapper], {
      PUBLIC_URL: "http://localhost:3000",
      EMAIL_FROM: "agentes.chat <ops@example.com>",
      WEB_PUSH_VAPID_PUBLIC_KEY: "pub",
      WEB_PUSH_VAPID_PRIVATE_KEY: "priv",
    });
    expect(pinned).toEqual({ publicKey: "pub", privateKey: "priv", subject: "mailto:ops@example.com" });
    expect(await f.db.select().from(schema.instancePush)).toEqual([]);
    expect(vapidSubject({ PUBLIC_URL: "http://localhost:3000", EMAIL_FROM: "ops@example.com" })).toBe(
      "mailto:ops@example.com",
    );
  });

  test("the subject is always a contact push services take: https or mailto, never a local name", () => {
    const subject = (PUBLIC_URL: string, EMAIL_FROM?: string) => vapidSubject({ PUBLIC_URL, EMAIL_FROM });
    expect(subject("https://chat.acme.com/")).toBe("https://chat.acme.com");
    expect(subject("https://agentes.tail1234.ts.net")).toBe("https://agentes.tail1234.ts.net");
    // Tried on one computer or a LAN, with no sender of its own: the project's site.
    for (const url of ["http://localhost:3000", "https://localhost", "https://agentes.local", "https://192.168.1.10"])
      expect(subject(url)).toBe(VAPID_FALLBACK_SUBJECT);
    expect(subject("http://chat.acme.com")).toBe(VAPID_FALLBACK_SUBJECT);
    expect(subject("http://localhost:3000", "agentes.chat <ping@localhost>")).toBe(VAPID_FALLBACK_SUBJECT);
    expect(subject("http://localhost:3000", "Ops <ops@acme.com>")).toBe("mailto:ops@acme.com");
    expect(subject("http://localhost:3000", "not an address")).toBe(VAPID_FALLBACK_SUBJECT);
    // The first `<…>` that holds an address, as before; one with a space, an empty side or no `>` is passed over.
    expect(subject("http://localhost:3000", "<a b@c.com> <@acme.com> <ops@> <ops@acme.com> <x@y.com>")).toBe(
      "mailto:ops@acme.com",
    );
    // Long runs are read once: `@`s with nothing that closes them, slashes that don't end the address.
    const started = performance.now();
    expect(subject("http://localhost:3000", `<${"!@".repeat(100_000)}`)).toBe(VAPID_FALLBACK_SUBJECT);
    const slashes = `https://chat.acme.com${"/".repeat(200_000)}a`;
    expect(subject(slashes)).toBe(slashes);
    expect(subject(`${slashes}///`)).toBe(slashes);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});
