# The `backup` service of docker-compose.yml: pg_dump, rclone and age (for the optional encryption) for
# dumps, and WAL-G for continuous backups (BACKUP_MODE=pitr), nothing else. Its Postgres major version
# follows the compose file's postgres service: pg_dump refuses a newer server, and a restore replays WAL
# with this image's postgres.

# WAL-G (Apache-2.0, see NOTICE) from its source release: the published binaries are glibc builds and this
# image is Alpine. Pure Go, so it builds on the builder's platform for the target's. No brotli, libsodium
# or lzo tags: they need cgo, and lzo would bring in a GPL-2.0 library.
FROM --platform=$BUILDPLATFORM golang:1.27.4-alpine3.24@sha256:70bd7ddea8b6cbe5d6943cde279d6b67feb10cc924fb9100d1d8757c1575b280 AS walg
ARG WALG_VERSION=v3.0.11
ARG WALG_SOURCE_SHA256=3002f1193d24dc67e9519c6c50fe19f81a62935555c7463a18be1230379ef2f4
ARG TARGETOS TARGETARCH
WORKDIR /src
ENV CGO_ENABLED=0 GOFLAGS=-tags=disable_grpc_modules,grpcnotrace,storage_s3
RUN wget -qO walg.tar.gz "https://github.com/wal-g/wal-g/archive/refs/tags/${WALG_VERSION}.tar.gz" \
  && echo "${WALG_SOURCE_SHA256}  walg.tar.gz" | sha256sum -c - \
  && tar xzf walg.tar.gz --strip-components=1 \
  && GOOS=$TARGETOS GOARCH=$TARGETARCH go build -trimpath \
    -ldflags "-s -w -X github.com/wal-g/wal-g/cmd/pg.walgVersion=${WALG_VERSION}" -o /wal-g ./main/pg
# The licence files of WAL-G and of every Go module built into it, for the image's NOTICE.
RUN GOOS=$TARGETOS GOARCH=$TARGETARCH go list -deps -f '{{with .Module}}{{.Path}} {{.Dir}}{{end}}' ./main/pg \
  | sort -u | while read -r path dir; do \
    for f in "$dir"/LICEN[CS]E* "$dir"/NOTICE* "$dir"/COPYING*; do \
      [ ! -f "$f" ] || { mkdir -p "/licenses/$path" && cp "$f" "/licenses/$path/"; }; \
    done; \
  done

FROM postgres:18.6-alpine3.24@sha256:77f585114c32fbca283dc835b0596f4e52b51b4c6662d7810b2f4084f60a1873
RUN apk add --no-cache rclone age jq
COPY --from=walg /wal-g /usr/local/bin/wal-g
COPY NOTICE /usr/share/doc/agentes-backup/NOTICE
COPY --from=walg /licenses /usr/share/doc/agentes-backup/wal-g
COPY --chmod=755 backup.sh /usr/local/bin/backup.sh
# The compose file runs it as the postgres service's uid, which this image's /etc/passwd lacks: WAL-G (pure Go)
# then takes the user's name from USER, and everything takes its home from HOME.
ENV HOME=/tmp USER=postgres
# This entrypoint replaces the image's own, which is what steps down from root.
USER postgres
ENTRYPOINT ["/usr/local/bin/backup.sh"]
