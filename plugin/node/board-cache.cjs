const { stat } = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { currentProfile, MulticaError } = require('./multica.cjs');

// Check the selected CLI profile's file identity, never its contents. Logout,
// re-login and config replacement must not reuse snapshots from the old owner.
async function profileRevision() {
  if (process.env.MULTICA_TOKEN || process.env.MULTICA_SERVER_URL || process.env.MULTICA_HOME) return null;
  const profile = currentProfile();
  if (!profile) return null;
  const dir = path.join(os.homedir(), '.multica', 'profiles', profile);
  try {
    const stamp = async file => {
      const s = await stat(path.join(dir,file), {bigint:true});
      return s.isFile() ? [s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join('/') : null;
    };
    const [config, account] = await Promise.all([stamp('config.json'), stamp('.desktop-user-id').catch(() => null)]);
    return config && account ? profile + ':' + config + ':' + account : null;
  } catch { return null; }
}

function createBoardCache(revision = profileRevision, clock = Date.now, capacity = 100) {
  const entries = new Map();
  function clear() { entries.clear(); }
  async function read(key, ttl, load, fresh = false, retain = () => true) {
    const owner = await revision();
    if (!owner) return load();
    key = JSON.stringify([owner,key]);
    const entry = entries.get(key);
    if (entry?.owner === owner && (entry.loading ? !fresh || entry.fresh : !fresh && entry.until > clock())) {
      entries.delete(key);
      entries.set(key,entry);
      return entry.value;
    }
    const next = { owner, loading: true, fresh, until: 0 };
    next.value = Promise.resolve().then(load).then(async result => {
      if (await revision() !== owner || entries.get(key)!==next) throw new MulticaError('MULTICA_ACCOUNT_CHANGED', '账号或配置已变化，请刷新看板。');
      next.loading = false;
      next.until = clock() + ttl;
      if (!retain(result)) entries.delete(key);
      return result;
    }).catch(error => {
      if (entries.get(key) === next) entries.delete(key);
      throw error;
    });
    entries.delete(key);
    entries.set(key, next);
    if (entries.size > capacity) entries.delete(entries.keys().next().value);
    return next.value;
  }
  return { read, clear };
}

module.exports = { createBoardCache, profileRevision };
