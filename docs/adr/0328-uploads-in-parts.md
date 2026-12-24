# 0328. Files go up in parts, straight to the bucket, up to 10 GB

- Status: Accepted
- Date: 2026-12-22
- Code: engine `packages/engine/src/file-uploads.ts`, `uploads.ts` (`startMachineParts`, `putMachinePart`,
  `finishMachineParts`); adapters `packages/adapters/src/blob.ts`, `s3.ts`, `blob-disk.ts`,
  `blob-postgres.ts`, `machine-protocol.ts` (`PUSH_PARTS_PROTOCOL`); server `apps/server/src/routes/app/file-uploads.ts`, `routes/machines.ts`; runner
  `apps/server/runner/push.ts`; client `packages/client/src/api/upload.ts`; web `apps/web/src/components/drive/DriveUploads.tsx`,
  `lib/leave-guard.ts`; phone `apps/mobile/src/features/files/upload-part.ts`, `upload-progress.ts`; config `MAX_FILE_MB`;
  db `file_uploads` (migration 0498)

## Context

A file went up in one multipart request that the server read whole into memory: 256 MB at most, and two people sending
at once took half a gigabyte of a small server. A proxy in front has its own limit (Cloudflare's is 100 MB on its free
and Pro plans), so on many servers a file over it never arrived, whatever the app's limit said. A connection that
dropped at 95% started over.

## Decision

### 1. A file over 8 MB goes in 8 MB parts

This is S3's multipart upload, which every S3-compatible store has. A file of 8 MB or less stays one request, as before.

1. **Start** (`POST …/uploads`): who, where the file goes, its size against the server's limit and the workspace's
   storage. The room is kept from here on, so ten uploads at once can't pass the limit together.
2. **Parts**, each on its own: straight to the bucket by a signed link good for that part for an hour, or through the
   server (`PUT …/parts/{number}`), which holds one part in memory and never the file.
3. **Finish** (`POST …/finish`): the store joins the parts and the file is made, once. A finish asked again answers the
   same file. A finish cut short (a deploy, a crash) goes on from what the store has, and an upload is given up only when
   the store says for certain that it has neither the parts nor the object: a store that can't answer leaves it as it is.

The bytes go through the server where files live in a folder or in Postgres, where the bucket isn't on `https`, with
`S3_PRESIGNED_URLS=false`, and whenever a browser can't reach the bucket (no CORS rule for the app's address, a network
that blocks it): the app sees the first parts fail and sends the rest through the server. A missing CORS rule costs the
server bandwidth, and never an upload.

No part or link is trusted for what it says: the server asks the store which parts it has and their sizes before it
joins them. A signed link carries no header or cookie of ours, and only its part's address.

### 2. What fails goes on

A part that fails goes again alone, after a growing wait, eight times with nothing else arriving. After that the upload
fails with its reason, and "Try again" goes on from the parts that arrived, while the page or the app stays open. A
closed page loses its hold of the file, which browsers don't give back: the person picks it again and it starts over.
Leaving the page during an upload asks first.

An upload not finished in 24 hours is swept: its parts leave the store and its room comes back. Cancel does the same at
once.

### 3. The limit

`MAX_FILE_MB`: 10 GB by default with a bucket or `FILES_DIR`. In Postgres, 1 GB, because every file there weighs on each
backup and on the database's disk. The apps read it from the server (`maxFileBytes` in `auth-config`) and say it before
anything is sent. A server too old to say it takes 256 MB, in one request, and the apps go back to that request when the
upload routes answer 404.

What reads a file whole stays at 256 MB: the one-request route, an imported agent's files, a file a connector gives, a
folder zipped on an agent's computer.

### 4. An agent's computer

`upload_file` sends a file, or a folder's `.zip`, over 8 MB in parts from protocol 123 on, through the server with the
machine's token, read from the disk one part at a time. In system mode the agent's worker names the step ("start", a
number, "finish") and root alone makes the address from it, so the token goes nowhere else. An older runner keeps
256 MB in one request, and past it the agent is told the computer needs an update.

### 5. The phone

The phone reads one part at a time from its disk and sends two at once, with the percentage and a Cancel in the Drive and
under the message. It sends while the app is open: the system pauses it in the background, and it goes on when the app
comes back.

## Alternatives

- **tus.** A good protocol for a server that stores the bytes itself, but they would all go through the server, which is
  the bandwidth and the proxy limit this leaves behind. It would also be one more protocol beside the bucket's own.
- **One signed `PUT` for the whole file.** 5 GB at most, and nothing to go on from after a failure.
- **Raising the one-request limit.** Memory grows with it, and a proxy's limit stays.
- **Background uploads on the phone.** The system's own upload sessions survive the app closing. They need native code on
  each system and a finish the server does by itself, so they wait until people ask for it.

## Consequences

- A bucket needs a CORS rule that allows `PUT` from the app's address for uploads to go straight to it
  (`SELF_HOSTING.md`, Files). Without it they go through the server.
- A proxy in front only has to pass 8 MB bodies for Drive files. Skill archives and voice messages keep their own sizes.
- A file's SHA-256 is worked out after it is stored (`file.hash`), as the server no longer sees its bytes go by.
