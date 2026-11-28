const stageLabels = {todo:'待处理',doing:'处理中',review:'等待确认',done:'已完成'};
const byId = id => document.getElementById(id);
const dialog = byId('createDialog');
const notice = byId('notice');

async function run(action,input = {}) {
  const response = await fetch('/api/run', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,input})});
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error);
  return payload.result;
}
function element(tag, text = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}
function workflowUrl(task) {
  return '/workflow-designer.html#' + new URLSearchParams({task:task.id});
}
function makeCard(task) {
  const card = element('article');
  card.className = 'card';
  const link = element('a',task.title);
  link.href = workflowUrl(task);
  const description = element('p',task.summary);
  const details = element('small',`${task.nodes} 个节点 · ${task.edges} 条连线 · 修订 ${task.revision}`);
  const stage = element('select');
  stage.setAttribute('aria-label',`${task.title}的阶段`);
  for (const [key,label] of Object.entries(stageLabels)) stage.add(new Option(label,key));
  stage.value = task.stage;
  stage.addEventListener('change',async () => {
    stage.disabled = true;
    try {
      await run('set_stage',{id:task.id,revision:task.revision,stage:stage.value});
      notice.textContent = '';
    } catch (error) {
      notice.textContent = error.message;
    } finally {
      await refresh();
    }
  });
  card.append(link,description,details,stage);
  return card;
}
let refreshRequest = 0;
async function refresh() {
  const request = ++refreshRequest;
  try {
    const tasks = await run('list_tasks');
    if (request !== refreshRequest) return;
    for (const stage of Object.keys(stageLabels)) {
      const subset = tasks.filter(task => task.stage === stage);
      const placeholder = element('p','暂无任务');
      placeholder.className = 'muted';
      byId(stage).replaceChildren(...(subset.length ? subset.map(makeCard) : [placeholder]));
      byId('count-' + stage).textContent = String(subset.length);
    }
  } catch (error) {
    if (request === refreshRequest) notice.textContent = error.message;
  }
}
function toggle(id, panel) {
  byId(id).addEventListener('click', () => {
    const section = byId(panel);
    section.hidden = !section.hidden;
    byId(id).setAttribute('aria-expanded',String(!section.hidden));
    if (!section.hidden && panel === 'knowledge') byId('query').focus();
  });
}
byId('newTask').addEventListener('click', () => dialog.showModal());
byId('cancelCreate').addEventListener('click', () => dialog.close());
byId('createForm').addEventListener('submit',async event => {
  event.preventDefault();
  const submit = event.submitter;
  const {title,summary} = Object.fromEntries(new FormData(event.currentTarget));
  submit.disabled = true;
  byId('createNotice').textContent = '';
  try {
    const task = await run('create_task',{title,summary});
    location.href = workflowUrl(task);
  } catch (error) {
    byId('createNotice').textContent = error.message;
  } finally {
    submit.disabled = false;
  }
});
byId('search').addEventListener('submit',async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const target = byId('results');
  const query = byId('query').value.trim();
  const category = byId('category').value;
  const certifiedOnly = byId('certifiedOnly').checked;
  const includeCandidates = byId('includeCandidates').checked;
  if (!query && !certifiedOnly && !includeCandidates) return;
  const submit = event.submitter;
  submit.disabled = true;
  target.textContent = '搜索中…';
  try {
    const matches = certifiedOnly || includeCandidates
      ? (await run('search_certified_knowledge',{query,includeCandidates})).filter(item => (!category || item.category === category) && (item.status === 'certified' || (includeCandidates && item.status === 'candidate')))
      : (await run('search_knowledge',category ? {query,category} : {query})).matches;
    target.replaceChildren(...matches.map(match => {
      const row = element('article');
      row.append(element('h3',match.title || match.heading || match.path),element('p',match.excerpt),element('code',match.source));
      if (match.status) row.append(element('p', match.status === 'certified' ? '已认证' : match.status === 'changed' ? '内容已变更' : '待认证'));
      if (match.origin?.taskId) {
        const source = element('a','查看原任务');
        source.href = workflowUrl({id:match.origin.taskId});
        row.append(source);
        for (const evidence of match.origin.checkpoint?.evidence ?? []) row.append(element('p',evidence));
      }
      if (match.status === 'candidate') {
        const approve = element('button','认证这条经验');
        approve.type = 'button';
        const result = element('p');
        result.setAttribute('role','status');
        approve.addEventListener('click',async () => {
          const reviewer = window.prompt('输入审核人名称，确认经验和来源可以供后续任务复用。');
          if (!reviewer?.trim()) return;
          approve.disabled = true;
          try {
            await run('certify_repair_lesson',{id:match.id,reviewer});
            form.requestSubmit(submit);
          } catch (error) {
            result.textContent = error.message;
            approve.disabled = false;
          }
        });
        row.append(approve,result);
      }
      return row;
    }));
    if (!matches.length) target.textContent = '没有匹配的项目知识。';
  } catch (error) {
    target.textContent = error.message;
  } finally {
    submit.disabled = false;
  }
});
toggle('toggleKnowledge','knowledge');
toggle('toggleDone','completed');
const events = new EventSource('/api/events');
events.addEventListener('reload',({data}) => { if (['board.html','board.mjs'].includes(JSON.parse(data).file)) location.reload(); });
events.addEventListener('task',refresh);
events.addEventListener('ready',refresh);
const health = await fetch('/api/health').then(response => response.json()).catch(() => null);
if (health?.project) byId('project').textContent = health.project;
await refresh();
