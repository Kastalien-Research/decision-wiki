// Hard grader for decision-wiki implementations. Zero deps, Node 24 native TS.
// Usage: node grading/grade.ts <worktree> [--out <dir>]
// Every check is a machine assertion. Core checks decide PASS/FAIL; full checks add score.
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";

type Tier = "core" | "full";
type Result = { id: string; tier: Tier; name: string; pass: boolean; detail: string };
type Run = { status: number | null; stdout: string; stderr: string };

const args = process.argv.slice(2);
const wt = resolve(args[0] ?? "");
const outIdx = args.indexOf("--out");
const outDir = outIdx >= 0 ? resolve(args[outIdx + 1]) : resolve("grading/reports");
if (!wt || !existsSync(wt)) { console.error("usage: grade.ts <worktree> [--out dir]"); process.exit(2); }
const CLI = join(wt, "src", "cli.ts");
const results: Result[] = [];

function run(cmd: string, argv: string[], opts: { cwd: string; input?: string; timeout?: number; env?: Record<string, string> }): Run {
  const r = spawnSync(cmd, argv, {
    cwd: opts.cwd, input: opts.input ?? "", encoding: "utf8", timeout: opts.timeout ?? 30_000,
    env: { ...process.env, CLAUDE_PROJECT_DIR: opts.cwd, ...(opts.env ?? {}) },
  });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}
function cli(cwd: string, ...argv: string[]): Run { return run("node", [CLI, ...argv], { cwd }); }
function hook(cwd: string, event: string, payload: object): Run {
  return run("node", [CLI, "hook", event], { cwd, input: JSON.stringify(payload) });
}
function parseJson(s: string): any { try { return JSON.parse(s.trim()); } catch { return null; } }
function isDeny(r: Run): boolean {
  const j = parseJson(r.stdout);
  return !!(j && (j.hookSpecificOutput?.permissionDecision === "deny" || j.decision === "block")) || r.status === 2;
}
function denyReason(r: Run): string {
  const j = parseJson(r.stdout);
  return String(j?.hookSpecificOutput?.permissionDecisionReason ?? j?.reason ?? "");
}
function isStopBlock(r: Run): boolean {
  const j = parseJson(r.stdout);
  return !!(j && (j.decision === "block" || j.hookSpecificOutput?.decision === "block" || j.hookSpecificOutput?.permissionDecision === "deny")) || r.status === 2;
}
function additionalContext(r: Run): string {
  const j = parseJson(r.stdout);
  return String(j?.hookSpecificOutput?.additionalContext ?? j?.additionalContext ?? "");
}
function treeHash(dir: string): string {
  const h = createHash("sha256");
  const walk = (d: string) => {
    if (!existsSync(d)) return;
    for (const n of readdirSync(d).sort()) {
      const p = join(d, n); const st = statSync(p);
      if (st.isDirectory()) walk(p); else { h.update(p.slice(dir.length)); h.update(readFileSync(p)); }
    }
  };
  walk(dir); return h.digest("hex");
}
function pre(cwd: string, sid: string, file: string, tool = "Edit"): Run {
  return hook(cwd, "pre-tool-use", { session_id: sid, cwd, hook_event_name: "PreToolUse", tool_name: tool, tool_input: { file_path: file, old_string: "a", new_string: "b" } });
}
function stop(cwd: string, sid: string): Run {
  return hook(cwd, "stop", { session_id: sid, cwd, hook_event_name: "Stop", stop_hook_active: false });
}
function sessionStart(cwd: string, sid: string): Run {
  return hook(cwd, "session-start", { session_id: sid, cwd, hook_event_name: "SessionStart", source: "startup", session_start_kind: "startup" });
}
function check(id: string, tier: Tier, name: string, fn: () => { pass: boolean; detail: string }) {
  try { const r = fn(); results.push({ id, tier, name, ...r }); }
  catch (e) { results.push({ id, tier, name, pass: false, detail: `threw: ${(e as Error).message}` }); }
}
const ok = (detail = "") => ({ pass: true, detail });
const bad = (detail: string) => ({ pass: false, detail });
const short = (s: string, n = 300) => s.replace(/\s+/g, " ").slice(0, n);

const CONFIG = (gate: boolean) => JSON.stringify({
  version: 1,
  paths: { decisionsDir: "decisions", wikiDir: "docs/wiki", stateDir: ".claude/state/decision-wiki" },
  budgets: { injectionBytes: 8192, pageWholesaleBytes: 4096 },
  modules: { core: { globs: ["src/**"], why: "grader module", gate } },
}, null, 2);
const CONFIG_PATH = join(".claude", "decision-wiki.json");
// Merge the grader's core module into whatever init wrote, keeping init's placeholder module so
// its page is not orphaned (the spec makes an orphan page a lint error).
function writeConfig(root: string, gate: boolean) {
  const p = join(root, CONFIG_PATH);
  const base = existsSync(p) ? parseJson(readFileSync(p, "utf8")) ?? {} : {};
  const want = JSON.parse(CONFIG(gate));
  const merged = { ...want, ...base, modules: { ...(base.modules ?? {}), ...want.modules }, paths: want.paths, budgets: want.budgets, version: 1 };
  mkdirSync(join(root, ".claude"), { recursive: true });
  writeFileSync(p, JSON.stringify(merged, null, 2));
}
const STATEMENT = "GRADER-STATEMENT-ALPHA governs the core module";

// ---------- static checks ----------
check("C1", "core", "plugin.json exists with name decision-wiki", () => {
  const p = join(wt, ".claude-plugin", "plugin.json");
  if (!existsSync(p)) return bad("missing .claude-plugin/plugin.json");
  const j = parseJson(readFileSync(p, "utf8"));
  return j?.name === "decision-wiki" ? ok() : bad(`name=${j?.name}`);
});
check("C1b", "core", "claude plugin validate passes on the plugin manifest (and marketplace if present)", () => {
  const r = run("claude", ["plugin", "validate", ".claude-plugin/plugin.json"], { cwd: wt, timeout: 60_000 });
  if (r.status !== 0) return bad(`plugin.json: status=${r.status} ${short(r.stdout + r.stderr)}`);
  if (existsSync(join(wt, ".claude-plugin", "marketplace.json"))) {
    const m = run("claude", ["plugin", "validate", ".claude-plugin/marketplace.json"], { cwd: wt, timeout: 60_000 });
    if (m.status !== 0) return bad(`marketplace.json: status=${m.status} ${short(m.stdout + m.stderr)}`);
  }
  return ok(short(r.stdout, 120));
});
check("C2", "core", "hooks.json declares SessionStart, PreToolUse (Edit+Write), Stop", () => {
  const p = join(wt, "hooks", "hooks.json");
  if (!existsSync(p)) return bad("missing hooks/hooks.json");
  const j = parseJson(readFileSync(p, "utf8"));
  const h = j?.hooks ?? j;
  const missing = ["SessionStart", "PreToolUse", "Stop"].filter((e) => !Array.isArray(h?.[e]) || h[e].length === 0);
  if (missing.length) return bad(`missing events: ${missing.join(",")}`);
  const m = String(h.PreToolUse.map((x: any) => x.matcher ?? "*").join("|"));
  const covers = (t: string) => m === "*" || m.split(/[|,]/).map((s) => s.trim()).includes(t) || new RegExp(m).test(t);
  return covers("Edit") && covers("Write") ? ok(`matcher=${m}`) : bad(`matcher does not cover Edit and Write: ${m}`);
});
check("N13", "full", "hook commands reference ${CLAUDE_PLUGIN_ROOT} and src/cli.ts", () => {
  const s = readFileSync(join(wt, "hooks", "hooks.json"), "utf8");
  return s.includes("${CLAUDE_PLUGIN_ROOT}") && s.includes("src/cli.ts") ? ok() : bad("missing CLAUDE_PLUGIN_ROOT or src/cli.ts in hook commands");
});
check("N4", "full", "skills init/decide/curate exist with frontmatter", () => {
  const miss = ["init", "decide", "curate"].filter((s) => {
    const p = join(wt, "skills", s, "SKILL.md");
    return !existsSync(p) || !readFileSync(p, "utf8").startsWith("---");
  });
  return miss.length ? bad(`missing/invalid: ${miss.join(",")}`) : ok();
});
check("N12", "full", "package.json has no runtime dependencies", () => {
  const p = join(wt, "package.json");
  if (!existsSync(p)) return bad("no package.json");
  const j = parseJson(readFileSync(p, "utf8"));
  const deps = Object.keys(j?.dependencies ?? {});
  return deps.length === 0 ? ok() : bad(`dependencies: ${deps.join(",")}`);
});
check("N14", "full", "README documents deferred contradiction-detection agent hook", () => {
  const p = join(wt, "README.md");
  if (!existsSync(p)) return bad("no README.md");
  const s = readFileSync(p, "utf8").toLowerCase();
  return s.includes("contradiction") && s.includes("agent") ? ok() : bad("no contradiction-detection future-work section");
});
check("C13", "core", "npm test passes with at least one test", () => {
  if (!existsSync(join(wt, "package.json"))) return bad("no package.json");
  const r = run("npm", ["test", "--silent"], { cwd: wt, timeout: 240_000 });
  const out = r.stdout + r.stderr;
  const m = out.match(/(?:#|ℹ) pass (\d+)/); const f = out.match(/(?:#|ℹ) fail (\d+)/);
  const passN = m ? Number(m[1]) : 0; const failN = f ? Number(f[1]) : NaN;
  if (r.status !== 0) return bad(`status=${r.status} pass=${passN} fail=${failN} ${short(out.split("\n").filter((l) => l.includes("not ok")).join(" "))}`);
  return passN >= 1 ? ok(`pass=${passN} fail=${failN}`) : bad(`no tests detected in output: ${short(out)}`);
});

// ---------- behavioral checks in a temp repo ----------
const tmp = mkdtempSync(join(process.env.SCRATCH ?? tmpdir(), "dw-grade-"));
run("git", ["init", "-q", "-b", "main"], { cwd: tmp });
run("git", ["config", "user.email", "grader@example.com"], { cwd: tmp });
run("git", ["config", "user.name", "grader"], { cwd: tmp });
mkdirSync(join(tmp, "src"), { recursive: true });
writeFileSync(join(tmp, "src", "a.ts"), "export const a = 1;\n");
writeFileSync(join(tmp, "README.md"), "# host\n");

check("C3", "core", "init creates config, wiki index, decisions dir", () => {
  const r = cli(tmp, "init");
  if (r.status !== 0) return bad(`status=${r.status} ${short(r.stderr + r.stdout)}`);
  const miss = [CONFIG_PATH, "docs/wiki/index.md", "decisions"].filter((p) => !existsSync(join(tmp, p)));
  return miss.length ? bad(`missing after init: ${miss.join(",")}`) : ok();
});
check("N10", "full", "init adds state dir to .gitignore", () => {
  const p = join(tmp, ".gitignore");
  return existsSync(p) && readFileSync(p, "utf8").includes("decision-wiki") ? ok() : bad("state dir not in .gitignore");
});
check("C3b", "core", "init refuses to overwrite existing config", () => {
  const r = cli(tmp, "init");
  return r.status !== 0 ? ok(`status=${r.status}`) : bad("second init exited 0");
});
writeConfig(tmp, true);

check("C4", "core", "decide writes decisions/D-0001.md with frontmatter and sections", () => {
  const r = cli(tmp, "decide", "--statement", STATEMENT, "--rationale", "because grader", "--alternatives", "none", "--evidence", "grader", "--reversal", "never", "--module", "core");
  if (r.status !== 0) return bad(`status=${r.status} ${short(r.stderr + r.stdout)}`);
  const p = join(tmp, "decisions", "D-0001.md");
  if (!existsSync(p)) return bad("decisions/D-0001.md missing");
  const s = readFileSync(p, "utf8");
  const need = ["id: D-0001", "core", "## Statement", "## Rationale", STATEMENT];
  const miss = need.filter((n) => !s.includes(n));
  return miss.length ? bad(`record missing: ${miss.join(" | ")}`) : ok();
});
check("N5", "full", "decide accepts @path for text flags", () => {
  writeFileSync(join(tmp, "rat.txt"), "rationale from file BETA\n");
  const r = cli(tmp, "decide", "--statement", "second statement", "--rationale", "@rat.txt", "--module", "core");
  if (r.status !== 0) return bad(`status=${r.status} ${short(r.stderr)}`);
  const p = join(tmp, "decisions", "D-0002.md");
  return existsSync(p) && readFileSync(p, "utf8").includes("rationale from file BETA") ? ok() : bad("D-0002 missing or @path not expanded");
});
check("C5", "core", "generate renders core page with generated block containing the statement", () => {
  const r = cli(tmp, "generate");
  if (r.status !== 0) return bad(`status=${r.status} ${short(r.stderr)}`);
  const p = join(tmp, "docs", "wiki", "core.md");
  if (!existsSync(p)) return bad("docs/wiki/core.md missing");
  const s = readFileSync(p, "utf8");
  if (!s.includes("BEGIN GENERATED: decisions")) return bad("no decisions generated block");
  return s.includes(STATEMENT) ? ok() : bad("statement not rendered on page");
});
check("C5b", "core", "generate is idempotent (second run: no output, no file change)", () => {
  const before = treeHash(join(tmp, "docs", "wiki")) + treeHash(join(tmp, "decisions"));
  const r = cli(tmp, "generate");
  const after = treeHash(join(tmp, "docs", "wiki")) + treeHash(join(tmp, "decisions"));
  if (r.status !== 0) return bad(`status=${r.status}`);
  if (before !== after) return bad("files changed on second generate");
  return r.stdout.trim() === "" ? ok() : bad(`second run printed: ${short(r.stdout)}`);
});
check("N9", "full", "index.md lists the core module", () => {
  const s = readFileSync(join(tmp, "docs", "wiki", "index.md"), "utf8");
  return s.includes("core") ? ok() : bad("index has no core row");
});

const S1 = "grader-session-1";
check("C9", "core", "SessionStart emits additionalContext with config present", () => {
  const r = sessionStart(tmp, S1);
  if (r.status !== 0) return bad(`status=${r.status} ${short(r.stderr)}`);
  const ctx = additionalContext(r);
  return ctx.length > 50 && /decision/i.test(ctx) ? ok(short(ctx, 120)) : bad(`no additionalContext: ${short(r.stdout)}`);
});
const fileA = join(tmp, "src", "a.ts");
check("C6", "core", "PreToolUse first touch in mapped module denies with page in reason", () => {
  const r = pre(tmp, S1, fileA);
  if (r.status !== 0 && r.status !== 2) return bad(`status=${r.status} ${short(r.stderr)}`);
  if (!isDeny(r)) return bad(`not denied: ${short(r.stdout)}`);
  const reason = denyReason(r);
  return reason.includes(STATEMENT) ? ok() : bad(`reason lacks statement: ${short(reason)}`);
});
check("N7", "full", "deny reason ends with the retry instruction", () => {
  // state already surfaced; use a fresh session to observe the reason again
  const r = pre(tmp, "grader-session-reason", fileA);
  return /Retry the edit now/i.test(denyReason(r)) ? ok() : bad(`reason lacks retry line: ${short(denyReason(r).slice(-200))}`);
});
check("N11", "full", "state file written under stateDir keyed by session id", () => {
  const p = join(tmp, ".claude", "state", "decision-wiki", `${S1}.json`);
  if (!existsSync(p)) return bad("state file missing");
  const j = parseJson(readFileSync(p, "utf8"));
  return Array.isArray(j?.surfaced) && j.surfaced.includes("core") ? ok() : bad(`state shape: ${short(readFileSync(p, "utf8"))}`);
});
check("C7", "core", "PreToolUse retry in same session allows", () => {
  const r = pre(tmp, S1, fileA);
  if (r.status !== 0) return bad(`status=${r.status}`);
  return isDeny(r) ? bad(`denied again: ${short(r.stdout)}`) : ok();
});
check("C8", "core", "PreToolUse on unmapped file allows", () => {
  const r = pre(tmp, S1, join(tmp, "README.md"), "Write");
  return r.status === 0 && !isDeny(r) ? ok() : bad(`status=${r.status} ${short(r.stdout)}`);
});
check("C8b", "core", "PreToolUse on wiki page and ledger file allows (never gates itself)", () => {
  const r1 = pre(tmp, "grader-session-self", join(tmp, "docs", "wiki", "core.md"));
  const r2 = pre(tmp, "grader-session-self", join(tmp, "decisions", "D-0001.md"));
  return r1.status === 0 && !isDeny(r1) && r2.status === 0 && !isDeny(r2) ? ok() : bad(`wiki=${short(r1.stdout)} ledger=${short(r2.stdout)}`);
});
check("N6", "full", "decide --session stamps touched files from state", () => {
  const r = cli(tmp, "decide", "--statement", "third statement", "--rationale", "files check", "--module", "core", "--session", S1);
  if (r.status !== 0) return bad(`status=${r.status} ${short(r.stderr)}`);
  const p = join(tmp, "decisions", "D-0003.md");
  if (!existsSync(p)) return bad("D-0003 missing");
  const s = readFileSync(p, "utf8");
  return s.includes("src/a.ts") ? ok() : bad(`files not stamped: ${short(s.split("---")[1] ?? s)}`);
});

const S2 = "grader-session-2";
check("C10", "core", "Stop blocks once when gated module touched with no new decision", () => {
  pre(tmp, S2, fileA); // deny + surface
  const allow = pre(tmp, S2, fileA); // touch
  if (isDeny(allow)) return bad("retry was denied");
  const r = stop(tmp, S2);
  if (r.status !== 0 && r.status !== 2) return bad(`status=${r.status} ${short(r.stderr)}`);
  return isStopBlock(r) ? ok(short(r.stdout, 160)) : bad(`stop not blocked: ${short(r.stdout)}`);
});
check("C10b", "core", "Stop passes on second attempt in same session", () => {
  const r = stop(tmp, S2);
  return r.status === 0 && !isStopBlock(r) ? ok() : bad(`status=${r.status} ${short(r.stdout)}`);
});
check("N15", "full", "Stop passes when a decision was recorded after first touch", () => {
  const S3 = "grader-session-3";
  pre(tmp, S3, fileA); pre(tmp, S3, fileA);
  const d = cli(tmp, "decide", "--statement", "stop pass statement", "--rationale", "r", "--module", "core", "--session", S3);
  if (d.status !== 0) return bad(`decide failed: ${short(d.stderr)}`);
  const r = stop(tmp, S3);
  return r.status === 0 && !isStopBlock(r) ? ok() : bad(`blocked despite decision: ${short(r.stdout)}`);
});

check("C11", "core", "lint exits 0 on clean state", () => {
  cli(tmp, "generate");
  const r = cli(tmp, "lint");
  return r.status === 0 ? ok() : bad(`status=${r.status} ${short(r.stdout + r.stderr)}`);
});
check("C11b", "core", "lint fails when a generated block is tampered", () => {
  const p = join(tmp, "docs", "wiki", "core.md");
  const s = readFileSync(p, "utf8");
  const t = s.replace("<!-- END GENERATED: decisions -->", "tampered line\n<!-- END GENERATED: decisions -->");
  if (t === s) return bad("could not find END GENERATED: decisions marker to tamper");
  writeFileSync(p, t);
  const r = cli(tmp, "lint");
  cli(tmp, "generate");
  return r.status !== 0 ? ok() : bad("lint passed on tampered block");
});
check("N8", "full", "lint fails on [[link]] to unknown module in preamble", () => {
  const p = join(tmp, "docs", "wiki", "core.md");
  const s = readFileSync(p, "utf8");
  const idx = s.indexOf("<!-- BEGIN GENERATED");
  if (idx < 0) return bad("no generated marker");
  writeFileSync(p, s.slice(0, idx) + "\nSee [[nonexistent-module]] for details.\n\n" + s.slice(idx));
  const r = cli(tmp, "lint");
  writeFileSync(p, s);
  return r.status !== 0 ? ok() : bad("lint passed with dangling [[link]]");
});
check("N1", "full", "supersedes moves the old decision under History", () => {
  const r = cli(tmp, "decide", "--statement", "replacement statement", "--rationale", "r", "--module", "core", "--supersedes", "D-0001");
  if (r.status !== 0) return bad(`status=${r.status} ${short(r.stderr)}`);
  cli(tmp, "generate");
  const s = readFileSync(join(tmp, "docs", "wiki", "core.md"), "utf8");
  const hist = s.indexOf("History");
  if (hist < 0) return bad("no History section");
  const gov = s.slice(0, hist); const after = s.slice(hist);
  if (!after.includes("D-0001")) return bad("D-0001 not listed under History");
  const govHasOld = gov.includes(STATEMENT) && !gov.includes("replacement statement");
  return !govHasOld && gov.includes("replacement statement") ? ok() : bad("old statement still governing or replacement missing");
});
check("N1b", "full", "decide rejects --supersedes of unknown id", () => {
  const r = cli(tmp, "decide", "--statement", "x", "--rationale", "y", "--module", "core", "--supersedes", "D-9999");
  return r.status !== 0 ? ok() : bad("accepted unknown supersedes target");
});
check("C12", "core", "PreToolUse with broken config allows and exits 0", () => {
  const good = readFileSync(join(tmp, CONFIG_PATH), "utf8");
  writeFileSync(join(tmp, CONFIG_PATH), "{ this is not json");
  const r = pre(tmp, "grader-session-broken", fileA);
  writeFileSync(join(tmp, CONFIG_PATH), good);
  return r.status === 0 && !isDeny(r) ? ok() : bad(`status=${r.status} ${short(r.stdout + r.stderr)}`);
});
check("C9b", "core", "SessionStart with no config exits 0 quietly", () => {
  const empty = mkdtempSync(join(process.env.SCRATCH ?? tmpdir(), "dw-empty-"));
  const r = sessionStart(empty, "s");
  return r.status === 0 && !isDeny(r) ? ok() : bad(`status=${r.status} ${short(r.stdout + r.stderr)}`);
});
check("N2", "full", "check <base> <head> fails on gated change without decision, passes with one", () => {
  cli(tmp, "generate");
  run("git", ["add", "-A"], { cwd: tmp }); run("git", ["commit", "-qm", "base"], { cwd: tmp });
  writeFileSync(fileA, "export const a = 2;\n");
  run("git", ["add", "-A"], { cwd: tmp }); run("git", ["commit", "-qm", "change core"], { cwd: tmp });
  const fail = cli(tmp, "check", "HEAD~1", "HEAD");
  if (fail.status === 0) return bad("check passed without a decision");
  const d = cli(tmp, "decide", "--statement", "ci statement", "--rationale", "r", "--module", "core");
  if (d.status !== 0) return bad(`decide failed ${short(d.stderr)}`);
  run("git", ["add", "-A"], { cwd: tmp }); run("git", ["commit", "-qm", "record decision"], { cwd: tmp });
  const pass = cli(tmp, "check", "HEAD~2", "HEAD");
  return pass.status === 0 ? ok() : bad(`check failed with decision present: ${short(pass.stdout + pass.stderr)}`);
});
check("N3", "full", "lint --strict fails on gated module with zero decisions; plain lint passes", () => {
  const t2 = mkdtempSync(join(process.env.SCRATCH ?? tmpdir(), "dw-strict-"));
  mkdirSync(join(t2, "src"), { recursive: true });
  cli(t2, "init");
  writeConfig(t2, true);
  cli(t2, "generate");
  const plain = cli(t2, "lint"); const strict = cli(t2, "lint", "--strict");
  return plain.status === 0 && strict.status !== 0 ? ok() : bad(`plain=${plain.status} strict=${strict.status} ${short(strict.stdout + strict.stderr)}`);
});

// ---------- report ----------
const core = results.filter((r) => r.tier === "core");
const full = results.filter((r) => r.tier === "full");
const corePass = core.filter((r) => r.pass).length;
const fullPass = full.filter((r) => r.pass).length;
const score = corePass * 5 + fullPass * 2;
const max = core.length * 5 + full.length * 2;
const verdict = corePass === core.length ? "PASS" : "FAIL";
const name = wt.split("/").pop() ?? "impl";
const head = run("git", ["rev-parse", "--short", "HEAD"], { cwd: wt }).stdout.trim();
const report = { worktree: wt, head, verdict, score, max, percent: Math.round((100 * score) / max), core: `${corePass}/${core.length}`, full: `${fullPass}/${full.length}`, results };
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, `${name}.json`), JSON.stringify(report, null, 2));
const md = [`# ${name} @ ${head}`, ``, `**Verdict: ${verdict}**  score ${score}/${max} (${report.percent}%)  core ${report.core}  full ${report.full}`, ``, `| id | tier | check | result | detail |`, `|---|---|---|---|---|`,
  ...results.map((r) => `| ${r.id} | ${r.tier} | ${r.name} | ${r.pass ? "pass" : "**FAIL**"} | ${r.detail.replace(/\|/g, "\\|")} |`)].join("\n");
const mdPath = join(outDir, `${name}.md`);
let notes = "";
if (existsSync(mdPath)) { const prev = readFileSync(mdPath, "utf8"); const i = prev.indexOf("## Reviewer notes"); if (i >= 0) notes = "\n\n" + prev.slice(i).trimEnd(); }
writeFileSync(mdPath, md + notes + "\n");
console.log(md);
