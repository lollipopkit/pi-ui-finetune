import {
	type ExtensionAPI,
	type ExtensionContext,
	Theme,
	type ThemeBg,
	type ThemeColor,
	type ThemeToken,
} from "@earendil-works/pi-coding-agent";
import {
	type Color,
	colorToHex,
	colorToOkhsl,
	mixColors,
	okhslColor,
	parseColor,
	rgbColor,
} from "@earendil-works/pi-tui";
import type { ThemeColorSetting } from "./color.js";

const DEFAULT_DARK_ACCENT = parseColor("#ec4899");
const DEFAULT_LIGHT_ACCENT = parseColor("#be185d");

const DERIVED_TAG = Symbol("piuf.derivedTheme");

const BG_TOKEN_MAP: Record<ThemeBg, true> = {
	selectedBg: true,
	searchMatchBg: true,
	userMessageBg: true,
	customMessageBg: true,
	toolPendingBg: true,
	toolSuccessBg: true,
	toolErrorBg: true,
};

/** Foreground highlight tokens tinted to the primary theme color. */
const HIGHLIGHT_FG_TOKENS: readonly ThemeColor[] = [
	"accent",
	"border",
	"borderAccent",
	"customMessageLabel",
	"toolTitle",
	"mdHeading",
	"mdLink",
	"mdCode",
	"mdListBullet",
];

/** Background tokens given a subtle tint matching the primary theme color. */
const TINTED_BG_TOKENS: readonly ThemeBg[] = [
	"selectedBg",
	"userMessageBg",
	"customMessageBg",
];

const THINKING_TOKENS: readonly ThemeColor[] = [
	"thinkingMinimal",
	"thinkingLow",
	"thinkingMedium",
	"thinkingHigh",
	"thinkingXhigh",
	"thinkingMax",
];

const RGB_ANSI_RE = /^\x1b\[(?:38|48);2;(\d+);(\d+);(\d+)m$/;
const INDEX_ANSI_RE = /^\x1b\[(?:38|48);5;(\d+)m$/;
const DIM_SUFFIX = "\x1b[2m";

function isBgToken(token: ThemeToken): token is ThemeBg {
	return token in BG_TOKEN_MAP;
}

function colorToSpec(color: Color): string | number {
	return color.kind === "indexed" ? color.index : colorToHex(color);
}

/** Recovers the pre-dim token value from its ANSI sequence so cloning a dim token does not double-dim it. */
function dimAnsiToSpec(rawAnsi: string, fallback: Color): string | number {
	if (rawAnsi === "\x1b[39m") return "";
	const rgb = RGB_ANSI_RE.exec(rawAnsi);
	if (rgb !== null) {
		return colorToHex(rgbColor(Number(rgb[1]), Number(rgb[2]), Number(rgb[3])));
	}
	const indexed = INDEX_ANSI_RE.exec(rawAnsi);
	if (indexed !== null) return Number(indexed[1]);
	return colorToSpec(fallback);
}

function tintedBg(accent: Color, appearance: "dark" | "light"): string {
	const { h, s } = colorToOkhsl(accent);
	const hue = Number.isFinite(h) ? h : 0;
	const sat = Number.isFinite(s) ? s : 0;
	const color =
		appearance === "dark"
			? okhslColor(hue, Math.min(sat, 0.55), 0.2)
			: okhslColor(hue, Math.min(sat, 0.35), 0.91);
	return colorToHex(color);
}

/**
 * Clones `base` and replaces its highlight accents, thinking borders and tinted message backgrounds with colors
 * derived from `accent`. Semantic status/diff/syntax colors and dark/light appearance are preserved.
 */
export function deriveTheme(base: Theme, accent: Color): Theme {
	const fgColors = {} as Record<ThemeColor, string | number>;
	const bgColors = {} as Record<ThemeBg, string | number>;
	const dim = new Set<ThemeColor>();

	for (const token of Object.keys(base.colors) as ThemeToken[]) {
		if (isBgToken(token)) {
			// Read concreteColors directly instead of ANSI so 256color mode keeps full RGB/OKLCH precision.
			bgColors[token] = base.getBgAnsi(token) === "\x1b[49m" ? "" : colorToSpec(base.colors[token]);
			continue;
		}
		const ansi = base.getFgAnsi(token);
		const isDim = ansi.endsWith(DIM_SUFFIX);
		if (isDim) {
			dim.add(token);
			fgColors[token] = dimAnsiToSpec(ansi.slice(0, -DIM_SUFFIX.length), base.colors[token]);
		} else {
			fgColors[token] = ansi === "\x1b[39m" ? "" : colorToSpec(base.colors[token]);
		}
	}

	const accentSpec = colorToSpec(accent);
	for (const token of HIGHLIGHT_FG_TOKENS) {
		fgColors[token] = accentSpec;
		dim.delete(token);
	}

	const bgSpec = tintedBg(accent, base.appearance);
	for (const token of TINTED_BG_TOKENS) {
		bgColors[token] = bgSpec;
	}

	const mutedBorder = base.colors.borderMuted;
	const text = base.colors.text;
	fgColors.thinkingMinimal = colorToHex(mixColors(mutedBorder, accent, 0.4));
	fgColors.thinkingLow = colorToHex(mixColors(mutedBorder, accent, 0.65));
	fgColors.thinkingMedium = colorToHex(mixColors(mutedBorder, accent, 0.85));
	fgColors.thinkingHigh = accentSpec;
	fgColors.thinkingXhigh = colorToHex(mixColors(accent, text, 0.2));
	fgColors.thinkingMax = colorToHex(mixColors(accent, text, 0.35));
	for (const token of THINKING_TOKENS) dim.delete(token);

	const derived = new Theme(fgColors, bgColors, base.getColorMode(), {
		name: base.name,
		sourcePath: base.sourcePath,
		sourceInfo: base.sourceInfo,
		appearance: base.appearance,
		dim: [...dim],
	});
	// `ctx.ui.theme` is a global Proxy; tagging the target lets us recognize our own instance through it.
	Object.defineProperty(derived, DERIVED_TAG, { value: derived });
	return derived;
}

function accentFor(setting: ThemeColorSetting, appearance: "dark" | "light"): Color | undefined {
	if (setting.kind === "off") return undefined;
	if (setting.kind === "custom") return setting.color;
	return appearance === "dark" ? DEFAULT_DARK_ACCENT : DEFAULT_LIGHT_ACCENT;
}

function isSameTheme(current: Theme, applied: Theme | undefined): boolean {
	return applied !== undefined && (current as unknown as Record<symbol, unknown>)[DERIVED_TAG] === applied;
}

/**
 * Tints pi's active theme on session start so every UI highlight (markdown code/bullets/headings/links, borders,
 * user message tint, tool titles and spinner) uses the configured theme color by default.
 */
export function registerTheme(pi: ExtensionAPI, setting: ThemeColorSetting): void {
	if (setting.kind === "off") return;

	let applied: Theme | undefined;
	let pendingReapply = false;
	let reapplyTimer: ReturnType<typeof setTimeout> | undefined;

	const clearTimer = () => {
		if (reapplyTimer !== undefined) clearTimeout(reapplyTimer);
		reapplyTimer = undefined;
	};

	const apply = (ctx: ExtensionContext): boolean => {
		if (!ctx.hasUI) return false;
		const current = ctx.ui.theme;
		if (isSameTheme(current, applied)) return true;
		const accent = accentFor(setting, current.appearance);
		if (accent === undefined) return false;
		const derived = deriveTheme(current, accent);
		const result = ctx.ui.setTheme(derived);
		if (result.success) applied = derived;
		return result.success;
	};

	pi.on("session_start", (event, ctx) => {
		clearTimer();
		const ok = apply(ctx);
		// On /new, /resume, /fork and /reload pi calls themeController.applyFromSettings() after all
		// session_start and resources_discover handlers finish; schedule the reapply from resources_discover.
		pendingReapply = ok && event.reason !== "startup";
	});

	pi.on("resources_discover", (_event, ctx) => {
		if (!pendingReapply) return;
		pendingReapply = false;
		clearTimer();
		reapplyTimer = setTimeout(() => {
			reapplyTimer = undefined;
			try {
				apply(ctx);
			} catch {
				// Context went stale because another session took over.
			}
		}, 0);
		reapplyTimer.unref?.();
	});

	pi.on("session_shutdown", () => {
		clearTimer();
		pendingReapply = false;
		applied = undefined;
	});
}
