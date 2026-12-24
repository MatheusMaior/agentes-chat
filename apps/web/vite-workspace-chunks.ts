/** The part of Rolldown's chunking context needed to follow the web app's imports. */
interface ModuleGraph {
  getModuleInfo(
    id: string,
  ): { importedIds: readonly string[]; dynamicallyImportedIds: readonly string[]; code?: string | null } | null;
}

const webSource = /\/apps\/web\/src\/.*\.tsx?$/;
const packageSource = /\/packages\/[\w-]+\/src\/.*\.tsx?$/;
/** Up to this much code a module is small: alone in a file, the request costs more than its bytes. */
const SMALL_MODULE = 16_000;

/**
 * Whether a module is small, and all it imports, down to the last, is small modules `allowed` lets in: no library.
 * A chunk made of such modules alone imports no other chunk that could import it back. Two chunks waiting for each
 * other break the page: the first to run finds the other's values missing.
 */
function onlySmall(id: string, graph: ModuleGraph, allowed: (id: string) => boolean): boolean {
  const sources = new Set([id]);
  for (const source of sources) {
    if (!allowed(source)) return false;
    const info = graph.getModuleInfo(source);
    if (!info?.code || info.code.length > SMALL_MODULE) return false;
    for (const dep of info.importedIds) sources.add(dep);
  }
  return true;
}

/** The phone's two pages and the public drive run without the workspace. Keep their modules, including
 * the drive's lazy document viewers and everything those import statically, out of its startup chunk. */
function separateModules(pages: readonly string[], graph: ModuleGraph) {
  const sources = new Set(pages);
  const viewers = new Set<string>();
  for (const id of sources) {
    const info = graph.getModuleInfo(id);
    if (!info) continue;
    for (const dep of info.importedIds) if (webSource.test(dep) || packageSource.test(dep)) sources.add(dep);
    for (const dep of info.dynamicallyImportedIds) if (webSource.test(dep)) viewers.add(dep);
  }
  for (const id of viewers) {
    for (const dep of graph.getModuleInfo(id)?.importedIds ?? []) if (webSource.test(dep)) viewers.add(dep);
  }
  return new Set([...sources, ...viewers]);
}

export function workspaceChunks(pages: readonly string[]) {
  const separate = new WeakMap<ModuleGraph, Set<string>>();
  const isSeparate = (id: string, graph: ModuleGraph) => {
    let excluded = separate.get(graph);
    if (!excluded) {
      excluded = separateModules(pages, graph);
      separate.set(graph, excluded);
    }
    return excluded.has(id);
  };
  // Only combine modules already needed at startup and shared by multiple entries. Leave each page's
  // private code with that page, and let Rolldown split the dynamic route components as usual.
  const shared = {
    tags: ["$initial" as const],
    minShareCount: 2,
    includeDependenciesRecursively: false,
  };
  const inPackages = (id: string) => packageSource.test(id);
  const ofOurs = (id: string) => webSource.test(id) || inPackages(id);
  const initial = new WeakMap<ModuleGraph, Set<string>>();
  return [
    { ...shared, name: "router", test: /\/@tanstack\/(?:react-router|router-core|history|store|react-store)\// },
    {
      ...shared,
      test: webSource,
      debugName: "workspace",
      name: (id: string, graph: ModuleGraph) => (isSeparate(id, graph) ? null : "workspace"),
    },
    // The packages' small modules, each otherwise a file of its own: first the start's.
    {
      ...shared,
      test: packageSource,
      debugName: "start",
      name: (id: string, graph: ModuleGraph) =>
        onlySmall(id, graph, (m) => inPackages(m) && !isSeparate(m, graph)) ? "start" : null,
    },
    // Takes nothing: it notes what else a page starts with, which the group below leaves alone. Rolldown offers every
    // module to one group before it goes on to the next.
    {
      tags: ["$initial" as const],
      includeDependenciesRecursively: false,
      debugName: "initial",
      name(id: string, graph: ModuleGraph) {
        initial.set(graph, (initial.get(graph) ?? new Set()).add(id));
        return null;
      },
    },
    // Then those that at least this many of the workspace's pages and dialogs share.
    {
      test: /\/(?:apps\/web|packages\/[\w-]+)\/src\/.*\.tsx?$/,
      minShareCount: 5,
      includeDependenciesRecursively: false,
      debugName: "shared",
      name: (id: string, graph: ModuleGraph) =>
        onlySmall(id, graph, (m) => ofOurs(m) && !initial.get(graph)?.has(m)) ? "shared" : null,
    },
  ];
}
