import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { LOG_PREFIX, loadConfig } from "./config.js";
import { ToolGroups } from "./groups.js";
import { createRenderers } from "./tools.js";
import { registerTurnFooter } from "./turn-footer.js";

export default async function piUiFinetune(pi: ExtensionAPI): Promise<void> {
	const config = await loadConfig();
	if (config.debug) {
		console.warn(`${LOG_PREFIX} Config:`, { ...config, tools: [...config.tools] });
	}

	// Only restyle pi's own tools; a tool replaced by another extension keeps its renderer.
	const isBuiltin = (toolName: string) =>
		pi
			.getAllTools()
			.some((tool) => tool.name === toolName && tool.sourceInfo.source === "builtin");
	const owns = (toolName: string) => config.tools.has(toolName) && isBuiltin(toolName);

	const groups = new ToolGroups(pi, config.groupTools, owns);
	const renderers = createRenderers(groups, config);
	pi.registerToolRenderer((toolName, next) => {
		const renderer = renderers.get(toolName);
		return renderer !== undefined && isBuiltin(toolName) ? renderer : next();
	});

	registerTurnFooter(pi, config.turnFooter);
}
