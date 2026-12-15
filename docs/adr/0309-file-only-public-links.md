# 0309. One Drive file per public link

- Status: Proposed
- Date: 2026-12-14
- Amends [0302](0302-public-drive-access.md) and the selection rules of [0300](0300-temporary-drive-links.md)

## Context

A missing target used to publish the shared Drive. An administrator could also publish a folder after
reviewing only a file count. Access inside the workspace gives little indication of which files people
intended to send outside it.

## Decision

Each public link covers one explicitly chosen file and its reviewed version. The sharing control lives
on that file. The app API requires `artifactId` and the agent tool requires `file_id`. A folder or the
Drive itself is invalid for everyone, including administrators. The agent still needs the requester's
one-time approval. Internal workspace access and the lifetime choices in ADR 0302 stay unchanged.

The upgrade revokes existing Drive and folder links, including those without expiration. Every public
read and renewal also checks the stored target, so a collection left by an older server is unavailable
even if it contains only one item. The viewer receives a single file with an empty path. Existing file
links, their saved versions and pending approvals for individual files retain their original meaning.

## Consequences

Sharing several files publicly requires a separate decision for each one. Revoking a collection removes
its saved references. The original files and copies already downloaded remain with their holders.
