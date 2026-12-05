/**
 * Run after Pi upgrades:
 *   node ~/.pi/agent/extensions/minimal-tools/test.mjs
 *
 * Uses the npm Pi installation on PATH (or pass its package directory as argv[2]).
 * Tests run in a separate process with temporary files and mocked nested tools;
 * they do not load personal settings, connect MCP servers, or call providers.
 * Pi internals are imported only here to exercise its actual loader and renderer.
 * An import failure after an upgrade is a failed compatibility check, not a skip.
 */
import assert from "node:assert/strict";
import { constants } from "node:fs";
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

async function packageRoot(start) {
	for (let dir = dirname(start); ; dir = dirname(dir)) {
		try {
			const manifest = JSON.parse(await readFile(join(dir, "package.json"), "utf8"));
			if (manifest.name === "@earendil-works/pi-coding-agent") return dir;
		} catch (error) {
			if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
		}
		if (dirname(dir) === dir) return undefined;
	}
}

async function managedRelease(installRoot) {
	try {
		const version = (await readFile(join(installRoot, "current-version"), "utf8")).trim();
		const dir = join(installRoot, "releases", version, "node_modules", "@earendil-works", "pi-coding-agent");
		await access(join(dir, "package.json"));
		return dir;
	} catch (error) {
		if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
		return undefined;
	}
}

async function findPi() {
	if (process.argv[2]) {
		const dir = resolve(process.argv[2]);
		const manifest = JSON.parse(await readFile(join(dir, "package.json"), "utf8"));
		assert.equal(manifest.name, "@earendil-works/pi-coding-agent");
		return dir;
	}
	const require = createRequire(import.meta.url);
	try {
		const root = await packageRoot(require.resolve("@earendil-works/pi-coding-agent"));
		if (root) return root;
	} catch (error) {
		if (error.code !== "MODULE_NOT_FOUND") throw error;
	}
	if (process.env.PI_MANAGED_INSTALL_ROOT) {
		const root = await managedRelease(process.env.PI_MANAGED_INSTALL_ROOT);
		if (root) return root;
	}
	for (const directory of (process.env.PATH ?? "").split(delimiter)) {
		const executable = join(directory, "pi");
		try {
			await access(executable, constants.X_OK);
			const resolved = await realpath(executable);
			const root = await packageRoot(resolved) ?? await managedRelease(join(dirname(dirname(resolved)), "install"));
			if (root) return root;
		} catch (error) {
			if (!["ENOENT", "ENOTDIR", "EACCES"].includes(error.code)) throw error;
		}
	}
	throw new Error("Cannot locate npm Pi. Put pi on PATH or pass its package directory as argv[2].");
}

const root = await findPi();
const piImport = (path) => import(pathToFileURL(join(root, path)).href);
const pi = await piImport("dist/index.js");
const { loadExtensions, loadExtensionFromFactory } = await piImport("dist/core/extensions/loader.js");
const { createEventBus } = await piImport("dist/core/event-bus.js");
const { withBuiltInRenderers } = await piImport("dist/core/tools/renderers/index.js");
const { ToolExecutionComponent } = await piImport("dist/modes/interactive/components/tool-execution.js");
const { initTheme } = await piImport("dist/modes/interactive/theme/theme.js");
const piRequire = createRequire(join(root, "package.json"));
const { visibleWidth } = await import(pathToFileURL(piRequire.resolve("@earendil-works/pi-tui")).href);
const extensionPath = fileURLToPath(new URL("./index.ts", import.meta.url));
const temporary = await mkdtemp(join(tmpdir(), "minimal-tools-test-"));
after(() => rm(temporary, { recursive: true, force: true }));
initTheme("dark", false);
console.log(`Testing against Pi ${JSON.parse(await readFile(join(root, "package.json"), "utf8")).version}`);

const builtIns = {
	read: (cwd) => pi.createReadToolDefinition(cwd),
	bash: (cwd) => pi.createBashToolDefinition(cwd),
	grep: (cwd) => pi.createGrepToolDefinition(cwd),
	find: (cwd) => pi.createFindToolDefinition(cwd),
	ls: (cwd) => pi.createLsToolDefinition(cwd),
	write: (cwd) => pi.createWriteToolDefinition(cwd),
	edit: (cwd) => pi.createEditToolDefinition(cwd),
};
const strip = (lines) => lines.join("\n").replace(/\x1b\[[0-9;]*m/g, "");
const nonBlank = (lines) => lines.filter((line) => strip([line]).trim()).length;

async function fixture() {
	const cwd = await mkdtemp(join(temporary, "case-"));
	const loaded = await loadExtensions([extensionPath], cwd);
	assert.deepEqual(loaded.errors, []);
	assert.equal(loaded.extensions.length, 1);
	const extension = loaded.extensions[0];
	const runtime = loaded.runtime;
	runtime.getSettings = () => ({});
	runtime.getAllTools = () => [];
	runtime.appendEntry = () => {};
	const codemode = await loadExtensionFromFactory(pi.createCodemodeExtension(), cwd, createEventBus(), runtime);
	// Mirrors InteractiveMode.getRegisteredToolDefinition through ExtensionRunner.resolveToolRenderers.
	const resolve = (name, definition) => {
		const resolvers = extension.toolRenderers ?? [];
		const step = (i) => i < resolvers.length ? resolvers[i](name, () => step(i + 1)) : withBuiltInRenderers(name, definition);
		return step(0);
	};
	return { cwd, extension, resolve, codemodeDefinition: codemode.tools.get("codemode").definition };
}

function row(definition, name, args, cwd) {
	const component = new ToolExecutionComponent(name, "fixture-call", args, { showImages: false }, definition, { requestRender() {} }, cwd);
	component.setArgsComplete();
	component.markExecutionStarted();
	return component;
}

const toolContext = (cwd) => ({
	cwd,
	model: { provider: "fixture", id: "fixture-model", input: ["text", "image"] },
	thinkingLevel: "high",
	sessionManager: { getSessionId: () => "fixture-session", getSessionFile: () => undefined },
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

test("display-only: registers a renderer resolver and nothing model-facing", async () => {
	const { extension } = await fixture();
	assert.equal(extension.tools.size, 0);
	assert.equal(extension.handlers.size, 0);
	assert.equal(extension.commands.size, 0);
	assert.equal(extension.flags.size, 0);
	assert.equal(extension.toolRenderers?.length, 1);
});

test("built-in tools collapse to one line and expand to pi's rendering", async () => {
	const f = await fixture();
	await writeFile(join(f.cwd, "fixture.txt"), "first\nneedle\nlast\n");
	const cases = {
		read: { path: "fixture.txt" },
		bash: { command: "printf 'one\\ntwo\\nthree\\n'", timeout: 5 },
		grep: { pattern: "needle", path: "." },
		find: { pattern: "*.txt", path: "." },
		ls: { path: "." },
		write: { path: "written.txt", content: "a\nb\nc\nd\n" },
		edit: { path: "fixture.txt", edits: [{ oldText: "needle", newText: "pin" }] },
	};
	for (const [name, args] of Object.entries(cases)) {
		const definition = builtIns[name](f.cwd);
		const compact = row(f.resolve(name, definition), name, args, f.cwd);
		const native = row(withBuiltInRenderers(name, definition), name, args, f.cwd);
		await settle();
		const result = await definition.execute("fixture", args, undefined, undefined, toolContext(f.cwd));
		compact.updateResult({ ...result, isError: false });
		native.updateResult({ ...result, isError: false });
		await settle();
		assert.equal(nonBlank(compact.render(100)), 1, `${name} collapsed: ${strip(compact.render(100))}`);
		assert.match(strip(compact.render(100)), name === "bash" ? /\$ printf/ : new RegExp(name), `${name} keeps its title`);
		compact.setExpanded(true);
		native.setExpanded(true);
		assert.deepEqual(compact.render(100), native.render(100), `${name} expanded`);
		compact.setExpanded(false);
		assert.equal(nonBlank(compact.render(100)), 1, `${name} re-collapsed`);
	}
});

test("failed calls stay visible when collapsed", async () => {
	const f = await fixture();
	const definition = builtIns.read(f.cwd);
	const failed = row(f.resolve("read", definition), "read", { path: "missing.txt" }, f.cwd);
	failed.updateResult({ content: [{ type: "text", text: "Fixture read failed" }], isError: true });
	assert.match(strip(failed.render(80)), /Fixture read failed/);
});

test("a renderer that throws on a reused component starts fresh, like pi's own row", async () => {
	const f = await fixture();
	const definition = builtIns.write(f.cwd);
	const args = { path: "out.txt", content: "a\nb\n" };
	const compact = row(f.resolve("write", definition), "write", args, f.cwd);
	const native = row(withBuiltInRenderers("write", definition), "write", args, f.cwd);
	const failed = { content: [{ type: "text", text: "Fixture write failed" }], isError: true };
	for (const component of [compact, native]) {
		component.updateResult({ content: [], isError: false }, true);
		component.updateResult(failed);
		component.setExpanded(true);
	}
	assert.deepEqual(compact.render(100), native.render(100));
});

test("tools without renderers or definitions collapse and expand to pi's fallback", async () => {
	const f = await fixture();
	const args = { query: "x".repeat(300), nested: { deep: true } };
	const result = { content: [{ type: "text", text: Array.from({ length: 30 }, (_, i) => `line ${i}`).join("\n") }], isError: false };
	for (const definition of [undefined, { name: "mcp__fixture__probe" }]) {
		const compact = row(f.resolve("mcp__fixture__probe", definition), "mcp__fixture__probe", args, f.cwd);
		compact.updateResult(result);
		assert.equal(nonBlank(compact.render(100)), 1, strip(compact.render(100)));
		assert.doesNotMatch(strip(compact.render(100)), /line 0/);
		const fallback = row({}, "mcp__fixture__probe", args, f.cwd);
		fallback.updateResult(result);
		compact.setExpanded(true);
		fallback.setExpanded(true);
		assert.deepEqual(compact.render(100), fallback.render(100));
		assert.match(strip(compact.render(100)), /line 29/);
		compact.setExpanded(false);
		compact.updateResult({ ...result, isError: true });
		assert.match(strip(compact.render(100)), /line 0/);
	}
});

test("a throwing renderer degrades to pi's default rendering", async () => {
	const f = await fixture();
	const boom = () => { throw new Error("renderer exploded"); };
	const compact = row(f.resolve("broken", { name: "broken", renderCall: boom, renderResult: boom }), "broken", { a: 1 }, f.cwd);
	compact.updateResult({ content: [{ type: "text", text: "fallback output" }], isError: false });
	assert.match(strip(compact.render(80)), /broken/);
	assert.match(strip(compact.render(80)), /fallback output/);
});

class Line {
	constructor(text) { this.text = text; }
	render() { return [this.text]; }
	invalidate() {}
}

test("resolvers from later extensions are wrapped and keep their renderShell", async () => {
	const { extension } = await fixture();
	const own = { renderShell: "self", renderCall: () => new Line("x"), renderResult: () => new Line("y") };
	const resolved = extension.toolRenderers[0]("custom", () => own);
	assert.equal(resolved.renderShell, "self");
	assert.notEqual(resolved.renderCall, own.renderCall);
	assert.equal(extension.toolRenderers[0]("custom", () => undefined).renderShell, undefined);
});

test("collapsed truncation keeps the row background", async () => {
	const f = await fixture();
	const definition = builtIns.bash(f.cwd);
	const compact = row(f.resolve("bash", definition), "bash", { command: `echo ${"a".repeat(200)}` }, f.cwd);
	for (const width of [40, 80]) {
		const line = compact.render(width).find((l) => strip([l]).includes("…"));
		assert.ok(line, `truncated at ${width}`);
		assert.equal(visibleWidth(line), width);
		assert.doesNotMatch(line.slice(0, line.lastIndexOf("\x1b[49m")), /\x1b\[0?m|\x1b\[49m/, `background cleared mid-row at ${width}`);
	}
});

const codeArgs = { code: "const greeting = 'hello';\n" + Array.from({ length: 30 }, (_, i) => `text(${i});`).join("\n") };
const successful = {
	content: [
		{ type: "text", text: "Script completed\nWall time 0.1 seconds\nOutput:\n" },
		{ type: "text", text: "SUCCESS OUTPUT" },
	],
	details: { calls: [{ id: "fixture/1", name: "probe", args: "{}", status: "ok", durationMs: 1 }] },
	isError: false,
};

test("Codemode collapsed/streaming views are compact and expansion is native", async () => {
	const f = await fixture();
	const compact = row(f.resolve("codemode", f.codemodeDefinition), "codemode", codeArgs, f.cwd);
	compact.updateResult(successful);
	for (const width of [20, 80, 140]) {
		const rendered = compact.render(width);
		assert.match(strip(rendered), /codem/);
		assert.doesNotMatch(strip(rendered), /greeting|SUCCESS OUTPUT|probe/);
		assert.equal(nonBlank(rendered), 1);
		assert.ok(rendered.every((line) => visibleWidth(line) <= width));
	}
	const native = row(withBuiltInRenderers("codemode", f.codemodeDefinition), "codemode", codeArgs, f.cwd);
	native.updateResult(successful);
	compact.setExpanded(true);
	native.setExpanded(true);
	assert.deepEqual(compact.render(80), native.render(80));
	compact.setExpanded(false);
	compact.updateResult({ content: [], details: { calls: [{ ...successful.details.calls[0], status: "running" }] }, isError: false }, true);
	assert.doesNotMatch(strip(compact.render(80)), /probe/);
	compact.updateResult(successful);
	assert.doesNotMatch(strip(compact.render(80)), /SUCCESS OUTPUT|probe/);
});

test("Codemode caught failures, cancellations, and script errors stay visible", async () => {
	const f = await fixture();
	const result = {
		...successful,
		details: { calls: [
			{ id: "fixture/2", name: "failed_probe", args: "{}", status: "error", error: "Permission denied\nMore details" },
			...Array.from({ length: 10 }, (_, i) => ({ ...successful.details.calls[0], id: `fixture/${i + 3}` })),
		] },
	};
	const compact = row(f.resolve("codemode", f.codemodeDefinition), "codemode", codeArgs, f.cwd);
	compact.updateResult(result);
	assert.match(strip(compact.render(80)), /failed_probe/);
	assert.match(strip(compact.render(80)), /More details/);
	assert.doesNotMatch(strip(compact.render(80)), /SUCCESS OUTPUT/);
	compact.updateResult({ ...successful, details: { calls: [{ ...successful.details.calls[0], status: "cancelled" }] } });
	assert.match(strip(compact.render(80)), /probe/);
	compact.updateResult({ content: [{ type: "text", text: "Script error: exploded" }], details: { calls: [] }, isError: true });
	assert.match(strip(compact.render(80)), /exploded/);
});

test("directory discovery loads only index.ts alongside native codemode", async () => {
	const cwd = await mkdtemp(join(temporary, "loader-"));
	const agentDir = join(cwd, "agent");
	const directory = join(agentDir, "extensions", "minimal-tools");
	await mkdir(directory, { recursive: true });
	await writeFile(join(directory, "index.ts"), await readFile(extensionPath));
	await writeFile(join(directory, "test.mjs"), 'throw new Error("Tests must not run during extension discovery");');
	const loader = new pi.DefaultResourceLoader({
		cwd, agentDir, settingsManager: pi.SettingsManager.inMemory(),
		extensionFactories: [{ name: "codemode", factory: pi.createCodemodeExtension(), replaceable: true, builtin: true }],
		noSkills: true, noThemes: true, noPromptTemplates: true, noContextFiles: true,
	});
	await loader.reload();
	const loaded = loader.getExtensions();
	assert.deepEqual(loaded.errors, []);
	const mine = loaded.extensions.find((e) => e.path === join(directory, "index.ts"));
	assert.ok(mine?.toolRenderers?.length);
	assert.ok(loaded.extensions.some((e) => e.path === "builtin:codemode" && e.tools.has("codemode")));
});
