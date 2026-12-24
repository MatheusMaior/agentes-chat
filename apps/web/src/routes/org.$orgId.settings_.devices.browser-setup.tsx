import { createFileRoute } from "@tanstack/react-router";
import type { ConnectStart } from "@/components/devices/ConnectDialog";
import { Main } from "@/components/Main";
import { SettingsPage } from "@/pages/SettingsPage";

const BROWSER: ConnectStart = { step: "browser" };

/** `/settings/devices/browser-setup`: Connect a browser, where the extension sends its person (`/?open=browser`). */
export const Route = createFileRoute("/org/$orgId/settings_/devices/browser-setup")({
  component: function BrowserSetupRoute() {
    return (
      <Main>
        <SettingsPage section="devices" connect={BROWSER} />
      </Main>
    );
  },
});
