---
name: thermos
description: "Run correctness, code quality, and Cloudflare security diff reviews in parallel and synthesize the findings. Use for Thermos or combined branch audits."
disable-model-invocation: true
---

# Thermos

Invoking `/skill:thermos` authorizes all three reviewers to run in parallel via pi-subagents.

The read-only security reviewer uses a [pinned Cloudflare host adaptation](https://github.com/cloudflare/security-audit-skill/blob/b76cf16b6b6b9d386f37ca15dbc8b4d292c9a7f6/skills/security-audit/DIFF-REVIEW.md#inside-an-existing-reviewer). It includes the upstream result schema, classification, threat model, earlier finding and severity rules. Thermos supplies the defensive review instructions and change context, not the upstream attack catalogs, CI gate or full audit. Never fetch or update the reviewer during a run.

## Workflow

1. If the `subagent` tool is not available yet, call `subagents_enable` first.
2. Determine the review scope from the user request, PR, current branch, or relevant changed files.
3. Resolve the base: the PR base branch if a PR exists (`gh pr view --json baseRefName`), otherwise `origin/main`. Run `git fetch origin <base>` first, then record `BASE=$(git merge-base origin/<base> HEAD)` and `HEAD=$(git rev-parse HEAD)`. Do not diff against local `main`; it may be stale.
4. From the repository root run `node ~/.pi/agent/skills/thermos/prepare.mjs "$BASE" "$HEAD"`. Only if the user supplies a trusted Cloudflare baseline, append its absolute JSON path as the third argument. This verifies the pinned agent and license, selects the merge-base threat model (a new HEAD model is informational only), and writes `security.json` in a private temporary directory. Stop on failure; never bypass the pins. Use the printed absolute directory as `reviewDir`.

   Write `context.md` in that directory containing:
   - `### Git / diff output`: `git log --oneline $BASE..HEAD`, `git diff --stat $BASE..HEAD`, and `git diff $BASE..HEAD`.
   - `### Changed file contents`: full contents of each changed file from the recorded HEAD, not working-tree edits (skip deleted files; label any omitted generated, binary or vendored content).

   Build it with shell redirection rather than reading the files into your own context. Never pass the diff through `args`: it is capped at 16 KiB.
5. Launch all three subagents in parallel with a single `subagent` tool call (background is the default) running the bundled script file `~/.pi/agent/skills/thermos/review.js`. Do not write a ```` ```js workflow ```` block or use `workflow: true`, and do not use the removed `workflowScript` parameter. Pass the absolute path (expand `~`) and fill `args`:

   ```js
   subagent({
     workflow: "/Users/steve/.pi/agent/skills/thermos/review.js",
     args: {
       repo: "<repo path>",
       branch: "<branch>",
       head: "<HEAD sha>",
       base: "<BASE sha>",
       baseRef: "<base ref>",
       intent: "<one or two sentences on what the branch is meant to do>",
       reviewDir: "<absolute directory printed by prepare.mjs>"
     }
   })
   ```

   The script gives each reviewer the same change context. It returns `{ agent, ok, error, output }` per reviewer plus `blockers` for structured security results.

   - `thermo-nuclear-review-subagent`: bugs, breakages, security, devex regressions, feature-flag leaks, and other branch-audit risks.
   - `thermo-nuclear-code-quality-review-subagent`: maintainability, structure, file-size growth, spaghetti, abstractions, and codebase-health risks.
   - `cloudflare-diff-review`: security regressions introduced, reopened, or exposed by the change.
6. Check that all three reviewers returned a successful, nonempty result. Name any missing, failed, or incomplete review and explain why. Preserve findings from partial reviews and disclose any `not_reviewed` scope. Never present incomplete coverage as a clean review.
7. Synthesize the results with findings first, deduplicated across reviewers. Preserve security severity, confidence, evidence, impact and fix. Report a BLOCK verdict for any security `blockers` (critical at any confidence or high at medium/high confidence), even without corroboration. `ok` describes completion, not approval. Surface relevant `known` IDs, threat-model conflicts, updates and notes separately. No automatic merge or CI action.
8. Once every reviewer has finished, remove only this run's `context.md` and `security.json`, then remove the empty run directory.

If individual subagent summaries are already visible to the user, do not restate them wholesale. Surface the unified verdict, the highest-signal findings, and any remaining uncertainty.
