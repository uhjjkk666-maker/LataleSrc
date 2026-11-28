const id = new URLSearchParams(location.hash.slice(1)).get('task');
const canvas = document.querySelector('main');
const storage = document.getElementById('storagePath');
const status = document.createElement('p');
status.setAttribute('role','status');
status.style.color = '#475a75';
const reloadLatest = document.createElement('button');
reloadLatest.className = 'btn';
reloadLatest.type = 'button';
reloadLatest.textContent = '另存草稿并读取最新版本';
reloadLatest.hidden = true;
canvas.prepend(status, reloadLatest);
canvas.querySelectorAll('.knowledge-base,.below,.module-map,[aria-label=\"本任务无关\"],#shareCandidateBtn').forEach(section => { section.hidden = true; });

const draftKey = `latalesrc-taskboard:${id}:draft`;
let revision;
let pending;
let saving;
let timer;
let conflict = false;
let remoteRevision = 0;
let loadedWorkflow;
let selectedTask;
let knowledgeEntries = [];
const repairPanel = document.getElementById('repairPanel');
const repairKnowledge = document.getElementById('repairKnowledge');
const repairStatus = document.getElementById('repairStatus');
const repairRecord = document.getElementById('repairRecord');
const runRepair = document.getElementById('runRepair');
const archiveRepair = document.getElementById('archiveRepair');
const certifyRepair = document.getElementById('certifyRepair');
const lessonControls = document.getElementById('lessonControls');
const experienceForm = document.getElementById('experienceForm');
const experienceEvidence = document.getElementById('experienceEvidence');
let repairBusy = false;

async function run(action,input) {
  const response = await fetch('/api/run', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,input})});
  const payload = await response.json();
  if (!response.ok) throw Object.assign(new Error(payload.error),{status:response.status});
  return payload.result;
}
function notice(text) {
  storage.textContent = text;
  status.textContent = text;
}
function keepDraft(workflow) {
  try {
    if (workflow) localStorage.setItem(draftKey,JSON.stringify({revision,workflow}));
    else localStorage.removeItem(draftKey);
  } catch {
    notice('浏览器无法写入草稿缓存，请保持画布开启直至保存成功。');
  }
}
function showConflict() {
  conflict = true;
  reloadLatest.hidden = false;
  notice('服务器已保存较新版本。当前编辑保留在本机草稿中。');
}
function renderTask(task) {
  revision = task.revision;
  selectedTask = task;
  loadedWorkflow = JSON.stringify({nodes:task.workflow.nodes,edges:task.workflow.edges,...(task.workflow.layout ? {layout:task.workflow.layout} : {})});
  document.title = task.title + ' · Codex Taskboard';
  document.querySelector('.heading h1').textContent = task.title + ' · 逻辑链';
  document.querySelector('.task-info b').textContent = task.summary || task.title;
  document.querySelector('.task-info small').textContent = 'LataleSrc · 任务流程';
  document.getElementById('taskId').textContent = id;
  const crumb = document.querySelector('.crumb');
  if (crumb) crumb.textContent = 'LataleSrc › ' + id + ' › 任务流程画布';
  renderGraph(task.workflow);
  renderRepair();
  const checkpoint = task.checkpoint;
  notice(`已加载修订 ${revision}` + (checkpoint ? ` · 续接 ${checkpoint.nodeId || '项目'} · ${checkpoint.summary}` : ''));
}
function renderGraph(workflow) {
  cancelConnection();
  selectedEdgeKey = null;
  layered = workflow.layout === 'layered';
  flowNodes = structuredClone(workflow.nodes);
  flowEdges = structuredClone(workflow.edges);
  if (!flowNodes.some(node => node.id === selectedId)) selectedId = flowNodes[0]?.id;
  if (selectedId) selectNode(selectedId);
  else {
    document.getElementById('inspectorTitle').textContent = '未选择节点';
    render();
  }
}
async function refresh() {
  if (saving || pending || conflict || dragState || resizing) return;
  try {
    const task = await run('get_task',{id});
    if (!saving && !pending && !conflict && !dragState && !resizing && task.revision > revision) {
      const layoutChanged = layered !== (task.workflow.layout === 'layered');
      renderTask(task);
      if (layoutChanged) fitGraph();
    }
  } catch (error) {
    notice(error.message);
  }
}
async function flush() {
  clearTimeout(timer);
  if (saving) return saving;
  if (!pending || conflict) return;
  const sending = pending;
  pending = undefined;
  saving = (async () => {
    try {
      const result = await run('save_workflow',{id,revision,workflow:sending});
      revision = result.revision;
      selectedTask = result;
      loadedWorkflow = JSON.stringify(sending);
      keepDraft(pending);
      notice(`已保存修订 ${revision}`);
      renderRepair();
    } catch (error) {
      pending ??= sending;
      keepDraft(pending);
      if (error.status === 409) showConflict();
      else notice(`保存失败，草稿已保留。${error.message}`);
      return false;
    } finally {
      saving = undefined;
    }
    if (pending) return flush();
    if (remoteRevision > revision) await refresh();
    return true;
  })();
  return saving;
}
function schedule(workflow) {
  const snapshot = JSON.stringify(workflow);
  if (!saving && !pending && snapshot === loadedWorkflow) return true;
  pending = JSON.parse(snapshot);
  keepDraft(pending);
  if (conflict) return false;
  clearTimeout(timer);
  timer = setTimeout(flush,300);
  return true;
}

reloadLatest.addEventListener('click',async () => {
  try {
    const task = await run('get_task',{id});
    const exportUrl = URL.createObjectURL(new Blob([JSON.stringify({id,revision,workflow:pending},null,2)],{type:'application/json'}));
    const download = document.createElement('a');
    download.href = exportUrl;
    download.download = id + '-workflow-draft.json';
    download.click();
    setTimeout(() => URL.revokeObjectURL(exportUrl),1000);
    pending = undefined;
    keepDraft();
    conflict = false;
    reloadLatest.hidden = true;
    renderTask(task);
  } catch (error) {
    notice(error.message);
  }
});

async function loadRepairKnowledge() {
  try {
    knowledgeEntries = await run('search_certified_knowledge',{includeCandidates:true});
    const previous = repairKnowledge.value;
    const executable = knowledgeEntries.filter(item => item.status === 'certified' && item.rule);
    repairKnowledge.replaceChildren(...executable.map(item => new Option(item.title,item.id)));
    if (executable.some(item => item.id === previous)) repairKnowledge.value = previous;
    renderRepair();
  } catch (error) {
    repairStatus.textContent = error.message;
  }
}
function currentCycle() { return selectedTask?.repairCycles?.at(-1); }
function renderRepair() {
  const evidence = selectedTask?.checkpoint?.evidence?.filter(item=>item.trim()) ?? [];
  experienceEvidence.textContent = evidence.length
    ? `将关联当前续接记录：${evidence.join(' · ')}`
    : '请先保存带验证证据的任务续接记录。';
  experienceForm.querySelector('button').disabled = repairBusy || !evidence.length;
  const cycle = currentCycle();
  const lesson = cycle?.lessonId && knowledgeEntries.find(item => item.id === cycle.lessonId);
  runRepair.disabled = repairBusy || !repairKnowledge.value;
  lessonControls.hidden = !cycle?.lessonId;
  archiveRepair.hidden = !cycle?.lessonId || Boolean(lesson);
  certifyRepair.hidden = lesson?.status !== 'candidate';
  archiveRepair.disabled = repairBusy;
  certifyRepair.disabled = repairBusy;
  repairRecord.replaceChildren();
  if (!cycle) return;
  const records = [
    `${cycle.nodeId} · ${cycle.knowledge.title} · ${cycle.knowledge.source}`,
    ...cycle.checks.map((check,index) => `${index === 0 ? '初检' : '复验'}${check.passed ? '通过' : '未通过'}。${check.message}`),
    ...cycle.changes.map(change => `已补充完成条件。${change.after}`),
  ];
  if (cycle.lessonId) records.push(`经验 ${cycle.lessonId} · ${lesson?.status === 'certified' ? '已认证' : lesson ? '待认证' : '待确认归档'}`);
  for (const record of records) {
    const item = document.createElement('li');
    item.textContent = record;
    repairRecord.append(item);
  }
}
async function repairAction(operation) {
  if (repairBusy) return;
  repairBusy = true;
  repairStatus.textContent = '';
  renderRepair();
  try { await operation(); }
  catch (error) { repairStatus.textContent = error.message; }
  finally { repairBusy = false; renderRepair(); }
}
runRepair.addEventListener('click',() => repairAction(async () => {
  const nodeId = selectedId;
  if (!nodeId) throw new Error('先在逻辑图中选择一个节点。');
  await flush();
  if (pending || saving || conflict) throw new Error('先处理当前草稿，再运行修复循环。');
  const task = await run('run_repair_cycle',{id,revision,nodeId,knowledgeId:repairKnowledge.value});
  renderTask(task);
  await loadRepairKnowledge();
  repairStatus.textContent = '已保存节点和检查记录。';
}));
archiveRepair.addEventListener('click',() => repairAction(async () => {
  await run('archive_repair_lesson',{id,cycleId:currentCycle().id});
  await loadRepairKnowledge();
  repairStatus.textContent = '任务经验已归档。';
}));
certifyRepair.addEventListener('click',() => {
  const reviewer = window.prompt('输入审核人名称，确认这条项目经验可供后续任务复用。');
  if (!reviewer?.trim()) return;
  void repairAction(async () => {
    await run('certify_repair_lesson',{id:currentCycle().lessonId,reviewer});
    await loadRepairKnowledge();
    repairStatus.textContent = '已认证，可供后续任务检索和复用。';
  });
});

experienceForm.addEventListener('submit',event=>{
  event.preventDefault();
  const details = Object.fromEntries(new FormData(experienceForm));
  void repairAction(async () => {
    await flush();
    if (pending || saving || conflict) throw new Error('请先处理当前画布草稿。');
    const lesson = await run('archive_task_experience',{...details,id,revision});
    experienceForm.reset();
    repairStatus.textContent = `已保存待认证经验 ${lesson.id}。可在项目知识中查看。`;
  });
});

async function start() {
  if (!id) throw new Error('请从看板选择一个任务。');
  const task = await run('get_task',{id});
  renderTask(task);
  window.taskboardCommit = schedule;
  let draft;
  try { draft = JSON.parse(localStorage.getItem(draftKey) || 'null'); }
  catch { notice('浏览器草稿无法读取，已载入项目保存版本。'); }
  if (draft?.workflow) {
    pending = draft.workflow;
    renderGraph(pending);
    if (draft.revision !== revision) showConflict();
    else await flush();
  }
  canvas.inert = false;
  fitGraph();
  repairPanel.hidden = false;
  repairPanel.addEventListener('toggle',() => {
    if (repairPanel.open) void loadRepairKnowledge();
  });
  if (repairPanel.open) void loadRepairKnowledge();
  const events = new EventSource('/api/events');
  events.addEventListener('ready',refresh);
  events.addEventListener('reload',async ({data}) => {
    if (!['workflow-designer.html','workflow-sync.mjs'].includes(JSON.parse(data).file)) return;
    await flush();
    location.reload();
  });
  events.addEventListener('task',({data}) => {
    const change = JSON.parse(data);
    if (change.id !== id) return;
    remoteRevision = Math.max(remoteRevision,change.revision);
    if (remoteRevision > revision) void refresh();
  });
}
start().catch(error => {
  notice(error.message);
  document.querySelector('.workbench').hidden = true;
  canvas.inert = false;
});
