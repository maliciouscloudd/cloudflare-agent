import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";

import { moireAuto, moireTurns } from "../src/moire";

let server: Server | undefined;
let received: { headers: Record<string, string | string[] | undefined>; body: { messages: { role: string; content: string }[] } }[] = [];

function startMoire(events: string[], status = 200): Promise<string> {
  server = createServer((request, response) => {
    let raw = "";
    request.on("data", (chunk) => (raw += chunk));
    request.on("end", () => {
      received.push({ headers: request.headers, body: JSON.parse(raw) });
      response.writeHead(status, { "content-type": "text/event-stream" });
      for (const event of events) response.write(`data: ${event}\n\n`);
      response.end("data: [DONE]\n\n");
    });
  });
  return new Promise((resolve) => server!.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server!.address() as AddressInfo).port}/`)));
}

afterEach(async () => {
  received = [];
  await new Promise((resolve) => (server ? server.close(resolve) : resolve(null)));
  server = undefined;
});

const prompt = [
  { role: "system", content: "Be brief." },
  { role: "user", content: "hi" },
  { role: "assistant", content: "hey" },
  { role: "user", content: "what's 2+2" },
];

describe("moireTurns", () => {
  it("keeps only user and assistant turns and puts the instructions on the newest message", () => {
    const turns = moireTurns(prompt);
    expect(turns.map((t) => t.role)).toEqual(["user", "assistant", "user"]);
    expect(turns[2].content).toContain("Be brief.");
    expect(turns[2].content).toContain("what's 2+2");
    expect(turns[0].content).toBe("hi");
  });

  it("ends on a user turn even when the prompt does not", () => {
    const turns = moireTurns([{ role: "assistant", content: "hey" }]);
    expect(turns[turns.length - 1].role).toBe("user");
  });
});

describe("moireAuto", () => {
  it("sends the Moire origin and conversation, and joins streamed text", async () => {
    const url = await startMoire([JSON.stringify({ model: "x" }), JSON.stringify({ text: "4" }), JSON.stringify({ text: "!" })]);
    const model = moireAuto({ MOIRE_URL: url });
    const result = await model.doGenerate({ prompt } as never);
    const text = result.content.map((part) => (part.type === "text" ? part.text : "")).join("");
    expect(text).toBe("4!");
    expect(received[0].headers.origin).toBe("https://moireai.pages.dev");
    expect(received[0].body.messages.at(-1)?.content).toContain("what's 2+2");
  });

  it("streams text deltas and reports a Moire error mid-stream", async () => {
    const url = await startMoire([JSON.stringify({ text: "hi" }), JSON.stringify({ error: "upstream down" })]);
    const model = moireAuto({ MOIRE_URL: url });
    const { stream } = await model.doStream({ prompt } as never);
    const parts: { type: string; delta?: string; finishReason?: { unified: string } }[] = [];
    for await (const part of stream) parts.push(part as never);
    expect(parts.filter((p) => p.type === "text-delta").map((p) => p.delta)).toEqual(["hi"]);
    expect(parts.some((p) => p.type === "error")).toBe(true);
    expect(parts.find((p) => p.type === "finish")?.finishReason?.unified).toBe("error");
  });

  });
