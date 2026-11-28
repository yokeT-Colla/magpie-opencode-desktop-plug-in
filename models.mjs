export const PROVIDER = "opencode-desktop";

// [对外裸名, CLI 模型名]
export const FREE_MODELS = [
  ["deepseek-v4.1-flash-free", "opencode/deepseek-v4.1-flash-free"],
  ["beam-free", "opencode/beam-free"],
  ["big-pickle", "opencode/big-pickle"],
  ["flint-40b-free", "opencode/flint-40b-free"],
  ["hy4-flash-free", "opencode/hy4-flash-free"],
  ["iceman-free", "opencode/iceman-free"],
  ["mimo-v2.6-flash-free", "opencode/mimo-v2.6-flash-free"],
  ["nemotron-3.5-lightning-free", "opencode/nemotron-3.5-lightning-free"],
  ["nemotron-3.5-super-vl-free", "opencode/nemotron-3.5-super-vl-free"],
  ["seaglass-alpha-free", "opencode/seaglass-alpha-free"],
  ["tidepool-alpha-free", "opencode/tidepool-alpha-free"],
];

export const CONTEXT = 1_000_000;
export const OUTPUT = 32000; // 假定：上游未公布精确输出上限

export function modelEntry(bare) {
  const found = FREE_MODELS.find(([id]) => id === bare);
  if (!found) return null;
  return {
    id: bare,
    providerID: PROVIDER,
    name: bare,
    api: { id: bare, url: "http://opencode-desktop.local/v1", npm: "@ai-sdk/openai-compatible" },
    limit: { context: CONTEXT, output: OUTPUT },
    capabilities: {
      temperature: true,
      reasoning: false,
      attachment: false,
      toolcall: true,
      input: { text: true, image: false, audio: false, video: false, pdf: false },
      output: { text: true, image: false, audio: false, video: false, pdf: false },
      interleaved: false,
    },
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    variants: {},
    options: {},
    headers: {},
    status: "active",
    release_date: "",
    free: true,
  };
}

export function modelsObject() {
  const out = {};
  for (const [bare] of FREE_MODELS) out[bare] = modelEntry(bare);
  return out;
}
