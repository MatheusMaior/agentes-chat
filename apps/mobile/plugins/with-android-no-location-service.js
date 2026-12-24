/**
 * Expo config plugin: the Android app declares no location service. expo-location's own manifest brings two services
 * of foreground service type `location` (its background task and its location service), merged into the app whatever
 * its plugin's options say. The app reads one point while it is open (ADR 0277) and starts neither, but Google Play
 * reads the merged manifest: a service of type `location` asks for that type in the foreground service declaration.
 * The app's manifest removes them (`tools:node="remove"`), which Gradle's manifest merger applies over the library's.
 */
const { withAndroidManifest } = require("expo/config-plugins");

const SERVICES = [
  "expo.modules.location.services.LocationTaskService",
  "expo.modules.location.next.locationForegroundService.LocationForegroundService",
];
const TOOLS = "http://schemas.android.com/tools";

/** The app's AndroidManifest.xml (as the config plugins read it, xml2js) with a removal for each of the services. */
function withoutLocationServices(manifest) {
  manifest.manifest.$ = { ...manifest.manifest.$, "xmlns:tools": TOOLS };
  const application = manifest.manifest.application?.[0];
  if (!application) throw new Error("with-android-no-location-service: the manifest has no <application>");
  const rest = (application.service ?? []).filter((s) => !SERVICES.includes(s.$?.["android:name"]));
  application.service = [...rest, ...SERVICES.map((name) => ({ $: { "android:name": name, "tools:node": "remove" } }))];
  return manifest;
}

module.exports = (config) =>
  withAndroidManifest(config, (cfg) => {
    cfg.modResults = withoutLocationServices(cfg.modResults);
    return cfg;
  });

module.exports.SERVICES = SERVICES;
module.exports.withoutLocationServices = withoutLocationServices;
