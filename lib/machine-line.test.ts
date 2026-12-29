import { describe, expect, it } from "vitest";
import { machineName, shortNameFrom } from "./machine-line";

describe("machineName", () => {
  it.each([
    ["bbx-thr-btngfu6amd", "Unikraft Cloud (btngfu6amd)"],
    [
      "bbx-environment-ec699ee2-c38e-45ad-b40f-2abf039fed4d",
      "Unikraft Cloud (ec699ee2)",
    ],
    [
      "bbx-machine-1f0c9a77-6d1e-4b5a-9c3e-0a4b7d2e8f61",
      "Unikraft Cloud (1f0c9a77)",
    ],
    [
      "team-environment-ec699ee2-c38e-45ad-b40f-2abf039fed4d",
      "Unikraft Cloud (ec699ee2)",
    ],
    ["bbx-my-own-key", "Unikraft Cloud (my-own-key)"],
    ["", "Unikraft Cloud sandbox"],
  ])("shortens the instance name %j to %j", (instanceName, expected) => {
    expect(machineName(instanceName)).toBe(expected);
  });
});

describe("shortNameFrom", () => {
  it.each([
    ["Unikraft Cloud (btngfu6amd)", "btngfu6amd"],
    ["  Unikraft Cloud (ec699ee2)  ", "ec699ee2"],
    ["Unikraft Cloud sandbox bbx-thr-btngfu6amd", "btngfu6amd"],
    [
      "Unikraft Cloud sandbox bbx-environment-ec699ee2-c38e-45ad-b40f-2abf039fed4d",
      "ec699ee2",
    ],
  ])("reads the machine line %j as %j", (text, expected) => {
    expect(shortNameFrom(text)).toBe(expected);
  });

  it.each([
    "Unikraft Cloud Sandbox",
    "Unikraft Cloud sandbox",
    "Unikraft Cloud sandbox thr-1",
    "Unikraft Cloud (ec699ee2) · Worktree",
    "my-laptop",
    "",
  ])("ignores %j", (text) => {
    expect(shortNameFrom(text)).toBeNull();
  });
});
