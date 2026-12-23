// Read-only picker. Re-derive scope on every request, including
// immediately before insertion. Never pass profile names or account IDs to UI.
const { createHash } = require('node:crypto');
const { selection, currentProfile, withCliContext, command, operations, readIssue, referenceHash, statusDirectory, validateCategory, UUID } = require('./multica.cjs');
const { dispatchAccount } = require('./dispatch.cjs');
const { profileRevision } = require('./board-cache.cjs');

const key = (...values) => createHash('sha256').update(JSON.stringify(values)).digest('hex');
const label = value => String(value || '').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,' ').slice(0,120);
const validIssue = value => typeof value==='string' && /^[a-z][a-z0-9]{0,31}-[0-9]{1,12}$/i.test(value);
const workspaceCache = new Map();
const workspaceTtlMs = 30000;
const resultCache = new Map();
const resultFlights = new Map();
const listTtlMs = 30000;
const searchTtlMs = 5000;
function touch(cache,id,value,max) {
  cache.delete(id);
  cache.set(id,value);
  while(cache.size>max)cache.delete(cache.keys().next().value);
}
async function cachedWorkspaces(profile, owner, stamp, fresh) {
  if (!stamp) return command(['workspace','list']);
  const key = JSON.stringify([profile,owner,stamp]);
  const now = Date.now();
  const hit = workspaceCache.get(key);
  if (hit && (hit.loading ? !fresh || hit.fresh : !fresh && hit.until>now)) {
    touch(workspaceCache,key,hit,8);
    return hit.value;
  }
  const next = {loading:true,until:0,fresh};
  next.value = Promise.resolve().then(() => command(['workspace','list']))
    .then(rows => {
      check(workspaceCache.get(key)===next && Array.isArray(rows));
      next.loading=false; next.until=Date.now()+workspaceTtlMs;
      return rows.map(({id,name,slug})=>({id,name,slug}));
    }).catch(error => { if(workspaceCache.get(key)===next)workspaceCache.delete(key); throw error; });
  touch(workspaceCache,key,next,8);
  return next.value;
}
function check(condition) { if (!condition) throw Error('Invalid or stale reference'); }
function cachedResult(cacheKey, ttl, read, fresh) {
  const now = Date.now();
  const hit = resultCache.get(cacheKey);
  if (!fresh && hit && hit.until > now) {
    touch(resultCache,cacheKey,hit,64);
    return Promise.resolve({...hit.value,cached:true});
  }
  const flight = resultFlights.get(cacheKey);
  if (flight && (!fresh || flight.fresh)) return flight;
  resultCache.delete(cacheKey);
  const next = Promise.resolve().then(read).then(value => {
    if(resultFlights.get(cacheKey)!==next)throw Error('Superseded');
    touch(resultCache,cacheKey,{value,until:Date.now()+ttl},64);
    return value;
  }).catch(error => {
    if(resultFlights.get(cacheKey)===next)resultCache.delete(cacheKey);
    throw error;
  }).finally(() => {if(resultFlights.get(cacheKey)===next)resultFlights.delete(cacheKey);});
  next.fresh=fresh;
  resultFlights.set(cacheKey, next);
  return next;
}

module.exports = async function referencePicker(input) {
  const { instance, space, query='', selected, scope='assigned', category, offset=0, fresh=false, readPartition='', sessionKey='' } = input;
  check(Object.keys(input).every(k=>['instance','space','query','selected','scope','category','offset','fresh','sessionKey','readPartition'].includes(k)));
  check(typeof readPartition==='string'&&/^[a-f0-9]{64}$/.test(readPartition));
  check(typeof fresh==='boolean' && typeof sessionKey==='string' && (!sessionKey || /^[a-f0-9]{64}$/.test(sessionKey)));
  check(['assigned','created','team','all'].includes(scope));
  for (const k of [instance,space,selected]) check(k===undefined || (typeof k==='string' && /^[a-f0-9]{64}$/.test(k)));
  check(typeof query==='string' && query.length<=100 && !/[\p{Cc}\p{Cf}]/u.test(query));
  check(Number.isSafeInteger(offset) && offset>=0);
  const requestedCategory=category===undefined?undefined:validateCategory(category);
  check(!space || instance);
  check(!selected || (space && validIssue(query)));

  const { choices } = selection();
  const profiles = choices.length ? choices : [currentProfile()];
  const instances = profiles.map((profile,i)=>({id:key('instance',profile),label:'实例 '+(i+1)}));
  if (instances.length>1 && !instance) return {instances,spaces:[],items:[]};
  const index = instance ? instances.findIndex(i=>i.id===instance) : 0;
  if(index<0){ if(selected) check(false); return {instances,spaces:[],items:[],stale:'instance'}; }
  const profile = profiles[index];
  return withCliContext(async()=>{
    if (currentProfile()!==profile) return {instances,spaces:[],items:[],stale:'instance'};
    const owner = await dispatchAccount();
    const stamp = await profileRevision();
    const rows = await cachedWorkspaces(profile,owner,stamp,fresh||!!selected);
    check(Array.isArray(rows) && UUID.test(owner));
    const spaces = rows.map(w=>{
      check(UUID.test(w.id));
      const slug = w.slug;
      const unique = typeof slug==='string' && /^[a-z0-9][a-z0-9_-]{0,62}$/i.test(slug) &&
        rows.filter(other=>[other.slug,other.name].some(v=>String(v??'').trim().toLowerCase()===slug.toLowerCase())).length===1;
      return {id:key(profile,owner,stamp,w.id,slug),label:label(w.name)+' · '+label(slug),disabled:!unique};
    });
    const pos = space ? spaces.findIndex(w=>w.id===space) : spaces.length===1 && !spaces[0].disabled ? 0 : -1;
    const result = {instances,instance:instances[index].id,spaces,items:[]};
    if(space && (pos<0 || spaces[pos].disabled)) { if(selected) check(false); result.stale='space'; return result; }
    if (pos>=0) {
      const workspaceId = rows[pos].id.toLowerCase();
      result.space = spaces[pos].id;
      const term = query.trim();
      const normalizedTerm = term.normalize();
      const partition=key('picker-v1',readPartition,stamp,owner,sessionKey,instances[index].id,result.space,scope,requestedCategory||'',normalizedTerm);
      const resultKey=partition+':'+offset;
      const ttl = term ? searchTtlMs : listTtlMs;
      const load=async()=>{
        if(fresh && offset===0){
          for(const cache of [resultCache,resultFlights])for(const id of cache.keys())if(id.startsWith(partition+':')&&id!==resultKey)cache.delete(id);
          require('./multica.cjs').clearStatusCache?.(workspaceId);
        }
        let more=false;
        let issues;
        let serverNextOffset=null;
        if(validIssue(term)) issues=[await readIssue(term,workspaceId)];
        else if(term) issues=(await operations.search_issues({workspaceId,query:term,category:requestedCategory,includeClosed:true,limit:20})).issues;
        else { const page=await operations.list_issues({workspaceId,category:requestedCategory,limit:20,offset});
          issues=Array.isArray(page?.issues)?page.issues:[];
          serverNextOffset=page?.nextOffset;
          more=serverNextOffset===null ? false : Number.isSafeInteger(serverNextOffset) && serverNextOffset>offset;
        }
        let directory=[];
        let directoryAvailable=true;
        try { directory=await statusDirectory(workspaceId); } catch { directoryAvailable=false; }
        const categories=new Map();
        for (const row of directory) if (row.category) categories.set(row.category.toLowerCase(),{id:row.category,label:row.category});
        for (const row of issues || []) {
          const value=row?.statusCategory || row?.status_category || row?.category || row?.status?.category;
          if (typeof value==='string' && value) categories.set(value.toLowerCase(),{id:value,label:value});
        }
        return {more,nextOffset:more ? serverNextOffset : null,issues,categories:[...categories.values()],directoryAvailable};
      };
      let fetched;
      // Only derive a persistent index after a live account check. A transport
      // failure may show a count, never a cached route or ownership projection.
      if(stamp && !term && offset===0) result.cacheIndex=partition;
      try {
        fetched=selected||!stamp?await load():await cachedResult(resultKey,ttl,load,fresh);
      } catch(error) {
        if(!result.cacheIndex || error.code!=='MULTICA_CLI_FAILED')throw error;
        if (await dispatchAccount()!==owner || await profileRevision()!==stamp)
          return {instances,spaces:[],items:[],stale:'instance'};
        return {...result,offline:true};
      }
      if(fetched.cached)result.cached=true;
      const {more,nextOffset,issues,categories,directoryAvailable}=fetched;
      const identity = (id,type,legacy) => (id === owner && (!type || type === 'member')) || legacy === 'member/'+owner;
      const inScope = row => {
        if (!row || scope === 'team' || scope === 'all') return Boolean(row);
        if (scope === 'assigned') return identity(row.assignee_id,row.assignee_type,row.assignee);
        return identity(row.creator_id,row.creator_type,row.creator);
      };
      result.scope = scope;
      result.category = requestedCategory || '';
      result.categories = categories;
      result.statusDirectoryAvailable = directoryAvailable;
      result.more = more;
      result.nextOffset = nextOffset;
      result.items = issues.filter(row=>{
        const value=row?.statusCategory || row?.status_category || row?.category || row?.status?.category;
        return validIssue(row?.identifier) && inScope(row) &&
          (requestedCategory===undefined || String(value||'').toLowerCase()===requestedCategory.toLowerCase());
      }).map(row=>{
        const rawStatus = row?.status && typeof row.status === 'object' ? row.status : null;
        const status = typeof row?.status === 'string' ? row.status : rawStatus?.key;
        const statusName = row?.statusName || row?.status_name || rawStatus?.name || status;
        const statusCategory = row?.statusCategory || row?.status_category || rawStatus?.category || null;
        return {
        id:key(result.space,row.id,row.identifier),identifier:row.identifier,title:label(row.title),
        status, statusName:label(statusName), statusCategory, statusColor:row.statusColor || row.status_color || rawStatus?.color || null,
        statusDirectoryAvailable:row.statusDirectoryAvailable !== false,
        referenceHash:referenceHash(workspaceId,row.id,row.identifier),
        workspaceHash:key('workspace',profile,owner,stamp,workspaceId),
        scopeHash:key('ownership',profile,owner,workspaceId,row.id),
        issueHash:key('issue',workspaceId,row.id),
        revisionHash:key('profile-revision',stamp),
        pageOffset:offset,
        text:'[Multica · '+rows[pos].slug+' · '+row.identifier+'] · ref:'+referenceHash(workspaceId,row.id,row.identifier)
        };
      });
      if (selected) check(result.items.length===1 && result.items[0].id===selected);
    }
    if (await dispatchAccount()!==owner || await profileRevision()!==stamp)
      return {instances,spaces:[],items:[],stale:'instance'};
    return result;
  },profile);
};

module.exports.invalidate=()=>{
  workspaceCache.clear();resultCache.clear();resultFlights.clear();
};
