import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const categories = ['foundation', 'tools', 'skills', 'experiments', 'operations'];
const textExtensions = new Set(['.md', '.txt', '.json', '.yaml', '.yml', '.toml', '.cs', '.h', '.hpp', '.cpp', '.c', '.js', '.ts']);
const defaultRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const option = (name, fallback) => { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : fallback; };
const projectRoot = resolve(option('--root', defaultRoot));
const query = option('--query', '');
const categoryFilter = option('--category', '');
const outputJson = args.includes('--json');
const limit = Math.max(1, Number(option('--limit', 8)) || 8);
const knowledgeRoot = resolve(projectRoot, '.codex-taskboard/knowledge');
const indexRoot = resolve(projectRoot, '.codex-taskboard/index');
const chunksRoot = resolve(indexRoot, 'chunks');

function hash(value) { return createHash('sha256').update(value).digest('hex'); }
function inside(base, target) { const rel = relative(base, target); return rel === '' || (!rel.startsWith('..' + sep) && rel !== '..' && !isAbsolute(rel)); }
function cleanRelative(value) { return String(value || '').replaceAll('\\', '/').replace(/^\.\//, ''); }

async function readPrevious() {
  try { return JSON.parse(await readFile(resolve(indexRoot, 'manifest.json'), 'utf8')); }
  catch { return { version: 1, documents: [] }; }
}

async function walk(directory, visit) {
  let entries;
  try { entries = await readdir(directory, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
    const absolute = resolve(directory, entry.name);
    if (entry.isDirectory()) await walk(absolute, visit);
    else if (entry.isFile() && textExtensions.has(extname(entry.name).toLowerCase())) await visit(absolute);
  }
}

async function safeSource(relativePath) {
  const normalized = cleanRelative(relativePath);
  if (!normalized || isAbsolute(normalized) || /^[A-Za-z]:/.test(normalized)) return null;
  const target = resolve(projectRoot, normalized);
  if (!inside(projectRoot, target)) return null;
  try {
    const [targetStat, actual, projectActual] = await Promise.all([lstat(target), realpath(target), realpath(projectRoot)]);
    if (!targetStat.isFile() || targetStat.isSymbolicLink() || !inside(projectActual, actual)) return null;
    return { target: actual, relativePath: relative(projectActual, actual).split(sep).join('/') };
  } catch { return null; }
}

function makeChunks(content) {
  const blocks = content.split(/(?=^#{1,6}\s)/m);
  const chunks = [];
  let current = '';
  let heading = '';
  const flush = () => { if (current.trim()) chunks.push({ heading, text: current.trim() }); current = ''; };
  for (const block of blocks) {
    const match = block.match(/^#{1,6}\s+(.+)$/m);
    const nextHeading = match?.[1]?.trim() || heading;
    const paragraphs = block.match(/[\s\S]{1,1800}(?:\n|$)/g) || [];
    for (const paragraph of paragraphs) {
      if (current.length && current.length + paragraph.length > 1800) flush();
      if (!current) heading = nextHeading;
      current += paragraph;
    }
  }
  flush();
  return chunks.map((chunk, index) => ({ id: index + 1, ...chunk }));
}

async function collectDocuments() {
  const documents = new Map();
  for (const category of ['foundation', 'tools', 'operations']) {
    await walk(resolve(knowledgeRoot, category), async absolute => {
      const filePath = relative(projectRoot, absolute).split(sep).join('/');
      documents.set(filePath, { category, knowledge_kind: category === 'operations' ? 'technical' : 'unspecified', module: [], source: filePath, verification: 'unverified' });
    });
  }
  for (const category of ['skills', 'experiments']) {
    await walk(resolve(knowledgeRoot, category), async absolute => {
      if (absolute.endsWith('/index.json') || absolute.endsWith('\\index.json')) return;
      const filePath = relative(projectRoot, absolute).split(sep).join('/');
      documents.set(filePath, { category, knowledge_kind: 'reference', module: [], source: filePath, verification: category === 'experiments' ? 'experimental' : 'unverified' });
    });
    let registry;
    try { registry = JSON.parse(await readFile(resolve(knowledgeRoot, category, 'index.json'), 'utf8')); } catch { continue; }
    const items = Array.isArray(registry) ? registry : (registry.documents || registry.items || []);
    for (const item of items) {
      const source = item.path || item.source || item.file;
      const resolved = await safeSource(source);
      if (!resolved) continue;
      documents.set(resolved.relativePath, {
        category, knowledge_kind: item.knowledge_kind || item.knowledgeKind || 'reference',
        module: Array.isArray(item.module) ? item.module : (item.module ? [item.module] : []),
        source: cleanRelative(source), title: item.title || '',
        verification: item.verification || (category === 'experiments' ? 'experimental' : 'unverified'),
        applicable_versions: item.applicable_versions || item.versions || []
      });
    }
  }
  return documents;
}

function score(text, queryText) {
  const terms = queryText.toLocaleLowerCase().split(/[^\p{L}\p{N}_-]+/u).filter(term => term.length > 1);
  if (!terms.length) return 0;
  const haystack = text.toLocaleLowerCase();
  return terms.reduce((total, term) => total + Math.min(8, haystack.split(term).length - 1), 0);
}

async function run() {
  await mkdir(chunksRoot, { recursive: true });
  const previous = await readPrevious();
  const oldByPath = new Map((previous.documents || []).map(document => [document.path, document]));
  const discovered = await collectDocuments();
  const documents = [];
  let changed = 0;
  for (const [filePath, metadata] of discovered) {
    const sourceInfo = await safeSource(filePath);
    if (!sourceInfo) continue;
    const bytes = await readFile(sourceInfo.target);
    const contentHash = hash(bytes);
    const metadataHash = hash(JSON.stringify(metadata));
    const old = oldByPath.get(filePath);
    const chunkFile = hash(filePath).slice(0, 20) + '.json';
    if (old?.content_hash === contentHash && old?.metadata_hash === metadataHash) {
      documents.push(old);
      oldByPath.delete(filePath);
      continue;
    }
    const chunks = makeChunks(bytes.toString('utf8'));
    await writeFile(resolve(chunksRoot, chunkFile), JSON.stringify({ path: filePath, chunks }, null, 2), 'utf8');
    const fileStat = await lstat(sourceInfo.target);
    documents.push({ path: filePath, source: metadata.source, title: metadata.title || chunks.find(chunk => chunk.heading)?.heading || filePath.split('/').at(-1), category: metadata.category, knowledge_kind: metadata.knowledge_kind, module: metadata.module, verification: metadata.verification, applicable_versions: metadata.applicable_versions || [], content_hash: contentHash, metadata_hash: metadataHash, modified_at: fileStat.mtime.toISOString(), chunk_file: 'chunks/' + chunkFile, chunk_count: chunks.length });
    oldByPath.delete(filePath);
    changed++;
  }
  const removed = [...oldByPath.values()];
  const liveChunkFiles = new Set(documents.map(document => document.chunk_file));
  for (const old of removed) {
    if (old.chunk_file && !liveChunkFiles.has(old.chunk_file)) await rm(resolve(indexRoot, old.chunk_file), { force: true });
  }
  const manifest = { version: 1, root: projectRoot, updated_at: new Date().toISOString(), documents: documents.sort((a, b) => a.path.localeCompare(b.path)) };
  await writeFile(resolve(indexRoot, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  const result = { indexed: documents.length, changed, removed: removed.length, unchanged: documents.length - changed };
  if (query) {
    const matches = [];
    for (const document of documents) {
      if (categoryFilter && document.category !== categoryFilter) continue;
      const chunkDoc = JSON.parse(await readFile(resolve(indexRoot, document.chunk_file), 'utf8'));
      for (const chunk of chunkDoc.chunks) {
        const points = score(document.title + ' ' + chunk.heading + ' ' + chunk.text, query);
        if (points) matches.push({ score: points, path: document.path, source: document.source, category: document.category, module: document.module, verification: document.verification, heading: chunk.heading, excerpt: chunk.text.slice(0, 520) });
      }
    }
    matches.sort((a, b) => b.score - a.score);
    result.matches = matches.slice(0, limit);
  }
  process.stdout.write(outputJson ? JSON.stringify(result, null, 2) + '\n' : 'Knowledge index: ' + result.indexed + ' docs, ' + result.changed + ' changed, ' + result.unchanged + ' unchanged, ' + result.removed + ' removed' + (query ? ', ' + result.matches.length + ' matches' : '') + '\n');
}

run().catch(error => { process.stderr.write((error.stack || error) + '\n'); process.exitCode = 1; });
