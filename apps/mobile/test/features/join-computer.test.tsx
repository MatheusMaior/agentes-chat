import { expect, test } from "bun:test";
import type { AppNotification, DeviceJoinRequest, DevicesList } from "@agenteschat/client";
import { fakeDevicesOf } from "../../../web/test/fake-api";
import { pressable, show, words } from "../render";

const { JoinRequestCard } = await import("../../src/features/devices/parts");
const { DeviceNoticeCard } = await import("../../src/features/devices/notices");

const at = "2026-10-01T12:00:00Z";
const request = (os: string): DeviceJoinRequest => ({
  ...{ id: "r1", linkId: "l1", name: "build-box", hostname: "build-box", os, arch: "arm64", ip: "203.0.113.7" },
  ...{ location: null, createdAt: at, expiresAt: "2099-01-01T00:00:00Z" },
});
const notice = {
  ...{ id: "n1", kind: "device.join_request", source: { requestId: "r1", label: "build-box" }, actors: [] },
  ...{ createdAt: at, updatedAt: at, count: 1, latest: null },
} as unknown as AppNotification;

test("who lets a computer join is told, in the devices and in Activity, that it will lend its internet when it will", async () => {
  const lends = "internet";
  for (const [list, os, told] of [
    [{ lendsInternet: true }, "darwin", true],
    [{ lendsInternet: true, serverBoxesBorrow: true }, "darwin", true],
    [{ lendsInternet: true, serverBoxesBorrow: true }, "linux", false],
    [{ lendsInternet: false }, "darwin", false],
  ] as [Partial<DevicesList>, string, boolean][])
    for (const card of [
      <JoinRequestCard key="list" request={request(os)} />,
      <DeviceNoticeCard key="notice" item={notice} first />,
    ]) {
      await show(card, {
        server: (api) => void fakeDevicesOf.get(api)?.set({ devices: [], requests: [request(os)], ...list }),
      });
      expect(pressable("Let it join")).not.toBeNull();
      expect({ list, os, card: card.key, told: words().includes(lends) }).toEqual({ list, os, card: card.key, told });
    }
});
