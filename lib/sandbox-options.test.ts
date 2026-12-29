import { describe, expect, it } from "vitest";
import {
  addPort,
  parseSandboxOptions,
  sizeOf,
  submissionFor,
} from "./sandbox-options";

describe("parseSandboxOptions", () => {
  it("reads back a selection that bb stored", () => {
    const stored = {
      vcpus: 2,
      memoryMb: 8192,
      image: "ubuntu:latest",
      ports: [8080, 3000],
    };
    expect(submissionFor(parseSandboxOptions(stored))).toEqual(stored);
  });

  it.each([null, "8080", { ports: ["8080"], vcpus: "2" }])(
    "reads %j as no selection",
    (stored) => {
      expect(submissionFor(parseSandboxOptions(stored))).toBeNull();
    },
  );
});

describe("sizeOf", () => {
  it("fills a stored size that has only one part", () => {
    const fallback = { vcpus: 2, memoryMb: 4096 };
    expect(sizeOf({ vcpus: 8, ports: [] }, fallback)).toEqual({
      vcpus: 8,
      memoryMb: 4096,
    });
  });
});

describe("addPort", () => {
  it.each([
    ["0", "Enter a port from 1 to 65535."],
    ["65536", "Enter a port from 1 to 65535."],
    ["http", "Enter a port from 1 to 65535."],
    ["8080", "Port 8080 is in the list."],
  ])("refuses %s", (raw, message) => {
    expect(() => addPort([8080], raw)).toThrow(message);
  });
});
