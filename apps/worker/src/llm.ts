/** The only thing the worker needs from a language model. Tests use a fake one. */
export interface Llm {
  /** Returns the model's raw text, which should be JSON matching `schema`. */
  generateJson(request: { system: string; prompt: string; schema: object }): Promise<string>;
}

/** Trying again will not help (bad key, refused prompt). The message is shown to the user. */
export class PermanentError extends Error {}

/** Might work on a later try (rate limit, timeout, server error). */
export class RetryableError extends Error {}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface GeminiOptions {
  apiKey: string;
  model: string;
  /** Called after every answered call, with the tokens it was billed for. */
  onUsage?: (usage: TokenUsage) => unknown;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

const GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/models";

interface GeminiResponse {
  candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] }; finishReason?: string }[];
  promptFeedback?: { blockReason?: string };
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
  error?: { message?: string };
}

export function geminiLlm({ apiKey, model, onUsage, fetch = globalThis.fetch, timeoutMs = 45_000 }: GeminiOptions): Llm {
  return {
    async generateJson({ system, prompt, schema }) {
      let response: Response;
      try {
        response = await fetch(`${GEMINI_URL}/${encodeURIComponent(model)}:generateContent`, {
          method: "POST",
          // The key goes in a header, never in the URL, so it cannot end up in logs.
          headers: { "x-goog-api-key": apiKey, "content-type": "application/json" },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: system }] },
            contents: [{ role: "user", parts: [{ text: prompt }] }],
            generationConfig: {
              responseMimeType: "application/json",
              responseJsonSchema: schema,
              maxOutputTokens: 8192,
            },
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        throw new RetryableError(`Gemini unreachable: ${(error as Error).message}`);
      }

      const body = (await response.json().catch(() => ({}))) as GeminiResponse;
      if (!response.ok) {
        const detail = `Gemini ${response.status}: ${body.error?.message ?? "no details"}`;
        if (response.status === 429 || response.status >= 500) throw new RetryableError(detail);
        console.error(detail);
        throw new PermanentError(
          response.status === 400
            ? "The AI service rejected the request."
            : "The AI service is not set up correctly on this server.",
        );
      }
      // Billed even when the answer turns out unusable, so it counts toward the daily limit.
      const usage = body.usageMetadata;
      if (usage && onUsage) {
        try {
          await onUsage({
            inputTokens: usage.promptTokenCount ?? 0,
            // Thinking is billed as output.
            outputTokens: (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0),
          });
        } catch (error) {
          console.error("Could not record AI usage:", error);
        }
      }
      if (body.promptFeedback?.blockReason) {
        throw new PermanentError("The AI refused this request. Try describing it differently.");
      }
      const parts = body.candidates?.[0]?.content?.parts ?? [];
      // Thinking models can return their reasoning as separate parts; keep only the answer.
      return parts
        .filter((part) => !part.thought)
        .map((part) => part.text ?? "")
        .join("");
    },
  };
}

export function notConfiguredLlm(): Llm {
  return {
    async generateJson() {
      throw new PermanentError("AI is not set up on this server (GEMINI_API_KEY is missing).");
    },
  };
}
