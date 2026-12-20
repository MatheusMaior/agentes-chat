/** The setup and the installer served by the computer agree on the names accepted by --requirements. */
export const REQUIREMENTS = ["browser", "desktop", "claude", "codex", "tools", "desktop-use"] as const;
export type Requirement = (typeof REQUIREMENTS)[number];

/** The wizard and server ship separately. Older scripts reject a list containing even one unknown group. */
export const TOOLS_SUPPORT = "# Supports --requirements tools,desktop-use";

/** A command and the Debian/Ubuntu package that provides it. The runner checks these same commands at startup. */
export const DESKTOP_PROGRAMS = [
  ["Xtigervnc", "tigervnc-standalone-server"],
  ["xauth", "xauth"],
  ["dbus-launch", "dbus-x11"],
  ["xfce4-session", "xfce4-session"],
  ["xfwm4", "xfwm4"],
  ["xfce4-panel", "xfce4-panel"],
  ["xfdesktop", "xfdesktop4"],
  ["xfsettingsd", "xfce4-settings"],
  ["thunar", "thunar"],
  ["xfce4-terminal", "xfce4-terminal"],
] as const;

/** Debian and Ubuntu install these without recommends to avoid adding a screen locker. */
export const DESKTOP_APT_PACKAGES = [
  ...DESKTOP_PROGRAMS.map(([, pkg]) => pkg),
  "adwaita-icon-theme",
  "elementary-xfce-icon-theme",
  "fonts-noto-core",
] as const;

/** Older installers also print this when the runner falls back to Node or a Bun without Bun.Terminal. */
export const NO_TERMINAL = "agents get no screens and no terminal on this computer";

/** Cloning repositories, searching files and the two interpreters offered by run_code. */
export const CODE_PROGRAMS = [
  ["git", "git"],
  ["rg", "ripgrep"],
  ["python3", "python3"],
  ["node", "nodejs"],
] as const;

/** An agent driving its own apps needs an isolated user in addition to the screen (ADR 0062). */
export const DESKTOP_USE_PROGRAMS: readonly string[] = ["python3", "xdotool", "scrot"];
export const DESKTOP_USE_PACKAGES = [
  "python3",
  "python3-gi",
  "python3-xlib",
  "xdotool",
  "scrot",
  "at-spi2-core",
] as const;

/** --requirements tried the whole list but some programs are still missing. The runner can connect in the meantime. */
export const REQUIREMENTS_INCOMPLETE = 3;
export const MISSING_PROGRAMS = "Still missing for the agents:";
