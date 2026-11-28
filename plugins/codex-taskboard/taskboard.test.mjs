import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRegistry } from './registry.mjs';

const node = (id, layer) => ({id,name:id,x:0,y:0,layer});

test('logic chain edits are atomic, versioned and recoverable', async () => {
  const root = await mkdtemp(join(tmpdir(),'taskboard-project-'));
  try {
    const registry = createRegistry(fileURLToPath(new URL('./actions',import.meta.url)),root);
    const task = await registry.run('create_task',{title:'logic chain'});
    assert.equal(task.workflow.layout,'layered');
    assert.deepEqual(task.workflow.nodes.map(node=>node.role),['entry','exit']);
    const updated = await registry.run('patch_workflow',{id:task.id,revision:task.revision,operations:[
      {op:'add_node',node:node('N1',1)}, {op:'add_node',node:node('N2',2)},
      {op:'connect',edge:{from:'N1',to:'N2',mode:'forward'}},
    ]});
    assert.equal(updated.revision,2);
    assert.equal(updated.workflow.edges.length,1);
    await assert.rejects(registry.run('patch_workflow',{id:task.id,revision:1,operations:[{op:'remove_node',nodeId:'N1'}]}),{status:409});
    await assert.rejects(registry.run('patch_workflow',{id:task.id,revision:2,operations:[
      {op:'update_node',nodeId:'N1',changes:{name:'must not be saved'}},
      {op:'connect',edge:{from:'N1',to:'absent',mode:'forward'}},
    ]}),{status:400});
    assert.deepEqual(await registry.run('get_task',{id:task.id}),updated);
    const checkpoint = await registry.run('save_checkpoint',{id:task.id,revision:2,nodeId:'N1',summary:'定位依据',next:'继续验证',evidence:['tests/taskboard.test.mjs']});
    assert.equal(checkpoint.checkpoint.nodeId,'N1');
    const choice = await Promise.allSettled([
      registry.run('patch_workflow',{id:task.id,revision:3,operations:[{op:'remove_node',nodeId:'N2'}]}),
      registry.run('set_stage',{id:task.id,revision:3,stage:'review'}),
    ]);
    assert.equal(choice[0].status,'fulfilled');
    assert.equal(choice[0].value.workflow.edges.length,0);
    assert.equal(choice[1].reason.status,409);
  } finally { await rm(root,{recursive:true,force:true}); }
});

test('hot registry discovers new tools and retains its last good version on syntax errors', async () => {
  const temporary = await mkdtemp(join(tmpdir(),'taskboard-registry-'));
  try {
    const path = join(temporary,'example.mjs');
    const source = (name, value) => `export default {${name}:{ description:'example', schema:{type:'object'}, run:()=>${value} }};`;
    await writeFile(path,source('initial',3));
    const registry = createRegistry(temporary,temporary);
    assert.equal(await registry.run('initial',{}),3);
    assert.equal((await registry.catalog()).generation,1);
    await writeFile(path,source('replacement',5));
    assert.equal(await registry.run('replacement',{}),5);
    assert.equal((await registry.catalog()).generation,2);
    await assert.rejects(registry.run('initial',{}),{status:404});
    await writeFile(path,'export default {');
    assert.equal(await registry.run('replacement',{}),5);
    assert.equal((await registry.catalog()).generation,2);
    assert.ok((await registry.catalog()).reloadError);
  } finally { await rm(temporary,{recursive:true,force:true}); }
});


test('layered workflows retain one entry and exit with branching, crossing and feedback edges', async () => {
  const root = await mkdtemp(join(tmpdir(),'taskboard-layers-'));
  try {
    const registry = createRegistry(fileURLToPath(new URL('./actions',import.meta.url)),root);
    const task = await registry.run('create_task',{title:'layered workflow'});
    const {id,revision} = task;
    const patch = operations => registry.run('patch_workflow',{id,revision,operations});
    await assert.rejects(patch([{op:'remove_node',nodeId:'Finish'}]),{status:400});
    await assert.rejects(patch([{op:'add_node',node:{...node('Other',1),role:'entry'}}]),{status:400});
    await assert.rejects(patch([{op:'update_node',nodeId:'Start',changes:{layer:1}}]),{status:400});
    await assert.rejects(registry.run('save_workflow',{id,revision,workflow:{nodes:[],edges:[]}}),{status:400});
    const pairs = [['Start','A'],['Start','B'],['A','D'],['B','C'],['A','Finish'],['C','A'],['D','Finish']];
    const saved = await patch([
      ...[['A',1],['B',1],['C',2],['D',2]].map(([id,layer])=>({op:'add_node',node:{...node(id,layer),height:48}})),
      ...pairs.map(([from,to])=>({op:'connect',edge:{from,to,mode:'forward'}})),
    ]);
    assert.equal(saved.workflow.edges.length,pairs.length);
    assert.equal(saved.workflow.nodes.filter(node=>node.layer===1).length,2);
    assert.deepEqual(await registry.run('get_task',{id}),saved);
  } finally { await rm(root,{recursive:true,force:true}); }
});
