import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import Ajv from 'ajv';

export function createRegistry(directory, root) {
  const validator = new Ajv({ allErrors:true });
  let active = new Map();
  let generation = 0;
  let digest = '';
  let checkedDigest = '';
  let error = null;
  let queue = Promise.resolve();

  function serialize(handle) {
    const result = queue.then(handle);
    queue = result.catch(() => {});
    return result;
  }
  async function reload() {
    try {
      const files = (await readdir(directory)).filter(file => /^[a-z][a-z0-9-]*\.mjs$/.test(file)).sort();
      const sources = await Promise.all(files.map(async file => ({file, content:await readFile(join(directory,file))})));
      const nextDigest = createHash('sha256').update(JSON.stringify(sources.map(({file, content}) => [file, content.toString('base64')]))).digest('hex');
      if (nextDigest === checkedDigest) return;
      checkedDigest = nextDigest;
      const next = new Map();
      for (const {file, content} of sources) {
        const url = pathToFileURL(join(directory,file));
        url.searchParams.set('v', createHash('sha256').update(content).digest('hex') + '-' + nextDigest);
        const { default: commands } = await import(url.href);
        for (const [name, definition] of Object.entries(commands)) {
          if (!/^[a-z][a-z0-9_]*$/.test(name) || next.has(name) || typeof definition.description !== 'string' || typeof definition.run !== 'function' || definition.schema?.type !== 'object') {
            throw new Error(`无效或重复的操作 ${name}`);
          }
          const validate = validator.compile(definition.schema);
          next.set(name, {...definition, validate});
        }
      }
      if (!next.size) throw new Error('操作目录为空。');
      active = next;
      digest = nextDigest;
      generation++;
      error = null;
    } catch (failure) {
      error = failure.message;
      if (!active.size) throw failure;
    }
  }
  return {
    catalog: () => serialize(async () => {
      await reload();
      return {generation,digest,reloadError:error,actions:[...active].map(([name,{description,schema}]) => ({name,description,schema}))};
    }),
    run: (name, input) => serialize(async () => {
      await reload();
      const target = active.get(name);
      if (!target) throw Object.assign(new Error(`找不到操作 ${name}`), {status:404});
      if (!target.validate(input)) throw Object.assign(new Error(validator.errorsText(target.validate.errors)), {status:400});
      return target.run({root}, input);
    }),
  };
}
