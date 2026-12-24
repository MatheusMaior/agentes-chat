# agentes.chat for Chromium

Connect the browser profile you use every day as a personal device. Ask an agent for help in your direct
conversation in agentes.chat. The agent can open new tabs or work in a tab you share. Watch the cursor,
review critical actions and take control back at any time. Routine actions run autonomously.

## Install

Use a workspace running this version of the app and server. The server applies the database migration on
startup. For a development instance, see [Run it for development](../../CONTRIBUTING.md#run-it-for-development).
The browser needs to reach the app over HTTPS or on this computer via HTTP on `localhost` or `127.0.0.1`.

It connects to agentes.chat Cloud and to a server of your own alike.

1. In the app, open **Settings → Devices → Connect a device → Browser extension**. **Settings → agentes.chat apps**
   and the command menu (search for "extension") lead there too.
2. Check the agents allowed on this device. Your agents start with access on. Switch off any you don't want here. They
   act only on your own requests in your direct conversation.
   - In the desktop app, select **Continue in the browser**. A page of your server opens in your browser. You don't need
     to be signed in there.
   - In the browser itself, select **Connect**.
3. Without the extension, the page offers **Add to Chrome**. The extension's page in the
   [Chrome Web Store](https://chromewebstore.google.com/detail/agenteschat/kbpkamjgahkhjnilkigfbcejngjomeid)
   opens in a new tab. Chrome, Edge, Brave and the other Chromium browsers install it from the same page. Edge first
   asks you to allow extensions from other stores. Go back to the first tab, which goes on by itself.
4. The extension opens beside the page. Check the workspace and the address, and choose **Connect** there. The browser is
   ready as it connects.

You can also start from the extension: open it, say where you use agentes.chat (type your server's address if it is your
own) and it takes you to step 2.

The toolbar shortcut is **Ctrl+Shift+Y** (**Command+Shift+Y** on macOS) when the browser has it available.
Pin the icon for quicker access. With no side panel available, the extension tries to open a separate window.

To connect a browser on another computer, select **Use a code** in the app and paste the entire entry (your server's
address and a one-time code) into the extension, under **I have a code**. A code lasts five minutes and works once. Keep
it private. On your phone, the app makes the code, and **Copy extension link** sends the extension to your computer.
The code in **Open on another device** is a different one: it signs you in to your account.

After connecting from the desktop app, **Ask in the app** and **Manage access** open that app. Its page in the
browser also offers the same place there.

## Ask the agent to open a site

Open your direct conversation or choose **Ask in the app** from the extension. You can start without
sharing any tabs. For example, ask the agent to open two project lists in separate tabs and add a task
to the second list. Include the addresses if the agent does not know them.

The agent opens sites and moves between them on its own, within the sites its settings allow. Nobody
confirms each site. If you limit the extension's site access in the browser, a site outside it asks in the
extension and in the browser first.

## Share an existing tab

1. Open the page, invoke the extension there and select the agent if you allowed several. Check the site
   and choose **Share this tab**.
2. Select **Ask in the app**. In your direct conversation, describe the task and mention your shared tab.
3. Stay in the conversation or select **View tab** to watch. The agent never brings a tab to the front or
   focuses a window on its own, and tabs it opens stay in the background, so you keep working in yours. The
   extension icon shows **...** while an agent acts. The agent can fill out forms and work through
   the steps without asking at each one. The cursor identifies the agent. If an action looks critical, review
   the control and site before allowing it once. Denying it stops the action.
4. **Stop sharing** releases this tab. **Take over** on the page or **Pause** in the panel stops all
   sharing and cancels pending decisions. After resuming, share the tabs again.

Use **Settings → Devices** to change the agents, rename the browser or remove it. The browser updates the
extension from the Chrome Web Store by itself. To update an unpacked installation, replace the files in the same
folder and use **Reload** on the extensions page.

## Find the agent's tabs

When supported, the browser shows a colored group such as **Dev - agentes.chat** for each agent in each
window. This identifies tabs the agent can use, including between actions. The cursor shows where the
agent is working. The extension icon and its tooltip identify the agent on pinned tabs, in existing groups
and in browsers without tab groups.

Adding a tab to a group does not share it. Moving a shared tab out of a group does not revoke access.
Use **Stop sharing** or **Pause** to end access. Stopping sharing leaves the page open.

Chromium can ask for [permission to manage tab groups](https://developer.chrome.com/docs/extensions/reference/permissions-list)
during installation or an update. Group names and colors follow the browser's own save and sync settings.

## What gets shared

- Only the owner can grant access. The workspace must allow that person to connect devices. The agent
  needs access to `personal_browser` through its browser scope or a specific grant. Its site rules still apply.
  A group conversation or another workspace member cannot use the owner's browser.
- A shared tab allows reading, scrolling, filling fields, clicking, pressing keys, selecting options, focusing,
  navigating, capturing the visible area while the tab is in front and closing the tab. When the agent's own click takes the tab to
  another site its settings allow, the tab stays shared. When you go to another site, sharing ends. The usual
  agent approval settings and workspace restrictions still apply.
- The extension can read and change every site from installation, so the browser shows that access. It acts
  only on the tabs an agent opened or you shared. To keep it out of some sites, open the extension's details in
  the browser and choose **On specific sites** or **On click**. A site outside your choice then asks first. The
  browser keeps a site you allow there, and you can remove it in the same details.
- The extension checks for financial commitments, account access changes, irreversible loss and disclosure
  of private information. It inspects controls, links and forms locally. The model can flag a critical
  consequence even on a generic button. These checks cannot infer every site's behavior. Only share pages the
  agent may act on.
- A screenshot brings the tab forward. It can be sent without a separate preview. A visible private field,
  an embedded frame or a detected tab switch during capture blocks the image.
- The extension stores a device credential locally. Site sessions stay in the browser. Shared text, tool
  results and images can reach the workspace server and its configured model provider.
  Private-field checks are best effort. Keep sensitive pages unshared and handle passwords, verification
  codes, payment details and captchas yourself.
- The extension works on regular web pages in a normal profile. Browser settings, extension stores, the
  connected app and private windows are excluded. Controls in embedded frames, closed shadow trees and
  sites that require a physical input event may need you to take over. See [ADR 0303](../../docs/adr/0303-personal-browser-devices.md)
  and [ADR 0304](../../docs/adr/0304-browser-autonomy.md).

## Build

Run these from the repository root with the project's Bun version.

```sh
bun install --frozen-lockfile
bun run --cwd apps/web build
```

Both the web build and `bun run dev` build the extension first. The app's server serves that ZIP at
`/downloads/agentes-chat-chromium.zip`, for a browser that loads this build instead of the Chrome Web Store's.
This address contains no pairing code. Devices links to the Chrome Web Store.

To rebuild just the extension, run `bun run --cwd apps/browser-extension build`. This refreshes the server's copy
and writes `apps/browser-extension/.data/agentes-chat-chromium.zip`. To try a build, open `chrome://extensions`
(`brave://extensions` in Brave, `edge://extensions` in Edge), turn on **Developer mode**, select **Load unpacked**
and choose `apps/browser-extension/dist/` or the folder you extracted the ZIP into.

## Release

Run the **Browser extension** workflow in GitHub Actions on `main` (`.github/workflows/browser-extension.yml`).
It raises the version in `public/manifest.json` and `package.json` and tags `browser-extension-v<version>`. It
then publishes the ZIP and its checksum in a GitHub Release and submits the same ZIP to the Chrome Web Store
for review. Choose `none` to only build the ZIP as a run artifact. The Chrome Web Store step needs the setup
described at the top of the workflow. Until that setup is in place, the step only shows a warning.

## Run the end-to-end check

Use Linux, a separate X11 display, `xvfb-run`, `xdotool`, `scrot` and a Chromium binary that permits loading
unpacked extensions at startup. Build the web app as above. The test answers the browser's own permission
dialog with keyboard input and changes the extension's site access, so keep it off your working display.

```sh
bun run --cwd apps/browser-extension typecheck:e2e
CHROME_BIN=/path/to/chrome LANG=pt_BR.UTF-8 LANGUAGE=pt_BR:pt \
  EXTENSION_SHOTS=/tmp/agentes-browser-shots \
  xvfb-run -a -s '-screen 0 1440x970x24 -nolisten tcp' bun run --cwd apps/browser-extension e2e
```

The test unpacks the local ZIP into a temporary folder, loads it on launch and checks the real Devices dialog's
link to the Chrome Web Store before and during pairing. It runs the app, server, a local test
site and PGlite with a deterministic model. The model uses the live tab handles and control references
returned through the tool gateway. It starts with no shared tabs, opens two pages from the conversation,
checks their native group and confirms the edit on the requested page only, all with no site question. It also
checks a click to another site, pinned tabs, personal groups, moving an unshared tab into a group, background
actions, decision counts, delayed responses, the device request limit, denial, stale forms, interrupted capture,
takeover and sites limited in the browser's settings.
No API key is required. Set `EXTENSION_DARK=1` for dark mode, `EXTENSION_MANUAL=1` for the code path or
`EXTENSION_TEST_PORT` to change the default loopback port of 49783. Omit `EXTENSION_SHOTS` to skip captures.
Manual-pairing screenshots can contain a one-time code and should stay private.
