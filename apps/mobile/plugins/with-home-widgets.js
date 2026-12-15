const fs = require("node:fs");
const path = require("node:path");
const { withXcodeProject } = require("expo/config-plugins");

/**
 * expo-widgets creates and signs the WidgetKit target, adds the widget to its bundle beside the Live Activity and
 * links the app's Localizable.strings. Supply a native view in the source it registered: the gallery and each
 * configured instance can read its own card without running the app or evaluating a JavaScript layout (ADR 0307).
 * Runs after expo-widgets, like with-share-suggestions after the share extension.
 */
module.exports = function withHomeWidgets(config) {
  return withXcodeProject(config, (mod) => {
    const dir = path.join(mod.modRequest.platformProjectRoot, "ExpoWidgetsTarget");
    const source = "DashboardWidget.swift";
    if (!fs.existsSync(path.join(dir, source))) throw new Error(`expo-widgets did not register ${source}`);
    fs.copyFileSync(path.join(mod.modRequest.projectRoot, "widgets", source), path.join(dir, source));
    return mod;
  });
};
