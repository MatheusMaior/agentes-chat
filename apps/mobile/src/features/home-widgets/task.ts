import { requireOptionalNativeModule } from "expo";

const NAME = "home-widgets";

// An older native build can still run the app. Both Expo packages require their native modules at import time.
const scheduler =
  requireOptionalNativeModule("ExpoTaskManager") && requireOptionalNativeModule("ExpoBackgroundTask")
    ? {
        manager: require("expo-task-manager") as typeof import("expo-task-manager"),
        task: require("expo-background-task") as typeof import("expo-background-task"),
      }
    : null;

// TaskManager must find the handler even on a launch without screens. Load the app's reads only on that wake.
if (scheduler) {
  const { manager, task } = scheduler;
  manager.defineTask(NAME, async () => {
    try {
      const { refreshInBackground } = require("./background") as typeof import("./background");
      const ok = await refreshInBackground();
      return ok === false ? task.BackgroundTaskResult.Failed : task.BackgroundTaskResult.Success;
    } catch {
      return task.BackgroundTaskResult.Failed;
    }
  });
}

// Serialize a quick opt-in followed by a withdrawal. The OS chooses whether and when it can run.
let registration = Promise.resolve();
export function scheduleHomeWidgets(enabled: boolean) {
  if (!scheduler) return;
  const { task } = scheduler;
  registration = registration
    .then(async () => {
      if (enabled) await task.registerTaskAsync(NAME, { minimumInterval: 30 });
      else await task.unregisterTaskAsync(NAME);
    })
    .catch(() => {
      // Background work is optional. Widgets still refresh when the app comes back.
    });
}
