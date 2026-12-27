import { describe, expect, it } from "vitest";
import { parseEnv } from "../src/env";

const valid = {
  DATABASE_URL: "postgres://localhost/mirro",
  AUTH_SECRET: "a".repeat(32),
  INTERNAL_SECRET: "b".repeat(32),
};

describe("parseEnv", () => {
  it("accepts a valid environment and fills defaults", () => {
    expect(parseEnv(valid)).toMatchObject({ SYNC_PORT: 4001, SYNC_WS_URL: "ws://localhost:4001" });
  });

  it("names a missing variable", () => {
    expect(() => parseEnv({ ...valid, DATABASE_URL: undefined })).toThrow(/DATABASE_URL/);
  });

  it("rejects a short secret without printing it", () => {
    let message = "";
    try {
      parseEnv({ ...valid, AUTH_SECRET: "hunter2" });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/AUTH_SECRET/);
    expect(message).not.toContain("hunter2");
  });

  it("keeps eval hooks off unless the flag is exactly true", () => {
    expect(parseEnv(valid).ENABLE_EVAL_HOOKS).toBe(false);
    expect(parseEnv({ ...valid, ENABLE_EVAL_HOOKS: "yes" }).ENABLE_EVAL_HOOKS).toBe(false);
    expect(parseEnv({ ...valid, ENABLE_EVAL_HOOKS: "true" }).ENABLE_EVAL_HOOKS).toBe(true);
  });

  it("treats an empty Gemini key as missing and fills the model", () => {
    expect(parseEnv({ ...valid, GEMINI_API_KEY: "", GEMINI_MODEL: "" })).toMatchObject({
      GEMINI_API_KEY: undefined,
      GEMINI_MODEL: "gemini-3.5-flash-lite",
    });
  });

  it("adds http:// to a sync address given without a scheme", () => {
    expect(parseEnv({ ...valid, SYNC_HTTP_URL: "mirro-sync-ab12:10000" }).SYNC_HTTP_URL).toBe("http://mirro-sync-ab12:10000");
    expect(parseEnv({ ...valid, SYNC_HTTP_URL: "https://sync.example" }).SYNC_HTTP_URL).toBe("https://sync.example");
    expect(parseEnv(valid).SYNC_HTTP_URL).toBe("http://localhost:4001");
  });

  it("listens on the host's PORT unless SYNC_PORT is set", () => {
    expect(parseEnv({ ...valid, PORT: "5123" }).SYNC_PORT).toBe(5123);
    expect(parseEnv({ ...valid, PORT: "5123", SYNC_PORT: "4002" }).SYNC_PORT).toBe(4002);
    expect(parseEnv(valid).SYNC_PORT).toBe(4001);
  });
});
