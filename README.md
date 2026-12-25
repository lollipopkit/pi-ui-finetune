# Pi UI Finetune

English | [中文](./README.zh.md)

A [Pi](https://github.com/earendil-works/pi) extension that draws built-in tool
calls the way Claude Code does.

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

- Consecutive `read`, `grep`, `find`, `ls` and `bash` calls collapse into one
  summary row. While running it shows the latest path, pattern or command under
  `⎿`; text, thinking or any other tool starts a new group. `(1 failed)` is added
  when a call fails. Groups are rebuilt for resumed sessions too.
- Shell commands show their elapsed time once they run longer than 2 seconds.
- Every row has a `⏺ Tool(args)` header with a status dot (blinking while
  running, green, red, or yellow when interrupted) and a `⎿` result.
- A run that finishes normally and takes at least a second ends with
  `✻ Worked for … · done …`. Time spent waiting on dialogs is not counted.
- `ctrl+o` expands everything; clicking a summary row expands that group.
- Only pi's own tools are restyled: a tool replaced by another extension keeps
  its renderer.

## Installation

```bash
pi install npm:pi-ui-finetune
```

Requires pi 1.11 or newer.

## Configuration

All settings are optional.

```bash
# Built-in tools to restyle. Default: read,bash,edit,write,grep,find,ls
PIUF_SUPPRESSED_TOOLS=read,bash,edit,write,grep,find,ls

# Collapse consecutive read/search/list/shell calls into one row. Default: true
PIUF_GROUP_TOOLS=true

# Show "Worked for …" after each finished run. Default: true
PIUF_TURN_FOOTER=true

# Bash output lines shown while collapsed. Default: 3
PIUF_BASH_PREVIEW_LINES=3

# Enable debug logging. Default: false
PIUF_DEBUG=false
```

`PIUF_*` variables are also read from a `.env` file in the working directory.
Real environment variables take precedence.

## More Extensions

- [tab-follow-up](https://github.com/lollipopkit/pi-tab-follow-up): Use <kbd>Tab</kbd> instead of <kbd>Alt</kbd>+<kbd>Enter</kbd> to trigger follow-up input.
- [pi-models-metadata](https://github.com/lollipopkit/pi-models-metadata): Automatically sync remote models list and model metadata, including context size and multimodal support.
