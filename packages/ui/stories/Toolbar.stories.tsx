import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";
import { Button } from "../src/components/Button";
import { Kbd } from "../src/components/Kbd";
import { Select } from "../src/components/Select";
import { FilterToggle, SearchField, Toolbar } from "../src/components/Toolbar";

const meta = {
  title: "Kit/Layout/Toolbar",
  component: Toolbar,
  subcomponents: { SearchField, FilterToggle },
  parameters: { layout: "padded" },
} satisfies Meta<typeof Toolbar>;

export default meta;
type Story = StoryObj<typeof meta>;

const search = (value = "") => (
  <SearchField aria-label="Search agents" placeholder="Search agents" value={value} onChange={fn()} />
);
const filters = (
  <>
    <FilterToggle pressed onPressedChange={fn()} count={6}>
      All
    </FilterToggle>
    <FilterToggle pressed={false} onPressedChange={fn()} icon="bolt" count={2}>
      Needs you
    </FilterToggle>
    <FilterToggle pressed={false} onPressedChange={fn()}>
      Mine
    </FilterToggle>
  </>
);
const actions = (
  <Button variant="primary" size="sm" icon="plus">
    New agent
  </Button>
);

export const Full: Story = { args: { search: search(), children: filters, actions, label: "Filters" } };
export const SearchOnly: Story = { name: "Search only", args: { search: search() } };
export const FiltersOnly: Story = { name: "Filters only", args: { children: filters } };
export const Small: Story = { args: { size: "sm", search: search(), children: filters, actions } };
export const Narrow: Story = {
  args: { search: search(), children: filters, actions },
  decorators: [
    (Story) => (
      <div style={{ width: 360, maxWidth: "100%" }}>
        <Story />
      </div>
    ),
  ],
};
export const ManyFilters: Story = {
  name: "Many filters",
  args: {
    search: search(),
    actions,
    children: (
      <>
        {["All", "Ada", "Atlas", "Lodi", "Walter", "João", "Archived", "Drafts"].map((name, i) => (
          <FilterToggle key={name} pressed={i === 0} onPressedChange={fn()} count={i * 3}>
            {name}
          </FilterToggle>
        ))}
      </>
    ),
  },
  decorators: [
    (Story) => (
      <div style={{ width: 520, maxWidth: "100%" }}>
        <Story />
      </div>
    ),
  ],
};
export const Searching: Story = { args: { search: search("Atlas"), children: filters } };
export const LongSearchAndLabels: Story = {
  name: "Long search and labels",
  args: {
    search: search("Quarterly planning notes from the Acme workspace shared by Walter and João"),
    children: (
      <FilterToggle pressed onPressedChange={fn()} count={1280}>
        Needs a decision from leadership
      </FilterToggle>
    ),
    actions,
  },
  decorators: [
    (Story) => (
      <div style={{ width: 420, maxWidth: "100%" }}>
        <Story />
      </div>
    ),
  ],
};

// A select whose chosen value is long (an account's name) stays a filter's width beside the next one, its value ending
// in "…": never taking the row nor running past a phone's screen.
export const LongChoice: Story = {
  name: "Selects with a long choice",
  args: {
    size: "sm",
    children: (
      <>
        <Select
          size="sm"
          aria-label="Account"
          value="backup"
          onValueChange={fn()}
          options={[
            { value: "all", label: "All accounts" },
            { value: "backup", label: "Backup account for weekends, long holidays and delivery emergencies at Acme" },
          ]}
        />
        <Select
          size="sm"
          aria-label="Period"
          value="month"
          onValueChange={fn()}
          options={[
            { value: "month", label: "This month" },
            { value: "last30", label: "Last 30 days" },
          ]}
        />
      </>
    ),
  },
};

const FIELD_BOX = { width: 320, maxWidth: "100%" };
export const SearchFieldStates: Story = {
  name: "SearchField states",
  args: {},
  render: () => (
    <div style={{ ...FIELD_BOX, display: "grid", gap: 12 }}>
      <SearchField aria-label="Empty" placeholder="Search" value="" onChange={fn()} />
      <SearchField aria-label="With shortcut" placeholder="Search" value="" onChange={fn()} shortcut={<Kbd>/</Kbd>} />
      <SearchField
        aria-label="Filled"
        placeholder="Search"
        value="Atlas"
        onChange={fn()}
        onClear={fn()}
        clearLabel="Clear search"
      />
      <SearchField aria-label="Small" size="sm" placeholder="Search" value="" onChange={fn()} />
      <SearchField
        aria-label="Small filled"
        size="sm"
        placeholder="Search"
        value="Ada"
        onChange={fn()}
        onClear={fn()}
        clearLabel="Clear search"
      />
      <SearchField aria-label="Disabled" placeholder="Search" value="" onChange={fn()} disabled />
      <SearchField
        aria-label="Long text"
        placeholder="Search"
        value="walter.joao.ada.atlas.lodi.acme.quarterly.planning.notes@example.com"
        onChange={fn()}
        onClear={fn()}
        clearLabel="Clear search"
      />
    </div>
  ),
};
export const FilterToggleStates: Story = {
  name: "FilterToggle states",
  args: {},
  render: () => (
    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
      <FilterToggle pressed={false} onPressedChange={fn()}>
        Off
      </FilterToggle>
      <FilterToggle pressed onPressedChange={fn()}>
        On
      </FilterToggle>
      <FilterToggle pressed={false} onPressedChange={fn()} icon="bolt" count={3}>
        With icon and count
      </FilterToggle>
      <FilterToggle pressed onPressedChange={fn()} icon="bolt" count={3}>
        Pressed with icon and count
      </FilterToggle>
      <FilterToggle pressed={false} onPressedChange={fn()} disabled>
        Disabled
      </FilterToggle>
      <FilterToggle pressed onPressedChange={fn()} count={99999}>
        Huge count
      </FilterToggle>
    </div>
  ),
};
