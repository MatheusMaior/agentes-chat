# 0311. Choosing access when installing on this computer

- Status: Proposed
- Date: 2026-12-18
- Amends [0265](0265-desktop-one-window.md) §§3–4 for local setup in the desktop app

## Context

A connected Tailscale selected access from other devices and skipped its confirmation. Connecting it while setup
waited could start installation. With only this computer selected, the same “Continue” button started installation
despite the step count promising another screen. An address that pointed to another server offered the same
next action as a temporary network failure.

## Decision

- Ask for the owner and where the server will be used on one screen. A fresh installation starts with this computer
  alone. An existing installation keeps its access choice, method and usage preference. Explain the data folder,
  startup at login, what quitting does and the permissions agents use.
- Name the action that starts installation. Choosing other devices opens the access screen even when Tailscale
  is connected. Detection updates the available action. Only confirmation starts setup with access enabled.
  The person can still install locally from that screen.
- On a fresh installation, keep the optional programs step from [0265](0265-desktop-one-window.md) §3 after the
  access choice. Back returns to the form or access screen with the previous answers. Retrying server setup
  uses the confirmed access choice and skips the program check.
- Use the card's footer for the next action, including opening Tailscale or approving HTTPS. During setup, show
  progress and allow cancellation. Keep the information already entered when returning to a choice.
- If access fails after installation, say that the server runs locally. Offer to correct an address that leads to
  another server, or to retry a temporary failure. Retry access alone. Offer the phone's one-time sign-in code
  only after access succeeds. Label the server address separately for copying.

## Consequences

A local installation needs one form. Using an already connected Tailscale takes a confirmation. Server discovery,
the terminal and Docker installers, the saved server format and network mechanisms stay as defined in ADR 0265.
The change starts inside Run here. The welcome screen, Cloud sign-in and access settings keep their existing flows.
