import { objectUrls } from "@/lib/object-urls";

function triggerAnchor(url: string, name: string) {
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.rel = "noopener";
  document.body.append(a);
  a.click();
  a.remove();
}

function isEmbeddedFrame(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

function needsAuthenticatedFetch(url: string): boolean {
  if (!isEmbeddedFrame()) return false;
  if (typeof window === "undefined" || !window.location?.href) return false;
  try {
    const parsed = new URL(url, window.location.href);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    return parsed.origin === window.location.origin && parsed.pathname.startsWith("/api/");
  } catch {
    return false;
  }
}

function sanitizeFilename(raw: string): string {
  let out = "";
  for (const ch of raw) {
    const code = ch.charCodeAt(0);
    if (code < 0x20 || code === 0x7f || ch === "/" || ch === "\\") continue;
    out += ch;
  }
  return out.trim();
}

function filenameFromDisposition(header: string | null): string | null {
  if (!header) return null;
  const ext = /(?:^|;)\s*filename\*\s*=\s*utf-8'[^']*'([^;\r\n]+)/i.exec(header);
  if (ext?.[1]) {
    try {
      const decoded = decodeURIComponent(ext[1].trim().replace(/^"|"$/g, ""));
      const safe = sanitizeFilename(decoded);
      if (safe) return safe;
    } catch {
      // Fall through to ASCII filename parameter.
    }
  }
  const quoted = /(?:^|;)\s*filename\s*=\s*"((?:[^"\\]|\\.)*)"/i.exec(header);
  if (quoted?.[1]) {
    const safe = sanitizeFilename(quoted[1].replace(/\\(.)/g, "$1"));
    if (safe) return safe;
  }
  const plain = /(?:^|;)\s*filename\s*=\s*([^;\r\n]+)/i.exec(header);
  if (plain?.[1]) {
    const safe = sanitizeFilename(plain[1].trim());
    if (safe) return safe;
  }
  return null;
}

async function fetchAndSave(url: string, name: string): Promise<void> {
  const res = await fetch(url, { credentials: "same-origin" });
  if (!res.ok) {
    throw new Error(`Download failed (${res.status})`);
  }
  const blob = await res.blob();
  const finalName = filenameFromDisposition(res.headers.get("content-disposition")) || name;
  const blobUrl = objectUrls.create(blob);
  if (!blobUrl) {
    triggerAnchor(url, finalName);
    return;
  }
  triggerAnchor(blobUrl, finalName);
  setTimeout(() => objectUrls.revoke(blobUrl), 60_000);
}

/**
 * Saves a URL as a file (an `<a download>` click). Swappable for tests.
 *
 * Inside an embedded cross-site iframe using partitioned cookies (CHIPS),
 * browsers omit the partitioned session cookie on `<a download>` navigations,
 * causing authenticated `/api/` downloads to fail with 401. Fetching the bytes
 * with `credentials: "same-origin"` sends the partitioned cookie and saves via
 * a local `blob:` URL.
 */
export const fileSaver = {
  save(url: string, name: string) {
    if (!needsAuthenticatedFetch(url)) {
      triggerAnchor(url, name);
      return;
    }
    void fetchAndSave(url, name).catch(() => {
      triggerAnchor(url, name);
    });
  },
};

/** Saves what the page holds as a file, its address let go once the browser has surely read it. */
export function saveBlob(blob: Blob, name: string) {
  const url = objectUrls.create(blob);
  if (!url) return;
  fileSaver.save(url, name);
  setTimeout(() => objectUrls.revoke(url), 60_000);
}
