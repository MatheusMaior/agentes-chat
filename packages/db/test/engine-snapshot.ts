import type { PGlite } from "@electric-sql/pglite";

type Operations = Record<string, ((...args: never[]) => unknown) | undefined>;

interface FileNode {
  parent: FileNode;
  /** The next node in the same slot of the name table. */
  name_next?: FileNode;
  /** A file's bytes (an `Int8Array` once Postgres wrote it), or a folder's nodes by name. */
  contents?: Uint8Array | Int8Array | Record<string, FileNode> | null;
  node_ops: Operations;
  stream_ops: Operations;
}

/** The parts of PGlite's Emscripten module that hold state (its own types leave some out). */
interface Engine {
  HEAPU8: Uint8Array;
  ___stack_pointer: { value: number };
  FS: { root: FileNode; nameTable: (FileNode | undefined)[]; streams: ({ shared: object } | null)[] };
}

const MB = 1024 * 1024;

const isFolder = (contents: NonNullable<FileNode["contents"]>): contents is Record<string, FileNode> =>
  !ArrayBuffer.isView(contents);

/**
 * Remembers an in-memory PGlite as it is now. The returned function puts it back, so one started Postgres serves
 * many tests; false when it can't, and the database must not be used again.
 *
 * Compiled to WebAssembly, Postgres keeps everything (caches, settings, sequences, prepared statements, locks) in its
 * linear memory, its stack pointer and its files, here in Emscripten's memory filesystem. All of it goes back byte for
 * byte. What does not is the function table, which grows when Postgres loads a library: the caller checks that.
 * This reads Emscripten's internals; `engine-snapshot.test.ts` fails when a new PGlite changes them.
 */
export function snapshotEngine(pg: PGlite): () => boolean {
  const engine = pg.Module as unknown as Engine;
  const { FS } = engine;

  const size = engine.HEAPU8.length;
  const zeros = new Uint8Array(MB);
  let used = size;
  while (used > MB && Buffer.compare(engine.HEAPU8.subarray(used - MB, used), zeros) === 0) used -= MB;
  const memory = engine.HEAPU8.slice(0, used);
  const stackPointer = engine.___stack_pointer.value;

  const names = [...FS.nameTable];
  const streams = FS.streams.map((stream) => stream && { stream, fields: { ...stream }, shared: { ...stream.shared } });
  const nodes = new Map<FileNode, FileNode>();

  // Contents are never copied here nor on the way back: whatever is about to change a remembered file or folder in
  // place changes a copy.
  const changing = (node: FileNode) => {
    const { contents } = node;
    if (!contents || contents !== nodes.get(node)?.contents) return;
    node.contents = isFolder(contents) ? { ...contents } : contents.slice();
  };
  const before = (operations: Operations, name: string, changed: (...args: never[]) => FileNode[]) => {
    const operation = operations[name];
    if (!operation) return;
    operations[name] = (...args) => {
      changed(...args).forEach(changing);
      return operation(...args);
    };
  };
  // One table of operations serves every file, and one every folder.
  const hooked = new Set<Operations>();
  const remember = (node: FileNode) => {
    nodes.set(node, { ...node });
    if (!node.contents) return;
    if (!hooked.has(node.node_ops)) {
      hooked.add(node.node_ops);
      before(node.stream_ops, "write", (stream: { node: FileNode }) => [stream.node]);
      before(node.node_ops, "rename", (moved: FileNode, folder: FileNode) => [moved.parent, folder]);
      for (const name of ["mknod", "symlink", "unlink", "rmdir"]) {
        before(node.node_ops, name, (folder: FileNode) => [folder]);
      }
    }
    if (isFolder(node.contents)) Object.values(node.contents).forEach(remember);
  };
  remember(FS.root);
  // Mounts and pipes are in no folder, yet the name table's chains run through them.
  for (const first of names) {
    for (let node = first; node; node = node.name_next) if (!nodes.has(node)) remember(node);
  }

  return () => {
    // Memory never shrinks, and Postgres would take what it grew by for new.
    if (engine.HEAPU8.length !== size) return false;
    engine.HEAPU8.set(memory);
    engine.HEAPU8.fill(0, used);
    engine.___stack_pointer.value = stackPointer;
    FS.nameTable.splice(0, FS.nameTable.length, ...names);
    for (const [node, fields] of nodes) Object.assign(node, fields);
    FS.streams.splice(0, FS.streams.length, ...streams.map((kept) => (kept ? kept.stream : null)));
    for (const kept of streams) {
      if (!kept) continue;
      Object.assign(kept.stream, kept.fields);
      Object.assign(kept.stream.shared, kept.shared);
    }
    return true;
  };
}
