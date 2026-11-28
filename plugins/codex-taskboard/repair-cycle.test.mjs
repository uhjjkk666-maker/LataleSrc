import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRegistry } from './registry.mjs';

const actions = fileURLToPath(new URL('./actions',import.meta.url));
const project = fileURLToPath(new URL('../../',import.meta.url));
const seed = '.codex-taskboard/knowledge/foundation/verification-exit.md';
const manifest = '.codex-taskboard/knowledge/certified.json';

test('certified knowledge repairs a workflow, archives experience, and protects its next use', async () => {
  const root = await mkdtemp(join(tmpdir(),'taskboard-knowledge-'));
  try {
    await mkdir(join(root,'.codex-taskboard','knowledge','foundation'),{recursive:true});
    for (const path of [seed, manifest]) await writeFile(join(root,path),await readFile(join(project,path)));
    const registry = createRegistry(actions,root);
    const run = (name,input) => registry.run(name,input);
    const taskWithMissingExit = () => run('create_task',{title:'画布验证',workflow:{nodes:[{id:'N1',name:'验证节点',x:40,y:40,width:320,height:170}],edges:[]}});
    const certified = await run('search_certified_knowledge',{query:'验证节点'});
    assert.equal(certified[0].status,'certified');
    const first = await taskWithMissingExit();
    const repaired = await run('run_repair_cycle',{id:first.id,revision:1,nodeId:'N1',knowledgeId:certified[0].id});
    assert.deepEqual(repaired.repairCycles[0].checks.map(check=>check.passed),[false,true]);
    assert.equal(repaired.workflow.nodes[0].width,320);
    assert.equal(repaired.workflow.nodes[0].exit,certified[0].rule.value);
    assert.equal(repaired.archivedLesson.origin.taskId,first.id);
    const lesson = repaired.archivedLesson.id;
    assert.ok((await run('search_certified_knowledge',{includeCandidates:true})).some(entry=>entry.id===lesson && entry.status==='candidate'));
    const next = await taskWithMissingExit();
    await assert.rejects(run('run_repair_cycle',{id:next.id,revision:1,nodeId:'N1',knowledgeId:lesson}),{status:422});
    await run('certify_repair_lesson',{id:lesson,reviewer:'test reviewer'});
    const repeated = await run('run_repair_cycle',{id:next.id,revision:1,nodeId:'N1',knowledgeId:lesson});
    assert.equal(repeated.repairCycles[0].knowledge.id,lesson);
    assert.deepEqual(repeated.repairCycles[0].checks.map(check=>check.passed),[false,true]);
    await writeFile(join(root,seed),'changed rule');
    const unsafe = await taskWithMissingExit();
    await assert.rejects(run('run_repair_cycle',{id:unsafe.id,revision:1,nodeId:'N1',knowledgeId:'verification-exit'}),{status:422});

    const withProof = await run('save_checkpoint',{id:next.id,revision:2,nodeId:'N1',summary:'测试输出可查阅',next:'归档',evidence:['proof/test.log']});
    const experience = {id:next.id,revision:withProof.revision,title:'实际回归经验',applicability:'验证节点',method:'对照预期检查图状态',verification:'已确认读回节点内容'};
    const custom = await run('archive_task_experience',experience);
    assert.equal((await run('archive_task_experience',experience)).id,custom.id);
    await run('certify_repair_lesson',{id:custom.id,reviewer:'test reviewer'});
    assert.equal((await run('search_certified_knowledge',{query:'实际回归经验'}))[0].origin.checkpoint.evidence[0],'proof/test.log');
    await assert.rejects(run('run_repair_cycle',{id:unsafe.id,revision:1,nodeId:'N1',knowledgeId:custom.id}),{status:422});
  } finally {
    await rm(root,{recursive:true,force:true});
  }
});
