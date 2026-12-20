import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import { Avatar } from "../src/components/Avatar";
import { Button } from "../src/components/Button";
import { CountChip } from "../src/components/Chip";
import {
  Menu,
  MenuAt,
  MenuCheckboxItem,
  MenuFace,
  MenuGroup,
  MenuHeading,
  MenuItem,
  MenuNote,
  MenuRadioGroup,
  MenuReactions,
  MenuSeparator,
  MenuSub,
  MoreMenu,
} from "../src/components/Menu";

const items = (
  <>
    <MenuItem icon="edit" onSelect={fn()}>
      Rename
    </MenuItem>
    <MenuItem icon="link" onSelect={fn()}>
      Copy link
    </MenuItem>
    <MenuItem icon="members" onSelect={fn()} hint="Everyone">
      Who can post
    </MenuItem>
    <MenuCheckboxItem checked onCheckedChange={fn()}>
      Mute notifications
    </MenuCheckboxItem>
    <MenuItem icon="archive" disabled>
      Archive
    </MenuItem>
    <MenuSeparator />
    <MenuItem icon="trash" danger onSelect={fn()}>
      Delete channel
    </MenuItem>
  </>
);

const meta = {
  title: "Kit/Overlays/Menu",
  component: Menu,
  subcomponents: {
    MoreMenu,
    MenuItem,
    MenuCheckboxItem,
    MenuHeading,
    MenuGroup,
    MenuNote,
    MenuSeparator,
    MenuFace,
    MenuRadioGroup,
    MenuSub,
    MenuAt,
    MenuReactions,
  },
  parameters: { layout: "padded" },
  args: { trigger: <Button icon="chevronDown">Options</Button>, label: "Channel options", children: items },
  decorators: [
    (Story) => (
      <div style={{ minHeight: 360 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Menu>;

export default meta;
type Story = StoryObj<typeof meta>;

const open: Story["play"] = async ({ canvasElement }) => {
  await userEvent.click(within(canvasElement).getAllByRole("button")[0] as HTMLElement);
  await waitFor(() => expect(within(document.body).getByRole("menu")).toBeVisible());
};

export const Closed: Story = {};
export const Open: Story = { play: open };
export const More: Story = {
  name: "More menu",
  render: (args) => (
    <div style={{ display: "flex", justifyContent: "flex-end", width: 320 }}>
      <MoreMenu label="Actions for Ada">{args.children}</MoreMenu>
    </div>
  ),
  play: open,
};

const openMenu = async () => expect(await within(document.body).findByRole("menu")).toBeVisible();

export const Aligned: Story = {
  name: "Aligned to the end, opening up",
  render: (args) => (
    <div style={{ display: "flex", justifyContent: "flex-end", paddingTop: 300 }}>
      <Menu trigger={args.trigger} label="Channel options" align="end" side="top">
        {args.children}
      </Menu>
    </div>
  ),
  play: open,
};
export const Account: Story = {
  name: "Face, radio group and submenu",
  render: (args) => (
    <Menu trigger={args.trigger} label="Account">
      <MenuFace label="Change photo" onSelect={fn()}>
        <Avatar name="Walter" size="lg" />
      </MenuFace>
      <MenuRadioGroup
        label="Status"
        value="online"
        onValueChange={fn()}
        options={[
          { value: "online", label: "Online" },
          { value: "away", label: "Away" },
          { value: "busy", label: "Do not disturb" },
        ]}
      />
      <MenuSeparator />
      <MenuSub icon="members" label="Switch workspace">
        <MenuItem leading={<Avatar size="xs" name="Acme" />}>Acme</MenuItem>
        <MenuItem leading={<Avatar size="xs" name="Atlas Labs" />}>Atlas Labs</MenuItem>
      </MenuSub>
      <MenuItem icon="arrowRight" danger onSelect={fn()}>
        Sign out
      </MenuItem>
    </Menu>
  ),
  play: open,
};
export const WithFaces: Story = {
  name: "Items with faces and descriptions",
  render: (args) => (
    <Menu trigger={args.trigger} label="Ask an agent">
      <MenuItem leading={<Avatar size="xs" kind="agent" name="Ada" />} description="Reviews pull requests">
        Ada
      </MenuItem>
      <MenuItem leading={<Avatar size="xs" kind="agent" name="Atlas" />} description="Writes the weekly report">
        Atlas
      </MenuItem>
    </Menu>
  ),
  play: open,
};
/**
 * A list of places under its heading (MenuGroup): each led by a mark as small as an icon (a logo, one's own face), the
 * place you're in checked, another's count at its end. A group's own name over its places is a plain heading with its
 * icon; a long name wraps, a description goes under its name. Such a menu grows out of its trigger (`grow`).
 */
export const Places: Story = {
  name: "Places, the current one checked",
  render: (args) => (
    <Menu trigger={args.trigger} label="Workspaces" grow>
      <MenuItem icon="settings" onSelect={fn()}>
        Workspace settings
      </MenuItem>
      <MenuSeparator />
      <MenuGroup heading="Your workspaces">
        <MenuHeading plain icon="cloud">
          agentes.chat
        </MenuHeading>
        <MenuItem mark={<Avatar size="xs" name="Acme" />} current onSelect={fn()}>
          Acme
        </MenuItem>
        <MenuItem mark={<Avatar size="xs" kind="person" name="Walter" />} onSelect={fn()}>
          Walter
        </MenuItem>
        <MenuHeading plain icon="globe">
          team.example.com
        </MenuHeading>
        <MenuItem mark={<Avatar size="xs" name="North Studio" />} hint={<CountChip>{12}</CountChip>} onSelect={fn()}>
          North Studio and every partner of the southern region
        </MenuItem>
        <MenuItem
          mark={<Avatar size="xs" name="Old Projects" />}
          description="Being deleted, gone on Oct 19"
          onSelect={fn()}
        >
          Old Projects
        </MenuItem>
      </MenuGroup>
      <MenuSeparator />
      <MenuItem icon="plus" onSelect={fn()}>
        Add workspace
      </MenuItem>
    </Menu>
  ),
  play: open,
};
/**
 * A menu laid on its trigger (`head`): the trigger's own look is its first row, exactly on the trigger, so the trigger
 * seems to open into the menu instead of a copy of it showing under it (the workspace's header in the sidebar). With
 * `grow` it opens from the trigger's box.
 */
export const OnItsTrigger: Story = {
  name: "Laid on its trigger",
  render: () => {
    const place = (
      <>
        <Avatar size="xs" name="Acme" />
        Acme
      </>
    );
    return (
      <Menu
        trigger={<Button variant="ghost">{place}</Button>}
        head={<span className="ac-btn ac-btn--ghost">{place}</span>}
        label="Acme"
        grow
      >
        <MenuItem icon="personAdd" onSelect={fn()}>
          Invite people
        </MenuItem>
        <MenuItem icon="members" onSelect={fn()}>
          Members
        </MenuItem>
        <MenuItem icon="settings" onSelect={fn()}>
          Workspace settings
        </MenuItem>
      </Menu>
    );
  },
  play: open,
};

/** End reaches the last item while the header stays available to close the menu. */
export const ScrolledToEnd: Story = {
  name: "Long menu, last item focused",
  render: () => (
    <Menu
      trigger={<Button variant="ghost">Projects</Button>}
      head={<span className="ac-btn ac-btn--ghost">Projects</span>}
      grow
    >
      <MenuGroup heading="Recent projects">
        {Array.from({ length: 36 }, (_, index) => `Project ${index + 1}`).map((name) => (
          <MenuItem key={name} icon="layers" onSelect={fn()}>
            {name}
          </MenuItem>
        ))}
      </MenuGroup>
      <MenuSeparator />
      <MenuItem icon="plus" onSelect={fn()}>
        New project
      </MenuItem>
    </Menu>
  ),
  play: async (context) => {
    await open(context);
    await userEvent.keyboard("{End}");
    await waitFor(() => expect(within(document.body).getByRole("menuitem", { name: "New project" })).toHaveFocus());
  },
};
/**
 * A menu laid on a card its trigger is a row of (`onCard`): as wide as the card, its edge and corner on the card's, the
 * trigger's look its last row on the trigger and a line over it (the account card at the sidebar's foot). With `grow`
 * the card opens into it.
 */
export const OnItsCard: Story = {
  name: "Laid on its card",
  render: () => {
    const me = (
      <>
        <Avatar size="xs" name="Ana" presence="online" />
        Ana
      </>
    );
    return (
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          width: 280,
          marginTop: 240,
          padding: 4,
          borderRadius: 14,
          background: "var(--raised)",
          boxShadow: "var(--e1)",
        }}
      >
        <Menu
          trigger={<Button variant="ghost">{me}</Button>}
          head={<span className="ac-btn ac-btn--ghost">{me}</span>}
          label="Ana"
          side="top"
          grow
          onCard
        >
          <MenuItem icon="edit" onSelect={fn()}>
            Edit profile
          </MenuItem>
          <MenuItem icon="settings" onSelect={fn()}>
            Settings
          </MenuItem>
          <MenuSeparator />
          <MenuItem icon="arrowRight" danger onSelect={fn()}>
            Sign out
          </MenuItem>
        </Menu>
        <Button variant="ghost" iconOnly icon="cog" aria-label="Preferences" />
      </div>
    );
  },
  play: open,
};
export const LongLabels: Story = {
  name: "Long labels",
  render: (args) => (
    <Menu trigger={args.trigger} label="Long">
      <MenuItem icon="edit" hint="A very long current value that keeps going">
        Rename the quarterly reconciliation channel for the Acme finance workspace
      </MenuItem>
      <MenuItem description="averyveryveryverylongunbrokenstringwithnospacesatall@example.com">Copy address</MenuItem>
      <MenuNote>
        Only admins of the Acme workspace can delete a channel, and only while it has no pinned messages.
      </MenuNote>
    </Menu>
  ),
  play: open,
};
export const AtPoint: Story = {
  name: "At a point (right click)",
  render: () => (
    <MenuAt at={{ x: 120, y: 80 }} onClose={fn()} label="Message actions">
      <MenuReactions
        label="Quick reactions"
        emojis={["👍", "🎉", "❤️", "😂"]}
        onPick={fn()}
        more={{ label: "More reactions", onSelect: fn() }}
      />
      <MenuSeparator />
      <MenuItem icon="link" onSelect={fn()}>
        Copy link
      </MenuItem>
      <MenuItem icon="trash" danger onSelect={fn()}>
        Delete
      </MenuItem>
    </MenuAt>
  ),
  play: openMenu,
};

const CHANNEL_ACTIONS = [
  "Mark as unread",
  "Mute channel",
  "Edit channel",
  "Duplicate channel",
  "Add to favorites",
  "Marketing",
  "Product",
  "Engineering",
  "Support",
  "New section",
  "Copy link",
  "Leave channel",
  "Archive channel",
  "Report a problem here",
];

/**
 * A right click halfway down the window, the menu taller than the room above or under the point: it moves over the
 * point by what it lacks and shows whole, as the system's menus do. It scrolls only past the window's own height.
 */
export const AtPointTall: Story = {
  name: "At a point, taller than the room on either side",
  render: () => (
    <MenuAt at={{ x: 120, y: Math.round(window.innerHeight / 2) }} onClose={fn()} label="Channel actions">
      <MenuHeading>#launch</MenuHeading>
      {CHANNEL_ACTIONS.map((label) => (
        <MenuItem key={label} icon="channel" onSelect={fn()} danger={label === "Archive channel"}>
          {label}
        </MenuItem>
      ))}
    </MenuAt>
  ),
  play: openMenu,
};
