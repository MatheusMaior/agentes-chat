#!/bin/sh
# The `backup` service of docker-compose.yml, to an S3-compatible bucket, in one of two modes:
#   BACKUP_MODE=dump (the default): every day at 03:00 UTC (or every BACKUP_INTERVAL_HOURS hours from then, or at
#     each UTC hour of BACKUP_HOURS, such as 2,8), a pg_dump of the database, deleting dumps older than
#     BACKUP_RETENTION_DAYS (14 by default). With
#     BACKUP_AGE_RECIPIENT set, an age public key, the dump is encrypted to it before it leaves the server.
#   BACKUP_MODE=pitr: continuous backups with WAL-G, for a restore to any moment of the last
#     BACKUP_RETENTION_DAYS (7 by default). Postgres archives each WAL segment into the spool volume
#     (POSTGRES_ARCHIVE_MODE=on); this service pushes every spooled segment to the bucket and deletes it once
#     the push succeeded, and takes a base backup a day at BACKUP_BASE_HOUR (03 UTC by default) from a
#     read-only mount of the data directory, read at BACKUP_DISK_RATE_LIMIT MiB/s at most (120). With
#     BACKUP_PGP_PUBLIC_KEY set, an armored OpenPGP public key, everything is encrypted to it first.
# Either way the bucket alone is not enough to read a backup made with a key, and the server holds no
# private key. Settings and the restore: https://agentes.chat/docs/install-on-a-server#backups
#   backup.sh             the schedule (what the service runs)
#   backup.sh now         one dump, right away
#   backup.sh list        the dumps in the bucket (pitr: the base backups)
#   backup.sh fetch NAME  one dump, to stdout
#   backup.sh base        pitr: one base backup, right away, then the retention
#   backup.sh status      pitr: the service's status file (newest base backup, newest pushed WAL, spool size)
#   backup.sh verify      pitr: WAL-G's check that the bucket's WAL has no gap
#   backup.sh restore [--latest | --time 2026-12-18T14:05:00Z | --name POINT] [--base NAME]
#                         pitr: a base backup and its WAL into the emptied data directory, replayed to that
#                         moment (UTC), restore point (pg_create_restore_point) or the newest WAL, with the
#                         postgres service stopped and the data directory mounted read-write; with
#                         BACKUP_PGP_PUBLIC_KEY set, the private key comes in on stdin
set -eu

if [ -z "${S3_BACKUP_BUCKET:-}" ]; then
  echo "backup: off, S3_BACKUP_BUCKET is not set (https://agentes.chat/docs/install-on-a-server#backups)" >&2
  # The service idles instead of exiting, which restart: unless-stopped would turn into a loop.
  [ "$#" -gt 0 ] || exec sleep infinity
  exit 1
fi

mode=${BACKUP_MODE:-dump}
case $mode in
  dump | pitr) ;;
  *)
    echo "backup: BACKUP_MODE=${mode} is neither dump nor pitr" >&2
    [ "$#" -gt 0 ] || exec sleep infinity
    exit 2
    ;;
esac
spool=${BACKUP_WAL_SPOOL:-/wal-spool}
status_file="${spool}/backup-status.json"
# This container's own notes for the status file: written by the WAL pusher and the base backups apart.
notes=/tmp/backup-state
mkdir -p "$notes"

# rclone set up from the environment alone: no config file, and no secret on a command line.
export RCLONE_CONFIG=/dev/null
export RCLONE_S3_PROVIDER="${S3_PROVIDER:-Cloudflare}"
export RCLONE_S3_ENDPOINT="${S3_ENDPOINT:-}"
export RCLONE_S3_REGION="${S3_REGION:-auto}"
export RCLONE_S3_ACCESS_KEY_ID="${S3_ACCESS_KEY_ID:-}"
export RCLONE_S3_SECRET_ACCESS_KEY="${S3_SECRET_ACCESS_KEY:-}"
# A key limited to one bucket can't list or create buckets.
export RCLONE_S3_NO_CHECK_BUCKET=true
bucket=":s3:${S3_BACKUP_BUCKET}"

# WAL-G from the same settings, under pitr/ in the bucket (beside the dumps, which stay at its top).
export WALG_S3_PREFIX="s3://${S3_BACKUP_BUCKET}/pitr"
if [ -n "${S3_ENDPOINT:-}" ]; then export AWS_ENDPOINT="$S3_ENDPOINT"; fi
export AWS_REGION="${S3_REGION:-auto}"
export AWS_ACCESS_KEY_ID="${S3_ACCESS_KEY_ID:-}"
export AWS_SECRET_ACCESS_KEY="${S3_SECRET_ACCESS_KEY:-}"
# Virtual-hosted names need DNS for each bucket, which R2, MinIO and a store on the compose network don't have; and
# the AWS SDK's default checksums on every request (aws-chunked uploads) are beyond what many of them accept.
if [ "${S3_PROVIDER:-}" != AWS ]; then
  export AWS_S3_FORCE_PATH_STYLE=true
  export AWS_REQUEST_CHECKSUM_CALCULATION=WHEN_REQUIRED AWS_RESPONSE_CHECKSUM_VALIDATION=WHEN_REQUIRED
fi
export WALG_COMPRESSION_METHOD=zstd
if [ -n "${BACKUP_PGP_PUBLIC_KEY:-}" ]; then
  # Armored, on several lines or on one with literal \n between them (the form an .env line holds).
  # Written whole and renamed: the pusher's parallel steps each write it while others read it.
  printf '%s\n' "$BACKUP_PGP_PUBLIC_KEY" | awk '{ gsub(/\\n/, "\n"); print }' >"${notes}/public.asc.$$"
  mv "${notes}/public.asc.$$" "${notes}/public.asc"
  export WALG_PGP_KEY_PATH="${notes}/public.asc"
fi

# WAL-G connects with libpq's variables; the service has DATABASE_URL (postgres://user:password@host:port/db).
if [ -z "${PGHOST:-}" ] && [ -n "${DATABASE_URL:-}" ]; then
  rest=${DATABASE_URL#*://}
  credentials=${rest%@*}
  rest=${rest##*@}
  hostport=${rest%%/*}
  database=${rest#*/}
  export PGUSER="${credentials%%:*}" PGPASSWORD="${credentials#*:}" PGHOST="${hostport%:*}"
  export PGDATABASE="${database%%\?*}"
  case $hostport in *:*) export PGPORT="${hostport##*:}" ;; esac
fi

# This service's dumps only, at the top of the bucket: anything else there is left alone. Both names
# count, encrypted (.dump.age) or not, so a bucket that switches encryption keeps its retention.
dumps() {
  rclone "$@" --max-depth 1 --include 'agentes-*.dump' --include 'agentes-*.dump.age' "$bucket"
}

# The database's archive_mode: on (or always) when Postgres copies each WAL segment into the spool.
archive_mode() {
  { [ -n "${DATABASE_URL:-}" ] && psql "$DATABASE_URL" -tAc 'show archive_mode' 2>/dev/null; } || echo unknown
}

# pitr needs both halves: Postgres archiving into the spool, and the spool mounted here.
pitr_ready() {
  if [ ! -d "$spool" ] || [ ! -w "$spool" ]; then
    echo "backup: BACKUP_MODE=pitr needs the walspool volume at ${spool}, as docker-compose.yml mounts it" >&2
    return 1
  fi
  case $(archive_mode) in
    on | always) return 0 ;;
  esac
  echo "backup: BACKUP_MODE=pitr needs WAL archiving: set POSTGRES_ARCHIVE_MODE=on in .env and run" \
    "docker compose up -d (it restarts Postgres once)" >&2
  return 1
}

# The newest complete base backup, as "name finish-time", or nothing.
newest_base() {
  wal-g backup-list --json 2>/dev/null |
    jq -r 'if type == "array" and length > 0 then max_by(.time) | "\(.backup_name) \(.time)" else empty end' \
      2>/dev/null || true
}

# An ISO time from WAL-G (fractions, Z or +00:00) as seconds since the epoch.
epoch_of() {
  jq -rn --arg t "$1" '$t | sub("\\.[0-9]+"; "") | sub("\\+00:00$"; "Z") | fromdateiso8601'
}

note() { printf '%s' "$2" >"${notes}/$1.$$" && mv "${notes}/$1.$$" "${notes}/$1"; }
noted() { cat "${notes}/$1" 2>/dev/null || true; }

# The status file, for whoever watches the backups (the app's operator, a monitor, `backup.sh status`):
# rewritten whole, so a reader never sees half of it.
write_status() {
  [ -d "$spool" ] && [ -w "$spool" ] || return 0
  files=$(find "$spool" -maxdepth 1 -type f -name '[0-9A-F]*' | wc -l)
  kib=$(du -sk "$spool" | cut -f1)
  jq -n --arg mode "$mode" --arg now "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
    --arg base "$(noted base_name)" --arg base_at "$(noted base_at)" \
    --arg base_error "$(noted base_error)" --arg base_error_at "$(noted base_error_at)" \
    --arg wal "$(noted wal_name)" --arg wal_at "$(noted wal_at)" \
    --arg wal_error "$(noted wal_error)" --arg wal_error_at "$(noted wal_error_at)" \
    --argjson files "$files" --argjson kib "$kib" \
    '{mode: $mode, updated_at: $now, last_base_backup: $base, last_base_backup_at: $base_at,
      last_base_error: $base_error, last_base_error_at: $base_error_at, last_wal_pushed: $wal,
      last_wal_pushed_at: $wal_at, last_wal_error: $wal_error, last_wal_error_at: $wal_error_at,
      spool_files: $files, spool_bytes: ($kib * 1024)} | with_entries(select(.value != ""))' >"${status_file}.$$"
  mv "${status_file}.$$" "$status_file"
}

# The WAL pusher: oldest spooled segments first, a few at a time, each deleted once WAL-G pushed it. Postgres
# writes a segment under a temporary name and renames it when complete, so a segment's own name (hex, like
# 000000010000000A000000FE, and .history, .backup and .partial files) means a whole file.
push_wal_forever() {
  jobs=${BACKUP_WAL_PUSH_JOBS:-4}
  while :; do
    batch=$(find "$spool" -maxdepth 1 -type f -name '[0-9A-F]*' | sort | head -n "$jobs")
    if [ -z "$batch" ]; then
      write_status
      sleep 5 &
      wait $!
      continue
    fi
    pids=""
    for file in $batch; do
      "$0" wal-push "$file" &
      pids="$pids $!"
    done
    failed=""
    for pid in $pids; do
      wait "$pid" || failed=1
    done
    if [ -n "$failed" ]; then
      write_status
      # The bucket is unreachable or refusing: the segments wait in the spool, and Postgres keeps archiving.
      sleep 30 &
      wait $!
    fi
  done
}

base_schedule() {
  hour=${BACKUP_BASE_HOUR:-3}
  hour=${hour#0}
  case $hour in
    '') hour=0 ;;
    *[!0-9]*) hour=99 ;;
  esac
  if [ "$hour" -gt 23 ]; then
    echo "backup: BACKUP_BASE_HOUR=${BACKUP_BASE_HOUR} is not an hour from 00 to 23, so 03 UTC" >&2
    hour=3
  fi
  # A base backup at start unless the newest is younger than a day plus 2 hours: without one, the WAL
  # pushed since can't be restored. A listing that fails counts as none.
  newest=$(newest_base)
  if [ -n "$newest" ]; then
    note base_name "${newest%% *}"
    note base_at "${newest#* }"
  fi
  if [ -z "$newest" ] || [ $(($(date -u +%s) - $(epoch_of "${newest#* }"))) -gt $((26 * 3600)) ]; then
    "$0" base || echo "backup: base backup failed, next try at the next scheduled one" >&2
  fi
  while :; do
    now=$(date -u +%s)
    sleep $((86400 - (now - hour * 3600) % 86400)) &
    wait $!
    "$0" base || echo "backup: base backup failed, next try at the next scheduled one" >&2
  done
}

case "${1:-}" in
  now)
    stamp=$(date -u +%Y%m%d-%H%M%S)
    dump=/tmp/agentes.dump
    name="agentes-${stamp}.dump"
    if [ -n "${BACKUP_AGE_RECIPIENT:-}" ]; then
      name="${name}.age"
    fi
    echo "backup: dumping the database to ${name}"
    pg_dump --format=custom --no-unlogged-table-data --file="$dump" "$DATABASE_URL"
    if [ -n "${BACKUP_AGE_RECIPIENT:-}" ]; then
      # Only the public key sits on this server: the dump is readable where the private key is, not here.
      age --encrypt --recipient "$BACKUP_AGE_RECIPIENT" <"$dump" >"${dump}.age"
      rm "$dump"
      dump="${dump}.age"
    fi
    # rclone fails unless the uploaded object's size and checksum match the file. Over 200 MiB the dump goes
    # up in parts, each one write request, which stores bill or count against a free allowance: 32 MiB
    # parts make about six times fewer than rclone's 5 MiB.
    rclone copyto --s3-chunk-size "${BACKUP_PART_SIZE:-32M}" "$dump" "${bucket}/${name}"
    rm "$dump"
    dumps delete --min-age "${BACKUP_RETENTION_DAYS:-14}d"
    echo "backup: ${name} uploaded"
    ;;
  list)
    if [ "$mode" = pitr ]; then exec wal-g backup-list --detail; fi
    dumps lsl
    ;;
  fetch)
    exec rclone cat "${bucket}/${2:?usage: backup.sh fetch NAME}"
    ;;
  wal-push)
    # One spooled segment (the pusher's own step): deleted only once WAL-G has it in the bucket. PGDATA
    # points away from the read-only data directory, where WAL-G would otherwise keep its notes.
    name=$(basename "$2")
    if out=$(PGDATA=/tmp WALG_UPLOAD_CONCURRENCY=1 wal-g wal-push "$2" 2>&1); then
      rm -f "$2"
      note wal_name "$name"
      note wal_at "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    else
      echo "backup: pushing ${name} failed, it stays in the spool for the next try: $(printf '%s' "$out" | tail -3)" >&2
      note wal_error "$(printf '%s' "$out" | tail -1)"
      note wal_error_at "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
      exit 1
    fi
    ;;
  base)
    pitr_ready
    # One at a time, across this container and `docker compose run`'s (the spool is shared): a base backup's
    # `delete garbage` removes the files of another still uploading, which would then finish looking complete.
    exec 9>"${spool}/.base.lock"
    if ! flock -n 9; then
      echo "backup: another base backup is running, so not this one"
      exit 0
    fi
    keep=$((${BACKUP_RETENTION_DAYS:-7} + 1))
    rate=${BACKUP_DISK_RATE_LIMIT:-120}
    case $rate in
      0) ;;
      *[!0-9]* | '') echo "backup: BACKUP_DISK_RATE_LIMIT=${rate} is not a whole number of MiB/s, so 120" >&2 && rate=120 ;;
    esac
    if [ "$rate" != 0 ]; then export WALG_DISK_RATE_LIMIT=$((rate * 1048576)); fi
    echo "backup: base backup of the database"
    if ! wal-g backup-push "$PGDATA"; then
      note base_error "backup-push failed (docker compose logs backup)"
      note base_error_at "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
      write_status
      exit 1
    fi
    # The restore window: the base backups of the last BACKUP_RETENTION_DAYS days and the one before them,
    # with the WAL they need; then what an interrupted base backup left behind.
    wal-g delete retain FULL "$keep" --confirm || echo "backup: the retention failed, next try after the next base backup" >&2
    wal-g delete garbage --confirm || true
    # Dumps from before the switch to pitr (or from `backup.sh now`) expire as in dump mode: only `now` deletes
    # them otherwise, and the schedule here never runs it.
    dumps delete --min-age "${BACKUP_RETENTION_DAYS:-14}d" || echo "backup: expiring old dumps failed, next try after the next base backup" >&2
    newest=$(newest_base)
    note base_name "${newest%% *}"
    note base_at "${newest#* }"
    note base_error ""
    note base_error_at ""
    write_status
    echo "backup: base backup ${newest%% *} done, keeping ${keep}"
    ;;
  status)
    exec cat "$status_file"
    ;;
  verify)
    exec wal-g wal-verify integrity timeline
    ;;
  restore)
    shift
    target="" base=LATEST picked=""
    while [ "$#" -gt 0 ]; do
      case $1 in
        --latest) target="" ;;
        --time) target="recovery_target_time=${2:?--time needs a moment in UTC, like 2026-12-18T14:05:00Z}" && shift ;;
        --name) target="recovery_target_name=${2:?--name needs a restore point}" && shift ;;
        --base) base=${2:?--base needs a name from backup.sh list} && picked=1 && shift ;;
        *) echo "usage: backup.sh restore [--latest | --time 2026-12-18T14:05:00Z | --name POINT] [--base NAME]" >&2 && exit 2 ;;
      esac
      shift
    done
    if pg_isready -q -t 3 2>/dev/null; then
      echo "backup: Postgres at ${PGHOST:-the database} is running: docker compose stop, then run the restore again" >&2
      exit 1
    fi
    if [ ! -w "${PGDATA%/*/*}" ]; then
      echo "backup: the data directory is read-only here: run the restore with BACKUP_PGDATA_MODE=rw" \
        "(https://agentes.chat/docs/install-on-a-server#backups)" >&2
      exit 1
    fi
    if [ -n "${BACKUP_PGP_PUBLIC_KEY:-}" ]; then
      # The private key comes in on stdin for this run alone, never in a file or a variable of the server.
      if [ -t 0 ]; then
        echo "backup: the backups are encrypted: pipe in the private key (docker compose run -T ... < backup-private.asc)" >&2
        exit 1
      fi
      echo "backup: reading the private key from stdin"
      trap 'rm -f "${notes}/private.asc"' EXIT
      (umask 077 && cat >"${notes}/private.asc")
      if ! grep -q 'BEGIN PGP PRIVATE KEY BLOCK' "${notes}/private.asc"; then
        echo "backup: stdin held no armored OpenPGP private key" >&2
        exit 1
      fi
      export WALG_PGP_KEY_PATH="${notes}/private.asc"
    fi
    case $target in
      recovery_target_time=*)
        moment=${target#*=}
        if ! at=$(epoch_of "$moment" 2>/dev/null); then
          echo "backup: --time ${moment} is not a moment in UTC like 2026-12-18T14:05:00Z" >&2
          exit 2
        fi
        # Postgres checks a -c setting before it loads its time zone abbreviations, so it refuses the Z of
        # the documented form there: the same moment, fractions of a second kept, with a numeric offset.
        target="recovery_target_time=$(jq -rn --arg t "$moment" '$t | sub("T"; " ") | sub("(Z|\\+00:00)$"; "+00")')"
        if [ -z "$picked" ]; then
          # The newest base backup that finished before that moment: its WAL leads there.
          base=$(wal-g backup-list --json --detail | jq -r --argjson at "$at" \
            '[.[] | select((.finish_time | sub("\\.[0-9]+"; "") | sub("\\+00:00$"; "Z") | fromdateiso8601) < $at)]
             | if length > 0 then max_by(.finish_time) | .backup_name else empty end')
          if [ -z "$base" ]; then
            echo "backup: no base backup finished before ${moment}: backup.sh list shows the window" >&2
            exit 1
          fi
        fi
        ;;
    esac
    # Whatever the data directory holds is moved aside, not deleted, in the same volume.
    mkdir -p "$PGDATA"
    if [ -n "$(ls -A "$PGDATA")" ]; then
      aside="${PGDATA%/*/*}/before-restore-$(date -u +%Y%m%d-%H%M%S)"
      mkdir "$aside"
      find "$PGDATA" -mindepth 1 -maxdepth 1 -exec mv {} "$aside/" \;
      echo "backup: the data directory's files moved to ${aside} (delete it once the restore is right)"
    fi
    echo "backup: fetching base backup ${base}"
    wal-g backup-fetch "$PGDATA" "$base"
    chmod 700 "$PGDATA"
    touch "${PGDATA}/recovery.signal"
    echo "backup: replaying WAL to ${target:-the newest pushed WAL}"
    # This image's postgres replays, on no TCP port; its socket in /tmp is named for port 5432 whatever PGPORT
    # (from DATABASE_URL) says, as the wait below asks. It archives what it writes after the target (the new
    # timeline's history file first) into the spool, which the service then pushes: a later restore
    # follows the new timeline. No preloaded libraries: replay needs none, and this image may lack them.
    log=/tmp/restore.log
    set -- -D "$PGDATA" -c listen_addresses= -c unix_socket_directories=/tmp -c port=5432 -c shared_preload_libraries= \
      -c hot_standby=off -c archive_mode=on -c archive_library=basic_archive \
      -c "basic_archive.archive_directory=${spool}" -c "restore_command=wal-g wal-fetch %f %p" \
      -c recovery_target_action=promote
    if [ -n "$target" ]; then set -- "$@" -c "$target"; fi
    postgres "$@" >"$log" 2>&1 &
    pid=$!
    waited=0
    # Until it accepts connections, which with hot_standby off means promoted: recovery.signal goes earlier, and
    # a stop before the promotion ends leaves the cluster "in recovery", whose next start replays the old
    # timeline's WAL left in pg_wal, past the target.
    while kill -0 "$pid" 2>/dev/null && ! pg_isready -q -h /tmp -p 5432; do
      sleep 2
      waited=$((waited + 2))
      if [ $((waited % 60)) = 0 ]; then
        echo "backup: replaying, $(grep -o 'restored log file "[^"]*"' "$log" | tail -1 || true)"
      fi
    done
    if ! kill -0 "$pid" 2>/dev/null; then
      tail -20 "$log" >&2
      echo "backup: the replay stopped before the target (above); the data directory is not usable" >&2
      exit 1
    fi
    pg_ctl -D "$PGDATA" -m fast -w -t 600 stop >/dev/null
    if ! pg_controldata "$PGDATA" | grep -q 'cluster state: *shut down$'; then
      tail -20 "$log" >&2
      echo "backup: Postgres did not shut down cleanly after the replay (above); run the restore again" >&2
      exit 1
    fi
    grep -E 'recovery stopping|selected new timeline|archive recovery complete|last completed transaction' "$log" || true
    echo "backup: restored. Start everything (docker compose up -d), then take a base backup on the new" \
      "timeline: docker compose exec backup backup.sh base"
    ;;
  "")
    if [ "$mode" = dump ]; then
      case $(archive_mode) in
        on | always) echo "backup: Postgres archives WAL (POSTGRES_ARCHIVE_MODE=on) but BACKUP_MODE is dump:" \
          "nothing empties the spool, set BACKUP_MODE=pitr or POSTGRES_ARCHIVE_MODE=off" >&2 ;;
      esac
      hours=${BACKUP_INTERVAL_HOURS:-24}
      case $hours in
        *[!0-9]* | 0*)
          echo "backup: BACKUP_INTERVAL_HOURS=${hours} is not a whole number of hours, so one dump a day" >&2
          hours=24
          ;;
      esac
      # BACKUP_HOURS, when set, replaces the interval: each item checked as written, without leading zeros
      # (08 would read as octal), then sorted, each once; and the longest gap between two of them, the next
      # day's first included.
      at=
      if [ -n "${BACKUP_HOURS:-}" ]; then
        at=$(echo "$BACKUP_HOURS" | tr ',' '\n' | tr -d ' \t' | sed '/^$/d; s/^0\([0-9]\)$/\1/')
        for h in $at; do
          case $h in
            [0-9] | 1[0-9] | 2[0-3]) ;;
            *) at= && break ;;
          esac
        done
        [ -z "$at" ] || at=$(echo "$at" | sort -nu)
        gap=0
        prev=
        for h in $at; do
          [ -z "$prev" ] || [ $((h - prev)) -le "$gap" ] || gap=$((h - prev))
          prev=$h
        done
        if [ -z "$at" ]; then
          echo "backup: BACKUP_HOURS=${BACKUP_HOURS} is not a list of UTC hours from 0 to 23 (such as 2,8), so it is ignored" >&2
        else
          first=${at%%[!0-9]*}
          [ $((first + 24 - prev)) -le "$gap" ] || gap=$((first + 24 - prev))
          hours=$gap
        fi
      fi
      # A dump at start, unless the last one is younger than the interval plus 2 hours: each restart or
      # upgrade would take another, and a migration waits for a dump to finish. A listing that fails
      # counts as none.
      if [ -z "$(dumps lsf --files-only --max-age "$((hours + 2))h" || true)" ]; then
        "$0" now || echo "backup: failed, next try at the next scheduled dump" >&2
      fi
      period=$((hours * 3600))
      while :; do
        now=$(date -u +%s)
        if [ -n "$at" ]; then
          # Until the first of today's hours still ahead, or else tomorrow's first.
          day=$((now % 86400))
          next=$((first * 3600 + 86400 - day))
          for h in $at; do
            if [ $((h * 3600)) -gt "$day" ]; then
              next=$((h * 3600 - day))
              break
            fi
          done
        else
          # At 03:00 UTC and every period from then.
          next=$((period - (now - 10800) % period))
        fi
        # In the background, so a stop signal ends the wait at once instead of after the sleep.
        sleep "$next" &
        wait $!
        "$0" now || echo "backup: failed, next try at the next scheduled dump" >&2
      done
    fi
    # pitr: waits for archiving to be on (a restart of Postgres away) instead of exiting into a restart loop.
    if ! pitr_ready; then
      until pitr_ready 2>/dev/null; do
        sleep 60 &
        wait $!
      done
    fi
    echo "backup: continuous backups to ${WALG_S3_PREFIX}"
    push_wal_forever &
    pusher=$!
    trap 'kill "$pusher" 2>/dev/null; exit 0' TERM INT
    base_schedule
    ;;
  *)
    echo "usage: backup.sh [now | list | fetch NAME | base | status | verify | restore [...]]" >&2
    exit 2
    ;;
esac
