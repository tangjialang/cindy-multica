// The only path from issue/comment/attachment text to the panel DOM.
const IssueReader = (() => {
  const parser = new marked.Marked({gfm:true, breaks:true, extensions:[{
    name:'multicaFile', level:'inline', start:src=>src.indexOf('!file['),
    tokenizer(src) {
      if (!src.startsWith('!file[')) return;
      const link=this.lexer.tokenizer.link(src.slice(5));
      if (link?.type==='link') return {...link,raw:'!file'+link.raw};
    }
  }]});
  const tags='p br hr div span section article header footer main figure figcaption h1 h2 h3 h4 h5 h6 strong b i em del s u mark small sub sup kbd abbr ul ol li dl dt dd table thead tbody tfoot tr th td caption blockquote code pre a img input details summary'.split(' ');
  function node(tag,cls,text) {
    const el=document.createElement(tag);
    if (cls) el.className=cls;
    if (text) el.textContent=text;
    return el;
  }
  function safeUrl(raw) {
    if (!/^https?:\/\//i.test(raw) || /[\x00-\x1f\\]/.test(raw)) return;
    try {const url=new URL(raw); if (!url.username && !url.password) return url.href;} catch {}
  }
  function attachmentPath(raw) {
    if (typeof raw!=='string' || raw.length>2048 || /[\x00-\x1f\\]/.test(raw)) return;
    try {
      const url=new URL(raw,'https://panel.invalid');
      if (url.username || url.password) return;
      const match=url.pathname.match(/(?:^|\/)api\/(?:v\d+\/)?attachments\/([a-f\d-]{36})(?:\/download)?\/?$/i);
      return match && '/api/attachments/'+match[1].toLowerCase();
    } catch {}
  }
  function external(url,label) {
    const a=node('a','',label); a.href=url;
    a.rel='noopener noreferrer'; a.referrerPolicy='no-referrer'; a.title=url;
    return a;
  }
  function attachmentId(raw) {
    return attachmentPath(raw)?.slice('/api/attachments/'.length);
  }
  function attachmentName(raw) {
    if (typeof raw!=='string' || raw.length>512 || /[\x00-\x1f\\]/.test(raw) || /^[a-z][a-z\d+.-]*:/i.test(raw) || raw.startsWith('//')) return;
    try {
      const value=decodeURIComponent(raw.split(/[?#]/,1)[0]).replaceAll('\\','/');
      const name=value.split('/').filter(Boolean).pop();
      return name && !/[<>:"|?*]/.test(name) ? name.normalize('NFC').toLowerCase() : undefined;
    } catch { return; }
  }
  // Mentions are inert text. Never attach an href, action or notification.
  function highlightMentions(body, labels) {
    const walker=document.createTreeWalker(body,NodeFilter.SHOW_TEXT);
    const leaves=[];
    while(walker.nextNode()) {
      const leaf=walker.currentNode;
      if (leaf.data.includes('@') && !leaf.parentElement?.closest('pre,code,kbd,a,button,.reader-mention')) leaves.push(leaf);
    }
    for(const leaf of leaves) {
      const text=leaf.data, out=document.createDocumentFragment();
      let offset=0;
      for(const match of text.matchAll(/\[@\s+[^\]\n]{1,240}\]|@/g)) {
        const at=match.index;
        if(at<offset)continue;
        let end=at+match[0].length, label;
        if (match[0][0]==='[') {
          const attrs=match[0];
          if (/\bid="[\w-]{1,64}"/.test(attrs)) label=attrs.match(/\blabel="([^"<>\n]{1,64})"/)?.[1];
        } else {
          if(at && !/[\s，。、（【「『：；！？“‘(\[,:;!?]/u.test(text[at-1]))continue;
          const tail=text.slice(end);
          // Prefer the longest directory match when Chinese prose follows without a space.
          label=labels.find(name=>tail.startsWith(name) && !/[\w.-]/.test(tail[name.length]||''));
          if (!label) label=tail.match(/^(?:[A-Za-z][\w-]{0,31}|[\p{Script=Han}]{2,5})(?=$|[\s，。、：；！？）】,.!?;:)]|(?<=[\w-])\p{Script=Han})/u)?.[0];
          if(label)end+=label.length;
          if (/^(?:[.@/][\w-])/.test(text.slice(end)))continue;
        }
        if(!label)continue;
        out.append(text.slice(offset,at),node('strong','reader-mention','@'+label));
        offset=end;
      }
      if(offset){out.append(text.slice(offset));leaf.replaceWith(out);}
    }
  }
  function formatted(text,kind,reference,aliases=new Map(),mentionNames,unresolved) {
    const body=node('div','document-text');
    if (kind==='text') {body.append(node('pre','plain-text',text));return body;}
    try {
      // The HTML template is inert. Strip all network-bearing attributes before
      // importing anything into the active document, including during sanitization.
      const template=node('template');
      template.innerHTML=kind==='html' ? text : parser.parse(text);
      // DOMPurify removes non-HTTP schemes. Mark only the expected mention syntax before sanitizing.
      if(mentionNames)for (const a of template.content.querySelectorAll('a[href]')) {
        if (!a.closest('pre,code,kbd') && /^mention:\/\/(?:member|agent|squad|all)\/[\w-]{1,64}$/i.test(a.getAttribute('href')) && /^@[^@<>\n]{1,64}$/.test(a.textContent)) {
          const label=node('strong','',a.textContent);label.setAttribute('data-source','mention');a.replaceWith(label);
        }
      }
      for (const img of template.content.querySelectorAll('img')) {
        img.setAttribute('data-source',img.getAttribute('src')||'');
      }
      for (const el of template.content.querySelectorAll('*')) {
        for (const attr of [...el.attributes]) {
          if (!['data-source','alt','href','checked','type','start','colspan','rowspan'].includes(attr.name)) el.removeAttributeNode(attr);
        }
      }
      const clean=DOMPurify.sanitize(template.content, {RETURN_DOM_FRAGMENT:true, ALLOWED_TAGS:tags,
        ALLOWED_ATTR:['alt','href','checked','type','start','colspan','rowspan','data-source'],
        ALLOW_DATA_ATTR:false, ALLOW_ARIA_ATTR:false, FORBID_CONTENTS:['script','style','svg','math','iframe','object','template','noscript','title','textarea']});
      for (const input of clean.querySelectorAll('input')) {
        if (input.type!=='checkbox') {input.remove();continue;}
        const check=node('input');check.type='checkbox';check.disabled=true;check.checked=input.hasAttribute('checked');
        input.replaceWith(check);
      }
      for (const el of clean.querySelectorAll('a,img')) {
        const image=el.localName==='img';
        const raw=el.getAttribute(image?'data-source':'href')||'';
        const label=(image ? el.alt : el.textContent) || (image?'图片':'链接');
        if (!image && el.querySelector('img')) {el.replaceWith(...el.childNodes);continue;}
        const url=safeUrl(raw), path=attachmentPath(raw), name=attachmentName(raw), id=attachmentId(raw) || (path && aliases.get(path)) || (url && aliases.get(url)) || (name && aliases.get(name));
        if (id) el.replaceWith(reference(id,label));
        else if (url) el.replaceWith(external(url,image?'外部图片 · '+label+' ↗':label));
        else if (name && unresolved) el.replaceWith(unresolved(name,label));
        else el.replaceWith(document.createTextNode(image?label+'（图片来源不可用）':label));
      }
      for (const table of clean.querySelectorAll('table')) {
        const wrap=node('div','table-scroll');wrap.tabIndex=0;table.replaceWith(wrap);wrap.append(table);
      }
      body.append(clean);
      if(mentionNames){
        for(const label of body.querySelectorAll('strong[data-source="mention"]')) {
          label.removeAttribute('data-source');label.className='reader-mention';
        }
        highlightMentions(body,mentionNames);
      }
    } catch {body.replaceChildren(node('pre','plain-text',text));}
    return body;
  }
  function mount(row,ws,names,current) {
    const mentionNames=[...new Set(Object.values(names).filter(n=>typeof n==='string' && n.length && n.length<=64 && !/[@\n]/.test(n)))].sort((a,b)=>b.length-a.length);
    const root=node('div','description');
    const route={workspaceId:ws.id,issueId:row.id,readId:crypto.randomUUID()};
    const original=safeUrl(ws.issuePrefix+encodeURIComponent(row.id));
    let active=true, dialog, observer, discussionSettled=false;
    const live=()=>active && current();
    const files=new Map();
    const deferred=new Map();
    const aliasesByName=new Map();
    const ambiguousAliases=new Set();
    function rememberAlias(name,file,commentId) {
      if (!name || !file || ambiguousAliases.has(name)) return;
      const prior=aliasesByName.get(name);
      if (prior && prior.file.id!==file.id) { aliasesByName.delete(name); ambiguousAliases.add(name); return; }
      aliasesByName.set(name,{file,commentId});
    }
    function canonicalNames(file) {
      return [...new Set([
        attachmentName(file?.name),
        attachmentName(file?.name?.split('/').pop()),
        attachmentName(file?.markdownUrl),
        attachmentPath(file?.markdownUrl)
      ].filter(Boolean))];
    }
    function pendingAttachment(name,label,id) {
      const box=node('span','reader-attachment-pending',label+'（正在关联附件…）');
      box.dataset.alias=name;
      const list=deferred.get(name)||[];list.push({box,label,id});deferred.set(name,list);
      return box;
    }
    function resolvePending(final=false) {
      for (const [name,items] of deferred) {
        const match=aliasesByName.get(name);
        let settled=false;
        for (const item of items) if (item.box.isConnected) {
          const byId=item.id && files.get(item.id);
          const ambiguous=!byId && ambiguousAliases.has(name);
          const related=byId || (match && files.get(match.file.id));
          if (!related && !ambiguous && !final) continue;
          settled=true;
          const replacement=related
            ? node('span','reader-repeat',(item.label||related.file.name)+'（已关联附件）')
            : fallback(ambiguous ? item.label+'（附件名称不唯一，无法安全关联）' : item.label+'（未找到此附件）');
          item.box.replaceWith(replacement);
        }
        if (settled && [...items].every(item=>!item.box.isConnected)) deferred.delete(name);
      }
    }
    function fallback(message) {
      const tip=node('span','reader-tip',message+' ');
      if (original) tip.append(external(original,'查看原工单 ↗'));
      else tip.append('请在 Multica 中打开 '+row.identifier);
      return tip;
    }
    function close() {
      const owner=dialog;
      if (!owner) return;
      owner.close();owner.remove();dialog=root.querySelector('dialog[open]');
    }
    function preview(title,content) {
      dialog=node('dialog','reader-dialog');dialog.setAttribute('aria-label',title);
      const bar=node('header','reader-bar'), back=node('button','more-action','关闭预览');
      back.onclick=close; bar.append(node('strong','',title),back);
      dialog.append(bar,content); root.append(dialog);
      dialog.oncancel=e=>{e.preventDefault();close();};
      dialog.onclick=e=>{if(e.target===dialog) close();};
      dialog.showModal();back.focus({preventScroll:true});
      return dialog;
    }
    const threads=new Map();
    const read=(file,commentId)=>BoardBridge.read('boardDocument',{...route,attachmentId:file.id,commentId,threadId:threads.get(commentId)});
    function failure(err) {
      if (err.code==='MULTICA_ACCOUNT_CHANGED') return fallback('账号已变化，请刷新看板。');
      if (err.code==='MULTICA_ATTACHMENT_TOO_LARGE') return fallback('附件超过预览大小。');
      return fallback('无法预览，请检查访问权限、文件格式或网络。');
    }
    const queue=[];
    const distance=box=>{const rect=box.getBoundingClientRect();return Math.max(0,-rect.bottom,rect.top-innerHeight);};
    let busy=0;
    function drain() {
      while (live() && busy<2 && queue.length) {
        queue.sort((a,b)=>distance(a)-distance(b));
        const box=queue.shift(),job=pending.get(box);
        if(!box.isConnected || !job)continue;
        observer.unobserve(box);pending.delete(box);busy++;
        job().finally(()=>{busy--;drain();});
      }
    }
    const pending=new WeakMap();
    const photos=new WeakMap();
    function gallery(start) {
      const scope=start.closest('dialog') || root;
      const slides=[...scope.querySelectorAll('.reader-photo')].filter(box=>box.closest('dialog')===start.closest('dialog'));
      const stage=node('div','image-scroll');
      const owner=preview('查看图片',stage);
      owner.classList.add('gallery');
      const title=owner.querySelector('strong');
      const tools=node('footer','gallery-tools');
      const counter=node('span','gallery-index');counter.setAttribute('aria-live','polite');
      const prev=node('button','','上一张'),next=node('button','','下一张'),zoom=node('button','','放大');
      tools.append(prev,counter,next,zoom);owner.append(tools);
      let index,large,drag,revision=0;
      stage.onpointerdown=e=>{
        if (e.pointerType!=='mouse'||e.button!==0||!large?.classList.contains('actual-size')) return;
        drag={x:e.clientX,y:e.clientY,left:stage.scrollLeft,top:stage.scrollTop};
        large.setPointerCapture(e.pointerId);
      };
      stage.onpointermove=e=>{
        if (!drag || !e.buttons) return;
        const dx=drag.x-e.clientX,dy=drag.y-e.clientY;
        if (Math.abs(dx)+Math.abs(dy)>4) drag.moved=true;
        if (drag.moved) stage.scrollTo(drag.left+dx,drag.top+dy);
      };
      stage.onpointercancel=()=>{drag=null;};
      function toggle(event) {
        const moved=drag?.moved;drag=null;
        if (moved && event?.target===large) return;
        if (!large) return;
        const rect=large.getBoundingClientRect();
        const x=event?.target===large ? (event.clientX-rect.left)/rect.width : .5;
        const y=event?.target===large ? (event.clientY-rect.top)/rect.height : .5;
        const expanded=large.classList.toggle('actual-size');
        zoom.textContent=expanded?'还原':'放大';
        stage.scrollTo(expanded?large.width*x-stage.clientWidth/2:0,expanded?large.height*y-stage.clientHeight/2:0);
      }
      async function show(i) {
        if (i<0 || i>=slides.length) return;
        const token=++revision;
        index=i;large=null;drag=null;
        const photo=photos.get(slides[i]);
        title.textContent=title.title=photo.label;
        owner.setAttribute('aria-label',photo.label);
        const focused=document.activeElement;
        prev.disabled=i===0;next.disabled=i===slides.length-1;
        if (focused===prev && prev.disabled) next.focus();
        if (focused===next && next.disabled) prev.focus();
        if (focused===zoom) owner.querySelector('.reader-bar button').focus();
        counter.textContent=(i+1)+' / '+slides.length;
        zoom.disabled=true;zoom.textContent='放大';
        stage.textContent='正在读取图片…';
        try {
          const img=await photo.load();
          if (!live() || dialog!==owner || revision!==token) return;
          large=img.cloneNode();large.draggable=false;large.className='full-image';large.onclick=toggle;
          stage.replaceChildren(large);stage.scrollTo(0,0);zoom.disabled=false;
        } catch(error) {
          if (dialog===owner && token===revision) stage.replaceChildren(failure(error));
        }
      }
      prev.onclick=()=>show(index-1);next.onclick=()=>show(index+1);zoom.onclick=toggle;
      owner.onkeydown=e=>{
        if (e.altKey || e.ctrlKey || e.metaKey) return;
        if (e.key==='ArrowLeft') show(index-1);
        else if (e.key==='ArrowRight') show(index+1);
        else if (e.key==='+' || e.key==='=' || e.key==='0' || e.key==='-') {
          if (large && large.classList.contains('actual-size')===(e.key==='0'||e.key==='-')) toggle();
        } else return;
        e.preventDefault();
      };
      show(slides.indexOf(start));
    }
    const scrollRoot=root.closest('#detail') || null;
    observer=new IntersectionObserver(entries=>{
      for (const entry of entries) if (pending.has(entry.target)) {
        const i=queue.indexOf(entry.target);
        if (!entry.isIntersecting && i>=0)queue.splice(i,1);
        else if(entry.isIntersecting && i<0)queue.push(entry.target);
      }
      drain();
    },{root:scrollRoot,rootMargin:'140px'});
    function enqueueVisible() {
      const bounds=(scrollRoot || document.documentElement).getBoundingClientRect();
      for (const box of root.querySelectorAll('.reader-photo')) {
        if (!pending.has(box)) continue;
        const rect=box.getBoundingClientRect();
        if (rect.bottom>=bounds.top-140 && rect.top<=bounds.bottom+140 && !queue.includes(box)) queue.push(box);
      }
      drain();
    }
    scrollRoot?.addEventListener('scroll',enqueueVisible,{passive:true});
    queueMicrotask(()=>{
      if (!live()) return;
      for (const box of root.querySelectorAll('.reader-photo')) observer.observe(box);
      enqueueVisible();
    });
    function photo(file,label,commentId) {
      if (!/^image\/(jpeg|png|gif|webp)$/.test(file.type)) return fallback(label+' · 暂不支持此图片格式。');
      if (file.bytes>524288) return fallback(label+' · 图片超过 512 KiB。');
      const box=node('span','reader-photo','正在读取图片…');
      let flight;
      async function decode() {
        const data=await read(file,commentId);
        if (!/^image\/(png|jpeg|webp|gif)$/.test(data.kind)) throw Error();
        const image=node('img');image.alt=label; image.src='data:'+data.kind+';base64,'+data.content;
        await image.decode();
        return image;
      }
      const load=()=>flight??=decode().catch(error=>{flight=null;throw error;});
      photos.set(box,{label,load});
      pending.set(box,async()=>{
        if (!box.isConnected) return;
        try {
          const image=await load();
          if (!live() || !box.isConnected) return;
          const button=node('button','zoom-photo');button.title='放大图片';button.setAttribute('aria-label','放大图片 · '+label);
          button.append(image);
          button.onclick=()=>gallery(box);
          box.replaceChildren(button,node('span','photo-caption',label+'  ·  点击放大'));
        } catch(err) {if (live()) {
          const retry=node('button','more-action','重试图片');
          retry.onclick=()=>{if(live())box.replaceWith(photo(file,label,commentId));};
          box.replaceChildren(failure(err),retry);
        }}
      });
      observer.observe(box);return box;
    }
    function card(file,commentId) {
      const ext=file.name.split('.').pop().toLowerCase();
      const supported=['md','markdown','html','htm','txt'].includes(ext);
      const button=node(supported && file.bytes<=131072?'button':'span','reader-file');
      button.append(node('span','format-badge',ext.length<=8?ext.toUpperCase():'文件'),node('strong','',file.name));
      if (!supported || file.bytes>131072) {
        button.append(fallback(supported?'超过 128 KiB':'请在 Multica 打开'));return button;
      }
      button.append(node('span','file-action','预览 ›'));
      button.onclick=async()=>{
        const area=node('div','reader-sheet','正在读取文档…');
        const owner=preview(file.name,area);
        try {
          const data=await read(file,commentId);
          if (!live() || owner!==dialog) return;
          const text=new TextDecoder('utf-8',{fatal:true}).decode(Uint8Array.from(atob(data.content),c=>c.charCodeAt(0)));
          area.replaceChildren(formatted(text,data.kind,(id,label)=>{
            const related=files.get(id);
            return related?.file.type.startsWith('image/') ? photo(related.file,label,related.commentId) : fallback(label);
          }));
        } catch(err) {if (live() && owner===dialog) area.replaceChildren(failure(err));}
      };
      return button;
    }
    function section(text,attachments=[],commentId) {
      const container=node('div','reader-section');
      const remaining=new Map(attachments.map(f=>[f.id,f]));
      for (const file of attachments) {
        files.set(file.id,{file,commentId});
        for (const name of canonicalNames(file)) rememberAlias(name,file,commentId);
      }
      function reference(id,label) {
        const file=remaining.get(id);
        if (!file) {
          if (!discussionSettled && !files.has(id)) return pendingAttachment(id,label,id);
          return files.has(id)?node('span','reader-repeat',label):fallback(label+' · 未找到此附件。');
        }
        remaining.delete(id);
        if (file.type.startsWith('image/')) return photo(file,label||file.name,commentId);
        return card(file,commentId);
      }
      const aliases=new Map();
      const ambiguous=new Set();
      const alias=(name,id)=>{
        if(!name || ambiguous.has(name))return;
        const prior=aliases.get(name);
        if(prior && prior!==id){aliases.delete(name);ambiguous.add(name);return;}
        aliases.set(name,id);
      };
      for(const file of attachments){
        for (const name of canonicalNames(file)) alias(name,file.id);
      }
      container.append(formatted(text,'markdown',reference,aliases,mentionNames,pendingAttachment));
      // A comment may be the owner of a filename referenced by the issue body.
      // Resolve the already-rendered placeholder immediately after indexing its
      // attachments, without issuing another discussion or download request.
      resolvePending(false);
      if (remaining.size) {
        container.append(node('h4','reader-label','附件 · '+remaining.size));
        for (const file of remaining.values()) container.append(reference(file.id,file.name));
      }
      return container;
    }
    root.append(section(row.description || '暂无描述。',row.attachments));
    if (row.descriptionTruncated) root.append(fallback('描述较长，已显示部分内容。'));
    const discussion=node('section','reader-discussion');
    root.append(discussion);
    const stop=mountDiscussion({container:discussion,route,live,fallback,threads,onUpdate(settled){discussionSettled ||= settled===true;resolvePending(settled===true);},onFailure(){discussionSettled=true;resolvePending(true);},render(c){
        const item=node('article','reader-comment');
        const meta=node('header','comment-byline');
        const kind=c.authorType;
        const author=c.author && ['member','agent'].includes(kind) && c.author.startsWith(kind+'/') && Object.hasOwn(names,c.author) ? names[c.author] : '';
        const fallbackName={member:'未署名成员',agent:'未署名代理',system:'系统'}[kind] || '作者未知';
        meta.append(node('strong','comment-name',author || fallbackName));
        if(author && kind==='agent')meta.append(node('span','comment-kind','代理'));
        const date=new Date(c.created);
        if(c.created && Number.isFinite(date.valueOf())) {
          const time=node('time','',date.toLocaleString('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}));
          time.dateTime=date.toISOString();meta.append(time);
        }
        item.tabIndex=0;
        item.setAttribute('aria-label',(author || fallbackName)+'的评论');
        item.append(meta,section(c.content,c.attachments,c.id));
        return item;
    }});
    return {root,dispose(){active=false;stop();scrollRoot?.removeEventListener('scroll',enqueueVisible);observer.disconnect();queue.length=0;while(dialog) close();}};
  }
  return {mount};
})();
