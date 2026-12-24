import { expect, test } from "bun:test";
import { codingAppIds, codingApps } from "@agenteschat/providers/coding";
import { allowsRequestedApp, requestedApp } from "../src/coding/project-request";
import {
  projectName,
  projectOptions,
  projectPath,
  publicProject,
  repositoryKey,
  resolveLaunch,
  resolveProject,
} from "../src/coding/projects";

const shop = { id: "web", name: "Shop", repository: "github.com/example/shop", path: "/private/Work/Shop" };
const api = { id: "api", name: "Shop API", repository: "github.com/example/api", path: "/private/API" };
const fork = { id: "fork", name: "Shop", repository: "github.com/fork/shop", path: "/private/Fork" };
const projects = [shop, api, fork];

test("exact project titles, repository links and absolute folders select the right target without fuzzy fallback", () => {
  for (const project of [
    "SHOP api",
    "example/API",
    "https://github.com/Example/API.git",
    "github.com/example/api",
    "git@github.com:example/api.git",
    "ssh://git@github.com/example/api.git",
    "https://github.com/example/api/tree/main",
    "/private/API/",
  ]) {
    expect(resolveProject(projects, { project, defaultProjectId: shop.id })).toMatchObject({
      status: "matched",
      project: api,
    });
  }
  for (const project of [
    "Sh",
    "Shop-API",
    "/private/api",
    "API",
    "/private/Work/../API",
    "/private//API",
    "example/shop2",
    "https://github.com/unknown/api",
    "",
  ]) {
    expect(resolveProject(projects, { project, defaultProjectId: shop.id })).toMatchObject({ status: "missing" });
  }
  expect(projectPath("C:\\src\\app\\")).toBe("C:/src/app");
  expect(projectPath("/")).toBeUndefined();
  expect(projectPath("projects/app")).toBeUndefined();
});

test("discovery and settings keep credentials and checkout paths private and distinguish duplicate names", () => {
  for (const value of [
    "https://name:secret@github.com/example/shop",
    "https://github.com/example/shop?token=secret",
    "file:///private/Work",
    "https://github.com/example/../shop",
    "github.com/example/shop\n",
  ]) {
    expect(repositoryKey(value)).toBeUndefined();
  }
  expect(publicProject(shop)).toEqual({ id: "web", name: "Shop", repository: shop.repository });
  expect(projectName({ ...shop, name: shop.path })).toBe("web");
  expect(projectName({ ...shop, name: "https://user:secret@example.com/owner/shop" })).toBe("web");
  const choices = projectOptions([...projects, { ...shop, id: "other", path: "/elsewhere" }]);
  expect(choices[1]?.name).toBe("Shop API");
  expect(new Set(choices.map((p) => p.name)).size).toBe(4);
  expect(JSON.stringify(choices)).not.toContain("/private");
});

test("only an implicit request can use a default or the only available project", () => {
  expect(resolveProject([], { defaultProjectId: "web" }).status).toBe("empty");
  expect(resolveProject([api], { defaultProjectId: "web" }).status).toBe("stale_default");
  expect(resolveProject([api], { projectId: "gone", defaultProjectId: "api" }).status).toBe("missing");
  expect(resolveProject(projects, {}).status).toBe("choose");
  expect(resolveProject([api], {})).toMatchObject({ status: "matched", project: api });
  expect(resolveProject(projects, { defaultProjectId: "api" })).toMatchObject({ status: "matched", project: api });
  expect(resolveProject(projects, { project: "shop", projectId: "web", defaultProjectId: "web" }).status).toBe(
    "ambiguous",
  );
  expect(resolveProject(projects, { project: "example/api", projectId: "web" }).status).toBe("mismatch");
  expect(resolveProject([api], { project: "Shop" }).status).toBe("missing");
});

test("ordinary project talk and relative file paths leave the saved project alone", () => {
  const input = { defaultProjectId: shop.id };
  for (const text of [
    "the project has a failing test, fix it",
    "o projeto tem um bug no login, corrige",
    "no repositório tem um teste quebrando",
    "use t3 to fix the folder structure",
    "tests are failing on main, check the repo please",
    "fix the login in src/app",
  ]) {
    expect(resolveLaunch([shop, api], input, [text])).toEqual({ status: "matched", project: shop });
    expect(resolveLaunch([shop, api], {}, [text]).status).toBe("choose");
  }
  expect(resolveLaunch(projects, input, ["The project has a failing test in repo example/api."])).toEqual({
    status: "matched",
    project: api,
  });
  expect(resolveLaunch(projects, input, ["O projeto tem um bug no projeto Shop API."])).toMatchObject({
    project: api,
  });
  expect(resolveLaunch(projects, input, ["Fix in src/app in example/api."])).toMatchObject({ project: api });
});

test("request and answer constrain the launch even if an agent drops or changes a project", () => {
  const input = { defaultProjectId: "web" };
  expect(resolveLaunch(projects, input, ["No projeto Shop API ajuste o total."])).toMatchObject({
    status: "matched",
    project: api,
  });
  expect(resolveLaunch(projects, input, ["No projeto Shop ajuste o total.", "sim"]).status).toBe("ambiguous");
  expect(resolveLaunch(projects, { project: "example/shop" }, ["No projeto Shop ajuste o total.", "sim"]).status).toBe(
    "ambiguous",
  );
  expect(
    resolveLaunch(projects, { project: "Shop" }, ["No projeto Shop ajuste o total.", "Shop · github.com/fork/shop"]),
  ).toMatchObject({ status: "matched", project: fork });
  expect(resolveLaunch(projects, { projectId: "fork" }, ["Use o projeto Shop", "/private/Work/Shop"]).status).toBe(
    "mismatch",
  );
  expect(resolveLaunch(projects, input, ['Use o projeto "Old Shop"', "Shop API"])).toMatchObject({
    status: "matched",
    project: api,
  });
  expect(resolveLaunch(projects, input, ["Fix https://github.com/example/lost"]).status).toBe("missing");
  expect(resolveLaunch(projects, input, ['Use o projeto "Old Shop"']).status).toBe("missing");
  expect(resolveLaunch(projects, input, ["Use a pasta /private/lost"]).status).toBe("missing");
  expect(resolveLaunch(projects, input, ["Use o projeto Shop", "example/lost"]).status).toBe("missing");
  expect(resolveLaunch(projects, { ...input, project: "example/lost" }, ["Corrija em example/lost."]).status).toBe(
    "missing",
  );
  expect(resolveLaunch(projects, input, ["Fix in src/file.ts"])).toMatchObject({ status: "matched", project: shop });
  expect(resolveLaunch(projects, input, ["No projeto Shop API, teste a busca."])).toMatchObject({ project: api });
  expect(resolveLaunch(projects, { project: "example/shop" }, ["Use o repo example/api"]).status).toBe("mismatch");
  expect(resolveLaunch(projects, input, ["Use a pasta /private/API"])).toMatchObject({
    status: "matched",
    project: api,
  });
  const windows = { ...api, path: "C:/work/API" };
  expect(resolveLaunch([shop, windows], input, [String.raw`Use a pasta C:\work\API`])).toMatchObject({
    status: "matched",
    project: windows,
  });
});

test("two different GitHub links need a choice even when only one is local", () => {
  const input = { defaultProjectId: "web", projectId: "web" };
  const request = "Compare https://github.com/example/shop com https://github.com/example/missing";
  expect(resolveLaunch(projects, input, [request])).toEqual({ status: "ambiguous", candidates: [shop] });
  expect(resolveLaunch(projects, input, [request, "example/shop"])).toEqual({ status: "matched", project: shop });
  const repeated = "Fix https://github.com/example/Shop in https://github.com/example/shop/pull/4";
  expect(resolveLaunch(projects, input, [repeated])).toEqual({ status: "matched", project: shop });
});

test("the catalog's names and aliases work in chat and remain distinct from longer words", () => {
  for (const id of codingAppIds) {
    const app = codingApps[id];
    for (const name of [app.label, id, ...("aliases" in app ? app.aliases : [])]) {
      expect(requestedApp([`@dev use ${name.toUpperCase()} for the checkout`])).toBe(id);
      expect(requestedApp([`Não use ${name}`])).toBeUndefined();
    }
    expect(requestedApp([`use ${id}extra`])).toBeUndefined();
  }
});

test("an app change needs a clear choice, not the existence of a second connection", () => {
  expect(requestedApp(["@dev usa o Maestri no projeto Shop"])).toBe("maestri");
  expect(requestedApp(["use T3 Code or Maestri"])).toBeUndefined();
  expect(requestedApp(["No Maestri", "Orca · Studio"])).toBe("orca");
  expect(requestedApp(["Não use o Maestri"])).toBeUndefined();
  expect(requestedApp(["Use o T3 Code", "Orca · Mac"])).toBe("orca");
  expect(requestedApp(["Use o Orca", "T3 Code"])).toBe("t3");
  expect(requestedApp(["Use o T3 Code", "Sim"])).toBe("t3");
  expect(requestedApp(["Não use o Orca"])).toBeUndefined();
  expect(requestedApp(["use Orca or T3 Code"])).toBeUndefined();
});

test("an answer can withdraw an earlier choice and name a different app", () => {
  const correction = ["Use o T3 Code", "Não use o T3 Code. Use o Maestri"];
  expect(requestedApp(correction)).toBe("maestri");
  expect(allowsRequestedApp(correction, "t3")).toBe(false);
  expect(allowsRequestedApp(correction, "maestri")).toBe(true);
  expect(requestedApp(["Don't use Orca, use T3 Code"])).toBe("t3");
  expect(requestedApp(["Confira o fluxo sem login no T3 Code"])).toBe("t3");
  const withdrawn = ["Use o T3 Code", "Não quero usar o T3 Code", "Sim"];
  expect(requestedApp(withdrawn)).toBeUndefined();
  expect(allowsRequestedApp(withdrawn, "t3")).toBe(false);
  expect(allowsRequestedApp([...withdrawn, "Use o T3 Code"], "t3")).toBe(true);
});
