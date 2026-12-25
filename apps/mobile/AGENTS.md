# apps/mobile: the phone app

Expo and React Native for iOS and Android. Its kit is `src/ui` (exported from `src/ui/index.ts`), drawn to each system's
own look (Apple's HIG on iOS, Material 3 on Android); from `packages/ui` it takes only logic and drawings (faces, sky,
search, widgets), never a component. Each rule names its check. [advisory]: nothing fails yet.

- Build screens from `src/ui` (`Button`, `IconButton`, `Toggle`, `Segmented`, `SearchField`, `Grouped`, `ListRow`,
  `Sheet`, `Text`), never a raw `Pressable`, `TextInput` or `Switch` in a feature. [advisory]
- What none of those draws is pressed through the kit's `Pressable`, not React Native's: where something scrolls, a
  short flick can lift before the list takes it over, and React Native's presses what it began on. The kit's tells a
  tap by how far the finger went (`src/ui/tap.ts`). What stands over a list without being in it says so with
  `OverList`. [advisory]
- Spacing is `SPACE` (4, 8, 12, 16, 24, 32) and the rhythm in `src/ui/rhythm.ts` (`SCREEN_X`, `CARD_PAD`, `TOOL_H`,
  `TOUCH`, `GROUPED_ROW`, `SHEET_X`, `SHEET_GAP`). [`test/rhythm.test.ts`]
- The spacing counter: per file, the paddings, margins and gaps written as a number off `SPACE`, in
  `test/spacing-ratchet.json`. CI fails when a file's count rises above the committed one; a new file starts at none.
  `UPDATE_SPACING=1 bun test test/rhythm.test.ts` (from `apps/mobile`) writes today's counts, higher or lower, so a
  raised count shows only in the JSON's diff: lower it after moving a screen onto the scale, never raise it.
  [`test/rhythm.test.ts`]
- Text through `Text` and its variants on each system's type scale, never a `fontSize` of a screen's own.
  [`test/type-scale.test.ts` holds the scale; a raw size in a screen is advisory]
- Colours from the theme (`src/ui/theme.tsx`), in both themes. [advisory]
- Loading is the list's shape (`SkeletonList`, `useFirstLoad`, `Refreshing`), never a bare `ActivityIndicator`; a
  failure is `LoadFailed` with its retry; empty is `EmptyState`. [`test/features/ai-screens-standard.test.ts` for the AI
  and usage screens, `test/refreshing-lists.test.ts`; advisory elsewhere]
- Pending: the controls inside `<Locked when={pending}>`, the action a `Button loading`, a real Cancel outside the lock,
  the lock inside a ScrollView, never around it. [advisory]
- A plain `View` around a field or a long list whose `pointerEvents`, `aria-hidden`, opacity or modal flag changes while
  they are mounted is `collapsable={false}`. React Native draws no native view for a layout-only one, so the change
  makes one and moves every child into it: the field loses the keyboard, the list is drawn again. [advisory]
- Every word through `t()`: no literal JSX text, `accessibilityLabel`, `placeholder` or `title`. [`test/i18n-guard.test.ts`]
  Keys in `src/i18n/keys.en.ts` and `keys.pt-BR.ts` (the app) or `src/features/i18n` (features), every ready language
  too; no semicolon, no em dash. [`test/i18n-keys.test.ts`]
- Test a screen's decision (which rows, which words, what is allowed) as a value from its feature's `logic.ts`, never by
  reading the app's source as text. When the risk is in the wiring (who sees a row or may press it, what a press sends
  or asks first, a list that didn't load), draw the real screen with `show` from `test/render.tsx` and look for roles,
  names and words: `test/features/agent-rights.test.tsx` is an example. Layout, colors and gestures need a phone.
  [counter `phone-source-reads`, `apps/web/test/text-pin-ratchet.test.ts`: it runs only when web or shared code
  changes, so a phone-only change is not checked and the next web pull request fails instead]
- A web change has a twin here and the other way round: change both, or say why with a `Web:` or `Phone:` line in the
  pull request. [advisory]

- `app/` and `src/` never import `pictures/` or the web tests' fakes: the timing builds swap them in. [step "No made-up
  data in a phone store build" of CI's "Test (new event dialog, phone, desktop)" job reads the store bundle's source map]

What nothing checks: the phone has no layout (geometry) check and no layout-shift check.
How a screen looks on a real iPhone and Android phone, in light and dark, at the largest text size, is checked by a
person. Measuring builds (`EXPO_PUBLIC_PERF_LOG=1`) open the kit's preview screens at `agenteschat://preview/kit`
(`app/preview/kit`). Phone tests run in CI's "Test (new event dialog, phone, desktop)" job; locally one file at a time.
