import { AppRegistry, Platform } from "react-native";

/**
 * What Android starts of the app without its screens (modules/push-faces, ADR 0298, and modules/call-service): Decline
 * pressed on a call's notification or over the lock screen, a call answered there, and any call while it goes on. Their
 * code loads only then.
 */
if (Platform.OS === "android") {
  AppRegistry.registerHeadlessTask("DeclineCall", () => async (data: { push: string }) => {
    const { declineRing } = require("./decline") as typeof import("./decline");
    await declineRing(data.push);
  });
  // Android stops the timers of an app that isn't in front, except while one of its tasks runs: these do nothing else,
  // and last for as long as that call's screen is up, or the call's ongoing notification, which end them.
  for (const task of ["LockedCall", "OngoingCall"])
    AppRegistry.registerHeadlessTask(task, () => () => new Promise(() => undefined));
  AppRegistry.registerComponent(
    "LockedCall",
    () => (require("./LockedCall") as typeof import("./LockedCall")).LockedCall,
  );
}
