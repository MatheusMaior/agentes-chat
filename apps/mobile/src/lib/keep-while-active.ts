import * as Network from "expo-network";
import { AppState } from "react-native";
import { followAppActive, INACTIVE_GRACE_MS } from "./useAppActive";

/**
 * Runs `connection` while the app is in front, through a glance away (`INACTIVE_GRACE_MS`): stopped in the background,
 * where the system would suspend it, started again once `beforeStart` is done (a fresh cookie) when the app comes back,
 * and checked (`checkAlive`) after a glance away and when the phone's network changes: one still open over the network
 * that went brings nothing, and one waiting to dial again needn't wait any longer. Returns the stop.
 */
export function keepWhileActive(
  connection: { start(): void; stop(): void; checkAlive(): void },
  beforeStart: () => Promise<unknown>,
): () => void {
  let active = AppState.currentState === "active";
  let gone = false;
  const start = () =>
    void beforeStart().then(() => {
      if (active && !gone) connection.start();
    });
  const off = followAppActive((now) => {
    if (now === active) {
      if (now) connection.checkAlive();
      return;
    }
    active = now;
    if (now) start();
    else connection.stop();
  }, INACTIVE_GRACE_MS);
  const network = Network.addNetworkStateListener((state) => {
    if (active && state.isConnected !== false) connection.checkAlive();
  });
  if (active) start();
  return () => {
    gone = true;
    off();
    network.remove();
  };
}
