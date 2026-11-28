import { spawn } from "node:child_process";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

export const CLI_HINT =
  "OpenCode 桌面客户端未登录或未安装（需 ~/.local/share/opencode/ 登录态与 opencode-cli.exe）";

export function resolveCli() {
  const explicit = process.env.OPENCODE_CLI;
  if (explicit && fs.existsSync(explicit)) return explicit;
  const local =
    process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  const candidates = [
    path.join(local, "Programs", "ai.opencode.desktop", "resources", "opencode-cli.exe"),
    path.join(local, "Programs", "OpenCode", "resources", "opencode-cli.exe"),
  ];
  for (const p of candidates) if (fs.existsSync(p)) return p;
  return "opencode";
}

export function desktopSignedIn() {
  const base = path.join(os.homedir(), ".local", "share", "opencode");
  return (
    fs.existsSync(path.join(base, "opencode.db")) ||
    fs.existsSync(path.join(base, "auth.json"))
  );
}

/** 干净配置目录：隔离全局 AGENTS.md 人设，凭据在 XDG_DATA_HOME 不受影响 */
export function cleanConfigEnv(env) {
  const cleanCfg = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    "oc-clean-config",
  );
  try { fs.mkdirSync(cleanCfg, { recursive: true }); } catch {}
  env.XDG_CONFIG_HOME = cleanCfg;
  return env;
}

/**
 * spawn `opencode-cli run --format json --model <model>`，prompt 走 stdin。
 * 返回 { text, error }：text 为全部 text part 拼接；error 为上游错误描述。
 * onLine(lineObj) 可选，逐事件回调（用于流式转发）。
 */
export function runCli(cliModel, prompt, { signal, onLine } = {}) {
  const cli = resolveCli();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error("aborted"));
    const env = cleanConfigEnv({ ...process.env });
    const child = spawn(
      cli,
      ["run", "--format", "json", "--model", cliModel],
      { env, windowsHide: true },
    );
    let stdout = "";
    let stderr = "";
    let text = "";
    let error = null;
    child.stdout.on("data", (c) => {
      stdout += c;
      let idx;
      while ((idx = stdout.indexOf("\n")) >= 0) {
        const line = stdout.slice(0, idx).trim();
        stdout = stdout.slice(idx + 1);
        if (!line) continue;
        let rec;
        try { rec = JSON.parse(line); } catch { continue; }
        if (rec.type === "text" && typeof rec.part?.text === "string") {
          text += rec.part.text;
          onLine?.({ kind: "text", delta: rec.part.text });
        } else if (rec.type === "error") {
          error = rec.error?.message || JSON.stringify(rec.error || rec).slice(0, 300);
          onLine?.({ kind: "error", message: error });
        }
      }
    });
    child.stderr.on("data", (c) => (stderr += c));
    child.on("error", reject);
    const abort = () => { try { child.kill(); } catch {} };
    signal?.addEventListener("abort", abort, { once: true });
    child.on("close", (code) => {
      signal?.removeEventListener("abort", abort);
      if (error) return resolve({ text, error });
      if (code !== 0) {
        let msg = stderr.slice(0, 200);
        const errLine = stdout.split("\n").find((l) => l.includes('"type":"error"'));
        if (errLine) {
          try { msg = JSON.parse(errLine).error?.message || msg; } catch { msg = errLine.slice(0, 300); }
        }
        return resolve({ text, error: msg || `opencode exited ${code}` });
      }
      resolve({ text, error: null });
    });
    if (prompt) child.stdin.write(prompt);
    child.stdin.end();
  });
}
