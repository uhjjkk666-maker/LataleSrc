import { watch } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { createRegistry } from './registry.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const project = resolve(process.env.TASKBOARD_ROOT || resolve(root, '../..'));
const port = Number(process.env.TASKBOARD_PORT || 4178);
const origin = `http://127.0.0.1:${port}`;
const registry = createRegistry(resolve(root,'actions'), project);
const clients = new Set();
const assets = new Map([
  ['/', ['board.html','text/html']],
  ['/board.mjs', ['board.mjs','text/javascript']],
  ['/workflow-designer.html', ['workflow-designer.html','text/html']],
  ['/workflow-sync.mjs', ['workflow-sync.mjs','text/javascript']],
]);

function broadcast(event, data) {
  const message = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const client of clients) client.write(message);
}

let refreshTimer;
const watcher = watch(root, (_type, file) => {
  if (!file || ![...assets.values()].some(([name]) => name === file)) return;
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => broadcast('reload', {file}), 200);
});

async function run(name, input) {
  const result = await registry.run(name,input);
  if (result?.workflow && typeof result.id === 'string' && Number.isInteger(result.revision) && name !== 'get_task') {
    broadcast('task', {id:result.id,revision:result.revision,action:name});
  }
  return result;
}

const genericInput = {
  type:'object', required:['action'], additionalProperties:false,
  properties:{action:{type:'string'}, input:{type:'object'}},
};
const tools = [
  {name:'taskboard_catalog',description:'读取当前项目、看板地址和已加载的 Taskboard 操作及参数。操作目录实时更新。',inputSchema:{type:'object',properties:{action:{type:'string'}},additionalProperties:false}},
  {name:'taskboard_run',description:'执行 Taskboard 操作，例如读取任务、局部编辑逻辑链和保存续接记录。用 taskboard_catalog 获取操作参数。',inputSchema:genericInput},
];
function output(data, isError = false) {
  return {content:[{type:'text', text:JSON.stringify(data)}],structuredContent:data,isError};
}
function errorResult(error) {
  return {error:error.status ? error.message : 'Taskboard 操作失败。', status:error.status || 500};
}
function mcpServer() {
  const server = new Server({name:'codex-taskboard',version:'0.1.0'}, {capabilities:{tools:{}}});
  server.setRequestHandler(ListToolsRequestSchema, () => ({tools}));
  server.setRequestHandler(CallToolRequestSchema, async ({params:{name,arguments:args = {}}}) => {
    try {
      if (name === 'taskboard_catalog') {
        const catalog = await registry.catalog();
        if (args.action) catalog.actions = catalog.actions.filter(item => item.name === args.action);
        return output({project:basename(project), board:origin, ...catalog});
      }
      if (name !== 'taskboard_run' || typeof args.action !== 'string') throw Object.assign(new Error('请指定有效的操作。'),{status:400});
      return output({result:await run(args.action,args.input ?? {})});
    } catch (error) {
      if (!error.status) console.error(error);
      return output(errorResult(error),true);
    }
  });
  return server;
}
function send(response,status,data) {
  response.writeHead(status, {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
  response.end(JSON.stringify(data));
}
async function inputBody(request) {
  if (request.headers['content-type']?.split(';',1)[0] !== 'application/json') {
    throw Object.assign(new Error('请求须使用 application/json。'),{status:415});
  }
  let size = 0;
  const limit = 1024 * 1024;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size <= limit) chunks.push(chunk);
  }
  if (size > limit) throw Object.assign(new Error('请求超出 1 MiB。'),{status:413});
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw Object.assign(new Error('JSON 格式无效。'),{status:400}); }
}

const listener = createServer(async (request,response) => {
  try {
    if (request.headers.host !== `127.0.0.1:${port}` || (request.headers.origin && request.headers.origin !== origin)) {
      return send(response,403,{error:'仅接受本机看板来源。'});
    }
    const path = new URL(request.url,origin).pathname;
    if (path === '/mcp') {
      if (request.method !== 'POST') {
        response.setHeader('Allow','POST');
        return send(response,405,{jsonrpc:'2.0',error:{code:-32000,message:'Method not allowed'},id:null});
      }
      const body = await inputBody(request);
      const server = mcpServer();
      const transport = new StreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
      response.once('close', () => void server.close());
      await server.connect(transport);
      await transport.handleRequest(request,response,body);
      return;
    }
    if (path === '/api/run' && request.method === 'POST') {
      const {action,input} = await inputBody(request);
      return send(response,200,{result:await run(action,input ?? {})});
    }
    if (path === '/api/health' && request.method === 'GET') {
      const { generation, digest, reloadError } = await registry.catalog();
      return send(response,200,{ok:!reloadError,project:basename(project),generation,digest,reloadError});
    }
    if (path === '/api/events' && request.method === 'GET') {
      response.writeHead(200, {'Content-Type':'text/event-stream','Cache-Control':'no-cache',Connection:'keep-alive'});
      response.write('event: ready\ndata: {}\n\n');
      const keepAlive = setInterval(() => response.write(': heartbeat\n\n'), 25000);
      clients.add(response);
      response.on('close', () => {clients.delete(response); clearInterval(keepAlive);});
      return;
    }
    if (!assets.has(path) || !['GET','HEAD'].includes(request.method)) return send(response,404,{error:'找不到页面。'});
    const [name, mime] = assets.get(path);
    const body = await readFile(resolve(root,name));
    response.writeHead(200,{'Content-Type':`${mime}; charset=utf-8`,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
    response.end(request.method === 'HEAD' ? undefined : body);
  } catch (error) {
    if (!error.status) console.error(error);
    if (!response.headersSent) send(response,error.status || 500,errorResult(error));
    else response.end();
  }
});
listener.on('error', error => { console.error(error.message); watcher.close(); process.exitCode = 1; });
listener.listen(port,'127.0.0.1', () => console.log(`Codex Taskboard • ${origin} • ${project}`));
