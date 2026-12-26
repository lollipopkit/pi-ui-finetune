import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Palette } from "./color.js";
import { loadConfig } from "./config.js";
import { ToolGroups } from "./groups.js";
import { LOG_PREFIX } from "./log.js";
import { registerSpinner } from "./spinner.js";
import { createSubagentRenderer, isPiSubagentsTool } from "./subagents.js";
import { registerTheme } from "./theme.js";
import { createRenderers } from "./tools.js";
import { registerTurnFooter } from "./turn-footer.js";

export default async function piUiFinetune(pi: ExtensionAPI): Promise<void> {
	const config = await loadConfig();
	if (config.debug) {
		console.warn(`${LOG_PREFIX} Config:`, { ...config, tools: [...config.tools] });
	}
	const palette = new Palette(config.colors);
	registerTheme(pi, config.themeColor);
	pi.on("session_start", (_event, ctx) => {
		if (!ctx.hasUI) return;
		const problems = palette.validate(ctx.ui.theme);
		if (problems.length > 0) {
			ctx.ui.notify(`${LOG_PREFIX} ${problems.join("; ")}. Using defaults instead.`, "warning");
		}
	});

	// Only restyle pi's own tools; a tool replaced by another extension keeps its renderer.
	const isBuiltin = (toolName: string) =>
		pi
			.getAllTools()
			.some((tool) => tool.name === toolName && tool.sourceInfo.source === "builtin");
	const owns = (toolName: string) => config.tools.has(toolName) && isBuiltin(toolName);

	const groups = new ToolGroups(pi, config.groupTools, owns);
	const renderers = createRenderers(groups, config, palette);
	pi.registerToolRenderer((toolName, next) => {
		const renderer = renderers.get(toolName);
		if (renderer !== undefined && isBuiltin(toolName)) return renderer;
		if (config.subagents && isPiSubagentsTool(pi, toolName)) {
			return createSubagentRenderer(toolName, next(), groups, palette);
		}
		return next();
	});

	registerTurnFooter(pi, config.turnFooter, palette);
	if (config.spinner) registerSpinner(pi, palette);
}
