import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";
import { Avatar } from "../src/components/Avatar";
import { Chip } from "../src/components/Chip";
import { Locked } from "../src/components/Field";
import { List, ListRow, MediaRowButton } from "../src/components/Surfaces";
import { Icon } from "../src/icons/Icon";

/** A list's row as the apps write it: a MediaRow (face, name and role on one line, facts under them). */
function Row({
  agent,
  name,
  job,
  end,
  facts,
}: {
  agent?: boolean;
  name: string;
  job: string;
  end?: string;
  facts: string;
}) {
  return (
    <div className="ac-list__row ac-mediarow ac-mediarow--row">
      <span className="ac-mediarow__face">
        <Avatar kind={agent ? "agent" : "person"} name={name} size="sm" />
      </span>
      <span className="ac-mediarow__head">
        <b>{name}</b>
        <span className="ac-mediarow__meta">{job}</span>
      </span>
      {end && (
        <span className="ac-mediarow__end">
          <Chip>{end}</Chip>
        </span>
      )}
      <span className="ac-mediarow__body small muted">{facts}</span>
    </div>
  );
}

const meta = {
  title: "Kit/Surfaces/List",
  component: List,
  subcomponents: { ListRow, MediaRowButton },
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 420 }}>
        <Story />
      </div>
    ),
  ],
  args: {
    children: (
      <>
        <Row name="Walter" job="Owner" facts="Active today" />
        <Row agent name="Ada" job="Support" end="Working" facts="Walter is responsible" />
        <Row name="João" job="Member" facts="Invited by Walter" />
      </>
    ),
  },
} satisfies Meta<typeof List>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const Empty: Story = { args: { children: undefined }, tags: ["renders-nothing"] };
/** `ListRow`: a side list's row (upcoming, recent items), its lead a glyph or a small face; the last one is off. */
export const SideRows: Story = {
  name: "Side list rows",
  render: () => (
    <div style={{ display: "grid", gap: 2 }}>
      <ListRow lead={<Avatar name="Walter" size="xs" />} title="Weekly review" meta="Today · 21:00" onClick={fn()} />
      <ListRow
        lead={<Icon name="calendar" size={16} />}
        title="Monday summary"
        meta="Tomorrow · 09:00"
        trailing={<Chip>Working</Chip>}
        onClick={fn()}
      />
      <ListRow lead={<Icon name="lock" size={16} />} title="acme/billing" meta="Private" disabled onClick={fn()} />
    </div>
  ),
};
export const LongText: Story = {
  name: "Long text",
  render: () => (
    <ListRow
      lead={<Avatar name="Walter" size="xs" />}
      title="A row title that is very long and has to wrap onto another line, with an address https://example.com/a/long/path/with/no/breaks/at/all/anywhere"
      meta="A quiet second line that is also far too long to ever fit on a single line of this list"
      trailing={<Chip>Working</Chip>}
      onClick={fn()}
    />
  ),
};

/**
 * `MediaRowButton`: a row that is one action (invite this agent). While Maximiliano's runs, every row is off and his
 * shows the loader at the end of his name's line, in room every row keeps, however far his long role wraps.
 */
export const ActionRows: Story = {
  name: "Action rows",
  render: () => (
    <Locked when>
      <div style={{ display: "grid", gap: 2 }}>
        <MediaRowButton face={<Avatar kind="agent" name="Ada" size="sm" />} name="Ada" meta="Support" />
        <MediaRowButton face={<Avatar kind="agent" name="Bea" size="sm" />} name="Bea" meta="Sales" />
        <MediaRowButton
          face={<Avatar kind="agent" name="Maximiliano Bartholomew Fitzgerald" size="sm" />}
          name="Maximiliano Bartholomew Fitzgerald"
          meta="Customer support for the enterprise accounts in Europe and Asia"
          busy
        />
      </div>
    </Locked>
  ),
};

/** `MediaRowButton` at rest: the soft plate comes under the pointer. */
export const ActionRowsIdle: Story = {
  name: "Action rows at rest",
  render: () => (
    <div style={{ display: "grid", gap: 2 }}>
      <MediaRowButton face={<Avatar kind="agent" name="Ada" size="sm" />} name="Ada" meta="Support" onClick={fn()} />
      <MediaRowButton face={<Avatar kind="agent" name="Bea" size="sm" />} name="Bea" onClick={fn()} />
    </div>
  ),
};
