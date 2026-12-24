import { describe, expect, it, vi } from "vitest";
import { PermanentError, RetryableError, geminiLlm } from "../src/llm";

const request = { system: "be a diagram tool", prompt: "a shop", schema: { type: "object" } };

function fakeFetch(status: number, body: unknown) {
  return vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
    Response.json(body, { status }),
  );
}

describe("Gemini adapter", () => {
  it("sends the key in a header and asks for JSON", async () => {
    const fetch = fakeFetch(200, { candidates: [{ content: { parts: [{ text: '{"nodes":[]}' }] } }] });
    const llm = geminiLlm({ apiKey: "secret-key", model: "gemini-test", fetch });

    expect(await llm.generateJson(request)).toBe('{"nodes":[]}');
    const [url, init] = fetch.mock.calls[0]!;
    expect(String(url)).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-test:generateContent",
    );
    expect(String(url)).not.toContain("secret-key");
    expect((init!.headers as Record<string, string>)["x-goog-api-key"]).toBe("secret-key");
    const body = JSON.parse(String(init!.body));
    expect(body.systemInstruction.parts[0].text).toBe("be a diagram tool");
    expect(body.contents[0].parts[0].text).toBe("a shop");
    expect(body.generationConfig).toMatchObject({
      responseMimeType: "application/json",
      responseJsonSchema: { type: "object" },
    });
  });

  it("skips thinking parts", async () => {
    const fetch = fakeFetch(200, {
      candidates: [{ content: { parts: [{ text: "let me think", thought: true }, { text: "{}" }] } }],
    });
    expect(await geminiLlm({ apiKey: "k", model: "m", fetch }).generateJson(request)).toBe("{}");
  });

  it("retries rate limits and server errors, but not a bad key", async () => {
    const call = (status: number) =>
      geminiLlm({ apiKey: "k", model: "m", fetch: fakeFetch(status, { error: { message: "x" } }) }).generateJson(
        request,
      );
    vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(call(429)).rejects.toThrow(RetryableError);
    await expect(call(503)).rejects.toThrow(RetryableError);
    await expect(call(403)).rejects.toThrow(PermanentError);
    await expect(call(400)).rejects.toThrow(PermanentError);
  });

  it("reports a blocked prompt and a network failure", async () => {
    const blocked = fakeFetch(200, { promptFeedback: { blockReason: "SAFETY" } });
    await expect(geminiLlm({ apiKey: "k", model: "m", fetch: blocked }).generateJson(request)).rejects.toThrow(
      PermanentError,
    );
    const offline = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    await expect(geminiLlm({ apiKey: "k", model: "m", fetch: offline }).generateJson(request)).rejects.toThrow(
      RetryableError,
    );
  });
});
