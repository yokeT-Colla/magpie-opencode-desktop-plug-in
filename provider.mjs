import fs from "node:fs";
import { PROVIDER, FREE_MODELS, modelsObject } from "./models.mjs";
import { desktopSignedIn, resolveCli, runCli, CLI_HINT } from "./cli.mjs";

export function requireDesktop(auth) {
  if (auth?.type !== "api" || auth.key !== "desktop") {
    throw new Error("OpenCode 桌面版使用本机桌面客户端登录态，登录方式选『本机登录态』即可");
  }
}

function partsToText(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.filter((c) => c?.type === "text").map((c) => c.text).join("\n");
  }
  return "";
}

function buildPrompt(body) {
  const msgs = body.messages || [];
  const system = msgs
    .filter((m) => m.role === "system")
    .map((m) => partsToText(m.content))
    .join("\n\n");
  const user = msgs
    .filter((m) => m.role !== "system")
    .map((m) => partsToText(m.content))
    .join("\n\n");
  return system ? `${system}\n\n${user}` : user;
}

function sseChunk(id, model, delta, finish) {
  return (
    `data: ${JSON.stringify({
      id,
      object: "chat.completion.chunk",
      created: Math.floor(Date.now() / 1000),
      model,
      choices: [{ index: 0, delta, finish_reason: finish ?? null }],
    })}\n\n`
  );
}

function sseResponse(id, model, stream, signal) {
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    async start(controller) {
      const push = (s) => controller.enqueue(encoder.encode(s));
      push(sseChunk(id, model, { role: "assistant" }, null));
      try {
        const result = await stream((delta) => {
          push(sseChunk(id, model, { content: delta }, null));
        });
        if (result.error) {
          controller.enqueue(
            encoder.encode(
              `data: ${JSON.stringify({
                error: { message: result.error, type: "api_error", code: null },
              })}\n\n`,
            ),
          );
        }
        push(sseChunk(id, model, {}, "stop"));
        push("data: [DONE]\n\n");
        controller.close();
      } catch (e) {
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({ error: { message: String(e).slice(0, 300), type: "api_error" } })}\n\n`,
          ),
        );
        push("data: [DONE]\n\n");
        controller.close();
      }
    },
  });
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
  });
}

export function server() {
  return {
    async config(cfg) {
      cfg.provider ??= {};
      cfg.provider[PROVIDER] ??= {
        name: "OpenCode 桌面版（本机登录态）",
        npm: "@ai-sdk/openai-compatible",
        api: "http://opencode-desktop.local/v1",
        models: modelsObject(),
      };
    },
    auth: {
      provider: PROVIDER,
      single: true,
      icon: "https://opencode.ai/favicon-v3.ico",
      maxConcurrency: 2,
      methods: [
        {
          type: "api",
          keyless: true,
          label: "本机 OpenCode 桌面客户端登录态（自动检测 CLI 与凭据，无需输入密钥）",
          placeholder: "desktop",
          async authorize() {
            if (!desktopSignedIn()) throw new Error(CLI_HINT);
            if (resolveCli() === "opencode") throw new Error("未找到 opencode-cli，请确认 OpenCode 桌面客户端已安装");
            return { type: "success", key: "desktop" };
          },
        },
      ],
      async loader(getAuth) {
        const auth = await getAuth();
        if (!auth) return {};
        requireDesktop(auth);
        return {
          baseURL: "http://opencode-desktop.local/v1",
          apiKey: "desktop",
          async fetch(input, init) {
            const request = new Request(input, init);
            if (request.method !== "POST") {
              return new Response(
                JSON.stringify({ data: [] }),
                { status: 200, headers: { "content-type": "application/json" } },
              );
            }
            const body = await request.json();
            if (!body || typeof body !== "object") {
              return new Response(
                JSON.stringify({ error: { message: "Expected a JSON request object", type: "invalid_request_error" } }),
                { status: 400, headers: { "content-type": "application/json" } },
              );
            }
            const bare = String(body.model || "").replace(/^opencode-/, "");
            const entry = FREE_MODELS.find(([id]) => id === bare);
            if (!entry) {
              return new Response(
                JSON.stringify({
                  error: {
                    message: `Unknown model: ${body.model}. 本机桌面客户端可用: ${FREE_MODELS.map((f) => f[0]).join(", ")}`,
                    type: "invalid_request_error",
                  },
                }),
                { status: 404, headers: { "content-type": "application/json" } },
              );
            }
            if (!desktopSignedIn()) {
              return new Response(
                JSON.stringify({ error: { message: CLI_HINT, type: "api_error" } }),
                { status: 401, headers: { "content-type": "application/json" } },
              );
            }
            const prompt = buildPrompt(body);
            const id = "chatcmpl-" + Math.random().toString(36).slice(2, 10);
            const streaming = body.stream === true;
            if (streaming) {
              return sseResponse(id, bare, async (emitDelta) => {
                const result = await runCli(entry[1], prompt, {
                  signal: request.signal,
                  onLine: (ev) => {
                    if (ev.kind === "text" && ev.delta) emitDelta(ev.delta);
                  },
                });
                return result;
              }, request.signal);
            }
            const result = await runCli(entry[1], prompt, { signal: request.signal });
            if (result.error) {
              const is429 = /free usage limit|429/i.test(result.error);
              return new Response(
                JSON.stringify({
                  error: {
                    message: `OpenCode 桌面版: ${result.error}`,
                    type: is429 ? "rate_limit_error" : "api_error",
                    code: null,
                  },
                }),
                {
                  status: is429 ? 429 : 502,
                  headers: { "content-type": "application/json" },
                },
              );
            }
            return new Response(
              JSON.stringify({
                id,
                object: "chat.completion",
                created: Math.floor(Date.now() / 1000),
                model: bare,
                choices: [
                  {
                    index: 0,
                    message: { role: "assistant", content: result.text },
                    finish_reason: "stop",
                  },
                ],
                usage: {
                  prompt_tokens: Math.ceil(prompt.length / 4),
                  completion_tokens: Math.ceil(result.text.length / 4),
                },
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          },
        };
      },
      async usage() {
        return { plan: "OpenCode 桌面客户端（本机登录态）", windows: [] };
      },
    },
    provider: {
      id: PROVIDER,
      async models(provider, { auth } = {}) {
        if (!auth) return provider.models;
        requireDesktop(auth);
        return modelsObject();
      },
    },
  };
}

export default { id: PROVIDER, server };
