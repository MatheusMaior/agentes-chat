/** The part of Rolldown's chunking context needed to follow the web app's imports. */
interface ModuleGraph {
  getModuleInfo(id: string): { importedIds: readonly string[]; dynamicallyImportedIds: readonly string[] } | null;
}

const webSource = /\/apps\/web\/src\/.*\.tsx?$/;

/** The phone's two pages and the public drive run without the workspace. Keep their modules, including
 * the drive's lazy document viewers and everything those import statically, out of its startup chunk. */
function separateModules(pages: readonly string[], graph: ModuleGraph) {
  const sources = new Set(pages);
  const viewers = new Set<string>();
  for (const id of sources) {
    const info = graph.getModuleInfo(id);
    if (!info) continue;
    for (const dep of info.importedIds) if (webSource.test(dep)) sources.add(dep);
    for (const dep of info.dynamicallyImportedIds) if (webSource.test(dep)) viewers.add(dep);
  }
  for (const id of viewers) {
    for (const dep of graph.getModuleInfo(id)?.importedIds ?? []) if (webSource.test(dep)) viewers.add(dep);
  }
  return new Set([...sources, ...viewers]);
}

export function workspaceChunks(pages: readonly string[]) {
  const separate = new WeakMap<ModuleGraph, Set<string>>();
  // Only combine modules already needed at startup and shared by multiple entries. Leave each page's
  // private code with that page, and let Rolldown split the dynamic route components as usual.
  const shared = {
    tags: ["$initial" as const],
    minShareCount: 2,
    includeDependenciesRecursively: false,
  };
  return [
    { ...shared, name: "router", test: /\/@tanstack\/(?:react-router|router-core|history|store|react-store)\// },
    {
      ...shared,
      test: webSource,
      debugName: "workspace",
      name(id: string, graph: ModuleGraph) {
        let excluded = separate.get(graph);
        if (!excluded) {
          excluded = separateModules(pages, graph);
          separate.set(graph, excluded);
        }
        return excluded.has(id) ? null : "workspace";
      },
    },
  ];
}
