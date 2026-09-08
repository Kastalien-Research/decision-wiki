import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Repo } from './config.ts';
import { formatImporters, importersOf } from './deps.ts';
import { formatFrontmatter, splitDocument } from './frontmatter.ts';
import type { Frontmatter } from './frontmatter.ts';
import type { DecisionRecord, Ledger } from './ledger.ts';
import { GLOBAL_MODULE, contentHash, globalRecords, isGoverning, loadLedger, recordsForModule, updateIndex } from './ledger.ts';

export const MODULE_BLOCKS = ['decisions', 'edges', 'global'] as const;
export const INDEX_BLOCKS = ['index'] as const;
export const INDEX_PAGE = 'index.md';
export const SCHEMA_PAGE = 'SCHEMA.md';
export const BEGIN_MARKER = '<!-- BEGIN GENERATED:';
export const END_MARKER = '<!-- END GENERATED:';

export const PLACEHOLDER_PREAMBLE =
  '_No curated preamble yet. Run `/decision-wiki:curate <module>` to write one that tells the story of the decisions below._\n';

export function beginMarker(name: string): string {
  return `${BEGIN_MARKER} ${name} -->`;
}
export function endMarker(name: string): string {
  return `${END_MARKER} ${name} -->`;
}

export function formatBlock(name: string, inner: string): string {
  return `${beginMarker(name)}\n${inner}\n${endMarker(name)}`;
}

export interface ParsedPage {
  frontmatter: Frontmatter;
  hasFrontmatter: boolean;
  body: string;
  /** Text before the first generated block. */
  preamble: string;
  /** Block name -> inner text (between marker lines). */
  blocks: Map<string, string>;
  /** Block names that appear in the body, in order. */
  blockOrder: string[];
}

const BLOCK_RE = /<!-- BEGIN GENERATED: ([a-z]+) -->\n([\s\S]*?)\n<!-- END GENERATED: \1 -->/g;

export function parsePage(text: string): ParsedPage {
  const { frontmatter, body, hasFrontmatter } = splitDocument(text);
  const blocks = new Map<string, string>();
  const blockOrder: string[] = [];
  let firstStart = body.length;
  for (const m of body.matchAll(BLOCK_RE)) {
    blocks.set(m[1], m[2]);
    blockOrder.push(m[1]);
    if ((m.index ?? 0) < firstStart) firstStart = m.index ?? 0;
  }
  return { frontmatter, hasFrontmatter, body, preamble: body.slice(0, firstStart), blocks, blockOrder };
}

function replaceBlock(body: string, name: string, inner: string): string {
  const re = new RegExp(`<!-- BEGIN GENERATED: ${name} -->\\n[\\s\\S]*?\\n<!-- END GENERATED: ${name} -->`);
  const block = formatBlock(name, inner);
  if (re.test(body)) return body.replace(re, () => block);
  const sep = body === '' || body.endsWith('\n\n') ? '' : body.endsWith('\n') ? '\n' : '\n\n';
  return body + sep + block + '\n';
}

// ---- decision rendering -------------------------------------------------

function firstLine(text: string): string {
  return text.split('\n')[0].trim();
}

function section(label: string, text: string): string {
  return `**${label}:** ${text.trim() === '' ? '_none recorded_' : text.trim()}`;
}

export function renderDecision(rec: DecisionRecord, ledger: Ledger): string {
  const meta: string[] = [`Date: ${rec.date}`, `Modules: ${rec.modules.join(', ')}`];
  if (rec.supersedes) meta.push(`Supersedes: [${rec.supersedes}]`);
  const by = ledger.supersededBy.get(rec.id);
  if (by) meta.push(`Superseded by: [${by}]`);
  if (rec.provisional) meta.push('Provisional');
  if (rec.session) meta.push(`Session: ${rec.session}`);
  const lines = [
    `### [${rec.id}] ${firstLine(rec.sections.Statement)}`,
    '',
    `_${meta.join(' · ')}_`,
    '',
    section('Rationale', rec.sections.Rationale),
    '',
    section('Alternatives', rec.sections.Alternatives),
    '',
    section('Evidence', rec.sections.Evidence),
    '',
    section('Reversal conditions', rec.sections['Reversal conditions']),
  ];
  if (rec.files.length > 0) lines.push('', `Files touched: ${rec.files.map((f) => `\`${f}\``).join(', ')}`);
  return lines.join('\n');
}

export function renderDecisionsBlock(module: string, ledger: Ledger): string {
  const recs = recordsForModule(ledger, module);
  const gov = recs.filter((r) => isGoverning(ledger, r.id));
  const hist = recs.filter((r) => !isGoverning(ledger, r.id));
  const out = ['## Decisions', ''];
  if (gov.length === 0) out.push('_No governing decisions recorded for this module._');
  else out.push(gov.map((r) => renderDecision(r, ledger)).join('\n\n'));
  if (hist.length > 0) {
    out.push('', '### History', '');
    out.push(hist.map((r) => `- [${r.id}] ${firstLine(r.sections.Statement)} (superseded by [${ledger.supersededBy.get(r.id)}])`).join('\n'));
  }
  return out.join('\n');
}

export function renderEdgesBlock(module: string, ledger: Ledger, repo: Repo): string {
  const out = ['## Edges', ''];
  const rows: string[] = [];
  for (const r of recordsForModule(ledger, module)) {
    const others = r.modules.filter((m) => m !== module && m !== GLOBAL_MODULE);
    if (others.length === 0) continue;
    const links = others.map((m) => (repo.config.modules[m] ? `[[${m}]]` : `\`${m}\` (not in config)`)).join(', ');
    rows.push(`- [${r.id}] shared with ${links}${isGoverning(ledger, r.id) ? '' : ' (superseded)'}`);
  }
  out.push(rows.length === 0 ? '_No decisions shared with other modules._' : rows.join('\n'));
  return out.join('\n');
}

export function renderGlobalBlock(ledger: Ledger): string {
  const out = ['## Global decisions', ''];
  const recs = globalRecords(ledger).filter((r) => isGoverning(ledger, r.id));
  out.push(recs.length === 0 ? '_No global decisions recorded._' : recs.map((r) => renderDecision(r, ledger)).join('\n\n'));
  return out.join('\n');
}

export function renderIndexBlock(repo: Repo, ledger: Ledger): string {
  const out = ['## Modules', '', '| Module | Gate | Decisions | Globs | Why |', '|---|---|---|---|---|'];
  for (const [name, mod] of Object.entries(repo.config.modules)) {
    const count = recordsForModule(ledger, name).filter((r) => isGoverning(ledger, r.id)).length;
    const globs = mod.globs.map((g) => `\`${g}\``).join(', ');
    out.push(`| [[${name}]] | ${mod.gate ? 'yes' : 'no'} | ${count} | ${globs} | ${mod.why.replace(/\|/g, '\\|')} |`);
  }
  const global = globalRecords(ledger).length;
  const unmapped = ledger.records.filter((r) => !r.modules.some((m) => m === GLOBAL_MODULE || repo.config.modules[m])).length;
  out.push('', `Global decisions: ${global}. Decisions mapped to no configured module: ${unmapped}. Total records: ${ledger.records.length}.`);
  return out.join('\n');
}

// ---- page assembly ----------------------------------------------------------

export function modulePagePath(repo: Repo, module: string): string {
  return join(repo.wikiDir, `${module}.md`);
}

function hashesOf(fm: Frontmatter): Record<string, string> {
  const v = fm.generated_hashes;
  if (v === undefined || v === null || typeof v !== 'object' || Array.isArray(v)) return {};
  const out: Record<string, string> = {};
  for (const [k, val] of Object.entries(v)) out[k] = String(val);
  return out;
}

interface Assembled {
  text: string;
  changed: boolean;
}

function assemblePage(
  existing: string | null,
  staticFm: Frontmatter,
  blocks: Record<string, string>,
  now: Date,
  defaultBody: string = PLACEHOLDER_PREAMBLE + '\n',
): Assembled {
  const parsed = existing === null ? null : parsePage(existing);
  const oldHashes = parsed ? hashesOf(parsed.frontmatter) : {};
  const newHashes: Record<string, string> = {};
  for (const [name, inner] of Object.entries(blocks)) newHashes[name] = contentHash(inner);
  const blocksChanged = Object.keys(newHashes).some((k) => oldHashes[k] !== newHashes[k]);
  const generatedAt =
    parsed && !blocksChanged && typeof parsed.frontmatter.generated_at === 'string' ? parsed.frontmatter.generated_at : now.toISOString();

  let body = parsed ? parsed.body : defaultBody;
  for (const [name, inner] of Object.entries(blocks)) body = replaceBlock(body, name, inner);
  // Every existing frontmatter key survives; only the keys generate owns are rewritten.
  const fm: Frontmatter = { ...(parsed ? parsed.frontmatter : {}), ...staticFm, generated_hashes: newHashes, generated_at: generatedAt };
  const text = formatFrontmatter(fm) + body;
  return { text, changed: existing !== text };
}

export function renderModulePage(repo: Repo, ledger: Ledger, module: string, existing: string | null, now: Date): Assembled {
  const mod = repo.config.modules[module];
  return assemblePage(
    existing,
    { module, globs: mod.globs, gate: mod.gate },
    {
      decisions: renderDecisionsBlock(module, ledger),
      edges: renderEdgesBlock(module, ledger, repo),
      global: renderGlobalBlock(ledger),
    },
    now,
  );
}

export function renderIndexPage(repo: Repo, ledger: Ledger, existing: string | null, now: Date): Assembled {
  const placeholder = '# Decision wiki\n\nOne page per module. Each page carries a curated preamble followed by generated blocks from the ledger.\n\n';
  return assemblePage(existing, {}, { index: renderIndexBlock(repo, ledger) }, now, placeholder);
}

export function generate(repo: Repo, now: Date = new Date()): string[] {
  const ledger = loadLedger(repo);
  const written: string[] = [];
  mkdirSync(repo.wikiDir, { recursive: true });
  for (const module of Object.keys(repo.config.modules)) {
    const p = modulePagePath(repo, module);
    const existing = existsSync(p) ? readFileSync(p, 'utf8') : null;
    const { text, changed } = renderModulePage(repo, ledger, module, existing, now);
    if (changed) {
      writeFileSync(p, text);
      written.push(`${repo.config.paths.wikiDir}/${module}.md`);
    }
  }
  const ip = join(repo.wikiDir, INDEX_PAGE);
  const existingIndex = existsSync(ip) ? readFileSync(ip, 'utf8') : null;
  const idx = renderIndexPage(repo, ledger, existingIndex, now);
  if (idx.changed) {
    writeFileSync(ip, idx.text);
    written.push(`${repo.config.paths.wikiDir}/${INDEX_PAGE}`);
  }
  if (updateIndex(repo, ledger)) written.push(`${repo.config.paths.decisionsDir}/.index.json`);
  return written;
}

// ---- injection text for the PreToolUse hook ---------------------------------

export function renderInjection(repo: Repo, ledger: Ledger, modules: string[], now: Date, touchedRel?: string): string {
  const { injectionBytes, pageWholesaleBytes } = repo.config.budgets;
  const parts: string[] = [];
  // What else leans on the file being edited, in module vocabulary, ahead of the pages.
  if (touchedRel) {
    const line = formatImporters(touchedRel, importersOf(repo, touchedRel));
    if (line !== '') parts.push(line);
  }
  for (const module of modules) {
    const rel = `${repo.config.paths.wikiDir}/${module}.md`;
    const p = modulePagePath(repo, module);
    const page = existsSync(p) ? readFileSync(p, 'utf8') : renderModulePage(repo, ledger, module, null, now).text;
    const header = `# Decision context for module "${module}" (${rel})\n\n`;
    // Never send frontmatter (hashes and timestamps are noise to the model). The curated preamble
    // is the synthesis, so it always leads; the generated blocks follow in order. Over the
    // wholesale budget, the global block is replaced by a pointer and the byte cap trims the tail.
    const parsed = parsePage(page);
    const preamble = parsed.preamble.replace(/^#\s[^\n]*\n/, '').trim();
    const wholesale = Buffer.byteLength(page) <= pageWholesaleBytes;
    const blocks = MODULE_BLOCKS.filter((b) => wholesale || b !== 'global')
      .map((b) => (parsed.blocks.get(b) ?? '').trim())
      .filter((s) => s !== '');
    if (!wholesale && (parsed.blocks.get('global') ?? '').trim() !== '') blocks.push(`_Global decisions omitted for size; read ${rel} for them._`);
    parts.push(header + [preamble, ...blocks].filter((s) => s !== '').join('\n\n'));
  }
  const tail = '\n\nRetry the edit now; it will be allowed.';
  let text = parts.join('\n\n---\n\n');
  const limit = injectionBytes - Buffer.byteLength(tail);
  if (Buffer.byteLength(text) > limit) {
    const marker = `\n\n[truncated to ${injectionBytes} bytes; read ${modules.map((m) => `${repo.config.paths.wikiDir}/${m}.md`).join(', ')} for the rest]`;
    const buf = Buffer.from(text);
    text = buf.subarray(0, Math.max(0, limit - Buffer.byteLength(marker))).toString('utf8').replace(/�+$/, '') + marker;
  }
  return text + tail;
}
