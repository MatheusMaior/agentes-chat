import { eventPreset, eventPresets, repeatEvent } from "@agenteschat/client/lib/calendar-form";
import {
  Button,
  Dialog,
  DialogBody,
  DialogFooter,
  Field,
  Icon,
  Menu,
  MenuItem,
  MenuRadioGroup,
  MenuSeparator,
  RecurrencePicker,
  type RecurrenceRule,
} from "@agenteschat/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useEdited } from "@/hooks/useEdited";
import { recurrenceLabels, ruleSentence, upcomingLabels } from "@/lib/recurrence";

/** Each preset says exactly what will be saved, including the chosen weekday or day of the month. */
export function EventRepeat({
  rule,
  onChange,
  onCustomize,
}: {
  rule: RecurrenceRule;
  onChange: (next: RecurrenceRule) => void;
  onCustomize: () => void;
}) {
  const { t, i18n } = useTranslation();
  const label = t("calendar.form.repeat");
  const summary = (r: RecurrenceRule) =>
    r.freq === "once"
      ? t("calendar.form.noRepeat")
      : ruleSentence(t, i18n.language, { ...r, times: [] }, new Date(), false);
  const current = summary(rule);
  return (
    <Field label={label} id="ev-repeat">
      <Menu
        label={label}
        trigger={
          <Button
            type="button"
            variant="bare"
            id="ev-repeat"
            className="ac-select__trigger"
            aria-label={`${label}, ${current}`}
            title={current}
          >
            <Icon name="repeat" size={16} tone="muted" />
            <span className="ac-select__value">{current}</span>
            <Icon name="chevronDown" size={16} tone="muted" />
          </Button>
        }
      >
        <MenuRadioGroup
          label={label}
          value={eventPreset(rule)}
          options={eventPresets.map((value) => ({ value, label: summary(repeatEvent(rule, value)) }))}
          onValueChange={(value) => {
            const preset = eventPresets.find((p) => p === value);
            if (preset) onChange(repeatEvent(rule, preset));
          }}
        />
        <MenuSeparator />
        <MenuItem icon="repeat" onSelect={onCustomize}>
          {t("calendar.form.customRepeat")}
        </MenuItem>
      </Menu>
    </Field>
  );
}

/** Edits here are a draft. Cancel keeps the event's previous schedule. */
export function CustomRepeatDialog({
  initial,
  allDay,
  onClose,
  onApply,
}: {
  initial: RecurrenceRule;
  allDay: boolean;
  onClose: () => void;
  onApply: (rule: RecurrenceRule) => void;
}) {
  const { t, i18n } = useTranslation();
  const [rule, setRule] = useState(() => (initial.freq === "once" ? repeatEvent(initial, "weekly") : initial));
  const unsaved = useEdited(true, rule);
  const locale = i18n.language;
  return (
    <Dialog
      open
      size="sm"
      title={t("calendar.form.customRepeat")}
      onOpenChange={(open) => !open && onClose()}
      unsaved={unsaved}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onApply(rule);
        }}
      >
        <DialogBody>
          <RecurrencePicker
            event
            value={rule}
            onChange={setRule}
            labels={recurrenceLabels(t, locale, rule)}
            locale={locale}
            summary={ruleSentence(t, locale, { ...rule, times: [] }, new Date(), false)}
            upcoming={upcomingLabels(locale, rule, new Date(), 3, allDay)}
          />
        </DialogBody>
        <DialogFooter>
          <Button type="button" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" variant="primary">
            {t("calendar.form.applyRepeat")}
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
