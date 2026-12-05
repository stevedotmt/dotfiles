/**
 * Renders every tool your real pi config registers (packages, extensions, connected MCP servers)
 * with and without minimal-tools, and checks collapsed rows are one line and expanded rows match pi.
 *   cd $(mktemp -d) && node ~/.pi/agent/extensions/minimal-tools/all-tools.mjs
 * Connects your MCP servers; makes no model calls.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const install = process.env.PI_MANAGED_INSTALL_ROOT ?? join(homedir(), ".pi/agent/install");
const version = readFileSync(join(install, "current-version"), "utf8").trim();
const root = join(install, "releases", version, "node_modules/@earendil-works/pi-coding-agent");
console.log(`Pi ${version}`);
const imp = (p) => import(pathToFileURL(join(root, p)).href);
const pi = await imp("dist/index.js");
const { builtInExtensions } = await imp("dist/extensions/index.js");
const { withBuiltInRenderers, createAllToolRenderers } = await imp("dist/core/tools/renderers/index.js");
const { ToolExecutionComponent } = await imp("dist/modes/interactive/components/tool-execution.js");
const { initTheme } = await imp("dist/modes/interactive/theme/theme.js");
initTheme("dark", false);
const { createRequire } = await import("node:module");
const tui = await import(pathToFileURL(createRequire(join(root, "package.json")).resolve("@earendil-works/pi-tui")).href);

const cwd = process.cwd();
const resourceLoader = new pi.DefaultResourceLoader({ cwd, agentDir: pi.getAgentDir(), extensionFactories: builtInExtensions });
await resourceLoader.reload();
const loadErrors = resourceLoader.getExtensions().errors;
const settingsManager = pi.SettingsManager.create(cwd);
const { session } = await pi.createAgentSession({ resourceLoader, settingsManager, sessionManager: pi.SessionManager.inMemory() });
await session.bindExtensions({});

const deadline = Date.now() + 25000;
while (Date.now() < deadline) {
	const servers = new Set(session.getAllTools().filter((t) => t.name.startsWith("mcp__")).map((t) => t.name.split("__")[1]));
	if (servers.size >= 4) break;
	await new Promise((r) => setTimeout(r, 500));
}

const runner = session.extensionRunner;
const minimalExt = runner.extensions.find((e) => e.path.includes("minimal-tools"));
const minimalResolvers = minimalExt.toolRenderers;
const resolve = (name, withMinimal) => {
	minimalExt.toolRenderers = withMinimal ? minimalResolvers : [];
	try {
		return runner.resolveToolRenderers(name, () => withBuiltInRenderers(name, session.getToolDefinition(name)));
	} finally {
		minimalExt.toolRenderers = minimalResolvers;
	}
};

function sample(schema, depth = 0) {
	if (!schema || depth > 4) return "x";
	if (schema.const !== undefined) return schema.const;
	if (schema.enum) return schema.enum[0];
	const variants = schema.anyOf ?? schema.oneOf;
	if (variants) return sample(variants.find((v) => v.type !== "null") ?? variants[0], depth + 1);
	switch (schema.type) {
		case "object": {
			const out = {};
			for (const [k, v] of Object.entries(schema.properties ?? {})) {
				if ((schema.required ?? []).includes(k) || depth === 0) out[k] = sample(v, depth + 1);
			}
			return out;
		}
		case "array": return [sample(schema.items, depth + 1)];
		case "number": case "integer": return 3;
		case "boolean": return true;
		default: return "sample value line one\nsample value line two";
	}
}

const strip = (lines) => lines.join("\n").replace(/\x1b\[[0-9;]*m/g, "");
const nonBlank = (lines) => lines.filter((l) => strip([l]).trim()).length;
const text = Array.from({ length: 25 }, (_, i) => `OUTPUT-LINE-${i}`).join("\n");
const ui = { requestRender() {} };

function row(definition, name, args) {
	const c = new ToolExecutionComponent(name, "call-1", args, { showImages: false }, definition, ui, cwd);
	c.setArgsComplete();
	c.markExecutionStarted();
	return c;
}

const names = [...new Set([...session.getAllTools().map((t) => t.name), ...Object.keys(createAllToolRenderers())])].sort();
const results = [];
for (const name of names) {
	const def = session.getToolDefinition(name);
	const args = sample(def?.parameters);
	const minimal = resolve(name, true);
	const native = resolve(name, false);
	const problems = [];
	const scenarios = [
		["success", { content: [{ type: "text", text }], details: undefined, isError: false }],
		["error", { content: [{ type: "text", text: "FIXTURE-ERROR-TEXT\nsecond line" }], details: undefined, isError: true }],
	];
	let collapsedSample = "";
	for (const [label, result] of scenarios) {
		const m = row(minimal, name, args);
		const n = row(native, name, args);
		const pending = nonBlank(m.render(100));
		if (pending !== 1) problems.push(`${label}: pending call shows ${pending} lines`);
		m.updateResult({ content: [], details: undefined, isError: false }, true);
		n.updateResult({ content: [], details: undefined, isError: false }, true);
		const partial = nonBlank(m.render(100));
		if (partial !== 1) problems.push(`${label}: partial shows ${partial} lines`);
		m.updateResult(result);
		n.updateResult(result);
		const collapsed = m.render(100);
		if (label === "success") {
			collapsedSample = strip(collapsed).split("\n").filter((l) => l.trim()).join(" | ").trim();
			if (nonBlank(collapsed) !== 1) problems.push(`success collapsed shows ${nonBlank(collapsed)} lines`);
			if (/OUTPUT-LINE/.test(strip(collapsed))) problems.push("success collapsed leaks output");
		} else {
			n.setExpanded(false);
			if (/FIXTURE-ERROR-TEXT/.test(strip(n.render(100))) && !/FIXTURE-ERROR-TEXT/.test(strip(collapsed))) {
				problems.push("error hidden when collapsed");
			}
		}
		for (const w of [30, 100]) {
			if (m.render(w).some((l) => tui.visibleWidth(l) > w)) problems.push(`${label}: line wider than ${w}`);
		}
		m.setExpanded(true);
		n.setExpanded(true);
		if (JSON.stringify(m.render(100)) !== JSON.stringify(n.render(100))) {
			problems.push(`${label}: expanded differs from native`);
		}
		m.setExpanded(false);
		if (label === "success" && nonBlank(m.render(100)) !== 1) problems.push("re-collapse failed");
	}
	const kind = !def ? "renderers-only" : def.renderCall || def.renderResult ? "custom-renderer" : createAllToolRenderers()[name] ? "built-in" : "no-renderer";
	results.push({ name, kind, shell: native?.renderShell ?? "default", problems, collapsedSample });
}

console.log(`load errors: ${JSON.stringify(loadErrors)}`);
console.log(`tools tested: ${results.length}`);
const failed = results.filter((r) => r.problems.length > 0);
for (const r of process.env.VERBOSE ? results : failed) {
	console.log(`${r.problems.length ? "FAIL" : "ok  "} ${r.name.padEnd(48)} ${r.kind.padEnd(16)} ${r.shell.padEnd(7)} ${r.collapsedSample.slice(0, 70)}`);
	for (const p of r.problems) console.log(`       - ${p}`);
}
console.log(`${results.length - failed.length}/${results.length} ok`);
session.dispose();
process.exit(failed.length > 0 ? 1 : 0);
