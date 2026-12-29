import { describe, expect, it } from "vitest";
import { formatEnv, parseEnv } from "./env-lines";

describe("parseEnv", () => {
  it("reads back what formatEnv writes", () => {
    const env = {
      URL: "https://example.com/?a=b",
      EMPTY: "",
      KEY: "line 1\nline 2",
      PADDED: " x ",
      QUOTED: '"x"',
    };
    expect(parseEnv(formatEnv(env))).toEqual(env);
  });

  it("ignores empty lines and spaces around the name", () => {
    expect(parseEnv("\n  A = 1 \n\nB=2\n")).toEqual({ A: "1", B: "2" });
  });

  it.each(["A", "=1", "A B=1"])("refuses the line %j", (line) => {
    expect(() => parseEnv(line)).toThrow(`This line is different: ${line}`);
  });
});
