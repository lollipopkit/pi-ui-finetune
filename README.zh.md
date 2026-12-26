# Pi UI Finetune

[English](./README.md) | 中文

一个 [Pi](https://github.com/earendil-works/pi) 扩展，把内置工具调用画成 Claude Code 的样子。

```text
 ⏺ Reading 2 files, running 1 shell command · 3s… (ctrl+o to expand)
   ⎿  $ npm test (3s · 12 lines)

 ⏺ Read 2 files, ran 1 shell command (ctrl+o to expand)

 ⏺ Edit(src/index.ts)
   ⎿   1 a
      -2 b
      +2 B

 Done.

 ✻ Worked for 1m 12s · done 3:41 PM
```

- 连续的 `read`、`grep`、`find`、`ls`、`bash` 调用合并成一行摘要并锚定在组尾（最新调用位置）。运行中在 `⎿` 下显示最新的路径、模式或命令；思考块不会拆散分组（开启 `ctrl+t` 隐藏思考时也会清空 `Thinking...` 占位行），只有可见文本或其他工具会开启新组。有调用失败时追加 `(1 failed)`。恢复会话时同样会重建分组。
- shell 命令运行超过 2 秒后实时显示耗时。
- 每行使用 `⏺ Tool(args)` 标题和状态点（运行中闪烁、成功绿色、失败红色、中断黄色），结果以 `⎿` 开头。
- 正常结束且耗时至少 1 秒的运行，末尾显示 `✻ Worked for … · done …`，等待对话框的时间不计入。
- agent 运行时，工作行显示为 `Working… (12s · ↓ 1.2k tokens · thinking with high effort)`，仅保留文字扫光、不显示前置图标。长时间思考依次显示 `thinking more`、`thinking some more`、`almost done thinking`，结束后短暂显示 `thought for 8s`。终端变窄时从中断按键提示开始依次省略细节。流式输出中的 token 数为估算值。
- `ctrl+o` 展开全部；点击摘要行只展开该组。
- 被其他扩展替换的内置工具保留其自己的渲染器；安装 [pi-subagents](https://github.com/nicobailon/pi-subagents) 时，其工具行（`subagent`、`subagent_wait`、`subagent_agents` 等）也会统一样式为简洁的 Claude Code 风格行（`⏺ Agent(...)`、`⏺ Wait(...)`、`⏺ Agents`），`ctrl+o` 展开完整详情。

## 安装

```bash
pi install npm:pi-ui-finetune
```

需要 pi 1.11 及以上。

## 配置

所有设置均可选。

```bash
# 需要改写的内置工具。默认：read,bash,edit,write,grep,find,ls
PIUF_SUPPRESSED_TOOLS=read,bash,edit,write,grep,find,ls

# 将连续的读取/搜索/列目录/shell 调用合并为一行。默认：true
PIUF_GROUP_TOOLS=true

# 将 pi-subagents 工具行统一为 Claude Code 风格。默认：true
PIUF_SUBAGENTS=true

# 每次运行结束后显示 "Worked for …"。默认：true
PIUF_TURN_FOOTER=true

# Claude Code 风格的工作行(Spinner)。默认：true
PIUF_SPINNER=true

# 主题高亮色(#RRGGBB、oklch(...)、okhsl(...)、0-255，或填 none 保持 pi 原主题)。
# 默认：深色主题 #ec4899，浅色主题 #be185d
# PIUF_THEME_COLOR=#ec4899

# bash 折叠态显示的输出行数。默认：3
PIUF_BASH_PREVIEW_LINES=3

# 启用调试日志。默认：false
PIUF_DEBUG=false
```

### 颜色

默认会把当前 pi 主题的全部高亮色统一成粉色（深色主题 `#ec4899`，浅色主题 `#be185d`），覆盖 markdown 行内代码、列表项、标题、链接、工具标题、边框、用户消息底色和 Spinner。设置 `PIUF_THEME_COLOR` 可一键替换整套高亮色，设为 `none` 则保持 pi 原主题不变：

```fish
# 全部高亮改成浅蓝色
set -Ux PIUF_THEME_COLOR '#89cff0'

# 或关闭，沿用 pi 原主题(同时保留终端明暗自动切换和 /export 主题读取)
set -Ux PIUF_THEME_COLOR none
```

也可以用 `PIUF_COLOR_*` 单独覆盖某个元素，支持 pi 主题 token（`accent`、`success`、`mdHeading` 等）、十六进制颜色（`#4ec9b0`）、`oklch(…)` / `okhsl(…)` 或 0-255 调色板序号：

```bash
PIUF_COLOR_SUCCESS=#4ec9b0
PIUF_COLOR_FOOTER=245
```

| 变量 | 默认 | 元素 |
| --- | --- | --- |
| `PIUF_COLOR_SUCCESS` | `success` | 成功状态点 |
| `PIUF_COLOR_ERROR` | `error` | 失败状态点与错误输出 |
| `PIUF_COLOR_WARNING` | `warning` | 中断状态点、截断提示 |
| `PIUF_COLOR_RUNNING` | `accent` | 运行中与排队中的状态点 |
| `PIUF_COLOR_TITLE` | `toolTitle` | 工具名(`Read`、`Bash` 等) |
| `PIUF_COLOR_LEAD` | `dim` | `⎿` 结果标记 |
| `PIUF_COLOR_SUMMARY` | `muted` | 已完成分组的摘要 |
| `PIUF_COLOR_MUTED` | `muted` | 提示、统计、计时、实时输出 |
| `PIUF_COLOR_OUTPUT` | `toolOutput` | 工具输出 |
| `PIUF_COLOR_FOOTER` | `muted` | `✻ Worked for …` |
| `PIUF_COLOR_DIFF_ADDED` | `toolDiffAdded` | diff 新增行 |
| `PIUF_COLOR_DIFF_REMOVED` | `toolDiffRemoved` | diff 删除行 |
| `PIUF_COLOR_DIFF_CONTEXT` | `toolDiffContext` | diff 上下文行 |
| `PIUF_COLOR_SPINNER` | `accent` | `Working…` 文字 |
| `PIUF_COLOR_SPINNER_SHIMMER` | 更浅的 Spinner 色 | Spinner 扫光高亮 |
| `PIUF_COLOR_SPINNER_DETAIL` | `dim` | `(12s · ↓ 1.2k tokens · …)`；思考文字会向 `SPINNER_SHIMMER` 脉动 |

扩展也会读取当前目录 `.env` 中的 `PIUF_*` 变量，真实环境变量优先。

## 更多插件

- [tab-follow-up](https://github.com/lollipopkit/pi-tab-follow-up/blob/main/README.zh.md): 使用 <kbd>Tab</kbd> 而不是 <kbd>Alt</kbd>+<kbd>Enter</kbd> 来触发跟进输入。
- [pi-models-metadata](https://github.com/lollipopkit/pi-models-metadata): 自动同步远端的模型列表+模型的元数据(上下文大小/多模态等等)
