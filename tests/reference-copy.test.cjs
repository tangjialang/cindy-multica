const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function setup(mode) {
  class Element {
    constructor(tag) { this.tagName=tag; this.children=[]; this.parentNode=null; this.isConnected=true; this.hidden=false; this.disabled=false; }
    append(...nodes) { for (const node of nodes) { this.children.push(node); node.parentNode=this; } }
    replaceChildren(...nodes) { this.children=[]; this.append(...nodes); }
    remove() { this.isConnected=false; }
    querySelector(selector) { return selector === '.reference-note' ? this.children.find(node=>node.className==='reference-note') : null; }
    closest(selector) { return selector.includes('li') ? this.parentNode : null; }
    focus() { document.activeElement=this; }
    select() { this.selected=true; this.selectionStart=0; this.selectionEnd=this.value?.length||0; }
    scrollIntoView() {}
    setAttribute(name,value) { this[name]=value; }
  }
  let execCalls=0, clipboardCalls=0, copiedText;
  const document={
    createElement: tag => new Element(tag),
    execCommand: command => { execCalls++; assert.equal(command,'copy'); copiedText=document.activeElement?.value; if(mode==='exec') return true; if(mode==='throw') throw Error('denied'); return false; },
    hidden:false,activeElement:null,body:null
  };
  const navigator={clipboard: mode==='clipboard' ? {writeText: async text => { clipboardCalls++;copiedText=text; assert.match(text,/^\[Multica · demo · EX-12\] · ref:[a-f0-9]{64}$/); }} : undefined};
  const context={document,navigator,Element};
  vm.runInNewContext(fs.readFileSync('plugin/board/reference.js','utf8')+';globalThis.issueReference=issueReference;',context);
  const parent=new Element('li');
  const button=context.issueReference({slug:'demo'},[{slug:'demo',name:'Demo'}],'EX-12','a'.repeat(64));
  parent.append(button);
  return {button,parent,get execCalls(){return execCalls;},get clipboardCalls(){return clipboardCalls;},get copiedText(){return copiedText;}};
}

test('reference copy uses execCommand in the click stack',async()=>{
  const f=setup('exec');
  await f.button.onclick();
  assert.equal(f.execCalls,1);
  assert.equal(f.clipboardCalls,0);
  assert.match(f.copiedText,/^\[Multica · demo · EX-12\] · ref:[a-f0-9]{64}$/);
  assert.equal(f.parent.children.some(node=>node.className?.startsWith('reference-note')),true);
});

test('reference copy falls back to Clipboard API',async()=>{
  const f=setup('clipboard');
  await f.button.onclick();
  assert.equal(f.execCalls,1);
  assert.equal(f.clipboardCalls,1);
  assert.match(f.copiedText,/^\[Multica · demo · EX-12\] · ref:[a-f0-9]{64}$/);
});

test('reference copy keeps a visible Ctrl+C action when both paths fail',async()=>{
  const f=setup('throw');
  await f.button.onclick();
  const note=f.parent.children.find(node=>node.className?.startsWith('reference-note'));
  assert.equal(note.children.some(node=>node.textContent==='重新复制'),true);
  assert.match(note.children.find(node=>node.tagName==='textarea').value,/^\[Multica · demo · EX-12\] · ref:[a-f0-9]{64}$/);
});

test('drag payload keeps the complete reference while normal copy feedback stays short',async()=>{
  const f=setup('exec'),transfer={data:{},clearData(){this.data={};},setData(type,value){this.data[type]=value;},effectAllowed:''};
  f.button.ondragstart({dataTransfer:transfer});
  assert.match(transfer.data['text/plain'],/^\[Multica · demo · EX-12\] · ref:[a-f0-9]{64}$/);
  await f.button.onclick();
  const note=f.parent.children.find(node=>node.className?.startsWith('reference-note'));
  assert.ok(note);assert.match(f.copiedText,/^\[Multica · demo · EX-12\] · ref:[a-f0-9]{64}$/);
});
