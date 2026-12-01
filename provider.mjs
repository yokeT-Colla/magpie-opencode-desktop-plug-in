import fs from "node:fs";
import { PROVIDER, FREE_MODELS, modelsObject } from "./models.mjs";
import { desktopSignedIn, resolveCli, runCli, CLI_HINT } from "./cli.mjs";

export function requireDesktop(auth) {
  if (auth?.type !== "api" || auth.key !== "desktop") {
    throw new Error("OpenCode 桌面版使用本机桌面客户端登录态，登录方式选『本机登录态』即可");
  }
}

const RETRYABLE = /free usage limit|429|rate.?limit|not_found_error|api_error|exited/i;
const FALLBACK_TRIES = 3; // 单请求最多尝试的模型数（含首选）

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

/** 模型回退链：首选模型失败（429/限额/上游错误）时自动换下一个 free 模型重试，提升命中率 */
async function chatWithFallback(bare, prompt, { signal, onText } = {}) {
  const order = [bare, ...FREE_MODELS.map(([id]) => id).filter((id) => id !== bare)];
  const tried = [];
  let lastError = null;
  for (const model of order.slice(0, FALLBACK_TRIES)) {
    if (signal?.aborted) break;
    const cliModel = `opencode/${model}`;
    const result = await runCli(cliModel, prompt, {
      signal,
      onLine: (ev) => {
        // 只在「当前模型就是首选」或已开始产出时向上转发，避免串模型
        if (ev.kind === "text" && ev.delta && (model === bare || !RETRYABLE.test(lastError || ""))) {
          onText?.(ev.delta, model);
        }
      },
    });
    tried.push(model);
    if (!result.error && result.text && result.text.trim()) {
      return { text: result.text, model, tried, error: null };
    }
    if (result.text && !result.error) {
      return { text: result.text, model, tried, error: null };
    }
    lastError = result.error || "empty response";
    // 401/登录态问题不重试
    if (/未找到登录凭据|401|auth/i.test(lastError)) break;
  }
  return { text: "", model: bare, tried, error: lastError || "all models failed" };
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
            if (!FREE_MODELS.some(([id]) => id === bare)) {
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
              // 流式：首个 text 到来前不提交响应体，失败可静默换模型
              const encoder = new TextEncoder();
              const stream = new ReadableStream({
                async start(controller) {
                  const push = (s) => controller.enqueue(encoder.encode(s));
                  let served = null;
                  try {
                    const result = await chatWithFallback(bare, prompt, {
                      signal: request.signal,
                      onText: (delta, model) => {
                        if (!served) {
                          served = model;
                          push(sseChunk(id, model, { role: "assistant" }, null));
                        }
                        push(sseChunk(id, served, { content: delta }, null));
                      },
                    });
                    if (result.error) {
                      push(
                        `data: ${JSON.stringify({
                          error: {
                            message: `OpenCode 桌面版: ${result.error}（已尝试: ${result.tried.join(", ")}）`,
                            type: /free usage limit|429/i.test(result.error) ? "rate_limit_error" : "api_error",
                            code: null,
                          },
                        })}\n\n`,
                      );
                    }
                    push(sseChunk(id, served || bare, {}, "stop"));
                    push("data: [DONE]\n\n");
                    controller.close();
                  } catch (e) {
                    push(
                      `data: ${JSON.stringify({ error: { message: String(e).slice(0, 300), type: "api_error" } })}\n\n`,
                    );
                    push("data: [DONE]\n\n");
                    controller.close();
                  }
                },
              });
              return new Response(stream, {
                status: 200,
                headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
              });
            }

            const result = await chatWithFallback(bare, prompt, { signal: request.signal });
            if (result.error) {
              const is429 = /free usage limit|429/i.test(result.error);
              return new Response(
                JSON.stringify({
                  error: {
                    message: `OpenCode 桌面版: ${result.error}（已尝试模型: ${result.tried.join(", ")}；免费额度 UTC 00:00 重置）`,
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
                model: result.model,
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
