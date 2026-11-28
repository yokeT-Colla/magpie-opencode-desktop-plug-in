# magpie-opencode-desktop-plug-in

magpie 插件：把本机 **OpenCode 桌面客户端**的登录态反代成 magpie 供应商。无需任何登录输入——插件自动检测桌面客户端的 CLI（`opencode-cli.exe`）与凭据（`~/.local/share/opencode/`），对话时 spawn `opencode-cli run --format json` 完成 OpenAI 格式到上游的转换。

## 安装

magpie → 插件 → 添加，spec 填：

```
github:<你的用户名>/magpie-opencode-desktop-plug-in
```

前置条件：本机已安装 OpenCode 桌面客户端并登录（免费模型额度随该账号，UTC 00:00 重置）。

## 暴露的模型（11 个免费）

```
deepseek-v4.1-flash-free  beam-free       big-pickle
flint-40b-free            hy4-flash-free  iceman-free
mimo-v2.6-flash-free      nemotron-3.5-lightning-free
nemotron-3.5-super-vl-free  seaglass-alpha-free  tidepool-alpha-free
```

## 技术要点

- 宿主协议：magpie 1.x server 插件（`config / auth.methods / auth.loader / provider.models / usage`），对齐 `@magpie-community/opencode-zen-free-auth`
- 对话层：`spawn opencode-cli run --format json`，prompt 走 **stdin**（绕开 Windows 32K 命令行上限，ARTEX 的巨型 system prompt 可用）
- 流式：CLI stdout 逐行 `{"type":"text"...}` 事件实时转 OpenAI SSE chunk
- 人设隔离：`XDG_CONFIG_HOME` 指向插件内干净目录，全局 `AGENTS.md` 不注入请求（凭据在数据目录不受影响）
- 错误透传：上游 429/401 的完整信息透传给 magpie（配合其熔断与限流提示）
- 并发：`magpie.maxConcurrency: 2`

## License

MIT
