/** What `transferFiles` and `pastedFiles` read of a paste's or a drop's data (`DataTransfer`). */
interface Transfer {
  files?: ArrayLike<File> | null;
  items?: ArrayLike<{ kind: string; getAsFile(): File | null; webkitGetAsEntry?(): FileSystemEntry | null }> | null;
  getData?: (kind: string) => string;
}

/**
 * The files a paste or a drop carries. Some engines (WebKit, in the desktop app too) list a pasted or dropped picture
 * only among the items, with `files` empty.
 */
export function transferFiles(data: Transfer | null | undefined): File[] {
  const files = Array.from(data?.files ?? []);
  if (files.length > 0) return files;
  return Array.from(data?.items ?? []).flatMap((item) => {
    const file = item.kind === "file" ? item.getAsFile() : null;
    return file ? [file] : [];
  });
}

/**
 * A paste's files, or none when the paste is text that its app also put up as a picture: cells copied from Excel or
 * Numbers, words from Word or PowerPoint carry a rendering of themselves beside the text and the HTML. Text plus HTML
 * with no image in it is that case. A copied image has no text, or HTML that holds the `<img>`.
 */
export function pastedFiles(data: Transfer | null | undefined): File[] {
  const files = transferFiles(data);
  if (files.length === 0 || !data?.getData) return files;
  const text = data.getData("text/plain").trim();
  const html = data.getData("text/html");
  return text && html && !/<img[\s>]/i.test(html) ? [] : files;
}

/** A file found in a dropped folder, with its path from there ("/reports/may.pdf"). */
export interface FolderFile {
  file: File;
  path: string;
}

/**
 * Every file of a drop that holds a folder, its folders' folders too; null when it holds none. Call it in the drop
 * event itself: its entries can't be read once that ends. `max`: stops reading once past it.
 */
export function folderFiles(
  data: Transfer | null | undefined,
  keep: (name: string) => boolean = () => true,
  max = Number.POSITIVE_INFINITY,
): Promise<FolderFile[]> | null {
  const entries = Array.from(data?.items ?? []).flatMap((item) => item.webkitGetAsEntry?.() ?? []);
  if (!entries.some((e) => e.isDirectory)) return null;
  const found: FolderFile[] = [];
  const walk = async (entry: FileSystemEntry): Promise<void> => {
    if (found.length > max || !keep(entry.name)) return;
    if (entry.isFile) {
      const file = await new Promise<File>((ok, no) => (entry as FileSystemFileEntry).file(ok, no));
      found.push({ file, path: entry.fullPath });
      return;
    }
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    // The browser lists a folder in batches, an empty one at its end.
    for (;;) {
      const batch = await new Promise<FileSystemEntry[]>((ok, no) => reader.readEntries(ok, no));
      if (batch.length === 0 || found.length > max) return;
      for (const e of batch) await walk(e);
    }
  };
  return (async () => {
    for (const e of entries) await walk(e);
    return found;
  })();
}

/** How many files of dropped folders are taken at once: past it, whoever takes them asks for a zip. */
export const MAX_FOLDER_FILES = 100;

/** What came of a dropped folder: its files, or none because something in it couldn't be read. */
export type DroppedFolder = "read" | "unread";

/** Files the system keeps in a folder, which nobody means to send. */
const isSystemFile = (name: string) => name.startsWith(".") || name === "Thumbs.db" || name === "desktop.ini";

/**
 * Hands over what was dropped: its files at once, or a folder's once read (`folder`), all of them up to one past
 * `MAX_FOLDER_FILES`, none when it is empty or when something in it can't be read ("unread").
 */
export function takeDrop(data: Transfer | null | undefined, onFiles: (files: File[], folder?: DroppedFolder) => void) {
  const inside = folderFiles(data, (name) => !isSystemFile(name), MAX_FOLDER_FILES);
  if (inside) {
    void inside.then(
      (found) =>
        onFiles(
          found.map((f) => f.file),
          "read",
        ),
      () => onFiles([], "unread"),
    );
    return;
  }
  const files = transferFiles(data);
  if (files.length > 0) onFiles(files);
}

/** A drag that carries files from the computer (not text or a link dragged inside the page). */
export const dragsFiles = (data: Pick<DataTransfer, "types"> | null | undefined) =>
  Array.from(data?.types ?? []).includes("Files");
