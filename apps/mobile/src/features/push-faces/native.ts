import { requireOptionalNativeModule } from "expo";
import { Directory, File } from "expo-file-system";

/**
 * Where the faces of the app's pushes are saved (ADR 0071, addendum of 2026-12-10), through modules/push-faces: the
 * app group on the iPhone (its notification service extension reads them), the app's files on Android (its
 * notification receiver does). A build without the module saves none, and its pushes keep the app's icon.
 */
interface PushFacesNative {
  directory(): string | null;
  /** Android alone: an agent's drawings for a call that rings with the app closed (`ringNumbers`). */
  keepRing?(id: string, drawings: Float32Array): void;
}

const native = requireOptionalNativeModule<PushFacesNative>("PushFaces");

/** Keeps an agent's drawings for its ring beside its face; null where the phone draws no ring of ours (the iPhone). */
export const keepRing = native?.keepRing
  ? (id: string, drawings: Float32Array) => native.keepRing?.(id, drawings)
  : null;

/** The faces' folder, made if missing; null in a build without it. */
export function pushFacesFolder(): Directory | null {
  try {
    const uri = native?.directory();
    return uri ? new Directory(uri.replace(/\/+$/, "")) : null;
  } catch {
    return null;
  }
}

/** The saved face of this agent or person, a file's address; null without one. */
export function pushFace(id: string): string | null {
  const folder = id ? pushFacesFolder() : null;
  const file = folder && new File(folder, `${id}.png`);
  return file?.exists ? file.uri : null;
}

let forgotten = 0;
/** How often the faces were forgotten: a writer still at work since stops, or it would save the last account's again. */
export const facesForgotten = () => forgotten;

/** Signing out: the faces go with the account (the next one's are saved anew). */
export async function forgetPushFaces(): Promise<void> {
  forgotten++;
  try {
    const folder = pushFacesFolder();
    if (folder?.exists) folder.delete();
  } catch {}
}
