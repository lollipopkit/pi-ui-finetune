# Pi UI Finetune

[English](./README.md) | 中文

一个 [Pi](https://github.com/earendil-works/pi) 扩展，把内置工具调用画成 Claude Code 的样子。

```text
 ⏺ Reading 2 files, running 1 shell command · 3s… (ctrl+o to expand)
   ⎿  $ npm test (3s · 12 lines)

   Read 2 files, ran 1 shell command (ctrl+o to expand)

 ⏺ Edit(src/index.ts)
   ⎿   1 a
      -2 b
      +2 B

 Done.

 ✻ Worked for 1m 12s · done 3:41 PM
```

- 连续的 `read`、`grep`、`find`、`ls`、`bash` 调用合并成一行摘要。运行中在 `⎿` 下显示最新的路径、模式或命令；文本、思考或其他工具会开启新组。有调用失败时追加 `(1 failed)`。恢复会话时同样会重建分组。
- shell 命令运行超过 2 秒后实时显示耗时。
- 每行使用 `⏺ Tool(args)` 标题和状态点（运行中闪烁、成功绿色、失败红色、中断黄色），结果以 `⎿` 开头。
- 正常结束且耗时至少 1 秒的运行，末尾显示 `✻ Worked for … · done …`，等待对话框的时间不计入。
- `ctrl+o` 展开全部；点击摘要行只展开该组。
- 只改写 pi 自带工具：被其他扩展替换的工具保留其自己的渲染器。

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

# 每次运行结束后显示 "Worked for …"。默认：true
PIUF_TURN_FOOTER=true

# bash 折叠态显示的输出行数。默认：3
PIUF_BASH_PREVIEW_LINES=3

# 启用调试日志。默认：false
PIUF_DEBUG=false
```

扩展也会读取当前目录 `.env` 中的 `PIUF_*` 变量，真实环境变量优先。

## 更多插件

- [tab-follow-up](https://github.com/lollipopkit/pi-tab-follow-up/blob/main/README.zh.md): 使用 <kbd>Tab</kbd> 而不是 <kbd>Alt</kbd>+<kbd>Enter</kbd> 来触发跟进输入。
- [pi-models-metadata](https://github.com/lollipopkit/pi-models-metadata): 自动同步远端的模型列表+模型的元数据(上下文大小/多模态等等)
