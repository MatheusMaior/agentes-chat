import { describe, expect, test } from "bun:test";
import { isGitHostAddress, isHttpsUrl, keyPageOf } from "../src/lib/custom-tools";

describe("a git host's address, as the server takes it", () => {
  test("https:// or a bare host the server puts https:// before", () => {
    expect(isGitHostAddress("https://gitlab.com")).toBe(true);
    expect(isGitHostAddress("HTTPS://GitLab.Example")).toBe(true);
    expect(isGitHostAddress("gitlab.corp.example")).toBe(true);
    expect(isGitHostAddress("git.corp.example/team")).toBe(true);
    expect(isGitHostAddress("git.corp.example:8443")).toBe(true);
  });

  test("no http://, another scheme, credentials, empty or spaces", () => {
    expect(isGitHostAddress("http://git.corp.example")).toBe(false);
    expect(isGitHostAddress("ftp://git.corp.example")).toBe(false);
    expect(isGitHostAddress("https://")).toBe(false);
    expect(isGitHostAddress("")).toBe(false);
    expect(isGitHostAddress("git corp")).toBe(false);
    expect(isGitHostAddress("user:pass@git.corp.example")).toBe(false);
  });

  test("isHttpsUrl stays https:// only", () => {
    expect(isHttpsUrl("https://mcp.example.com")).toBe(true);
    expect(isHttpsUrl("mcp.example.com")).toBe(false);
  });
});

test("where a service makes its key: none for one not listed, nor for a GitLab at the person's own address", () => {
  expect(keyPageOf("stripe")).toBe("https://dashboard.stripe.com/apikeys");
  expect(keyPageOf("gitlab")).toStartWith("https://gitlab.com/");
  expect(keyPageOf("gitlab", "https://gitlab.corp.example")).toBeNull();
  for (const id of ["acme-tickets", "toString", "", null, undefined]) expect(keyPageOf(id)).toBeNull();
});
