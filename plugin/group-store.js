// The host's private data directory survives plugin updates. Each batch has
// its own file; saving a receipt never rewrites the user's plugin settings.
function createGroupStore(host) {
  const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
  const queue = new Map();
  function file(kind, id) {
    if (!['batches', 'directories'].includes(kind) || !uuid.test(id)) throw Error('群聊记录标识无效。');
    return 'groups/' + kind + '/' + id.toLowerCase() + '.json';
  }
  async function request(args) {
    const result = await host.fs({ root: 'data', ...args });
    if (!result?.ok) {
      if (['read','list'].includes(args.op) && result?.errorCode === 'NOT_FOUND') return null;
      throw Object.assign(new Error('Cindy 未能访问本机群聊目录和派单记录。'), {
        code: 'MULTICA_GROUP_STORAGE'
      });
    }
    return result;
  }
  async function read(kind, id) {
    const result = await request({ op: 'read', path: file(kind, id) });
    return result ? JSON.parse(result.content) : null;
  }
  function write(kind, id, value) {
    const path = file(kind, id),
      content = JSON.stringify(value);
    const prior = queue.get(path) || Promise.resolve();
    const next = prior.catch(() => {}).then(() => request({ op: 'write', path, content }));
    queue.set(path, next);
    return next.finally(() => {
      if (queue.get(path) === next) queue.delete(path);
    });
  }
  async function loadBatches() {
    const index = await request({ op: 'list', path: 'groups/batches' });
    if (!index) return [];
    if (index.truncated) throw Error('本机群聊派单记录清单不完整，无法核对已有承接。');
    const records = [];
    for (const entry of index.entries) {
      const match = /^groups\/batches\/([a-f0-9-]+)\.json$/i.exec(entry.path);
      if (!match) continue;
      const row = await read('batches', match[1]);
      if (!row || row.id !== match[1]) throw Error('本机群聊派单记录无法校验。');
      records.push(row);
    }
    return records;
  }
  return { read, write, loadBatches };
}

if (typeof module !== 'undefined') module.exports = { createGroupStore };
