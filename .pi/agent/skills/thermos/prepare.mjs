// Portions copyright (c) 2025-2026 Cloudflare, Inc. MIT; see LICENSE.cloudflare.
// https://github.com/cloudflare/security-audit-skill/blob/b76cf16b6b6b9d386f37ca15dbc8b4d292c9a7f6/skills/security-audit/diff-review/build-packet.cjs
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function verify(path, expected) {
  const bytes = readFileSync(new URL(path, import.meta.url));
  if (createHash("sha256").update(bytes).digest("hex") !== expected) {
    throw new Error(`Thermos integrity check failed for ${path}. Review the local changes before updating the pin.`);
  }
}

function git(...args) {
  return execFileSync("git", args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
}

const THREAT_MODEL_PATHS = [
  "THREAT-MODEL.md", "THREAT_MODEL.md", "THREATMODEL.md", "threat-model.md",
  "docs/THREAT-MODEL.md", "docs/threat-model.md", "docs/security/threat-model.md",
  "security/THREAT-MODEL.md", "security/threat-model.md", ".security/threat-model.md",
  ".github/THREAT-MODEL.md", ".gitlab/THREAT-MODEL.md",
];
const THREAT_MODEL_NAME = /^threat[-_ ]?model\.(md|markdown|txt)$/i;
const THREAT_MODEL_SKIP = /(^|\/)(node_modules|vendor|third_party|test|tests|__tests__|fixtures)\//;

function findThreatModelPath(paths) {
  const listed = new Set(paths);
  const known = THREAT_MODEL_PATHS.find((p) => listed.has(p));
  if (known) return known;
  const depth = (p) => p.split("/").length;
  const found = paths.filter((p) => THREAT_MODEL_NAME.test(p.slice(p.lastIndexOf("/") + 1)) && !THREAT_MODEL_SKIP.test(p))
    .sort((a, b) => depth(a) - depth(b) || Buffer.compare(Buffer.from(a), Buffer.from(b)));
  return found.length ? found[0] : null;
}

function readModel(ref, source) {
  const paths = git("ls-tree", "-r", "-z", "--name-only", "--full-tree", ref).split("\0");
  const path = findThreatModelPath(paths);
  if (!path) return null;
  const text = git("cat-file", "blob", `${ref}:${path}`);
  return { source, path, text };
}

function knownFindings(file, base, head) {
  if (!file) return [];
  const { findings } = JSON.parse(readFileSync(file, "utf8"));
  if (!Array.isArray(findings)) throw new Error("Expected a Cloudflare baseline with a findings array");

  const changed = new Map();
  const fields = git("diff", "--no-ext-diff", "--no-textconv", "--name-status", "-z", "-M", base, head, "--").split("\0");
  for (let i = 0; i < fields.length - 1;) {
    const status = fields[i++];
    const before = fields[i++];
    const after = status.startsWith("R") ? fields[i++] : before;
    changed.set(before, after);
    changed.set(after, after);
  }

  const order = ["critical", "high", "medium", "low"];
  const text = (value, limit) => typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, limit) : "";
  return findings
    .filter(f => changed.has(f?.file) && /^F-[0-9a-f]{10}(-\d{1,3})?$/.test(f.id)
      && typeof f.title === "string" && order.includes(f.severity))
    .sort((a, b) => order.indexOf(a.severity) - order.indexOf(b.severity) || a.id.localeCompare(b.id))
    .slice(0, 30)
    .map(f => ({
      id: f.id, file: changed.get(f.file), line: Number.isInteger(f.line) && f.line > 0 ? f.line : null,
      severity: f.severity, category: text(f.category, 60), title: text(f.title, 160),
      missing_control: text(f.missing_control, 300)
    }));
}

verify("../../agents/cloudflare-diff-review.md", "223477a5776c397ab40af3dea2d9da1887c5d46cd0a347caffa4d2aa3c361d80");
verify("LICENSE.cloudflare", "e598e694aa506650c7192d5ea3be0e50aca0d356ea00551c53429f0b01eb6391");

const [base, head, baseline] = process.argv.slice(2);
if (![base, head].every(ref => /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(ref))) {
  throw new Error("Usage: node prepare.mjs <merge-base SHA> <HEAD SHA> [trusted baseline.json]");
}
const threatModel = readModel(base, "base") ?? readModel(head, "head");
const known = knownFindings(baseline, base, head);
const dir = mkdtempSync(join(tmpdir(), "thermos-"));
writeFileSync(join(dir, "security.json"), JSON.stringify({ base, head, threatModel, known }, null, 2), { mode: 0o600 });
console.log(dir);
