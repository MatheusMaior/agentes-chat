/**
 * @agenteschat/ui — the agentes design system in React.
 * Visuals come from `styles.css` (tokens + `ac-*` classes, ported from
 * docs/design); keyboard, focus and screen-reader mechanics from Radix
 * primitives. Components take every user-facing string as a prop: the app
 * translates them with `t()`.
 */

export {
  type AccentPalette,
  type AccentTokens,
  accentPalette,
  accentSky,
  contrastRatio,
  DEFAULT_ACCENT,
  isAccentHex,
} from "@agenteschat/tokens/accent";
export {
  ACCESSORIES,
  ACCESSORY_REACH,
  AGENT_GRADIENTS,
  accessoryTop,
  actionTone,
  BODY_CUT,
  BODY_RADIUS,
  bodyPath,
  bodySvg,
  bodyTones,
  colorKey,
  drawAccessory,
  drawAgent,
  drawEyes,
  drawnKey,
  EXPRESSIONS,
  type Expression,
  EYE_STYLES,
  eyeShapes,
  gradientOf,
  hexToHsv,
  hsvToHex,
  idlePose,
  isHexColor,
  type Pose,
  spriteGrid,
} from "./agent/engine.js";
export {
  type AgentReaction,
  addLiveAgent,
  agentReactionOf,
  playAgentReaction,
  REACTION_SECONDS,
  reactionPose,
  setGaze,
} from "./agent/live";
export { addLiveSticker, liveStickerCount } from "./agent/sticker-live";
export {
  drawSticker,
  STICKER_MOODS,
  STICKER_STILL_T,
  type StickerLook,
  type StickerMood,
  stickerSeed,
  WAVE_SECONDS,
} from "./agent/stickers";
export { BoundedMap } from "./bounded-map";
export {
  BRAIN_GRID,
  BRAIN_KINDS,
  BRAIN_STATES,
  type BrainAgentLook,
  drawBrain,
} from "./brain/portrait.js";
export {
  CAMERA_KINDS,
  CAMERA_REACTIONS,
  CAMERA_SCENES,
  type CameraKind,
  type CameraReaction,
  type CameraSceneMeta,
  cameraRoomIndex,
  cameraRooms,
  cameraSceneMeta,
  defaultCameraScenes,
  isCameraReaction,
  isCameraScene,
} from "./camera/catalog";
export { channelQuery, insertChannelRef } from "./channel-refs";
export {
  type AccessBase,
  AccessDialog,
  type AccessDialogLabels,
  type AccessDialogProps,
  type AccessLevel,
  type AccessSubject,
} from "./components/AccessDialog";
export { AgentCamera, type AgentCameraProps } from "./components/AgentCamera";
export {
  AGENT_ACCESSORIES,
  AGENT_COLORS,
  AGENT_EYES,
  type AgentAccessory,
  type AgentAppearance,
  type AgentColor,
  type AgentEyes,
  agentGradient,
  appearanceStyle,
  normalizeAppearance,
  randomAppearance,
} from "./components/AgentLook";
export { AgentSticker, type AgentStickerProps } from "./components/AgentSticker";
export { AppMark } from "./components/AppMark";
export { ApprovalCard, type ApprovalCardProps, type ApprovalStatus } from "./components/ApprovalCard";
export { AgentAura } from "./components/Aura";
export {
  type AgentState,
  Avatar,
  type AvatarKind,
  type AvatarProps,
  AvatarStack,
} from "./components/Avatar";
export {
  BRAIN_ICONS,
  BrainIcon,
  BrainLogo,
  BrainPortrait,
  type BrainPortraitKind,
  type BrainPortraitProps,
  type BrainPortraitState,
} from "./components/Brain";
export { BulkBar, type BulkBarProps, useSelection } from "./components/BulkBar";
export { BusyRow, Button, type ButtonProps, ButtonTint, type ButtonVariant, SwapLabel } from "./components/Button";
export {
  CallControls,
  type CallControlsProps,
  type CallControlsWords,
} from "./components/CallControls";
export { CallTile, CallTileNotice, type CallTileProps, type CallTileState } from "./components/CallTile";
export { CallTileSky } from "./components/CallTileSky";
export { CardHorizon, horizonCrest, horizonHeight, horizonTones } from "./components/CardHorizon";
export { type CardCut, CardMore, useCardCut } from "./components/CardMore";
export { Carousel, type CarouselProps, PictureCarousel, type PictureCarouselProps } from "./components/Carousel";
export { CHAT_GIF_MAX, ChatGif, type ChatGifProps } from "./components/ChatGif";
export {
  Checkbox,
  CheckboxPill,
  type CheckboxProps,
  Radio,
  RadioCard,
  RadioGroup,
  RadioPicture,
  Switch,
} from "./components/Checkbox";
export { Chip, ChipButton, type ChipProps, type ChipTone, CountBadge, CountChip } from "./components/Chip";
export { ChipField, type ChipFieldOption, type ChipFieldProps, type ChipFieldToken } from "./components/ChipField";
export { CloseButton, type CloseButtonProps } from "./components/CloseButton";
export { CodeInput, type CodeInputProps } from "./components/CodeInput";
export { codeAndBold } from "./components/CodeWords";
export { ColorDot, dotTone } from "./components/ColorDot";
export { ColorPicker, type ColorPickerLabels } from "./components/ColorPicker";
export { CommandPalette, filterPalette, type PaletteItem } from "./components/CommandPalette";
export {
  Composer,
  type ComposerCommand,
  type ComposerCommands,
  type ComposerFormatLabels,
  type ComposerMentions,
  type ComposerProps,
  ComposerStart,
  type ComposerSuggestion,
  type ComposerVoice,
  type ComposerWorking,
  linkQuery,
  mentionQuery,
} from "./components/Composer";
export { ComposerFile, type ComposerFileProps, ComposerFiles } from "./components/ComposerFile";
export {
  ComputerIcon,
  type ComputerKind,
  ComputerPortrait,
  type ComputerPortraitProps,
  type ComputerShape,
  type ComputerState,
  type PhoneKind,
  type PortraitKind,
} from "./components/Computer";
export { DatePicker, type DatePickerProps, monthGrid, parseYmd, ymd } from "./components/DatePicker";
export {
  DetailsDialog,
  type DetailsDialogPageLink,
  type DetailsDialogProps,
  DetailsSection,
} from "./components/DetailsDialog";
export {
  Dialog,
  DialogBody,
  DialogFooter,
  type DialogProps,
  DialogSearchList,
  type DialogSection,
  DialogSections,
  type DialogSize,
  useUnsavedInDialog,
} from "./components/Dialog";
export {
  Diff,
  type DiffBlock,
  type DiffKind,
  type DiffLine,
  diffBlocks,
  diffLines,
  diffWords,
} from "./components/Diff";
export { Disclosure } from "./components/Disclosure";
export {
  EMOJI_COLUMNS,
  EmojiPicker,
  type EmojiPickerLabels,
  EmojiPickerPopover,
  type PickerTab,
  readRecentEmoji,
  rememberEmoji,
} from "./components/EmojiPicker";
export {
  EventPill,
  EventPillAction,
  type EventPillActionProps,
  EventPillMore,
  type EventPillProps,
} from "./components/EventPill";
export { FactLine, type LineFact, type LineFactTone } from "./components/FactLine";
export { type Fact, FactStrip, type FactTone } from "./components/FactStrip";
export {
  AffixInput,
  Field,
  type FieldProps,
  FormActions,
  FormStack,
  Input,
  LimitLine,
  Locked,
  limitShown,
  overLimit,
  PickerHeading,
  SearchInput,
  Textarea,
  type TextLimit,
  useAutoGrow,
  useFieldControl,
  useLocked,
} from "./components/Field";
export { FillBar, type FillTone, LimitBar, type LimitSegment } from "./components/FillBar";
export {
  FILTER_SEARCH_AFTER,
  FilterBar,
  FilterChip,
  type FilterChipProps,
  type FilterOption,
} from "./components/FilterChip";
export { FilterMenu, type FilterMenuChip } from "./components/FilterMenu";
export { GroupHeading } from "./components/GroupHeading";
export { type Hosting, HostingScene, type Place, PlaceScene } from "./components/HostingScene";
export { HintLine, type HintLineProps, InfoHint, type InfoHintProps } from "./components/InfoHint";
export { InlineName, type InlineNameProps } from "./components/InlineName";
export { type Journey, JourneyScene } from "./components/JourneyScene";
export { isApple, Kbd, modKey, shortcut } from "./components/Kbd";
export { KitWords, type KitWordsValue, useKitWords } from "./components/KitWords";
export { Logo, LogoMark, type LogoProps } from "./components/Logo";
export {
  GifPicker,
  type GifPickerLabels,
  masonryColumns,
  type PickerAgent,
  type PickerGif,
  StickerPicker,
  type StickerPickerLabels,
  stickerMoodsFor,
} from "./components/MediaPicker";
export { Mention } from "./components/Mention";
export {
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
} from "./components/Menu";
export {
  DayDivider,
  Message,
  MessageBarTime,
  MessageBubbleEnd,
  type MessageLook,
  MessageLookContext,
  type MessageProps,
  MessageText,
  MessageTimeUnder,
  MessageVia,
} from "./components/Message";
export { stopPlayback } from "./components/media-playback";
export { NightGround } from "./components/NightGround";
export {
  type OptionLinkItem,
  OptionLinks,
  OptionList,
  type OptionListItem,
  type OptionListProps,
} from "./components/OptionList";
export { PageHeader, type PageHeaderProps } from "./components/PageHeader";
export { PictureTile } from "./components/PictureTile";
export { HandChip, HandFace, PixelHand } from "./components/PixelHand";
export {
  PixelDone,
  type PixelDoneProps,
  PixelFail,
  PixelStop,
  type PixelStopProps,
  pixelCell,
} from "./components/PixelMarks";
export { CalmHorizon, calmHorizonOptions, glowOptions, PixelSky, SkyGlow } from "./components/PixelSky";
export {
  ORBIT_RING,
  ORBIT_STEP_MS,
  orbitShades,
  PixelSpinner,
  type PixelSpinnerProps,
  type PixelSpinnerSize,
} from "./components/PixelSpinner";
export {
  limitOffers,
  type OfferAccount,
  PLAN_ALMOST,
  PLAN_CRITICAL,
  PLAN_TONE,
  type PlanLevel,
  PlanMeter,
  type PlanMeterText,
  type PlanMeterUsage,
  type PlanMeterWindow,
  type PlanState,
  planAgeShown,
  planAttention,
  planLevel,
  planLine,
  planState,
  planWindows,
  windowAmount,
} from "./components/PlanMeter";
export { Popover } from "./components/Popover";
export { type BadgePresence, PresenceBadge, type PresenceBadgeProps } from "./components/PresenceBadge";
export {
  ProviderLogo,
  type ProviderLogoProps,
  ProviderStack,
  type ProviderStackProps,
} from "./components/ProviderLogo";
export { QrCode } from "./components/QrCode";
export { RecordingMark, type RecordingMarkProps } from "./components/RecordingMark";
export {
  modeOf,
  monthlyKindOf,
  type RecurrenceLabels,
  type RecurrenceMode,
  RecurrencePicker,
  type RecurrencePickerProps,
} from "./components/RecurrencePicker";
export { ResizeHandle, type ResizeHandleProps } from "./components/ResizeHandle";
export { KindMark, RoleMark } from "./components/RoleMark";
export {
  BrowserMark,
  type BrowserPixelKind,
  BrowserStrip,
  CriteriaPixels,
  type MonthDay,
  MonthRuns,
  PlanStrip,
  type PlanStripCell,
  planCellPixel,
  RunMark,
  type RunPixel,
  type RunPixelStatus,
  SkyStrip,
  STRIP_CELL,
} from "./components/RunPixels";
export { SavedNote } from "./components/SavedNote";
export { ScrollArea, type ScrollAreaProps } from "./components/ScrollArea";
export { AgentSearching } from "./components/SearchPixels";
export { SearchSelect, type SearchSelectLabels, type SearchSelectProps } from "./components/SearchSelect";
export {
  SearchSuggest,
  type SearchSuggestLabels,
  type SearchSuggestOption,
  type SearchSuggestProps,
} from "./components/SearchSuggest";
export { Segmented, type SegmentedOption } from "./components/Segmented";
export { ChosenValue, Select, type SelectOption, type SelectProps } from "./components/Select";
export {
  Section,
  SettingNote,
  SettingRow,
  type SettingRowProps,
  SettingRows,
} from "./components/Settings";
export { SettingsPath } from "./components/SettingsPath";
export {
  Refreshing,
  SKELETON_DELAY_MS,
  Skeleton,
  SkeletonCard,
  SkeletonConversation,
  SkeletonConversationRows,
  SkeletonGroup,
  SkeletonList,
  SkeletonMessage,
  type SkeletonProps,
  SkeletonRow,
  Spinner,
  skeletonOnScreen,
  useDelayed,
} from "./components/Skeleton";
export { Fill, type LayoutGap, Row, Stack } from "./components/Stack";
export { StepTrack, type StepTrackState, type StepTrackStep } from "./components/StepTrack";
export {
  Alert,
  Card,
  CardFooter,
  CardHeader,
  EmptyState,
  type EmptyStateProps,
  List,
  ListRow,
  type ListRowProps,
  MediaRowButton,
  type MediaRowButtonProps,
  Meter,
  Notice,
  OptionCard,
  Steps,
} from "./components/Surfaces";
export { type TabItem, TabPanel, Tabs, type TabsMore } from "./components/Tabs";
export { normalizeTime, TimeSelect, type TimeSelectProps, timeOptions } from "./components/TimeSelect";
export { TimezoneSelect, type TimezoneSelectLabels, type TimezoneSelectProps } from "./components/TimezoneSelect";
export { TIP_HOLD_MS, Tip, type TipProps } from "./components/Tip";
export { Token, TokenList, type TokenProps } from "./components/Token";
export {
  ToolBlock,
  type ToolBlockHead,
  type ToolBlockItem,
  type ToolBlockLine,
  type ToolBlockState,
  ToolLink,
} from "./components/ToolBlock";
export {
  FilterToggle,
  type FilterToggleProps,
  SearchField,
  type SearchFieldProps,
  Toolbar,
} from "./components/Toolbar";
export {
  HappyAgent,
  TOOL_LEVEL_ORDER,
  ToolLevelBar,
  type ToolLevelKind,
  ToolLevelStrip,
  ToolLevelSwatch,
  toolLevelTones,
} from "./components/ToolPixels";
export { type UsageDay, type UsageDayPart, UsageDays, UsageSwatch } from "./components/UsageDays";
export { VideoPlayer, type VideoPlayerLabels, type VideoPlayerProps } from "./components/VideoPlayer";
export {
  VoiceConnection,
  type VoiceConnectionProps,
  type VoiceConnectionState,
  type VoiceDevice,
  VoiceLevel,
  VoiceToggle,
  type VoiceToggleProps,
} from "./components/VoicePanel";
export {
  stopVoicePlayback,
  VoicePlayer,
  type VoicePlayerLabels,
  type VoicePlayerProps,
} from "./components/VoicePlayer";
export {
  recordingVoice,
  type VoiceNotice,
  type VoiceTake,
  voiceRecordingSupported,
} from "./components/voice-recorder";
export { WindowButtons, type WindowButtonsProps, type WindowButtonsWords } from "./components/WindowButtons";
export { Reaction, Reactions } from "./components/Work";
export { WorkLine, WorkLineAction, type WorkLineTone, WorkPlan } from "./components/WorkLine";
export {
  COMPUTER_GRID,
  COMPUTER_KINDS,
  COMPUTER_SHAPES,
  COMPUTER_STATES,
  drawComputer,
  PHONE_KINDS,
} from "./computer/portrait.js";
export { cx } from "./cx";
export {
  composes,
  focusAtEnd,
  focusIdle,
  hoverPointer,
  mayTakeFocus,
  movesByKeys,
  OPEN_LAYER,
  onScreenKeyboard,
  onScreenNow,
  scrollerOf,
  trackInput,
  typingInField,
} from "./device";
export {
  EMOJI_CATEGORIES,
  EMOJIS,
  type EmojiCategoryId,
  type EmojiEntry,
  emojiEntry,
  searchEmoji,
} from "./emoji-data";
export { placeList } from "./floating";
export {
  applyFormat,
  codeBlock,
  FORMAT_KINDS,
  type FormatKind,
  formatShortcut,
  formatShortcutHint,
  insertText,
  linkSelection,
  pasteLink,
  prefixLines,
  type TextEdit,
  wrapSelection,
} from "./format";
export { useCentreCurrent } from "./hooks/useCentreCurrent";
export { DarkSurface, useDarkTheme } from "./hooks/useDarkTheme";
export { DAWN_MS, useDawn } from "./hooks/useDawn";
export { useDragScroll } from "./hooks/useDragScroll";
export {
  HOVER_CLOSE_MS,
  HOVER_SWITCH_MS,
  type HoverCard,
  type HoverCardOpen,
  useHoverCard,
} from "./hooks/useHoverCard";
export { HOVERLESS, matchesNow, PHONE_QUERY, TOUCH, useMatchMedia, useSideWithRoom } from "./hooks/useMatchMedia";
export { useNearScreen, watchNear } from "./hooks/useNearScreen";
export { useNow } from "./hooks/useNow";
export { useScrollEdges } from "./hooks/useScrollEdges";
export { type ScrollSides, useScrollSides } from "./hooks/useScrollSides";
export { Icon, type IconName, type IconProps, iconNames, icons } from "./icons/Icon";
export { arriveAfter, crossFade, glideHeight, MorphRoom, scrollMotion, useMorph } from "./motion";
export { driveFolder, initialsOf, isIdHandle, mailLocalPart } from "./names";
export {
  BGS as PERSON_BACKGROUNDS,
  CATALOG as PERSON_CATALOG,
  cleanRecipe,
  cropFor as personCropFor,
  DEFAULT as PERSON_DEFAULT,
  decodeRecipe,
  encodeRecipe,
  FIELDS as PERSON_FIELDS,
  type PersonBuild,
  type PersonField,
  type PersonRecipe,
  PORTRAIT_MARK,
  randomPerson,
  recipeOfUrl,
  renderPerson,
  rng as seededRandom,
  swatchOf as personSwatchOf,
} from "./person/engine.js";
export { PersonPortrait } from "./person/PersonPortrait";
export { pointIn } from "./rect";
export {
  BUSINESS_DAYS,
  nextOccurrences,
  type RecurrenceFreq,
  type RecurrenceRule,
  ruleFor,
  WEEKDAYS,
  type Weekday,
  weekdayOf,
  weekdayOfYmd,
  weekdayPosition,
  zonedInstant,
} from "./recurrence";
export { fold, matchesWords } from "./search";
export {
  IDLE_MS,
  lastInputAt,
  onSight,
  outOfSight,
  type Sight,
  setWindowSeen,
  sight,
  watchSight,
} from "./sight";
export { workspaceSky } from "./sky/accent";
export { pixelBurst, pixelVeil } from "./sky/burst";
export { ditherCells, ditherSvg, ditherTones, ditherUrl } from "./sky/dither";
export {
  bootSky,
  drawSprite,
  holdSkies,
  prefersReducedMotion,
  redrawSkies,
  SKY_FRAME_MS,
  type SkyBlob,
  type SkyFrame,
  type SkyOptions,
  SPRITE,
  skiesHeld,
  startSky,
} from "./sky/engine";
export { FORMING_LOOP_S, formingField } from "./sky/forming";
export { bayerAt } from "./sky/math";
export { agentNight, type NightMode, type NightState, nightTones } from "./sky/night";
export { teamGround, teamSky } from "./sky/team";
export {
  agentTones,
  callTones,
  EYE,
  glowTones,
  mix,
  parseColor,
  pixelOf,
  SKY_TONES,
  softTones,
  spriteTone,
  TEAM_NIGHT,
} from "./sky/tones";
export {
  cloudAt,
  HEADER_AREA,
  headerField,
  isDarkSurface,
  type SkyArea,
  type SkyHour,
  skyHourOf,
  starAt,
  workspaceInk,
  workspaceTones,
} from "./sky/workspace";
export {
  ACCENT_ATTR,
  onThemeChange,
  PAINT_ATTRS,
  switchTheme,
  THEME_SWITCHING_ATTR,
  type Theme,
} from "./theme";
export {
  allZones,
  cityOf,
  FALLBACK_ZONES,
  filterZones,
  offsetLabel,
  offsetMinutes,
  parseOffsetQuery,
  regionOf,
  type ZoneOption,
  type ZoneRegion,
  zoneOption,
  zoneOptions,
} from "./timezones";
export { installTitleTips, TITLE_TIP_GRACE_MS, TITLE_TIP_ID, TITLE_TIP_OPEN_MS } from "./title-tips";
export type { DroppedFolder } from "./transfer";
export { dragsFiles, folderFiles, MAX_FOLDER_FILES, pastedFiles, takeDrop, transferFiles } from "./transfer";
export {
  ChartTip,
  type ChartTipAt,
  DitherLine,
  fillEnds,
  lineAreaClip,
  paintCells,
  paintLineArea,
  useChartCursor,
  useElementSize,
  useElementWidth,
} from "./widgets/ChartPieces";
export { CustomBody, CustomButtons, type CustomHandlers } from "./widgets/CustomBody";
export { formatWidgetNumber, formatWithUnit, seriesTip, useCountUp, widgetDigits } from "./widgets/format";
export { GROUND_STEP_MS, GROUND_STEPS, groundMask, useGroundDither } from "./widgets/ground";
export { WidgetLookPicker } from "./widgets/LookPicker";
export { ditherTile, WIDGET_CELL, type WidgetColor, widgetTileVars, widgetTones } from "./widgets/tiles";
export { BuildingDither, WidgetBody, type WidgetBodyProps, type WidgetWords } from "./widgets/WidgetBody";
export {
  type CardBoardLabels,
  WidgetBleed,
  WidgetCard,
  type WidgetCardProps,
  type WidgetOrganize,
} from "./widgets/WidgetCard";
export { WidgetGlyph, WidgetSizeGlyph } from "./widgets/WidgetGlyph";
export { useWindowLook, type WindowLook } from "./window-look";
