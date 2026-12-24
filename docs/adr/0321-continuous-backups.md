# 0321. Continuous backups with WAL-G and a basic_archive spool

- Status: Accepted
- Date: 2026-12-19
- Amends: the backup service of `docker-compose.yml` (`deploy/backup`)

## Context

The backup service takes a `pg_dump` a day (or every few hours) to an S3-compatible bucket. A dump is the whole
database each time: on a large database it reads every row for hours, holds an `AccessShareLock` on every table
while it runs (a migration that changes a table waits for it), and still loses everything written since the last
dump. The industry standard for Postgres is continuous WAL archiving plus a periodic base backup, which restores to
any moment (point-in-time recovery) and reads the database in full once a day.

## Decision

`BACKUP_MODE=pitr` in the same backup service and image, with WAL-G (Apache-2.0, built from its pinned source
release with a checksum, `deploy/backup/NOTICE`). `BACKUP_MODE=dump` stays the default, so an existing install
changes nothing until its owner opts in.

- **WAL path.** With `POSTGRES_ARCHIVE_MODE=on` (default off), Postgres archives each WAL segment with the contrib
  module `basic_archive` (shipped in the official images) into a local `walspool` volume: fsync and an atomic
  rename, so a crash never leaves a half segment marked archived. `archive_timeout = 60` closes a quiet segment at
  least once a minute. The backup service pushes every whole spooled file with `wal-g wal-push` and deletes it only
  after the push succeeded. Postgres needs no WAL-G, no bucket key and no encryption key.
- **Base backups.** Once a day at `BACKUP_BASE_HOUR` (UTC), `wal-g backup-push` reads the data directory from a
  read-only mount, as the postgres service's uid, rate-limited by `BACKUP_DISK_RATE_LIMIT`. It takes no table lock:
  a migration never waits for it. Retention keeps the bases of `BACKUP_RETENTION_DAYS` (7) days plus one, and the
  WAL they need (`delete retain FULL`, then `delete garbage`).
- **Encryption.** `BACKUP_PGP_PUBLIC_KEY`, an OpenPGP public key: everything is encrypted to it before it leaves
  the server, which never holds the private key. A restore takes the private key on stdin for that run.
- **Status.** The service writes `backup-status.json` in the spool (newest base, newest pushed WAL, last errors,
  spool size) for monitors and `backup.sh status`.
- **Restore.** `backup.sh restore --latest | --time T | --name POINT` (with the postgres service stopped and the
  data volume mounted read-write) moves the old files aside in the same volume, fetches the newest base that ends
  before the target, and replays WAL with the image's own postgres on no port until the target, then promotes and
  stops it. What it writes after the target (the new timeline's history first) goes to the spool and the bucket,
  so a later restore follows the new timeline.
- **Archiving needs a consumer.** `POSTGRES_ARCHIVE_MODE` is off by default because a spool nothing empties fills
  the disk; `BACKUP_MODE=pitr` refuses to run with archiving off, and dump mode warns when it is on.

## Alternatives

- **pgBackRest**: as complete, but its encryption is a passphrase the pushing server holds, so a leaked server reads
  every backup. WAL-G's public-key mode keeps the property `BACKUP_AGE_RECIPIENT` gives dumps today.
- **`wal-g wal-receive`** (streaming through a replication slot, no restart): thinly documented, and a slot left
  behind holds WAL forever. `archive_library` is the path most installations run.
- **WAL-G inside the Postgres container** (`archive_command = 'wal-g wal-push %p'`): needs a Postgres image of our
  own and puts the bucket key in the database container.
- **Barman**: wants a server of its own.

## Consequences

- The postgres service's `command`, `entrypoint` (it creates the spool for Postgres's uid) and volumes change: an
  upgrade that brings this compose file recreates the postgres container once. Turning archiving on or off restarts
  it once more.
- The backup service runs as uid 999 (the pgvector Debian image's postgres) and mounts the data volume read-only.
- Postgres on another host (managed or external) has no data directory to mount: dump mode stays for it.
