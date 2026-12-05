/**
 * Minimal Tools - every tool row collapses to its call's first line; results stay hidden
 * unless the call failed. Expanded (ctrl+o or click) is pi's normal rendering.
 *
 * Display-only: uses pi.registerToolRenderer, so no tool is registered, wrapped, or changed.
 *
 * Compatibility checks: node ~/.pi/agent/extensions/minimal-tools/test.mjs
 */

import type { CodemodeToolDetails, ExtensionAPI, ToolRenderers } from "@earendil-works/pi-coding-agent";
import { type Component, Container, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

type RenderCall = NonNullable<ToolRenderers["renderCall"]>;
type RenderResult = NonNullable<ToolRenderers["renderResult"]>;
type Theme = Parameters<RenderCall>[1];

/** Per-row state, kept in pi's renderer state so each original renderer gets back its own lastComponent. */
type RowState = { call?: Component; result?: Component; errors?: Component; firstLine?: FirstLine; placeholder?: Container };
const ROW = Symbol("minimalTools");

/** Wide enough that a command's own lines don't word-wrap before being clipped. */
const UNWRAP_FACTOR = 4;
const ANSI = /\x1b\[[0-9;]*m/g;

/** Pi documents that a throwing slot renderer falls back to its default rendering for that slot. */
class UseDefaultRendering extends Error {}

export default function (pi: ExtensionAPI) {
	pi.registerToolRenderer((toolName, next) => minimalRenderers(toolName, next()));
}

function minimalRenderers(toolName: string, base: ToolRenderers | undefined): ToolRenderers {
	const renderCall = base?.renderCall ?? fallbackCall(toolName);
	const renderResult = base?.renderResult;
	const selfShell = base?.renderShell === "self";

	return {
		renderShell: base?.renderShell,

		renderCall(...args: Parameters<RenderCall>) {
			const [params, theme, context, ...rest] = args;
			const row = rowState(context.state);
			row.call = slot(row, "call", () => renderCall(params, theme, { ...context, lastComponent: row.call }, ...(rest as [])));
			if (context.expanded) return row.call;
			row.firstLine ??= new FirstLine();
			return row.firstLine.wrap(row.call, theme, selfShell);
		},

		renderResult(...args: Parameters<RenderResult>) {
			const [result, options, theme, context, ...rest] = args;
			const row = rowState(context.state);
			if (renderResult) {
				row.result = slot(row, "result", () =>
					renderResult(result, options, theme, { ...context, lastComponent: row.result }, ...(rest as [])),
				);
			}
			if (options.expanded || context.isError) {
				if (!row.result) throw new UseDefaultRendering();
				return row.result;
			}
			if (toolName === "codemode" && renderResult) {
				const details = result.details as CodemodeToolDetails | undefined;
				const failures = details?.calls?.filter((call) => call.status === "error" || call.status === "cancelled") ?? [];
				if (failures.length > 0) {
					// A script can catch nested failures and still return a successful result.
					row.errors = slot(row, "errors", () =>
						renderResult(
							{ ...result, content: [], details: { ...details, calls: failures } },
							{ ...options, expanded: true },
							theme,
							{ ...context, expanded: true, lastComponent: row.errors },
						),
					);
					return row.errors;
				}
			}
			row.placeholder ??= new Container();
			return row.placeholder;
		},
	};
}

function fallbackCall(toolName: string): RenderCall {
	return (args, theme, context) => {
		if (context.expanded) throw new UseDefaultRendering();
		const title = theme.fg("toolTitle", theme.bold(toolName));
		if (args == null) return new SingleLine(title);
		const entries = typeof args === "object" && !Array.isArray(args) ? Object.entries(args) : [["args", args]];
		const pairs = entries.map(([key, value]) => `${key}=${JSON.stringify(value) ?? String(value)}`).join(" ");
		return new SingleLine(`${title} ${theme.fg("muted", pairs)}`);
	};
}

/** Unwrapped on purpose: FirstLine clips it to the row width. */
class SingleLine implements Component {
	constructor(private readonly line: string) {}

	render(): string[] {
		return [this.line];
	}

	invalidate(): void {}
}

/** Like pi's own row, a renderer that throws starts its slot fresh next time instead of reusing a component it may have left half-built. */
function slot(row: RowState, key: "call" | "result" | "errors", render: () => Component): Component {
	try {
		return render();
	} catch (error) {
		row[key] = undefined;
		throw error;
	}
}

function rowState(state: unknown): RowState {
	const holder = state as { [ROW]?: RowState };
	holder[ROW] ??= {};
	return holder[ROW];
}

/**
 * Shows only the first non-blank line of a component, with a count of the hidden lines.
 * Self-shell renderers draw their own padded background, so their surrounding padding
 * lines are kept and the content line is not trimmed.
 */
class FirstLine implements Component {
	private inner!: Component;
	private theme!: Theme;
	private selfShell = false;

	wrap(inner: Component, theme: Theme, selfShell: boolean): this {
		this.inner = inner;
		this.theme = theme;
		this.selfShell = selfShell;
		return this;
	}

	render(width: number): string[] {
		const lines = this.inner.render(this.selfShell ? width : width * UNWRAP_FACTOR); // may be the inner's cache: don't mutate
		const start = lines.findIndex((line) => !isBlank(line));
		if (start === -1) return [];
		let end = lines.length - 1;
		while (end > start && isBlank(lines[end])) end--;
		if (this.selfShell) {
			const top = start > 0 ? [lines[0]] : [];
			const bottom = end < lines.length - 1 ? [lines[lines.length - 1]] : [];
			return [...top, lines[start], ...bottom];
		}
		const hidden = end - start;
		const hint = hidden > 0 ? this.theme.fg("muted", ` … +${hidden} line${hidden === 1 ? "" : "s"}`) : "";
		const first = trimEndKeepAnsi(lines[start]);
		const room = Math.max(0, width - visibleWidth(hint));
		return [(visibleWidth(first) <= room ? first : keepBackground(truncateToWidth(first, room, "…"))) + hint];
	}

	invalidate(): void {
		this.inner.invalidate();
	}
}

/**
 * truncateToWidth closes styles with a full reset (\x1b[0m), which also clears the
 * row background the enclosing Box set at line start. Reset only foreground and
 * text attributes instead.
 */
function keepBackground(line: string): string {
	return line.replaceAll("\x1b[0m", "\x1b[22;23;24;27;29;39m");
}

/** Drops trailing padding spaces but keeps trailing ANSI codes (resets), so the hint sits right after the text. */
function trimEndKeepAnsi(line: string): string {
	return line.replace(/(?: |\x1b\[[0-9;]*m)+$/, (tail) => tail.replaceAll(" ", ""));
}

function isBlank(line: string): boolean {
	return line.replace(ANSI, "").trim() === "";
}
