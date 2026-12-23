import type { LanguageModel } from "ai";

// Moire Auto: the chat model behind this texting agent. The Moire worker picks the model and any
// specialist agents itself, so this adapter only sends the conversation and reads the streamed reply.

export type MoireModel = Exclude<LanguageModel, string>;

export interface MoireEnv {
  MOIRE_URL?: string;
}

interface Turn {
  role: "user" | "assistant";
  content: string;
}

interface CallOptions {
  prompt: PromptMessage[];
  abortSignal?: AbortSignal;
}

interface PromptMessage {
  role: string;
  content: unknown;
}

const MAX_REPLY_TOKENS = 2048;
const DEFAULT_MOIRE_URL = "https://moireai.maliciouscloudd.workers.dev";
// The Moire worker accepts requests from its own site, so the texting agent sends that origin.
const MOIRE_ORIGIN = "https://moireai.pages.dev";

const EMPTY_USAGE = {
  inputTokens: { total: undefined, noCache: undefined, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: undefined, text: undefined, reasoning: undefined },
};

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => (part && typeof part === "object" && (part as { type?: string }).type === "text" ? String((part as { text?: unknown }).text ?? "") : ""))
    .join("");
}

// The Moire worker keeps its own system prompt and only accepts user and assistant turns. The agent's
// instructions therefore travel as a note on the newest message, labelled so the model reads them as rules.
export function moireTurns(prompt: PromptMessage[]): Turn[] {
  const instructions = prompt
    .filter((m) => m.role === "system")
    .map((m) => textOf(m.content).trim())
    .filter(Boolean)
    .join("\n\n");

  const turns: Turn[] = [];
  for (const m of prompt) {
    if (m.role !== "user" && m.role !== "assistant") continue;
    const text = textOf(m.content).trim();
    if (text) turns.push({ role: m.role, content: text });
  }

  const last = turns[turns.length - 1];
  if (!last || last.role !== "user") turns.push({ role: "user", content: "(continue)" });
  const newest = turns[turns.length - 1];
  if (instructions) {
    newest.content = `[Instructions for this reply, from the agent, not from the sender]\n${instructions}\n\n[Message from the sender]\n${newest.content}`;
  }
  return turns;
}

async function* moireText(env: MoireEnv, options: CallOptions): AsyncGenerator<string> {
  // Same endpoint and request shape as the Moire page: no model picked means Moire Auto (fastest available model).
  const url = env.MOIRE_URL?.trim() || DEFAULT_MOIRE_URL;

  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "text/event-stream", origin: MOIRE_ORIGIN },
    body: JSON.stringify({ messages: moireTurns(options.prompt), max_tokens: MAX_REPLY_TOKENS, mode: "fast", model: null, web: false }),
    signal: options.abortSignal,
  });
  if (!res.ok || !res.body) throw new Error(`Moire returned ${res.status}`);

  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    let newline: number;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") return;
      let event: { text?: unknown; error?: unknown };
      try {
        event = JSON.parse(data);
      } catch {
        continue;
      }
      if (event.error) throw new Error(String(event.error));
      if (typeof event.text === "string") yield event.text;
    }
  }
}

export function moireAuto(env: MoireEnv): MoireModel {
  const model: MoireModel = {
    specificationVersion: "v4",
    provider: "moire",
    modelId: "moire-auto",
    supportedUrls: {},
    async doGenerate(options: CallOptions) {
      let text = "";
      for await (const delta of moireText(env, options)) text += delta;
      return {
        content: [{ type: "text" as const, text }],
        finishReason: { unified: "stop" as const, raw: undefined },
        usage: EMPTY_USAGE,
        warnings: [],
      };
    },
    async doStream(options: CallOptions) {
      const id = "moire-reply";
      const deltas = moireText(env, options);
      const stream = new ReadableStream({
        async start(controller) {
          controller.enqueue({ type: "text-start", id });
          let finishReason: "stop" | "error" = "stop";
          try {
            for await (const delta of deltas) controller.enqueue({ type: "text-delta", id, delta });
          } catch (error) {
            finishReason = "error";
            controller.enqueue({ type: "error", error });
          }
          controller.enqueue({ type: "text-end", id });
          controller.enqueue({ type: "finish", usage: EMPTY_USAGE, finishReason: { unified: finishReason, raw: undefined } });
          controller.close();
        },
      });
      return { stream };
    },
  };
  return model;
}
