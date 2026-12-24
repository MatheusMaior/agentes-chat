#!/usr/bin/env bash
# Deploys a commit of this repository on a server that runs docker-compose.yml from a checkout of it:
# builds the commit's image (or pulls DEPLOY_IMAGE), migrates the database while the running app still
# serves, recreates what changed and waits for it to be healthy, or goes back to the previous image
# and commit. Run it on the server, by hand or over SSH.
#   deploy/deploy.sh [SHA [VERSION]]    a commit of main, in full (default: main's tip), and this deploy's
#                                       version (2026.10.31.4), set in the image as APP_VERSION: the release
#                                       its error reports are filed under (without it, the server's own)
#
# The app restarts in place: requests fail for a few seconds while the new container boots, and up to
# about 25 s more while agent runs finish (they get 20 s, then resume in the new container). A version
# that never gets healthy keeps the app down for up to 150 s more, until the rollback.
#
# Setup: .env sets AGENTES_IMAGE=agentes:current, the tag this script moves (with the backup profile,
# AGENTES_BACKUP_IMAGE=agentes-backup:current too), and RUN_MIGRATIONS_ON_BOOT=false: this script
# migrates on every deploy, a restored dump included, and after a rollback the previous version runs
# on a database the newer one may have migrated, which a boot that migrates refuses. With
# MACHINE_PROVISIONING=external (agentes.chat Cloud), uploaded files must not live on this server's
# disk alone, so the script refuses to deploy without S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID and
# S3_SECRET_ACCESS_KEY. Set them before the first upload: files already on the disk are not moved to
# the bucket, and the app stops finding them once it is set. A test server that keeps its files on its disk
# on purpose says so with FILES_ON_DISK=accepted in .env. With the speech profile, .env sets
# AGENTES_SPEECH_IMAGE=agentes-speech:current, which this script builds from deploy/speech when that
# folder changed; the speech service is optional, so it never holds a deploy or a rollback: an image
# that doesn't build, or a service that doesn't start, leaves voice messages to the next engine in
# SPEECH_ENGINES. Over SSH,
# a deploy key's line in authorized_keys can run this script alone, with the commit the caller sends:
#   command="/srv/agentes/deploy/deploy.sh $SSH_ORIGINAL_COMMAND",restrict ssh-ed25519 AAAA...
# With DEPLOY_IMAGE before the script's path there, it pulls the image CI publishes instead of building
# one: ghcr.io/agentes-chat/agentes:sha-<the full commit> is that commit's image, published once its tests
# passed (none for a commit whose run was cancelled or touched no code), and :edge main's newest. An
# image built from another commit than the one deployed is refused (its org.opencontainers.image.revision).
#
# Back by hand to the version that ran before the current one (one step; the next deploy moves on):
#   git checkout --quiet --detach refs/deploy/previous && docker tag agentes:previous agentes:current
#   docker compose up --detach --wait $(docker compose config --services | grep -vx speech)
set -euo pipefail

# One query's answer from the compose project's database.
sql() { docker compose exec -T postgres psql -U agentes -d agentes -tAc "$1"; }

main() {
  cd "$(dirname "${BASH_SOURCE[0]}")/.."
  if [[ -n ${1:-} && ! $1 =~ ^[0-9a-f]{40}$ ]]; then
    echo "deploy: not a full commit SHA: $1" >&2
    return 2
  fi
  local version=${2:-}
  if [[ -n $version && ! $version =~ ^[A-Za-z0-9_.+-]{1,64}$ ]]; then
    echo "deploy: not a version (letters, digits, . _ + -): $version" >&2
    return 2
  fi
  [[ -n ${DEPLOY_PREVIOUS:-} ]] || git fetch --quiet origin main
  local target head
  target=$(git rev-parse --verify "${1:-origin/main}^{commit}")
  if ! git merge-base --is-ancestor "$target" origin/main; then
    echo "deploy: ${target:0:7} is not on main" >&2
    return 2
  fi
  head=$(git rev-parse HEAD)
  if [[ $target != "$head" ]]; then
    # CI run again on an older commit must not take production back to it.
    if git merge-base --is-ancestor "$target" "$head"; then
      echo "deploy: ${target:0:7} is older than the checkout (${head:0:7}), nothing to do"
      return 0
    fi
    git checkout --quiet --detach "$target"
    # The commit's own version of this script does the rest.
    DEPLOY_PREVIOUS=$head exec bash deploy/deploy.sh "$target" ${version:+"$version"}
  fi
  local previous=${DEPLOY_PREVIOUS:-$head}
  # Until the new version is healthy, a failure puts the checkout back on the commit that runs.
  trap 'git checkout --quiet --detach "$previous"' ERR

  if ! docker compose config --images | grep -x 'agentes:current' >/dev/null ||
    ! grep -qx 'RUN_MIGRATIONS_ON_BOOT=false' .env; then
    echo "deploy: .env needs AGENTES_IMAGE=agentes:current and RUN_MIGRATIONS_ON_BOOT=false (top of deploy/deploy.sh)" >&2
    false
  fi
  if grep -Eq "^MACHINE_PROVISIONING=[\"']?external([\"'[:space:]#]|$)" .env && ! grep -qx 'FILES_ON_DISK=accepted' .env; then
    local key missing=""
    for key in S3_ENDPOINT S3_BUCKET S3_ACCESS_KEY_ID S3_SECRET_ACCESS_KEY; do
      grep -Eq "^${key}=[\"']?[^\"'[:space:]#]" .env || missing+=" $key"
    done
    if [[ -n $missing ]]; then
      echo "deploy: .env sets MACHINE_PROVISIONING=external, so files go to the S3_* bucket, and it lacks${missing} (top of deploy/deploy.sh). Files already on this server's disk are not moved: once the bucket is set, the app stops finding them." >&2
      false
    fi
  fi
  # Compose recreates the postgres container when its definition changed (its image, command or volumes): a restart
  # of the database, seconds of failed statements and a cold cache, and another one should the deploy roll back.
  # Only at a moment someone picked.
  local db
  db=$(docker compose ps --quiet postgres 2>/dev/null || true)
  if [[ -n $db && -z ${DEPLOY_RESTART_POSTGRES:-} &&
    $(docker inspect --format '{{index .Config.Labels "com.docker.compose.config-hash"}}' "$db" 2>/dev/null) != \
    "$(docker compose config --hash postgres 2>/dev/null | awk '{ print $2 }')" ]]; then
    echo "deploy: ${target:0:7} changes the postgres service, so it would restart the database: deploy it at a quiet moment with DEPLOY_RESTART_POSTGRES=1 before deploy/deploy.sh" >&2
    false
  fi
  echo "deploy: ${target:0:7}${version:+ ($version)}"
  if [[ -n ${DEPLOY_IMAGE:-} ]]; then
    docker pull --quiet "$DEPLOY_IMAGE"
    local revision
    revision=$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$DEPLOY_IMAGE")
    if [[ -n $revision && $revision != "$target" ]]; then
      echo "deploy: $DEPLOY_IMAGE is ${revision:0:7}'s image, not ${target:0:7}'s" >&2
      false
    fi
    docker tag "$DEPLOY_IMAGE" agentes:next
  else
    docker build --tag agentes:next .
  fi
  if [[ -n $version ]]; then
    # In the image, not in the container's environment: a rollback to it, or a restart by hand, keeps its version.
    docker build --quiet --tag agentes:next - <<<$'FROM agentes:next\nENV APP_VERSION='"$version" >/dev/null
  fi
  # Compose recreates the backup container, ending a dump it runs, when the container's image or settings differ
  # from the service's: a new image (deploy/backup changed, a pruned build cache fetched newer packages, or an
  # earlier deploy built one and failed) or a changed setting. Compared as compose does, with the running container:
  # its com.docker.compose.image label against the image's id for the daemon's platform. With the containerd image
  # store the plain id (and the container's .Image) is the image index's digest, which a rebuild from cache changes
  # (buildx stamps a provenance attestation with the build time into the index); the platform's manifest stays the
  # same. With the classic store both are the config digest. A Docker whose image inspect lacks --platform waits.
  local backup_kept=1 container platform running built
  if docker compose config --services | grep -x backup >/dev/null; then
    docker build --quiet --tag agentes-backup:current deploy/backup
    container=$(docker compose ps --quiet backup 2>/dev/null || true)
    platform=$(docker version --format '{{.Server.Os}}/{{.Server.Arch}}' 2>/dev/null || true)
    running=$(docker inspect --format '{{index .Config.Labels "com.docker.compose.image"}}' "$container" 2>/dev/null || true)
    built=$(docker image inspect --platform "$platform" --format '{{.Id}}' agentes-backup:current 2>/dev/null || true)
    [[ -n $container && -n $running && $running == "$built" &&
      $(docker inspect --format '{{index .Config.Labels "com.docker.compose.config-hash"}}' "$container" 2>/dev/null) == \
      "$(docker compose config --hash backup 2>/dev/null | awk '{ print $2 }')" ]] || backup_kept=
  fi

  # A dump in progress (the backup service's pg_dump) holds every table until it ends: a migration that
  # changes one would wait for it, and the running app's requests to that table would wait behind it.
  # A version with no migration the database lacks goes ahead (dumps of a big database take hours), unless
  # compose would recreate the backup container (above) or, with a changed compose file, another service.
  local waited=0 newest applied dump_holds=1
  newest=$(grep -o '"when": *[0-9]*' packages/db/migrations/meta/_journal.json 2>/dev/null | grep -o "[0-9]*$" | sort -n | tail -1 || true)
  # Drizzle applies each migration whose "when" is past the newest recorded created_at.
  applied=$(sql "select max(created_at) from drizzle.__drizzle_migrations" 2>/dev/null || true)
  if [[ -n $backup_kept && $newest =~ ^[0-9]+$ && $applied =~ ^[0-9]+$ ]] && ((newest <= applied)) &&
    git diff --quiet "$previous" HEAD -- docker-compose.yml; then
    dump_holds=
  fi
  while [[ -n $dump_holds && $(sql \
    "select 1 from pg_stat_activity where application_name = 'pg_dump' and datname = current_database() limit 1" \
    2>/dev/null) == 1 ]]; do
    if ((waited >= 300)); then
      echo "deploy: a dump of the database is still running after 5 minutes, deploy again once it ends" >&2
      false
    fi
    sleep 10
    waited=$((waited + 10))
  done
  # With continuous backups (BACKUP_MODE=pitr), a moment to restore to exactly should a migration damage data:
  # backup.sh restore --name deploy-<version>. Without archiving it is a WAL record and nothing more.
  sql "select pg_create_restore_point('deploy-${version:-${target:0:12}}')" >/dev/null || true
  # Before the swap, so a migration that fails leaves the running app serving.
  AGENTES_IMAGE=agentes:next docker compose run --rm agentes migrate
  local current next
  current=$(docker image inspect --format '{{.Id}}' agentes:current 2>/dev/null || true)
  next=$(docker image inspect --format '{{.Id}}' agentes:next)
  docker tag agentes:next agentes:current
  local services
  mapfile -t services < <(docker compose config --services | grep -vx speech)
  # Past the image's health check start period (120 s, Dockerfile): a slow boot isn't a broken version.
  if ! docker compose up --detach --wait --wait-timeout 150 "${services[@]}"; then
    docker compose logs --no-color --tail 50 agentes >&2 || true
    echo "deploy: ${target:0:7} is not healthy, going back to ${previous:0:7}" >&2
    git checkout --quiet --detach "$previous"
    if [[ -n $current ]]; then
      docker tag "$current" agentes:current
    fi
    # The previous commit's services: the new compose file may name one the previous file doesn't have.
    mapfile -t services < <(docker compose config --services | grep -vx speech)
    docker compose up --detach --wait --wait-timeout 150 "${services[@]}" || echo "deploy: the rollback is not healthy either" >&2
    return 1
  fi
  trap - ERR
  # Moved only once the new version is healthy, so a failed deploy leaves the way back as it was.
  if [[ -n $current && $current != "$next" ]]; then
    docker tag "$current" agentes:previous
    git update-ref refs/deploy/previous "$previous"
  fi
  # The speech service, once the app is live: built again only when deploy/speech changed (the image's
  # label says), and not waited for, since its models load while the next engine answers. A download that
  # stalls ends the build after 15 minutes.
  local speech
  if docker compose config --services | grep -x speech >/dev/null && speech=$(git rev-parse HEAD:deploy/speech 2>/dev/null); then
    if [[ $(docker image inspect --format '{{index .Config.Labels "agentes.speech"}}' agentes-speech:current 2>/dev/null) != "$speech" ]]; then
      echo "deploy: building the speech image (about 1 GB of models the first time)"
      timeout 900 docker build --quiet --label "agentes.speech=$speech" --tag agentes-speech:current deploy/speech >/dev/null ||
        echo "deploy: the speech image didn't build; voice messages go to the next engine until a deploy builds it" >&2
    fi
    docker compose up --detach speech >/dev/null 2>&1 ||
      echo "deploy: the speech service didn't start; voice messages go to the next engine" >&2
  fi
  docker image prune --force >/dev/null
  docker builder prune --force --filter until=24h >/dev/null
  echo "deploy: ${target:0:7}${version:+ ($version)} is live"
}

# The checkout changes under this file while it runs: bash has read all of it once this line starts.
main "$@"; exit
