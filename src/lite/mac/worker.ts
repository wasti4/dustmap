import { MacIndex } from './index';
import { readQueries } from '../../engine/queries';

let index: MacIndex;
let last = 0;
const queries: Record<string, (args: never) => unknown> = readQueries(() => index.state);

// Pull one block at a time so WebKit cannot queue an entire drive in memory.
onmessage = ({ data }) => {
  if (data.method) {
    const { method, id, params } = data;
    try {
      if (!Object.hasOwn(queries, method)) throw new Error();
      postMessage({ id, result: queries[method](params as never) });
    } catch { postMessage({ id, error: 'query-failed' }); }
    return;
  }
  if (data.scope) index = new MacIndex(data.scanId, data.scope);
  else if (data.block) {
    const raw = atob(data.block);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    index.append(bytes);
    if (Date.now() - last >= 100) {
      last = Date.now();
      postMessage({ type: 'progress', data: index.progress() });
    }
  } else {
    postMessage({ type: 'done', data: index.finish() });
    return;
  }
  postMessage({ read: true });
};
