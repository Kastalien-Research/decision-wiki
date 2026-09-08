// Hard grader for decision-wiki implementations. Zero deps, Node 24 native TS.
// Usage: node grading/grade.ts <worktree> [--out <dir>]
// Every check is a machine assertion. Core checks decide PASS/FAIL; full checks add score.
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";

type Tier = "core" | "full" | "harden";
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

// ---------- hardening checks (Frankenstein requirements) ----------
const CONFIG3 = JSON.stringify({
  version: 1,
  paths: { decisionsDir: "decisions", wikiDir: "docs/wiki", stateDir: ".claude/state/decision-wiki" },
  budgets: { injectionBytes: 8192, pageWholesaleBytes: 4096 },
  modules: {
    core: { globs: ["src/**"], why: "core", gate: true },
    lib: { globs: ["lib/**"], why: "lib", gate: true },
    ext: { globs: ["ext/**"], why: "ext", gate: true },
  },
}, null, 2);
const t3 = mkdtempSync(join(process.env.SCRATCH ?? tmpdir(), "dw-harden-"));
run("git", ["init", "-q", "-b", "main"], { cwd: t3 });
run("git", ["config", "user.email", "grader@example.com"], { cwd: t3 });
run("git", ["config", "user.name", "grader"], { cwd: t3 });
for (const d of ["src", "lib", "ext"]) { mkdirSync(join(t3, d), { recursive: true }); writeFileSync(join(t3, d, "a.ts"), "export const a = 1;\n"); }
cli(t3, "init");
{ // merge three gated modules into whatever init wrote
  const p = join(t3, CONFIG_PATH);
  const base = existsSync(p) ? parseJson(readFileSync(p, "utf8")) ?? {} : {};
  const want = JSON.parse(CONFIG3);
  writeFileSync(p, JSON.stringify({ ...want, modules: { ...(base.modules ?? {}), ...want.modules } }, null, 2));
}
cli(t3, "generate");
const f3 = (d: string) => join(t3, d, "a.ts");
const stateDir3 = join(t3, ".claude", "state", "decision-wiki");
const readState = (sid: string) => { const p = join(stateDir3, `${sid}.json`); return existsSync(p) ? parseJson(readFileSync(p, "utf8")) : null; };

check("H1", "harden", "Stop ignores mtime: refreshed old record does not satisfy the gate", () => {
  const d = cli(t3, "decide", "--statement", "old decision", "--rationale", "r", "--module", "core");
  if (d.status !== 0) return bad(`decide failed: ${short(d.stderr)}`);
  const sid = "h1";
  sessionStart(t3, sid);
  pre(t3, sid, f3("src")); const a = pre(t3, sid, f3("src"));
  if (isDeny(a)) return bad("retry denied");
  const rec = join(t3, "decisions", "D-0001.md");
  writeFileSync(rec, readFileSync(rec, "utf8")); // refresh mtime, same content
  const r = stop(t3, sid);
  return isStopBlock(r) ? ok() : bad(`stop passed on refreshed old record: ${short(r.stdout)}`);
});
check("H2", "harden", "SessionStart creates state; decision recorded before first edit satisfies Stop", () => {
  const sid = "h2";
  const ss = sessionStart(t3, sid);
  if (ss.status !== 0) return bad(`session-start status=${ss.status}`);
  const st = readState(sid);
  if (!st) return bad("SessionStart did not create the state file");
  if (!Array.isArray(st.knownIds)) return bad(`state lacks knownIds: ${short(JSON.stringify(st))}`);
  const d = cli(t3, "decide", "--statement", "plan-first decision", "--rationale", "r", "--module", "core");
  if (d.status !== 0) return bad(`decide failed: ${short(d.stderr)}`);
  pre(t3, sid, f3("src")); const a = pre(t3, sid, f3("src"));
  if (isDeny(a)) return bad("retry denied");
  const r = stop(t3, sid);
  return r.status === 0 && !isStopBlock(r) ? ok() : bad(`spurious block: ${short(r.stdout)}`);
});
const sid3 = "h3";
check("H3a", "harden", "Stop blocks when the only new decision maps to an unrelated module", () => {
  sessionStart(t3, sid3);
  pre(t3, sid3, f3("src")); const a = pre(t3, sid3, f3("src"));
  if (isDeny(a)) return bad("retry denied");
  const d = cli(t3, "decide", "--statement", "lib decision", "--rationale", "r", "--module", "lib");
  if (d.status !== 0) return bad(`decide failed: ${short(d.stderr)}`);
  const r = stop(t3, sid3);
  if (!isStopBlock(r)) return bad(`stop passed with unrelated decision: ${short(r.stdout)}`);
  const reason = String(parseJson(r.stdout)?.reason ?? "");
  return reason.includes("core") ? ok() : bad(`reason does not name core: ${short(reason)}`);
});
check("H3b", "harden", "Second Stop in the same session passes (one-shot for that module)", () => {
  const r = stop(t3, sid3);
  return r.status === 0 && !isStopBlock(r) ? ok() : bad(`blocked twice: ${short(r.stdout)}`);
});
check("H3c", "harden", "Touching a further gated module after a block blocks again once", () => {
  pre(t3, sid3, f3("ext")); const a = pre(t3, sid3, f3("ext"));
  if (isDeny(a)) return bad("retry denied");
  const r = stop(t3, sid3);
  if (!isStopBlock(r)) return bad(`no block for newly touched ext: ${short(r.stdout)}`);
  const st = readState(sid3);
  const sbf = st?.stopBlockedFor;
  return Array.isArray(sbf) && sbf.includes("core") && sbf.includes("ext") ? ok() : bad(`stopBlockedFor=${JSON.stringify(sbf)}`);
});
check("H3d", "harden", "check requires the added decision to map to the changed gated module", () => {
  cli(t3, "generate");
  run("git", ["add", "-A"], { cwd: t3 }); run("git", ["commit", "-qm", "base"], { cwd: t3 });
  writeFileSync(f3("src"), "export const a = 3;\n");
  const d1 = cli(t3, "decide", "--statement", "unrelated ext decision", "--rationale", "r", "--module", "ext");
  if (d1.status !== 0) return bad(`decide failed: ${short(d1.stderr)}`);
  run("git", ["add", "-A"], { cwd: t3 }); run("git", ["commit", "-qm", "change core, decide ext"], { cwd: t3 });
  const fail = cli(t3, "check", "HEAD~1", "HEAD");
  if (fail.status === 0) return bad("check passed with a decision mapped only to ext");
  const d2 = cli(t3, "decide", "--statement", "core decision", "--rationale", "r", "--module", "core");
  if (d2.status !== 0) return bad(`decide failed: ${short(d2.stderr)}`);
  run("git", ["add", "-A"], { cwd: t3 }); run("git", ["commit", "-qm", "decide core"], { cwd: t3 });
  const pass = cli(t3, "check", "HEAD~2", "HEAD");
  return pass.status === 0 ? ok() : bad(`check failed with core decision present: ${short(pass.stdout + pass.stderr)}`);
});
check("H4", "harden", "Concurrent PreToolUse hooks do not lose touched files", () => {
  const sid = "h4";
  sessionStart(t3, sid);
  for (let i = 0; i < 7; i++) writeFileSync(join(t3, "src", `p${i}.ts`), "export {};\n");
  pre(t3, sid, join(t3, "src", "p0.ts")); // first touch: deny + surface
  const payload = (i: number) => JSON.stringify({ session_id: sid, cwd: t3, hook_event_name: "PreToolUse", tool_name: "Edit", tool_input: { file_path: join(t3, "src", `p${i}.ts`), old_string: "a", new_string: "b" } });
  const script = [1, 2, 3, 4, 5, 6].map((i) => `printf '%s' '${payload(i).replace(/'/g, "'\\''")}' | node '${CLI}' hook pre-tool-use >/dev/null 2>&1 &`).join("\n") + "\nwait\n";
  const r = run("bash", ["-c", script], { cwd: t3, timeout: 60_000 });
  if (r.status !== 0) return bad(`parallel run status=${r.status} ${short(r.stderr)}`);
  const st = readState(sid);
  const touched: string[] = st?.touched ?? [];
  const missing = [1, 2, 3, 4, 5, 6].filter((i) => !touched.some((t) => t.endsWith(`p${i}.ts`)));
  return missing.length === 0 ? ok(`touched=${touched.length}`) : bad(`lost touched entries: p${missing.join(",p")} (touched=${JSON.stringify(touched)})`);
});
check("H5", "harden", "Prose after the last generated block survives generate and lint", () => {
  const p = join(t3, "docs", "wiki", "core.md");
  const s = readFileSync(p, "utf8");
  const trailer = "\n\nTRAILING-PROSE-GAMMA kept after the blocks.\n";
  writeFileSync(p, s.trimEnd() + trailer);
  const g = cli(t3, "generate");
  if (g.status !== 0) return bad(`generate status=${g.status} ${short(g.stderr)}`);
  const after = readFileSync(p, "utf8");
  if (!after.includes("TRAILING-PROSE-GAMMA")) return bad("trailing prose dropped by generate");
  const l = cli(t3, "lint");
  return l.status === 0 ? ok() : bad(`lint failed with trailing prose: ${short(l.stdout + l.stderr)}`);
});
check("H6", "harden", "decide rejects a module not in config", () => {
  const r = cli(t3, "decide", "--statement", "x", "--rationale", "y", "--module", "nonexistent");
  return r.status !== 0 && !existsSync(join(t3, "decisions", "D-0007.md")) ? ok() : bad(`status=${r.status}`);
});
check("H7", "harden", "decide --session with no --module infers modules from touched files", () => {
  const sid = "h7";
  sessionStart(t3, sid);
  pre(t3, sid, f3("lib")); pre(t3, sid, f3("lib"));
  const r = cli(t3, "decide", "--statement", "inferred", "--rationale", "r", "--session", sid);
  if (r.status !== 0) return bad(`status=${r.status} ${short(r.stderr)}`);
  const files = readdirSync(join(t3, "decisions")).filter((n) => /^D-\d{4}\.md$/.test(n)).sort();
  const last = readFileSync(join(t3, "decisions", files[files.length - 1]), "utf8");
  const fm = last.split("---")[1] ?? "";
  return /modules:.*\blib\b/.test(fm) ? ok() : bad(`modules not inferred: ${short(fm)}`);
});
check("H8", "harden", "Hooks without session_id act statelessly", () => {
  const before = readdirSync(stateDir3).length;
  const r = hook(t3, "pre-tool-use", { cwd: t3, hook_event_name: "PreToolUse", tool_name: "Edit", tool_input: { file_path: f3("src") } });
  const s2 = hook(t3, "stop", { cwd: t3, hook_event_name: "Stop" });
  const after = readdirSync(stateDir3).length;
  if (r.status !== 0 || isDeny(r)) return bad(`pre status=${r.status} ${short(r.stdout)}`);
  if (s2.status !== 0 || isStopBlock(s2)) return bad(`stop status=${s2.status} ${short(s2.stdout)}`);
  return after === before ? ok() : bad(`state files grew from ${before} to ${after}`);
});

check("H12", "harden", "decide -C <repo> from another cwd writes into <repo>, not the cwd", () => {
  const elsewhere = mkdtempSync(join(process.env.SCRATCH ?? tmpdir(), "dw-elsewhere-"));
  const r = run("node", [CLI, "-C", t3, "decide", "--statement", "via -C", "--rationale", "r", "--module", "core"], { cwd: elsewhere });
  if (r.status !== 0) return bad(`status=${r.status} ${short(r.stderr)}`);
  if (existsSync(join(elsewhere, "decisions"))) return bad("record leaked into the shell cwd");
  const files = readdirSync(join(t3, "decisions")).filter((n) => /^D-\d{4}\.md$/.test(n)).sort();
  const last = readFileSync(join(t3, "decisions", files[files.length - 1]), "utf8");
  return last.includes("via -C") ? ok() : bad("record not written into the target repo");
});

check("H13", "harden", "Six concurrent first touches inject the page exactly once; losers allowed and touched", () => {
  const sid = "h13";
  for (let i = 0; i < 6; i++) writeFileSync(join(t3, "src", `q${i}.ts`), "export {};\n");
  const outDirH = mkdtempSync(join(process.env.SCRATCH ?? tmpdir(), "dw-h13-"));
  const payload = (i: number) => JSON.stringify({ session_id: sid, cwd: t3, hook_event_name: "PreToolUse", tool_name: "Edit", tool_input: { file_path: join(t3, "src", `q${i}.ts`) } });
  const script = [0, 1, 2, 3, 4, 5].map((i) => `printf '%s' '${payload(i).replace(/'/g, "'\\''")}' | node '${CLI}' hook pre-tool-use > '${join(outDirH, `o${i}.json`)}' 2>/dev/null &`).join("\n") + "\nwait\n";
  const r = run("bash", ["-c", script], { cwd: t3, timeout: 60_000 });
  if (r.status !== 0) return bad(`parallel run status=${r.status}`);
  const outs = [0, 1, 2, 3, 4, 5].map((i) => readFileSync(join(outDirH, `o${i}.json`), "utf8"));
  const denies = outs.filter((o) => parseJson(o)?.hookSpecificOutput?.permissionDecision === "deny");
  if (denies.length !== 1) return bad(`expected exactly one deny, got ${denies.length}`);
  const st = readState(sid);
  const touched: string[] = st?.touched ?? [];
  return touched.length === 5 && (st?.surfaced ?? []).includes("core") ? ok() : bad(`touched=${touched.length} surfaced=${JSON.stringify(st?.surfaced)}`);
});
check("H14", "harden", "Subagent and parent each get the page once; touched shared; parent Stop blocks", () => {
  const sid = "h14";
  sessionStart(t3, sid);
  const sub = hook(t3, "pre-tool-use", { session_id: sid, cwd: t3, hook_event_name: "PreToolUse", tool_name: "Edit", agent_id: "agentX", agent_type: "claude", tool_input: { file_path: f3("src") } });
  if (!isDeny(sub)) return bad("subagent first touch not denied");
  const sub2 = hook(t3, "pre-tool-use", { session_id: sid, cwd: t3, hook_event_name: "PreToolUse", tool_name: "Edit", agent_id: "agentX", agent_type: "claude", tool_input: { file_path: f3("src") } });
  if (isDeny(sub2)) return bad("subagent retry denied");
  // Same module as the subagent: the parent's context never saw the page, so it must be denied once too.
  const parent = pre(t3, sid, f3("src"));
  if (!isDeny(parent)) return bad("parent first touch in the same module not denied after subagent surfaced it");
  const parent2 = pre(t3, sid, f3("src"));
  if (isDeny(parent2)) return bad("parent retry denied");
  const st = readState(sid);
  const touched: string[] = st?.touched ?? [];
  if (!touched.some((p) => p.endsWith("src/a.ts"))) return bad(`touched not shared: ${JSON.stringify(touched)}`);
  const surf: string[] = st?.surfaced ?? [];
  if (!surf.includes("core") || !surf.some((k) => k.startsWith("agentX/"))) return bad(`surfaced not per agent: ${JSON.stringify(surf)}`);
  const s = stop(t3, sid);
  return isStopBlock(s) ? ok() : bad(`parent Stop did not block for subagent edits: ${short(s.stdout)}`);
});
check("H15", "harden", "SessionStart compact/clear forgets surfaced pages; resume keeps them", () => {
  const sid = "h15";
  sessionStart(t3, sid);
  pre(t3, sid, f3("src")); pre(t3, sid, f3("src"));
  if (!(readState(sid)?.surfaced ?? []).includes("core")) return bad("core not surfaced");
  hook(t3, "session-start", { session_id: sid, cwd: t3, hook_event_name: "SessionStart", session_start_kind: "resume", source: "resume" });
  if (!(readState(sid)?.surfaced ?? []).includes("core")) return bad("resume reset surfaced");
  hook(t3, "session-start", { session_id: sid, cwd: t3, hook_event_name: "SessionStart", session_start_kind: "compact", source: "compact" });
  const st = readState(sid);
  if ((st?.surfaced ?? []).length !== 0) return bad(`compact did not reset: ${JSON.stringify(st?.surfaced)}`);
  if (!(st?.touched ?? []).some((p: string) => p.endsWith("src/a.ts"))) return bad("compact lost touched");
  const again = pre(t3, sid, f3("src"));
  return isDeny(again) ? ok() : bad("edit after compact not re-injected");
});

check("H16", "harden", "Deny reason leads with the files that import the touched file, in module vocabulary", () => {
  writeFileSync(join(t3, "lib", "uses-src.ts"), "import { a } from '../src/a.ts';\nexport const b = a;\n");
  writeFileSync(join(t3, "ext", "uses-src-noext.ts"), "const m = require('../src/a');\n");
  const r = pre(t3, "h16", f3("src"));
  if (!isDeny(r)) return bad("first touch not denied");
  const reason = denyReason(r);
  if (!/^\*\*Imported by\*\*/.test(reason)) return bad(`reason does not start with the importers line: ${short(reason, 120)}`);
  return reason.includes("lib/uses-src.ts ([[lib]])") && reason.includes("ext/uses-src-noext.ts ([[ext]])") ? ok() : bad(`importers missing: ${short(reason, 200)}`);
});

check("H19", "harden", "Five concurrent decide calls yield five distinct records", () => {
  const before = readdirSync(join(t3, "decisions")).filter((n) => /^D-\d{4}\.md$/.test(n)).length;
  const script = [1, 2, 3, 4, 5].map((i) => `node '${CLI}' decide --module core --statement 'concurrent-${i}' --rationale r >/dev/null 2>&1 &`).join("\n") + "\nwait\n";
  const r = run("bash", ["-c", script], { cwd: t3, timeout: 60_000 });
  if (r.status !== 0) return bad(`parallel run status=${r.status}`);
  const after = readdirSync(join(t3, "decisions")).filter((n) => /^D-\d{4}\.md$/.test(n)).length;
  return after - before === 5 ? ok() : bad(`expected 5 new records, got ${after - before}`);
});
check("H20", "harden", "Heading or marker text inside a decide flag is rejected, not written", () => {
  const before = readdirSync(join(t3, "decisions")).filter((n) => /^D-\d{4}\.md$/.test(n)).length;
  const a = cli(t3, "decide", "--module", "core", "--statement", "h", "--rationale", "x\n## Statement\ny");
  const b = cli(t3, "decide", "--module", "core", "--statement", "m <!-- END GENERATED: decisions -->", "--rationale", "r");
  const after = readdirSync(join(t3, "decisions")).filter((n) => /^D-\d{4}\.md$/.test(n)).length;
  return a.status !== 0 && b.status !== 0 && after === before ? ok() : bad(`a=${a.status} b=${b.status} written=${after - before}`);
});

// ---------- report ----------
const core = results.filter((r) => r.tier === "core");
const full = results.filter((r) => r.tier === "full");
const harden = results.filter((r) => r.tier === "harden");
const corePass = core.filter((r) => r.pass).length;
const fullPass = full.filter((r) => r.pass).length;
const hardenPass = harden.filter((r) => r.pass).length;
const score = corePass * 5 + fullPass * 2 + hardenPass * 3;
const max = core.length * 5 + full.length * 2 + harden.length * 3;
const verdict = corePass === core.length ? "PASS" : "FAIL";
const name = wt.split("/").pop() ?? "impl";
const head = run("git", ["rev-parse", "--short", "HEAD"], { cwd: wt }).stdout.trim();
const report = { worktree: wt, head, verdict, score, max, percent: Math.round((100 * score) / max), core: `${corePass}/${core.length}`, full: `${fullPass}/${full.length}`, harden: `${hardenPass}/${harden.length}`, results };
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, `${name}.json`), JSON.stringify(report, null, 2));
const md = [`# ${name} @ ${head}`, ``, `**Verdict: ${verdict}**  score ${score}/${max} (${report.percent}%)  core ${report.core}  full ${report.full}  harden ${report.harden}`, ``, `| id | tier | check | result | detail |`, `|---|---|---|---|---|`,
  ...results.map((r) => `| ${r.id} | ${r.tier} | ${r.name} | ${r.pass ? "pass" : "**FAIL**"} | ${r.detail.replace(/\|/g, "\\|")} |`)].join("\n");
const mdPath = join(outDir, `${name}.md`);
let notes = "";
if (existsSync(mdPath)) { const prev = readFileSync(mdPath, "utf8"); const i = prev.indexOf("## Reviewer notes"); if (i >= 0) notes = "\n\n" + prev.slice(i).trimEnd(); }
writeFileSync(mdPath, md + notes + "\n");
console.log(md);
