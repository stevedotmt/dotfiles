if (!args.reviewDir?.startsWith("/")) throw new Error("Run prepare.mjs first and pass its absolute reviewDir");
const context = `${args.reviewDir}/context.md`;
const task = [
  `Review branch ${args.branch} in ${args.repo}: HEAD ${args.head} against merge-base ${args.base} (${args.baseRef}).`,
  `Intent: ${args.intent}.`,
  `Read the complete context file ${context} (### Git / diff output and ### Changed file contents), in chunks as needed.`,
  "Return prioritized findings with exact file:line references and evidence."
].join(" ");
const securityAgent = "cloudflare-diff-review";
const results = await runs.all([
  { key: "audit", agent: "thermo-nuclear-review-subagent", task },
  { key: "quality", agent: "thermo-nuclear-code-quality-review-subagent", task },
  {
    key: "security", agent: securityAgent, agentScope: "user", cwd: args.repo,
    task: JSON.stringify({
      repo: args.repo, base: args.base, head: args.head, intent: args.intent,
      context, securityContext: `${args.reviewDir}/security.json`
    })
  }
]);
return results.map(({ agent, ok, error, output, structuredOutput }) => {
  if (agent !== securityAgent) return { agent, ok, error, output };
  if (!Array.isArray(structuredOutput?.findings)) {
    return { agent, ok: false, error: error || "Missing structured diff review", output };
  }
  const skipped = structuredOutput.not_reviewed ?? [];
  const blockers = structuredOutput.findings
    .filter(f => f.severity === "critical" ||
      (f.severity === "high" && ["medium", "high"].includes(f.confidence)))
    .map(({ file, line, title }) => ({ file, line, title }));
  return {
    agent, blockers,
    ok: ok && skipped.length === 0,
    error: error || (skipped.length ? "Incomplete security review: " + skipped.join(", ") : undefined),
    output: structuredOutput
  };
});
