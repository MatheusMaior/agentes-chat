# 0323. Connect Maestri Wire through a paired computer

- Status: Proposed
- Date: 2026-12-20
- Extends [0320](0320-connected-coding.md), [0099](0099-connector-accounts.md) and [0210](0210-outbound-allow-lists.md)

## Context

[Maestri Wire](https://www.themaestri.app/en/docs/wire) is a beta HTTPS protocol for controlling
a Maestri host. A host can be private to a computer or its tailnet. The Cloud API cannot resolve a
person's private DNS names. A connection must work from web and phone without exposing the host
or giving an agent free access to a computer's network.

## Decision

The [coding app catalog](../../packages/providers/src/coding.ts) distinguishes three ways to identify a
destination. A workspace MCP app such as T3 Code uses its existing connector ID. A direct app such as
Orca uses the computer ID and reports its installation through the platform's toolchain name. An app
that pairs separately with a runner uses a connection ID. Agent preferences and tasks continue to store
the app and its target ID. Clearing a preference leaves the connection available to authorized users.

Computer apps use `connector_connections` alongside the services in [ADR 0099](0099-connector-accounts.md).
For a paired app, `machine_id` references a computer in the same organization, `connector` is
`machine:<app>` and `auth_type` is `machine`. The row has an owner, an empty server URL and no server
credential. Its reserved tool prefix never grants access to tools. Only the runner can open the session.
The app uses the computer's sharing rules on each request, even for an agent created after pairing.

A service keeps one active connection per owner. A computer can have one active pairing per app.
A person can use the same app on several computers. Disconnecting revokes the connection and clears
only preferences for that pairing. Leaving the workspace also revokes it. Pairing again creates a fresh
ID so an earlier task cannot silently switch to another host.

The [adapter registry](../../packages/engine/src/coding/registry.ts) associates each app with its
session operations, project guidance and optional capabilities. A paired app supplies a minimum
runner protocol and its own credential exchange and cleanup through
[`machinePairing`](../../packages/engine/src/connectors/machine.ts). The engine handles access checks,
discovery, persistence and revocation. The server registers each setup form with a strict input schema.
The form and runner protocol can differ between apps. An agent never receives a pairing operation.

### Maestri Wire

Use the existing computer transport with a typed Maestri operation (runner protocol 121). Pairing and
removal are personal actions. Only the computer's owner with permission to pair computers can set up
Wire. Agent operations have a separate agent scope and follow the computer's durable sharing rule,
command access, workspace execution policy and agent grants. They cannot choose an address, an HTTP
route or a terminal command. No change to the server's outbound network policy is required.

The runner connects to loopback by default, or to an explicit Tailscale IPv4 address with a security
key supplied by the owner. A TLS probe reads the self-signed certificate and sends no HTTP data.
The runner verifies the signature, validity period and pinned public key. Only a first pairing on
loopback may learn the key. Each HTTP connection validates TLS using that certificate as its trust
anchor and requires an exact leaf match before sending any headers. A one-time code
is sealed when a different server replica holds the device socket. The Wire token stays in the runner's
private home, outside agent folders. A network failure allows a later read without replaying a write.

Use the selected unlocked workspace and a supported coding preset to create a dedicated floor and
terminal for each new request. The runner asks for Git isolation. A plain floor may share the working
directory. Wire can report an idle chat before the agent starts. Require `terminalProcesses` and
wait for the selected CLI to appear with the same process ID in two consecutive snapshots of the
new terminal. Check that ID again before sending a follow-up or stopping the process. The task also
pins its workspace, floor, terminal, conversation and prompt. Only the canonical answer to that
prompt can update the thread. Raw terminal output, previews of other sessions and
account details stay on the computer. Permission prompts stay in Maestri. The connector never asks
for screen control or sends raw keystrokes.

## Consequences

Wire targets the terminal's selected conversation. Check its identity before a follow-up and after
delivery. The checks and the HTTP send are separate operations. A local conversation switch or
process exit can still happen between them. A lost
acknowledgement requires verification. Never retry a prompt automatically. Stopping an active task ends
its dedicated terminal process. Disconnecting the computer leaves remote work and files alone. When
the computer is offline, remove the device in Maestri to revoke its token immediately.
