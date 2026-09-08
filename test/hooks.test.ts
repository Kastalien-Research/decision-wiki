// Hook contract tests: spawn the real CLI with real stdin JSON in a temp repo.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { CLI, addRecord, makeRepo, seed } from './helpers.ts';
import type { TempRepo } from './helpers.ts';

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
  json: Record<string, unknown> | null;
}

function runHook(cwd: string, event: string, input: unknown): Run {
  const r = spawnSync('node', [CLI, 'hook', event], { cwd, input: JSON.stringify(input), encoding: 'utf8' });
  let json: Record<string, unknown> | null = null;
  if (r.stdout.trim() !== '') json = JSON.parse(r.stdout);
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, json };
}

const SESSION = 'sess-0001';

function preInput(t: TempRepo, rel: string, sessionId = SESSION, tool = 'Edit'): Record<string, unknown> {
  return {
    session_id: sessionId,
    cwd: t.root,
    hook_event_name: 'PreToolUse',
    tool_name: tool,
    tool_input: tool === 'NotebookEdit' ? { notebook_path: join(t.root, rel) } : { file_path: join(t.root, rel), old_string: 'a', new_string: 'b' },
    tool_use_id: 'toolu_01',
  };
}

function stopInput(t: TempRepo, sessionId = SESSION): Record<string, unknown> {
  return { session_id: sessionId, cwd: t.root, hook_event_name: 'Stop', stop_hook_active: false };
}

function hso(r: Run): Record<string, unknown> {
  return (r.json?.hookSpecificOutput ?? {}) as Record<string, unknown>;
}

describe('hook contract', () => {
  let t: TempRepo;
  before(() => {
    t = makeRepo();
    seed(t, [{ id: 'D-0001', modules: ['core'], statement: 'Core uses pure functions' }]);
    // The seeded record predates every session in this suite.
    const yesterday = new Date(Date.now() - 24 * 3600 * 1000);
    utimesSync(join(t.root, 'decisions', 'D-0001.md'), yesterday, yesterday);
  });
  after(() => t.cleanup());

  it('SessionStart with config emits additionalContext and persists state', () => {
    const r = runHook(t.root, 'session-start', { session_id: SESSION, cwd: t.root, hook_event_name: 'SessionStart', source: 'startup' });
    assert.equal(r.status, 0, r.stderr);
    const out = hso(r);
    assert.equal(out.hookEventName, 'SessionStart');
    const ctx = String(out.additionalContext);
    assert.match(ctx, /decision-wiki is active/);
    assert.match(ctx, /\/decision-wiki:decide/);
    assert.match(ctx, /\| core \| yes \| src\/core\/\*\* \| core logic \|/);
    assert.match(ctx, /\| cli \| no \|/);
    assert.ok(existsSync(join(t.root, '.claude', 'state', 'decision-wiki', `${SESSION}.json`)));
  });

  it('SessionStart without config exits 0 with no output', () => {
    const bare = mkdtempSync(join(tmpdir(), 'decision-wiki-bare-'));
    try {
      const r = runHook(bare, 'session-start', { session_id: 'x', cwd: bare, hook_event_name: 'SessionStart', source: 'startup' });
      assert.equal(r.status, 0);
      assert.equal(r.stdout, '');
      const p = runHook(bare, 'pre-tool-use', { session_id: 'x', cwd: bare, tool_name: 'Edit', tool_input: { file_path: join(bare, 'src/core/a.ts') } });
      assert.equal(p.status, 0);
      assert.equal(p.stdout, '');
    } finally {
      rmSync(bare, { recursive: true, force: true });
    }
  });

  it('SessionStart prunes state files older than seven days', () => {
    const stale = join(t.root, '.claude', 'state', 'decision-wiki', 'old-session.json');
    writeFileSync(stale, '{}');
    const eightDaysAgo = new Date(Date.now() - 8 * 24 * 3600 * 1000);
    utimesSync(stale, eightDaysAgo, eightDaysAgo);
    runHook(t.root, 'session-start', { session_id: SESSION, cwd: t.root, source: 'resume' });
    assert.equal(existsSync(stale), false);
  });

  it('PreToolUse first touch denies with the page and the retry line', () => {
    const r = runHook(t.root, 'pre-tool-use', preInput(t, 'src/core/ledger.ts'));
    assert.equal(r.status, 0, r.stderr);
    const out = hso(r);
    assert.equal(out.hookEventName, 'PreToolUse');
    assert.equal(out.permissionDecision, 'deny');
    const reason = String(out.permissionDecisionReason);
    assert.match(reason, /Decision context for module "core"/);
    assert.match(reason, /\[D-0001\] Core uses pure functions/);
    assert.match(reason, /Retry the edit now; it will be allowed\.$/);
    assert.equal(r.json?.decision, undefined, 'no legacy top-level decision field');
  });

  it('PreToolUse retry allows silently and records the touched path', () => {
    const r = runHook(t.root, 'pre-tool-use', preInput(t, 'src/core/ledger.ts'));
    assert.equal(r.status, 0);
    assert.equal(r.stdout, '');
    const state = JSON.parse(readFileSync(join(t.root, '.claude', 'state', 'decision-wiki', `${SESSION}.json`), 'utf8'));
    assert.deepEqual(state.surfaced, ['core']);
    assert.deepEqual(state.touched, ['src/core/ledger.ts']);
  });

  it('PreToolUse surfaces a second module once, including via NotebookEdit', () => {
    const r = runHook(t.root, 'pre-tool-use', preInput(t, 'bin/tool.ipynb', SESSION, 'NotebookEdit'));
    assert.equal(hso(r).permissionDecision, 'deny');
    assert.match(String(hso(r).permissionDecisionReason), /Decision context for module "cli"/);
    const again = runHook(t.root, 'pre-tool-use', preInput(t, 'bin/tool.ipynb', SESSION, 'NotebookEdit'));
    assert.equal(again.stdout, '');
  });

  it('PreToolUse on an unmapped path allows with no output', () => {
    const r = runHook(t.root, 'pre-tool-use', preInput(t, 'README.md', 'fresh-session'));
    assert.equal(r.status, 0);
    assert.equal(r.stdout, '');
  });

  it('PreToolUse on wiki, ledger, and state paths allows with no output', () => {
    for (const rel of ['docs/wiki/core.md', 'decisions/D-0009.md', '.claude/state/decision-wiki/x.json']) {
      const r = runHook(t.root, 'pre-tool-use', preInput(t, rel, 'fresh-session'));
      assert.equal(r.status, 0);
      assert.equal(r.stdout, '', rel);
    }
  });

  it('PreToolUse with a broken config allows, exits 0, and explains on stderr', () => {
    const broken = makeRepo();
    try {
      writeFileSync(join(broken.root, '.claude', 'decision-wiki.json'), '{ not json');
      const r = runHook(broken.root, 'pre-tool-use', preInput(broken, 'src/core/a.ts'));
      assert.equal(r.status, 0);
      assert.equal(r.stdout, '');
      assert.match(r.stderr, /^decision-wiki: pre-tool-use hook error, allowing: /);
      assert.equal(r.stderr.trim().split('\n').length, 1);
    } finally {
      broken.cleanup();
    }
  });

  it('hook with malformed stdin allows and exits 0', () => {
    const r = spawnSync('node', [CLI, 'hook', 'stop'], { cwd: t.root, input: '{{{', encoding: 'utf8' });
    assert.equal(r.status, 0);
    assert.equal(r.stdout, '');
    assert.match(r.stderr, /hook error, allowing/);
  });

  it('Stop blocks once for a gated module with no new record, then passes', () => {
    const first = runHook(t.root, 'stop', stopInput(t));
    assert.equal(first.status, 0, first.stderr);
    assert.equal(first.json?.decision, 'block');
    assert.match(String(first.json?.reason), /gated module\(s\) core/);
    assert.match(String(first.json?.reason), /\/decision-wiki:decide/);
    assert.equal(first.json?.hookSpecificOutput, undefined);

    const second = runHook(t.root, 'stop', stopInput(t));
    assert.equal(second.status, 0);
    assert.equal(second.stdout, '');
  });

  it('Stop passes when a record was created during the session', () => {
    const s = 'sess-with-record';
    runHook(t.root, 'session-start', { session_id: s, cwd: t.root, source: 'startup' });
    runHook(t.root, 'pre-tool-use', preInput(t, 'src/core/ledger.ts', s));
    runHook(t.root, 'pre-tool-use', preInput(t, 'src/core/ledger.ts', s));
    const blocked = runHook(t.root, 'stop', stopInput(t, s));
    assert.equal(blocked.json?.decision, 'block');
    // A second session id still blocks; then a record created now makes it pass.
    const s2 = 'sess-with-record-2';
    runHook(t.root, 'session-start', { session_id: s2, cwd: t.root, source: 'startup' });
    runHook(t.root, 'pre-tool-use', preInput(t, 'src/core/ledger.ts', s2));
    addRecord(t, { id: 'D-0002', modules: ['core'], session: s2 });
    const passed = runHook(t.root, 'stop', stopInput(t, s2));
    assert.equal(passed.status, 0, passed.stderr);
    assert.equal(passed.stdout, '');
  });

  it('Stop never blocks for ungated modules', () => {
    const s = 'sess-ungated';
    runHook(t.root, 'session-start', { session_id: s, cwd: t.root, source: 'startup' });
    runHook(t.root, 'pre-tool-use', preInput(t, 'src/cli.ts', s));
    runHook(t.root, 'pre-tool-use', preInput(t, 'src/cli.ts', s));
    const r = runHook(t.root, 'stop', stopInput(t, s));
    assert.equal(r.status, 0);
    assert.equal(r.stdout, '');
  });

  it('unknown hook event allows and exits 0', () => {
    const r = spawnSync('node', [CLI, 'hook', 'bogus'], { cwd: t.root, input: '{}', encoding: 'utf8' });
    assert.equal(r.status, 0);
    assert.equal(r.stdout, '');
    assert.match(r.stderr, /unknown hook event/);
  });
});

describe('cli exit codes', () => {
  it('usage errors exit 2, command failures exit 1', () => {
    const t = makeRepo();
    try {
      const usage = spawnSync('node', [CLI, 'decide', '--rationale', 'r'], { cwd: t.root, encoding: 'utf8' });
      assert.equal(usage.status, 2);
      assert.match(usage.stderr, /--statement is required/);
      const unknown = spawnSync('node', [CLI, 'frobnicate'], { cwd: t.root, encoding: 'utf8' });
      assert.equal(unknown.status, 2);
      const fail = spawnSync('node', [CLI, 'decide', '--statement', 's', '--rationale', 'r', '--module', 'nope'], { cwd: t.root, encoding: 'utf8' });
      assert.equal(fail.status, 1);
      assert.match(fail.stderr, /unknown module "nope"/);
      const noConfig = spawnSync('node', [CLI, 'generate'], { cwd: tmpdir(), encoding: 'utf8' });
      assert.equal(noConfig.status, 1);
      assert.match(noConfig.stderr, /no \.claude\/decision-wiki\.json found/);
    } finally {
      t.cleanup();
    }
  });

  it('decide stamps files from session state and accepts @path text', () => {
    const t = makeRepo();
    try {
      const s = 'sess-decide';
      runHook(t.root, 'pre-tool-use', preInput(t, 'src/core/ledger.ts', s));
      runHook(t.root, 'pre-tool-use', preInput(t, 'src/core/ledger.ts', s));
      t.write('rationale.txt', 'Read from a file.\n');
      const r = spawnSync(
        'node',
        [CLI, 'decide', '--statement', 'Stamp files', '--rationale', '@rationale.txt', '--module', 'core', '--session', s, '--provisional'],
        { cwd: t.root, encoding: 'utf8' },
      );
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout.trim(), 'D-0001');
      const raw = readFileSync(join(t.root, 'decisions', 'D-0001.md'), 'utf8');
      assert.match(raw, /files: \[src\/core\/ledger\.ts\]/);
      assert.match(raw, /session: sess-decide/);
      assert.match(raw, /provisional: true/);
      assert.match(raw, /## Rationale\nRead from a file\./);
      assert.ok(existsSync(join(t.root, 'docs', 'wiki', 'core.md')));
      const lint = spawnSync('node', [CLI, 'lint', '--strict'], { cwd: t.root, encoding: 'utf8' });
      assert.equal(lint.status, 0, lint.stdout);
    } finally {
      t.cleanup();
    }
  });
});
