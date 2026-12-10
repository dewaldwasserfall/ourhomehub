/**
 * The bunq allowlist: HomeHub may only set up a connection, open sessions and
 * read accounts and payments. Everything that could move money, request money
 * or touch cards must be refused, and no code may reach bunq around call().
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { isAllowedBunqRequest } from "../../src/lib/bunq/api";

describe("bunq allowlist", () => {
  it("allows the setup calls and the two reads HomeHub uses", () => {
    expect(isAllowedBunqRequest("POST", "/installation")).toBe(true);
    expect(isAllowedBunqRequest("POST", "/device-server")).toBe(true);
    expect(isAllowedBunqRequest("POST", "/session-server")).toBe(true);
    expect(isAllowedBunqRequest("GET", "/user/12/monetary-account?count=100")).toBe(true);
    expect(isAllowedBunqRequest("GET", "/user/12/monetary-account/34/payment?count=200")).toBe(true);
    expect(isAllowedBunqRequest("GET", "/user/12/monetary-account/34/payment?count=200&older_id=99")).toBe(true);
  });

  it("refuses anything that could move or request money, or touch cards", () => {
    expect(isAllowedBunqRequest("POST", "/user/12/monetary-account/34/payment")).toBe(false);
    expect(isAllowedBunqRequest("POST", "/user/12/monetary-account/34/draft-payment")).toBe(false);
    expect(isAllowedBunqRequest("POST", "/user/12/monetary-account/34/request-inquiry")).toBe(false);
    expect(isAllowedBunqRequest("POST", "/user/12/monetary-account-bank")).toBe(false);
    expect(isAllowedBunqRequest("PUT", "/user/12/card/5")).toBe(false);
    expect(isAllowedBunqRequest("GET", "/user/12/card")).toBe(false);
    expect(isAllowedBunqRequest("DELETE", "/user/12/monetary-account/34")).toBe(false);
  });

  it("refuses tricks: extra path, traversal, odd queries, queries on POSTs", () => {
    expect(isAllowedBunqRequest("GET", "/user/12/monetary-account/34/payment/56")).toBe(false);
    expect(isAllowedBunqRequest("GET", "/user/12/monetary-account/../card")).toBe(false);
    expect(isAllowedBunqRequest("GET", "/user/12/monetary-account?count=100&action=pay")).toBe(false);
    expect(isAllowedBunqRequest("GET", "/user/12/monetary-account?count=abc")).toBe(false);
    expect(isAllowedBunqRequest("POST", "/session-server?x=1")).toBe(false);
    expect(isAllowedBunqRequest("GET", "//evil.example/installation")).toBe(false);
    expect(isAllowedBunqRequest("GET", "user/12/monetary-account")).toBe(false);
  });

  it("has no other route to bunq: only call() and the OAuth token exchange use fetch", () => {
    // Step 1: api.ts may contain exactly two fetch( calls.
    const api = readFileSync(path.resolve(__dirname, "../../src/lib/bunq/api.ts"), "utf8");
    expect(api.match(/\bfetch\(/g)?.length).toBe(2);
    expect(api).toContain("if (!isAllowedBunqRequest(method, path))");

    // Step 2: nothing else in src/ talks to the bunq API host directly.
    const { execSync } = require("node:child_process") as typeof import("node:child_process");
    const hits = execSync(`grep -rln "api.bunq.com" ${path.resolve(__dirname, "../../src")} || true`)
      .toString()
      .trim()
      .split("\n")
      .filter(Boolean);
    expect(hits.map((f) => path.basename(f))).toEqual(["api.ts"]);
  });
});
