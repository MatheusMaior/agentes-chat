// Read only the app and this upload. Nothing here assigns testers, starts a review or publishes a build.
import { sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";

const { ASC_API_KEY_ID: kid, ASC_API_ISSUER_ID: iss, IOS_BUILD_NUMBER: number, RUNNER_TEMP } = process.env;
if (!number || !/^[1-9]\d{0,9}$/.test(number)) throw new Error("Expected a numeric TestFlight build number");
const key = process.env.ASC_API_KEY_P8 || readFileSync(`${RUNNER_TEMP}/AuthKey.p8`);
// The bundle id the build was made under (app.config.ts has the same default).
const appId = process.env.APP_ID || "chat.agentes.app";
const once = process.argv.includes("--once");
const encode = (data) => Buffer.from(JSON.stringify(data)).toString("base64url");

async function read(path, { optional = false } = {}) {
  // Short-lived and scoped to the single read being made.
  const iat = Math.floor(Date.now() / 1000);
  const header = encode({ alg: "ES256", kid, typ: "JWT" });
  const payload = encode({ iss, iat, exp: iat + 120, aud: "appstoreconnect-v1", scope: [`GET ${path}`] });
  const input = `${header}.${payload}`;
  const signature = sign("sha256", Buffer.from(input), { key, dsaEncoding: "ieee-p1363" }).toString("base64url");
  const response = await fetch(`https://api.appstoreconnect.apple.com${path}`, {
    headers: { Authorization: `Bearer ${input}.${signature}` },
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  // The optional upload lookup can return 500 while Apple indexes a just-finished upload. Keep reading the
  // build itself. Authentication errors and a build explicitly rejected by Apple must still fail the check.
  if (optional && (response.status === 429 || response.status >= 500)) {
    return { data: [], unavailable: response.status };
  }
  if (!response.ok) throw new Error(`App Store Connect status unavailable (HTTP ${response.status})`);
  return response.json();
}

async function report() {
  const { data } = await read(`/v1/apps?filter[bundleId]=${appId}`);
  if (data.length !== 1) throw new Error("Could not identify the iOS app");
  const app = data[0].id;
  const path = `/v1/builds?filter[app]=${app}&filter[version]=${number}&filter[buildAudienceType]=INTERNAL_ONLY&include=buildBetaDetail`;
  const end = Date.now() + 10 * 60 * 1000;
  let last;
  while (Date.now() < end) {
    const result = await read(path);
    let build = result.data[0]?.attributes;
    let included = result.included;
    let uploadState;
    let unavailable;
    if (!build) {
      // An upload is visible before the TestFlight build. The upload also links to the exact build Apple created.
      const uploads = await read(
        `/v1/apps/${app}/buildUploads?filter[cfBundleVersion]=${number}&filter[platform]=IOS&include=build`,
        { optional: true },
      );
      unavailable = uploads.unavailable;
      const upload = uploads.data[0];
      uploadState = upload?.attributes.state?.state;
      const id = upload?.relationships?.build?.data?.id;
      if (id) {
        const detail = await read(`/v1/builds/${id}?include=buildBetaDetail`);
        build = detail.data.attributes;
        included = detail.included;
      }
    }
    const internal = included?.find((item) => item.type === "buildBetaDetails")?.attributes.internalBuildState;
    const state = build
      ? [build.buildAudienceType, build.processingState, internal].filter(Boolean).join(" / ")
      : uploadState
        ? `Upload ${uploadState}`
        : unavailable
          ? `Waiting for the build (upload lookup returned HTTP ${unavailable})`
          : "Waiting";
    if (state !== last) console.log(`Build ${number}: ${state}`);
    last = state;
    if (build?.buildAudienceType && build.buildAudienceType !== "INTERNAL_ONLY") {
      throw new Error("Apple did not confirm the internal audience");
    }
    if (
      build?.buildAudienceType === "INTERNAL_ONLY" &&
      internal === "IN_BETA_TESTING" &&
      build.processingState === "VALID"
    )
      return;
    if (
      uploadState === "FAILED" ||
      ["INVALID", "FAILED"].includes(build?.processingState) ||
      (internal && !["PROCESSING", "READY_FOR_BETA_TESTING"].includes(internal))
    ) {
      throw new Error(`Build ${number}: ${state}`);
    }
    if (once) break;
    await wait(30000);
  }
  console.warn(`::warning::Internal testing not yet confirmed for build ${number} (${last}).`);
}

await report();
