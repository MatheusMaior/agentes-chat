import { describe, expect, test } from "bun:test";
import { connectorListing, connectorsInReview } from "../src/connectors/listing";

const apps = { "meta-ads": { clientId: "app", clientSecret: "secret" } };

describe("connectors in review", () => {
  test("Meta Ads waits for Meta's review on the Cloud only", () => {
    expect(connectorsInReview(apps, true)).toEqual(["meta-ads"]);
    expect(connectorsInReview(apps, true, true)).toEqual([]);
    expect(connectorsInReview(apps, false)).toEqual([]);
    expect(connectorsInReview({}, true)).toEqual([]);
  });

  test("a connector in review is listed as coming soon, never connectable", () => {
    const meta = (inReview?: string[]) =>
      connectorListing({ oauthApps: apps, inReview }).find((e) => e.id === "meta-ads");
    expect(meta(["meta-ads"])).toMatchObject({ available: false, soon: true });
    expect(meta()).toMatchObject({ available: true, soon: false });
  });
});
