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
  function external(url,label) {
    const a=node('a','',label); a.href=url;
    a.rel='noopener noreferrer'; a.referrerPolicy='no-referrer'; a.title=url;
    return a;
  }
  function attachmentId(raw) {
    if (!raw || !(raw.startsWith('/api/') || safeUrl(raw))) return;
    return new URL(raw,'https://panel.invalid').pathname.match(/^\/api\/attachments\/([a-f\d-]{36})(?:\/download)?\/?$/i)?.[1].toLowerCase();
  }
  function formatted(text,kind,reference,aliases=new Map()) {
    const body=node('div','document-text');
    if (kind==='text') {body.append(node('pre','plain-text',text));return body;}
    try {
      // The HTML template is inert. Strip all network-bearing attributes before
      // importing anything into the active document, including during sanitization.
      const template=node('template');
      template.innerHTML=kind==='html' ? text : parser.parse(text);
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
        const url=safeUrl(raw), id=attachmentId(raw) || (url && aliases.get(url));
        if (id) el.replaceWith(reference(id,label));
        else if (url) el.replaceWith(external(url,image?'外部图片 · '+label+' ↗':label));
        else el.replaceWith(document.createTextNode(image?label+'（图片来源不可用）':label));
      }
      for (const table of clean.querySelectorAll('table')) {
        const wrap=node('div','table-scroll');wrap.tabIndex=0;table.replaceWith(wrap);wrap.append(table);
      }
      body.append(clean);
    } catch {body.replaceChildren(node('pre','plain-text',text));}
    return body;
  }
  function mount(row,ws,names,current) {
    const root=node('div','description');
    const route={workspaceId:ws.id,issueId:row.id};
    const original=safeUrl(ws.issuePrefix+encodeURIComponent(row.id));
    let active=true, dialog, observer;
    const live=()=>active && current();
    const files=new Map();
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
      dialog.showModal();back.focus();
      return dialog;
    }
    const read=(file,commentId)=>BoardBridge.read('boardDocument',{...route,attachmentId:file.id,commentId});
    function failure(err) {
      if (err.code==='MULTICA_ACCOUNT_CHANGED') return fallback('账号已变化，请刷新看板。');
      if (err.code==='MULTICA_ATTACHMENT_TOO_LARGE') return fallback('附件超过预览大小。');
      return fallback('无法预览，请检查访问权限、文件格式或网络。');
    }
    const queue=[];
    let busy=0;
    function drain() {
      while (live() && busy<2 && queue.length) {
        const job=queue.shift();busy++;
        job().finally(()=>{busy--;drain();});
      }
    }
    const pending=new WeakMap();
    observer=new IntersectionObserver(entries=>{
      for (const entry of entries) if (entry.isIntersecting && pending.has(entry.target)) {
        observer.unobserve(entry.target);queue.push(pending.get(entry.target));pending.delete(entry.target);
      }
      drain();
    },{rootMargin:'350px'});
    function photo(file,label,commentId) {
      if (!/^image\/(jpeg|png|gif|webp)$/.test(file.type)) return fallback(label+' · 暂不支持此图片格式。');
      if (file.bytes>524288) return fallback(label+' · 图片超过 512 KiB。');
      const box=node('span','reader-photo','正在读取图片…');
      pending.set(box,async()=>{
        if (!box.isConnected) return;
        try {
          const data=await read(file,commentId);
          if (!live() || !box.isConnected) return;
          if (!/^image\/(png|jpeg|webp|gif)$/.test(data.kind)) throw Error();
          const image=node('img');image.alt=label; image.src='data:'+data.kind+';base64,'+data.content;
          await image.decode();
          if (!live() || !box.isConnected) return;
          const button=node('button','zoom-photo');button.title='放大图片';button.setAttribute('aria-label','放大图片 · '+label);
          button.append(image);
          button.onclick=()=>{
            const large=image.cloneNode();large.className='full-image';
            large.onclick=()=>large.classList.toggle('actual-size');
            const wrap=node('div','image-scroll');wrap.append(large);preview(label,wrap);
          };
          box.replaceChildren(button,node('span','photo-caption',label+'  ·  点击放大'));
        } catch(err) {if (live()) box.replaceChildren(failure(err));}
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
      for (const file of attachments) files.set(file.id,{file,commentId});
      function reference(id,label) {
        const file=remaining.get(id);
        if (!file) return files.has(id)?node('span','reader-repeat',label):fallback(label+' · 未找到此附件。');
        remaining.delete(id);
        if (file.type.startsWith('image/')) return photo(file,label||file.name,commentId);
        return card(file,commentId);
      }
      const aliases=new Map(attachments.filter(f=>f.markdownUrl).map(f=>[f.markdownUrl,f.id]));
      container.append(formatted(text,'markdown',reference,aliases));
      if (remaining.size) {
        container.append(node('h4','reader-label','附件 · '+remaining.size));
        for (const file of remaining.values()) container.append(reference(file.id,file.name));
      }
      return container;
    }
    root.append(section(row.description || '暂无描述。',row.attachments));
    if (row.descriptionTruncated) root.append(fallback('描述较长，已显示部分内容。'));
    const discussion=node('section','reader-discussion');
    const heading=node('h3','','评论');
    discussion.append(heading,node('p','muted','正在读取评论…'));root.append(discussion);
    BoardBridge.read('boardDiscussion',route).then(({comments,truncated})=>{
      if (!live()) return;
      discussion.replaceChildren(heading);
      if (!comments.length) discussion.append(node('p','muted','暂无评论'));
      for (const c of comments) {
        const item=node('article','reader-comment');
        const meta=node('header');meta.append(node('strong','',names[c.author]||'评论者'),node('time','',c.created?new Date(c.created).toLocaleString('zh-CN'):''));
        item.append(meta,section(c.content,c.attachments,c.id));
        if (c.replies || c.truncated) item.append(fallback(c.replies?c.replies+' 条回复':'评论已截断。'));
        discussion.append(item);
      }
      if (truncated) discussion.append(fallback('仅显示部分评论。'));
    }).catch(()=>{if (live()) discussion.replaceChildren(heading,fallback('评论暂时不可用。'));});
    return {root,dispose(){active=false;observer.disconnect();queue.length=0;while(dialog) close();}};
  }
  return {mount};
})();
