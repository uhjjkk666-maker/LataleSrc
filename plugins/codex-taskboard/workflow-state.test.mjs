import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const html = await readFile(new URL('./workflow-designer.html', import.meta.url), 'utf8');
const inline = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
assert.ok(inline, 'The workflow editor must contain its inline script.');
const bootstrap = 'render();if(selectedId)';
assert.equal(inline.split(bootstrap).length, 2, 'Locate the single initial render call.');
// Exercise the real editor script and event handlers. SVG layout, hit testing,
// pointer capture and dragging belong to browser tests, so only render is stubbed.
const stateScript = inline.replace(bootstrap, 'render=()=>{};render();if(selectedId)');
const taskId = 'STATE-TEST';
const storageKey = `taskboard:${taskId}:workflow`;

class ElementStub {
  constructor() {
    this.value = '';
    this.textContent = '';
    this.innerHTML = '';
    this.style = {};
    this.listeners = new Map();
    const classes = new Set();
    this.classList = { add: value => classes.add(value), remove: value => classes.delete(value), contains: value => classes.has(value) };
  }
  addEventListener(type, listener) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(listener);
  }
  dispatch(type, details = {}) {
    const event = { type, target: this, preventDefault() {}, stopPropagation() {}, ...details };
    for (const listener of this.listeners.get(type) || []) listener(event);
  }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  focus() {}
  hasPointerCapture() { return false; }
  getBoundingClientRect() { return { left: 0, top: 0, width: 1000, height: 600 }; }
}

function editor(saved) {
  const elements = new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(match => [match[1], new ElementStub()]));
  const document = new ElementStub();
  document.body = new ElementStub();
  document.getElementById = id => elements.get(id) || null;
  const window = new ElementStub();
  const storage = new Map(saved === undefined ? [] : [[storageKey, JSON.stringify(saved)]]);
  let failWrites = false;
  const context = vm.createContext({
    document, window, HTMLElement: ElementStub, URLSearchParams,
    location: { hash: `#task=${taskId}` },
    localStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => { if (failWrites) throw new Error('Storage unavailable'); storage.set(key, value); }
    },
    setTimeout: () => 1,
    clearTimeout() {}
  });
  vm.runInContext(stateScript, context, { filename: 'workflow-designer.html' });
  return {
    element: id => elements.get(id),
    document,
    window,
    run: code => vm.runInContext(code, context),
    snapshot: () => JSON.parse(vm.runInContext('JSON.stringify({nodes:flowNodes,edges:flowEdges})', context)),
    saved: () => storage.has(storageKey) ? JSON.parse(storage.get(storageKey)) : null,
    failStorage: () => { failWrites = true; }
  };
}

function node(id, x = 20) {
  return { id, x, y: 30, name: `Object ${id}`, kind: '函数', module: '服务端属性解析', instruction: 'Trace source', exit: 'Evidence confirmed', desc: 'Source object' };
}

test('restores an intentionally empty graph without falling back to example nodes', () => {
  const page = editor({ nodes: [], edges: [] });
  assert.deepEqual(page.snapshot(), { nodes: [], edges: [] });
  assert.equal(page.element('inspectorTitle').textContent, '未选择节点');
  assert.equal(page.run('persistWorkflow()'), true);
  assert.deepEqual(editor(page.saved()).snapshot(), { nodes: [], edges: [] });
});

test('restores nodes with zero edges and discards dangling edge references', () => {
  const nodes = [node('N1'), node('N2', 200)];
  assert.deepEqual(editor({ nodes, edges: [] }).snapshot(), { nodes, edges: [] });
  const valid = { from: 'N1', to: 'N2', mode: 'both' };
  const page = editor({ nodes, edges: [valid, { from: 'N1', to: 'MISSING', mode: 'forward' }] });
  assert.deepEqual(page.snapshot(), { nodes, edges: [valid] });
});

test('deleting a selected relation preserves other relations and persists the deletion', () => {
  const nodes = [node('N1'), node('N2', 200), node('N3', 400)];
  const edges = [{ from: 'N1', to: 'N2', mode: 'forward' }, { from: 'N2', to: 'N3', mode: 'undirected' }];
  const page = editor({ nodes, edges });
  page.run('selectedEdgeKey=edgeKey(flowEdges[0]);removeSelectedEdge();');
  assert.deepEqual(page.snapshot(), { nodes, edges: [edges[1]] });
  assert.deepEqual(page.saved().edges, [edges[1]]);
  assert.deepEqual(editor(page.saved()).snapshot(), { nodes, edges: [edges[1]] });
  page.run('selectedEdgeKey=edgeKey(flowEdges[0]);removeSelectedEdge();');
  assert.deepEqual(editor(page.saved()).snapshot(), { nodes, edges: [] });
});

test('storage failure returns false, retains the previous snapshot and reports failure', () => {
  const saved = { nodes: [node('N1')], edges: [] };
  const page = editor(saved);
  page.failStorage();
  assert.equal(page.run('persistWorkflow()'), false);
  assert.deepEqual(page.saved(), saved);
  assert.match(page.element('storagePath').textContent, /保存失败/);
  assert.match(page.element('toastText').textContent, /保存失败/);
  assert.ok(page.element('toast').classList.contains('show'));
});

test('beforeunload commits form edits and saves them for the next page load', () => {
  const page = editor({ nodes: [node('N1')], edges: [] });
  page.element('nodeNameInput').value = '  Updated function  ';
  page.element('nodeInstruction').value = '  Check actual source  ';
  page.element('nodeExit').value = '  Compatible output  ';
  page.window.dispatch('beforeunload');
  const restored = editor(page.saved());
  assert.equal(restored.snapshot().nodes[0].name, 'Updated function');
  assert.equal(restored.snapshot().nodes[0].instruction, 'Check actual source');
  assert.equal(restored.snapshot().nodes[0].exit, 'Compatible output');
  assert.equal(restored.element('nodeNameInput').value, 'Updated function');
});

test('input autosave retains edits when another node is selected', () => {
  const page = editor({ nodes: [node('N1'), node('N2', 200)], edges: [] });
  page.element('nodeNameInput').value = 'Edited before switching';
  page.element('nodeNameInput').dispatch('input');
  page.run("selectNode('N2')");
  assert.equal(editor(page.saved()).snapshot().nodes[0].name, 'Edited before switching');
  assert.equal(page.element('nodeNameInput').value, 'Object N2');
});

test('Escape cancels a captured wire so releasing it cannot create a relation', () => {
  const page = editor({ nodes: [node('N1'), node('N2', 200)], edges: [] });
  const released = [];
  page.element('graph').hasPointerCapture = id => id === 17;
  page.element('graph').releasePointerCapture = id => released.push(id);
  page.run("wireState={from:'N1',pointerId:17};linkSourceId='N1';");
  page.document.dispatch('keydown', { key: 'Escape', target: page.element('graph') });
  assert.equal(page.run('wireState'), null);
  assert.equal(page.run('linkSourceId'), null);
  assert.deepEqual(released, [17]);
  page.run('finishWire({clientX:200,clientY:30})');
  assert.deepEqual(page.snapshot().edges, []);
});
