import { type ArtifactDetail, useMaxFileBytes, useUploadFile } from "@agenteschat/client";
import { errorCode, errorText } from "@agenteschat/client/lib/errors";
import { byPercent, fitsUpload, formatBytes, goesInParts } from "@agenteschat/client/lib/files";
import { Button, type ButtonProps } from "@agenteschat/ui";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useUploadFailed } from "@/components/Limits";
import { useOrg } from "@/components/org-context";
import { useLeaveGuard } from "@/lib/leave-guard";
import { useToast } from "@/lib/toast";

/** One file of the Drive's uploads, for their card (`UploadProgress`). */
export interface UploadItem {
  id: number;
  name: string;
  status: "waiting" | "sending" | "done" | "failed";
  /** The share sent so far, 0 to 1, once the upload reports it. */
  progress?: number | undefined;
  /** Why it failed, in the person's words, when there is more to say than that it did. */
  why?: string | undefined;
}

type UploadTarget = { artifactId: string } | { folderId: string | null };
interface Job extends UploadItem {
  file: File;
  target?: UploadTarget | undefined;
}

/**
 * Sends files to the Drive one at a time: the server's limit is checked here first (a translated message, nothing
 * sent), then the server checks again. `artifactId`: a new version of that file instead of a new file. `queue`: the
 * files being sent, empty once all went; the ones that failed stay in it, to `retry` or `dismiss`. A large one tried
 * again goes on from what arrived.
 */
export function useDriveUpload(onUploaded?: (saved: ArtifactDetail, file: File) => void) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const failed = useUploadFailed();
  const maxBytes = useMaxFileBytes();
  const mutation = useUploadFile(org.id);
  const jobs = useRef<Job[]>([]);
  const running = useRef<AbortController | null>(null);
  const nextId = useRef(0);
  // The card says what failed while its screen is open; past it, a toast does.
  const shown = useRef(false);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  const [queue, setQueue] = useState<Job[]>([]);
  const busy = queue.some((f) => f.status === "waiting" || f.status === "sending");
  // A large file takes a while, and closing the page stops it: ask first.
  useLeaveGuard(busy && queue.some((f) => f.status !== "done" && f.status !== "failed" && goesInParts(f.file)));

  const change = (next: Job[]) => {
    jobs.current = next;
    setQueue(next);
  };
  const mark = (id: number, patch: Partial<UploadItem>) =>
    change(jobs.current.map((f) => (f.id === id ? { ...f, ...patch } : f)));

  const run = async () => {
    if (running.current) return;
    const first = () => jobs.current.find((f) => f.status === "waiting");
    for (let next = first(); next; next = first()) {
      const { id, file, target } = next;
      const stop = new AbortController();
      running.current = stop;
      mark(id, { status: "sending" });
      try {
        const onProgress = byPercent((progress) => mark(id, { progress }));
        const saved = await mutation.mutateAsync({ file, ...target, upload: { signal: stop.signal, onProgress } });
        mark(id, { status: "done" });
        onUploaded?.(saved, file);
      } catch (error) {
        if (!stop.signal.aborted) {
          const why = errorText(t, error, i18n.language);
          mark(id, { status: "failed", progress: undefined, why: why === t("common.ourSide") ? undefined : why });
          // A full storage has its ways out in the toast.
          if (!shown.current || errorCode(error) === "storage.full") failed(error);
        }
      }
    }
    running.current = null;
    // What went leaves; what failed stays until it is tried again or dismissed.
    change(jobs.current.filter((f) => f.status === "failed"));
  };

  const upload = async (files: File[], target?: UploadTarget) => {
    const fits = files.filter((file) => {
      if (fitsUpload(file, maxBytes)) return true;
      toast.show(t("files.tooLarge", { name: file.name, max: formatBytes(i18n.language, maxBytes) }), "error");
      return false;
    });
    const added = fits.map((file): Job => ({ id: nextId.current++, name: file.name, status: "waiting", file, target }));
    change([...jobs.current, ...added]);
    await run();
  };
  return {
    upload,
    busy,
    queue: queue as UploadItem[],
    retry: (id: number) => {
      mark(id, { status: "waiting" });
      void run();
    },
    /** One file stops going up, or a failed one leaves the card. */
    cancel: (id: number) => {
      const job = jobs.current.find((f) => f.id === id);
      if (job?.status === "sending") running.current?.abort();
      change(jobs.current.filter((f) => f.id !== id));
    },
    /** The failed ones leave the card. */
    dismiss: () => change(jobs.current.filter((f) => f.status !== "failed")),
  };
}

/**
 * The system's file picker on demand (a button, a menu entry): `input` goes on the page, hidden; `open` shows it.
 * `accept` narrows what it offers (a key file's extensions).
 */
export function useFilePicker({
  label,
  onFiles,
  multiple,
  accept,
}: {
  label: string;
  onFiles: (files: File[]) => void;
  multiple?: boolean | undefined;
  accept?: string | undefined;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const input = (
    <input
      ref={ref}
      type="file"
      hidden
      tabIndex={-1}
      multiple={multiple}
      accept={accept}
      aria-label={label}
      data-upload-input=""
      onChange={(e) => {
        const files = Array.from(e.target.files ?? []);
        e.target.value = "";
        if (files.length > 0) onFiles(files);
      }}
    />
  );
  return { input, open: () => ref.current?.click() };
}

/** A button that opens the file picker (the input itself stays hidden). */
export function UploadButton({
  label,
  onFiles,
  busy,
  multiple,
  size = "sm",
  variant,
  className,
  labelClassName,
}: {
  label: string;
  onFiles: (files: File[]) => void;
  busy?: boolean;
  multiple?: boolean;
  size?: ButtonProps["size"];
  variant?: ButtonProps["variant"];
  className?: string;
  /** The words in a span of this class (a bar that shows only the icon on a phone), the button titled with them. */
  labelClassName?: string;
}) {
  const picker = useFilePicker({ label, onFiles, multiple });
  return (
    <>
      <Button
        size={size}
        variant={variant}
        icon="upload"
        className={className}
        loading={busy}
        disabled={busy}
        onClick={picker.open}
        {...(labelClassName ? { title: label } : {})}
      >
        {labelClassName ? <span className={labelClassName}>{label}</span> : label}
      </Button>
      {picker.input}
    </>
  );
}
