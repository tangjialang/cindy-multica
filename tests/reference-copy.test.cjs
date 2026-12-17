const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function setup(mode) {
  class Element {
    constructor(tag) { this.tagName=tag; this.children=[]; this.parentNode=null; this.isConnected=true; this.hidden=false; this.disabled=false; }
    append(...nodes) { for (const node of nodes) { this.children.push(node); node.parentNode=this; } }
    remove() { this.isConnected=false; }
    querySelector(selector) { return selector === '.reference-note' ? this.children.find(node=>node.className==='reference-note') : null; }
    closest(selector) { return selector.includes('li') ? this.parentNode : null; }
    focus() {}
    select() { this.selected=true; }
    scrollIntoView() {}
    setAttribute(name,value) { this[name]=value; }
  }
  let execCalls=0, clipboardCalls=0;
  const document={
    createElement: tag => new Element(tag),
    execCommand: command => { execCalls++; assert.equal(command,'copy'); if(mode==='exec') return true; if(mode==='throw') throw Error('denied'); return false; },
    hidden:false
  };
  const navigator={clipboard: mode==='clipboard' ? {writeText: async text => { clipboardCalls++; assert.equal(text,'[Multica · demo · EX-12]'); }} : undefined};
  const context={document,navigator,Element};
  vm.runInNewContext(fs.readFileSync('plugin/board/reference.js','utf8')+';globalThis.issueReference=issueReference;',context);
  const parent=new Element('li');
  const button=context.issueReference({slug:'demo'},[{slug:'demo',name:'Demo'}],'EX-12');
  parent.append(button);
  return {button,parent,get execCalls(){return execCalls;},get clipboardCalls(){return clipboardCalls;}};
}

test('reference copy uses execCommand in the click stack',async()=>{
  const f=setup('exec');
  await f.button.onclick();
  assert.equal(f.execCalls,1);
  assert.equal(f.clipboardCalls,0);
  assert.equal(f.parent.children.some(node=>node.className==='reference-note'),true);
});

test('reference copy falls back to Clipboard API',async()=>{
  const f=setup('clipboard');
  await f.button.onclick();
  assert.equal(f.execCalls,1);
  assert.equal(f.clipboardCalls,1);
});

test('reference copy keeps a visible Ctrl+C action when both paths fail',async()=>{
  const f=setup('throw');
  await f.button.onclick();
  const note=f.parent.children.find(node=>node.className==='reference-note');
  assert.equal(note.children.some(node=>node.textContent==='Press Ctrl+C to copy'),true);
});
