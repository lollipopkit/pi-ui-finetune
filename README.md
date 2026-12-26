# Pi UI Finetune

English | [中文](./README.zh.md)

A [Pi](https://github.com/earendil-works/pi) extension that draws built-in tool
calls the way Claude Code does.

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

- Consecutive `read`, `grep`, `find`, `ls` and `bash` calls collapse into one
  summary row anchored at the latest call in the run. While running it shows
  the latest path, pattern or command under `⎿`; thinking blocks do not split a
  group (and hidden thinking labels are cleared so `ctrl+t` leaves no
  `Thinking...` placeholder), while visible text or any other tool starts a new
  group. `(1 failed)` is added when a call fails. Groups are rebuilt for
  resumed sessions too.
- Shell commands show their elapsed time once they run longer than 2 seconds.
- Every row has a `⏺ Tool(args)` header with a status dot (blinking while
  running, green, red, or yellow when interrupted) and a `⎿` result.
- A run that finishes normally and takes at least a second ends with
  `✻ Worked for … · done …`. Time spent waiting on dialogs is not counted.
- While the agent works, the working row reads `Working… (12s · ↓ 1.2k tokens · thinking with high effort)`
  with a shimmering verb and no leading spinner glyph. Long thinking reads `thinking more`, `thinking some more`, then
  `almost done thinking`, and `thought for 8s` shows briefly once it ends. Details drop off as the terminal narrows, the interrupt key first. Token counts are estimated while a reply streams.
- `ctrl+o` expands everything; clicking a summary row expands that group.
- Built-in tools replaced by another extension keep their own renderers.
  When [pi-subagents](https://github.com/nicobailon/pi-subagents) is installed,
  its tool rows (`subagent`, `subagent_wait`, `subagent_agents`, etc.) are also
  styled as compact Claude Code rows (`⏺ Agent(...)`, `⏺ Wait(...)`, `⏺ Agents`)
  with `ctrl+o` expanding full details.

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

# Restyle pi-subagents tool rows in Claude Code style. Default: true
PIUF_SUBAGENTS=true

# Show "Worked for …" after each finished run. Default: true
PIUF_TURN_FOOTER=true

# Claude Code style working row. Default: true
PIUF_SPINNER=true

# Primary theme highlight color (#RRGGBB, oklch(...), okhsl(...), 0-255, or "none" to keep pi's theme).
# Default: #ec4899 on dark themes, #be185d on light themes
# PIUF_THEME_COLOR=#ec4899

# Bash output lines shown while collapsed. Default: 3
PIUF_BASH_PREVIEW_LINES=3

# Enable debug logging. Default: false
PIUF_DEBUG=false
```

### Colors

By default, pi's active theme is tinted with pink (`#ec4899` on dark themes, `#be185d` on
light themes) across all UI highlights: markdown inline code, list bullets, headings, links, tool
titles, borders, user message tint, and the spinner. Set `PIUF_THEME_COLOR` to change the whole
accent at once, or set it to `none` to leave pi's theme untouched:

```fish
# Use light blue for all highlights
set -Ux PIUF_THEME_COLOR '#89cff0'

# Or keep pi's own theme colors (also preserves terminal auto-sync and /export theme lookup)
set -Ux PIUF_THEME_COLOR none
```

Individual elements can also be overridden with `PIUF_COLOR_*`, accepting a pi theme token
(`accent`, `success`, `mdHeading`, …), a hex color (`#4ec9b0`), an `oklch(…)` / `okhsl(…)` color,
or a 0-255 palette index:

```bash
PIUF_COLOR_SUCCESS=#4ec9b0
PIUF_COLOR_FOOTER=245
```

| Variable | Default | Element |
| --- | --- | --- |
| `PIUF_COLOR_SUCCESS` | `success` | Done dots |
| `PIUF_COLOR_ERROR` | `error` | Failed dots and error output |
| `PIUF_COLOR_WARNING` | `warning` | Interrupted dots, truncation notes |
| `PIUF_COLOR_RUNNING` | `accent` | Running and queued dots |
| `PIUF_COLOR_TITLE` | `toolTitle` | Tool names like `Read`, `Bash` |
| `PIUF_COLOR_LEAD` | `dim` | `⎿` result marker |
| `PIUF_COLOR_SUMMARY` | `muted` | Finished group summaries |
| `PIUF_COLOR_MUTED` | `muted` | Hints, stats, timers, live output |
| `PIUF_COLOR_OUTPUT` | `toolOutput` | Tool output |
| `PIUF_COLOR_FOOTER` | `muted` | `✻ Worked for …` |
| `PIUF_COLOR_DIFF_ADDED` | `toolDiffAdded` | Added diff lines |
| `PIUF_COLOR_DIFF_REMOVED` | `toolDiffRemoved` | Removed diff lines |
| `PIUF_COLOR_DIFF_CONTEXT` | `toolDiffContext` | Diff context lines |
| `PIUF_COLOR_SPINNER` | `accent` | `Working…` text |
| `PIUF_COLOR_SPINNER_SHIMMER` | lighter spinner color | Spinner highlight sweep |
| `PIUF_COLOR_SPINNER_DETAIL` | `dim` | `(12s · ↓ 1.2k tokens · …)`; thinking pulses toward `SPINNER_SHIMMER` |

`PIUF_*` variables are also read from a `.env` file in the working directory.
Real environment variables take precedence.

## More Extensions

- [tab-follow-up](https://github.com/lollipopkit/pi-tab-follow-up): Use <kbd>Tab</kbd> instead of <kbd>Alt</kbd>+<kbd>Enter</kbd> to trigger follow-up input.
- [pi-models-metadata](https://github.com/lollipopkit/pi-models-metadata): Automatically sync remote models list and model metadata, including context size and multimodal support.
