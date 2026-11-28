import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const exec = promisify(execFile);
const indexer = fileURLToPath(new URL('../knowledge-index.mjs', import.meta.url));
const stages = ['todo', 'doing', 'review', 'done'];
const modes = ['forward', 'reverse', 'both', 'undirected'];
const taskId = { type: 'string', pattern: '^TB-[0-9a-f]{12}$' };
const nodeId = { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_-]{0,63}$' };
const text = { type: 'string', maxLength: 10000 };
const title = { type: 'string', minLength: 1, maxLength: 160, pattern: '\\S' };
const rev = { type: 'integer', minimum: 1 };
const number = { type: 'number', minimum: -200000, maximum: 200000 };
const fields = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required, additionalProperties: false });
const editable = { name: title, x: number, y: number, width:{type:'integer',minimum:120,maximum:700}, height:{type:'integer',minimum:48,maximum:600}, layer:{type:'integer',minimum:1,maximum:299}, kind: text, instruction: text, exit: text, module: text, source: text, desc: text, symbol: text, tone: { enum: ['blue','purple','green','amber'] }, added: {type:'boolean'}, decision: {type:'boolean'} };
const node = fields({ id: nodeId, role:{enum:['entry','exit']}, ...editable }, ['id','name','x','y']);
const edge = fields({ from: nodeId, to: nodeId, mode: { enum: modes }, label: text }, ['from','to','mode']);
const workflow = fields({ nodes: {type:'array',items:node,maxItems:300}, edges:{type:'array',items:edge,maxItems:1500}, layout:{const:'layered'} }, ['nodes','edges']);
const operation = { anyOf: [
  fields({ op: { const: 'add_node' }, node }),
  fields({ op: { const: 'update_node' }, nodeId, changes: { ...fields(editable, []), minProperties: 1 } }),
  fields({ op: { const: 'remove_node' }, nodeId }),
  fields({ op: { const: 'connect' }, edge }),
  fields({ op: { const: 'disconnect' }, from: nodeId, to: nodeId }),
] };
const taskPath = (root, id) => join(root, '.codex-taskboard', 'tasks', id + '.json');
const pair = ({from, to}) => [from, to].sort().join(':');
const now = () => new Date().toISOString();
const emptyLayeredWorkflow = () => ({
  layout:'layered',
  nodes:[
    {id:'Start',role:'entry',name:'任务入口',kind:'入口',x:0,y:0},
    {id:'Finish',role:'exit',name:'验收出口',kind:'出口',x:0,y:0},
  ],
  edges:[],
});

function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}
async function getTask(root, id) {
  try {
    return JSON.parse(await readFile(taskPath(root, id), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') fail(`找不到任务 ${id}`, 404);
    throw error;
  }
}
async function saveTask(root, task) {
  const target = taskPath(root, task.id);
  const temp = `${target}.${randomUUID()}.tmp`;
  await mkdir(dirname(target), { recursive: true });
  try {
    await writeFile(temp, JSON.stringify(task, null, 2) + '\n', {flag:'wx'});
    await rename(temp, target);
  } finally {
    await rm(temp, { force:true });
  }
  return task;
}
async function update(root, {id, revision}, edit) {
  const task = await getTask(root, id);
  if (task.revision !== revision) fail(`任务已更新。当前修订为 ${task.revision}，请先读取最新状态再合并。`, 409);
  await edit(task);
  if (task.checkpoint?.nodeId && !task.workflow.nodes.some(node => node.id === task.checkpoint.nodeId)) {
    task.checkpoint = {...task.checkpoint,nodeId:null};
  }
  task.revision++;
  task.updatedAt = now();
  return saveTask(root, task);
}
function validateGraph(graph) {
  const ids = new Set(graph.nodes.map(item => item.id));
  if (graph.nodes.length > 300 || graph.edges.length > 1500) fail('画布超过容量限制。');
  if (ids.size !== graph.nodes.length) fail('节点 ID 重复。');
  if (graph.layout === 'layered') {
    for (const role of ['entry','exit']) {
      if (graph.nodes.filter(node => node.role === role).length !== 1) fail('分层流程必须各有一个入口和出口。');
    }
    if (graph.nodes.some(node => node.role ? node.layer !== undefined : node.layer === undefined)) {
      fail('只有中间节点需要指定层级。');
    }
  } else if (graph.nodes.some(node => node.role || node.layer !== undefined)) {
    fail('入口、出口和层级需要分层流程。');
  }
  const pairs = new Set();
  for (const connection of graph.edges) {
    const key = pair(connection);
    if (connection.from === connection.to || !ids.has(connection.from) || !ids.has(connection.to)) fail('连线必须连接两个存在的不同节点。');
    if (pairs.has(key)) fail('同一对节点只能有一条关系。');
    pairs.add(key);
  }
  return graph;
}
function applyOperation(graph, edit) {
  switch (edit.op) {
    case 'add_node':
      graph.nodes.push(edit.node);
      break;
    case 'update_node': {
      const item = graph.nodes.find(item => item.id === edit.nodeId);
      if (!item) fail(`找不到节点 ${edit.nodeId}`, 404);
      Object.assign(item, edit.changes);
      break;
    }
    case 'remove_node':
      if (!graph.nodes.some(item => item.id === edit.nodeId)) fail(`找不到节点 ${edit.nodeId}`, 404);
      if (graph.nodes.find(item => item.id === edit.nodeId).role) fail('入口和出口不可删除。');
      graph.nodes = graph.nodes.filter(item => item.id !== edit.nodeId);
      graph.edges = graph.edges.filter(item => item.from !== edit.nodeId && item.to !== edit.nodeId);
      break;
    case 'connect':
      graph.edges = graph.edges.filter(item => pair(item) !== pair(edit.edge));
      graph.edges.push(edit.edge);
      break;
    case 'disconnect': {
      const key = pair(edit);
      graph.edges = graph.edges.filter(item => pair(item) !== key);
      break;
    }
  }
}
function action(description, schema, run) { return { description, schema, run }; }

const coreActions = {
  list_tasks: action('列出项目任务，按更新时间排序。', fields({stage:{enum:stages}}, []), async ({root}, {stage}) => {
    const directory = dirname(taskPath(root, 'unused'));
    const files = await readdir(directory).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
    const tasks = await Promise.all(files.filter(file => /^TB-[0-9a-f]{12}\.json$/.test(file)).map(file => getTask(root, file.slice(0,-5))));
    return tasks.filter(task => !stage || task.stage === stage).sort((a,b) => b.updatedAt.localeCompare(a.updatedAt)).map(({workflow, events, ...task}) => ({ ...task, nodes:workflow.nodes.length, edges:workflow.edges.length }));
  }),
  create_task: action('创建任务和空白任务专属流程，可传入已查证的对象链。', fields({title, summary:text, workflow}, ['title']), async ({root}, input) => {
    const createdAt = now();
    return saveTask(root, {id:'TB-'+randomUUID().replaceAll('-', '').slice(0,12), title:input.title.trim(), summary:input.summary ?? '', stage:'todo', revision:1, workflow:validateGraph(input.workflow ?? emptyLayeredWorkflow()), checkpoint:null, events:[], createdAt, updatedAt:createdAt});
  }),
  get_task: action('读取任务、修订号、逻辑链、续接摘要和最近记录。', fields({id:taskId}), ({root}, {id}) => getTask(root,id)),
  save_workflow: action('按修订号替换整张画布。局部编辑可使用 patch_workflow。', fields({id:taskId,revision:rev,workflow}), ({root}, input) => update(root, input, task => {
    if (task.workflow.layout === 'layered') {
      if (input.workflow.layout !== 'layered') fail('保存时须保留分层布局。');
      for (const boundary of task.workflow.nodes.filter(node => node.role)) {
        if (!input.workflow.nodes.some(node => node.id === boundary.id && node.role === boundary.role)) {
          fail('入口和出口不可替换。');
        }
      }
    }
    task.workflow = validateGraph(input.workflow);
  })),
  patch_workflow: action('按修订号增删节点、更新指引与验收条件、添加或移除连线。整批编辑原子保存。', fields({id:taskId,revision:rev,operations:{type:'array',minItems:1,maxItems:300,items:operation}}), ({root}, input) => update(root,input, task => {
    for (const edit of input.operations) applyOperation(task.workflow, edit);
    validateGraph(task.workflow);
  })),
  set_stage: action('更新任务阶段。', fields({id:taskId,revision:rev,stage:{enum:stages}}), ({root}, input) => update(root,input, task => {task.stage = input.stage;})),
  save_checkpoint: action('记录当前节点、证据、未决问题与下一步，供压缩或跨会话续接。', fields({id:taskId,revision:rev,nodeId:{anyOf:[nodeId,{type:'null'}]},summary:title,next:text,evidence:{type:'array',items:text,maxItems:20}}), ({root}, input) => update(root,input, task => {
    if (input.nodeId && !task.workflow.nodes.some(item => item.id === input.nodeId)) fail('续接节点必须存在于任务画布中。');
    task.checkpoint = {nodeId:input.nodeId, summary:input.summary, next:input.next, evidence:input.evidence, savedAt:now()};
    task.events = [...task.events, task.checkpoint].slice(-30);
  })),
  search_knowledge: action('按项目知识分类增量检索，返回来源和摘录。', fields({query:title,category:{enum:['foundation','tools','skills','experiments','operations']}}, ['query']), async ({root}, input) => {
    const args = [indexer, '--root', root, '--query', input.query, '--json'];
    if (input.category) args.push('--category',input.category);
    const { stdout } = await exec(process.execPath, args, {timeout:15000,windowsHide:true,maxBuffer:1024*1024});
    return JSON.parse(stdout);
  }),
};

const knowledgeId = {type:'string',pattern:'^(verification-exit|lesson-[0-9a-f]{16})$'};
const lessonId = {type:'string',pattern:'^lesson-[0-9a-f]{16}$'};
const nonblank = {type:'string',minLength:1,maxLength:10000,pattern:'\\S'};
const rulesFolder = root => join(root,'.codex-taskboard','knowledge');
const lessonFolder = root => join(rulesFolder(root),'lessons');
const lessonPath = (root,id) => join(lessonFolder(root),`${id}.json`);
const sha = content => createHash('sha256').update(content).digest('hex');
const graphHash = graph => sha(JSON.stringify(graph));
const seedPath = '.codex-taskboard/knowledge/foundation/verification-exit.md';
const verificationExitRule = Object.freeze({
  type:'fill_empty_exit',
  value:'写明要执行的检查、预期结果及实际证据位置，并依据实际结果判定通过或失败。',
});

async function filesAt(directory) {
  return readdir(directory).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
}

async function writeLesson(root, lesson) {
  const directory = lessonFolder(root);
  const target = lessonPath(root,lesson.id);
  const temp = join(directory,`${randomUUID()}.tmp`);
  await mkdir(directory,{recursive:true});
  try {
    await writeFile(temp,JSON.stringify(lesson,null,2)+'\n',{flag:'wx'});
    await rename(temp,target);
  } finally {
    await rm(temp,{force:true});
  }
  return lesson;
}

async function readLesson(root,id) {
  try {
    return JSON.parse(await readFile(lessonPath(root,id),'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function lessonDigest(lesson) {
  const {certification,...content} = lesson;
  return sha(JSON.stringify(content));
}

async function searchableKnowledge(root) {
  const entries = [];
  const manifest = await readFile(join(rulesFolder(root),'certified.json'),'utf8').catch(error => {
    if (error.code === 'ENOENT') return '{}';
    throw error;
  });
  const { verificationExit } = JSON.parse(manifest);
  if (verificationExit) {
    const source = await readFile(join(root,seedPath)).catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    const digest = source && sha(source);
    entries.push({
      id:'verification-exit', title:'验证节点必须填写完成条件', category:'foundation',
      source:seedPath, digest, status:digest === verificationExit.sha256 ? 'certified' : 'changed',
      excerpt:source?.toString('utf8').slice(0,800) || '知识原文缺失。',
      rule:verificationExitRule,
    });
  }
  for (const file of await filesAt(lessonFolder(root))) {
    if (!/^lesson-[0-9a-f]{16}\.json$/.test(file)) continue;
    const lesson = await readLesson(root,file.slice(0,-5));
    if (!lesson) continue;
    const digest = lessonDigest(lesson);
    let status = 'candidate';
    if (lesson.certification) {
      status = lesson.certification.digest === digest ? 'certified' : 'changed';
    }
    entries.push({...lesson,category:'operations',status,digest,source:`.codex-taskboard/knowledge/lessons/${file}`});
  }
  return entries;
}

function isSupportedRule(rule) {
  return rule?.type === verificationExitRule.type && rule.value === verificationExitRule.value;
}

function verifiedRepair(cycle) {
  return cycle?.status === 'verified' && cycle.checks?.length === 2 &&
    cycle.checks[0].passed === false && cycle.checks[1].passed === true &&
    cycle.changes?.length === 1 && isSupportedRule(cycle.knowledge.rule);
}

function certifiedActions() {
  return {
    search_certified_knowledge: action('检索已认证知识和候选经验，返回来源、指纹和修复规则。', fields({query:text,includeCandidates:{type:'boolean'}}, []), async ({root},{query='',includeCandidates=false}) => {
      const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
      const entries = await searchableKnowledge(root);
      return entries.filter(entry => {
        if (!includeCandidates && entry.status !== 'certified') return false;
        const contents = [entry.title,entry.id,entry.excerpt,entry.rule?.value].join(' ').toLowerCase();
        return terms.every(term => contents.includes(term));
      });
    }),
    run_repair_cycle: action('使用一条已认证的知识检查指定节点，必要时修订并复验。保存知识版本、修订前后和检查结论。', fields({id:taskId,revision:rev,nodeId,knowledgeId}), ({root},input) => update(root,input,async task => {
      const knowledge = (await searchableKnowledge(root)).find(entry => entry.id === input.knowledgeId);
      if (knowledge?.status !== 'certified' || !isSupportedRule(knowledge.rule)) fail('请选择一条当前有效且适用于此检查的认证知识。',422);
      const target = task.workflow.nodes.find(item => item.id === input.nodeId);
      if (!target) fail('请选择一个存在的验证节点。',404);
      if (!/(验收|验证|测试|回归|检查|verif|test|check)/i.test(`${target.kind ?? ''} ${target.name}`)) {
        fail('这条规则适用于检查、测试或验证节点。',422);
      }
      const initialHash = graphHash(task.workflow);
      const priorExit = target.exit ?? '';
      const passed = Boolean(priorExit.trim());
      const changes = [];
      const checks = [{phase:'initial',passed,message:passed ? '节点已有完成条件。' : '完成条件为空。'}];
      if (!passed) {
        target.exit = knowledge.rule.value;
        changes.push({nodeId:target.id,field:'exit',before:priorExit,after:target.exit});
        checks.push({phase:'recheck',passed:Boolean(target.exit.trim()),message:'重新检查完成条件。'});
      }
      const cycle = {
        id:randomUUID(), nodeId:target.id, recordedAt:now(), status:checks.at(-1).passed ? 'verified' : 'needs_revision',
        knowledge:{id:knowledge.id,title:knowledge.title,source:knowledge.source,digest:knowledge.digest,rule:knowledge.rule},
        initialHash, finalHash:graphHash(task.workflow), checks, changes,
      };
      task.repairCycles = [...(task.repairCycles ?? []),cycle].slice(-20);
      if (verifiedRepair(cycle)) cycle.lessonId = 'lesson-'+sha(`${task.id}:${cycle.id}`).slice(0,16);
    }).then(async task => {
      const cycle = task.repairCycles.at(-1);
      if (verifiedRepair(cycle)) {
        try {
          return {...task,archivedLesson:await archiveCycle(root,task,cycle)};
        } catch (error) {
          console.error('Taskboard lesson archival failed:',error.message);
          return {...task,archivePending:true};
        }
      }
      return task;
    })),
    archive_repair_lesson: action('从已经复验通过的任务循环归档经验，可重试。', fields({id:taskId,cycleId:{type:'string',pattern:'^[0-9a-f-]{36}$'} }), async ({root},{id,cycleId}) => {
      const task = await getTask(root,id);
      const cycle = task.repairCycles?.find(item => item.id === cycleId);
      if (!verifiedRepair(cycle)) fail('所选循环没有可归档的成功修订。',422);
      return archiveCycle(root,task,cycle);
    }),
    archive_task_experience: action('从已有续接证据的任务保存实际执行经验。填写适用条件、做法和复验结果，先归档为候选。', fields({id:taskId,revision:rev,title,applicability:nonblank,method:nonblank,verification:nonblank}), async ({root},input) => {
      const task = await getTask(root,input.id);
      if (task.revision !== input.revision) fail('任务已更新，请读取最新修订再归档。',409);
      if (!task.checkpoint?.evidence?.some(item => item.trim())) fail('请先保存带验证证据的任务续接记录。',422);
      const content = {
        title:input.title.trim(),
        excerpt:`适用：${input.applicability.trim()}\n做法：${input.method.trim()}\n复验：${input.verification.trim()}`,
        origin:{taskId:task.id,revision:task.revision,nodeId:task.checkpoint.nodeId,
          source:`.codex-taskboard/tasks/${task.id}.json`,checkpoint:task.checkpoint},
      };
      const id = 'lesson-'+sha(JSON.stringify(content)).slice(0,16);
      const prior = await readLesson(root,id);
      if (prior) return prior;
      return writeLesson(root,{id,...content,createdAt:now()});
    }),
    certify_repair_lesson: action('认证一条项目经验，保留原任务和通过复验的记录。只在用户明确认可以后调用。', fields({id:lessonId,reviewer:title}), async ({root},{id,reviewer}) => {
      const lesson = await readLesson(root,id);
      if (!lesson) fail('找不到知识条目。',404);
      const digest = lessonDigest(lesson);
      if (lesson.certification) {
        if (lesson.certification.digest !== digest) fail('知识条目内容发生变化，请从原任务重新归档。',409);
        return lesson;
      }
      const task = await getTask(root,lesson.origin.taskId);
      if (lesson.origin.cycleId) {
        const cycle = task.repairCycles?.find(item => item.id === lesson.origin.cycleId && item.lessonId === id);
        if (!verifiedRepair(cycle) || digest !== lessonDigest(lessonFor(task,cycle))) fail('归档经验与原任务的复验记录不一致。',422);
      } else {
        const {title,excerpt,origin} = lesson;
        const storedCheckpoint = JSON.stringify(origin.checkpoint);
        const hasOrigin = [task.checkpoint,...(task.events ?? [])].some(event => JSON.stringify(event) === storedCheckpoint);
        if (lesson.rule || !hasOrigin || id !== 'lesson-'+sha(JSON.stringify({title,excerpt,origin})).slice(0,16)) {
          fail('归档经验与原任务的证据记录不一致。',422);
        }
      }
      lesson.certification = {reviewer:reviewer.trim(),at:now(),digest};
      return writeLesson(root,lesson);
    }),
  };
}

function lessonFor(task,cycle) {
  return {
    id:cycle.lessonId, title:'任务经验 · 验证节点完成条件',
    excerpt:'当验证节点缺少完成条件时，补充检查、预期结果与证据位置的模板。修订后重新检查字段完整性。',
    rule:cycle.knowledge.rule,
    origin:{taskId:task.id,nodeId:cycle.nodeId,cycleId:cycle.id,source:`.codex-taskboard/tasks/${task.id}.json`,knowledge:cycle.knowledge,checks:cycle.checks,changes:cycle.changes,finalHash:cycle.finalHash},
    createdAt:cycle.recordedAt,
  };
}

async function archiveCycle(root,task,cycle) {
  const prior = await readLesson(root,cycle.lessonId);
  if (prior) return prior;
  return writeLesson(root,lessonFor(task,cycle));
}

export default { ...coreActions, ...certifiedActions() };
