import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';

const execFileAsync = promisify(execFile);
const script = resolve(import.meta.dirname, 'knowledge-index.mjs');

test('indexes categorized docs incrementally, searches skill sources, and removes deleted docs', async t => {
  const root = await mkdtemp(join(tmpdir(), 'taskboard-index-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, '.codex-taskboard/knowledge/foundation'), { recursive: true });
  await mkdir(join(root, '.codex-taskboard/knowledge/tools'), { recursive: true });
  await mkdir(join(root, '.codex-taskboard/knowledge/skills'), { recursive: true });
  await mkdir(join(root, '.codex-taskboard/knowledge/experiments'), { recursive: true });
  await mkdir(join(root, 'agent-skills'), { recursive: true });
  await writeFile(join(root, '.codex-taskboard/knowledge/foundation/project.md'), '# Project\n\nShared attribute parser architecture.');
  await writeFile(join(root, '.codex-taskboard/knowledge/tools/debugger.md'), '# Debugger\n\nInspect runtime values.');
  await writeFile(join(root, 'agent-skills/attribute-skill.md'), '# Attribute Skill\n\nTrace the attribute parser and validate its output.');
  await writeFile(join(root, '.codex-taskboard/knowledge/skills/index.json'), JSON.stringify({ documents: [{ title: 'Attribute tracing', path: 'agent-skills/attribute-skill.md', module: 'attributes' }] }));
  await writeFile(join(root, '.codex-taskboard/knowledge/experiments/experiment.md'), '# Experiment\n\nUnverified parser offset observation.');

  const run = async (...extra) => {
    const result = await execFileAsync(process.execPath, [script, '--root', root, '--json', ...extra]);
    return JSON.parse(result.stdout);
  };
  const initial = await run();
  assert.equal(initial.indexed, 4);
  assert.equal(initial.changed, 4);
  const second = await run();
  assert.equal(second.changed, 0);
  assert.equal(second.unchanged, 4);
  const search = await run('--query', 'attribute parser', '--category', 'skills');
  assert.equal(search.matches[0].path, 'agent-skills/attribute-skill.md');
  assert.equal(search.matches[0].module[0], 'attributes');

  await writeFile(join(root, '.codex-taskboard/knowledge/foundation/project.md'), '# Project\n\nRevised parser architecture.');
  const update = await run();
  assert.equal(update.changed, 1);
  await rm(join(root, '.codex-taskboard/knowledge/tools/debugger.md'));
  const remove = await run();
  assert.equal(remove.removed, 1);
  const manifest = JSON.parse(await readFile(join(root, '.codex-taskboard/index/manifest.json'), 'utf8'));
  assert.equal(manifest.documents.some(document => document.path.includes('debugger.md')), false);
});
