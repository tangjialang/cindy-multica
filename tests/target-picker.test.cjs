const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

class Element {
  contains(node){return this.children.includes(node);}
  constructor(tag) { this.tag=tag; this.children=[]; this.textContent=''; }
  append(...children) { this.children.push(...children); }
  add(child) { this.append(child); }
  replaceChildren(...children) { this.children=children; }
  setAttribute(key,value) { this[key]=value; }
  all() { return [this,...this.children.flatMap(c=>c.all())]; }
}

test('single dropdown previews a combined group message; changing destination invalidates a late preview', async()=>{
  const operations=[],pending=[];
  const page=vm.createContext({document:{createElement:tag=>new Element(tag)},
    Option:class extends Element{constructor(text,value){super('option');this.textContent=text;this.value=value;}},
    BoardBridge:{act:async(method,args)=>{operations.push({method,args});return new Promise(resolve=>pending.push(resolve));}},
    setTimeout,clearTimeout});
  for(const file of ['target-picker.js'])vm.runInContext(fs.readFileSync(path.join(__dirname,'../plugin/board',file),'utf8'),page);
  const root=new Element('div'), options=['isolated','project','task','partner'].map((kind,i)=>({kind,id:String(i),name:kind}));
  const pick=vm.runInContext('TargetPicker',page).mount(root,{id:'ws'},[{id:'a'},{id:'b'}],{options,groupSyncedAt:1});
  const selects=root.all().filter(e=>e.tag==='select');assert.equal(selects.length,1);const select=selects[0];
  assert.equal(root.all().filter(e=>e.tag==='optgroup').length,4);assert.equal(operations.length,0);
  assert.equal(select.children.some(e=>e.textContent==='group'),false);pick();
});

test('removed group directory does not alter the target picker',async()=>{
  const page = vm.createContext({document:{createElement:tag=>new Element(tag)},
    Option:class extends Element{constructor(t,v){super('option');this.textContent=t;this.value=v;}},
    BoardBridge:{read:async()=>{throw Error('group directory disabled');}}});
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../plugin/board/target-picker.js'),'utf8'),page);
  const options=[{kind:'project',id:'example',name:'示例项目'}], root=new Element('div');
  const close=vm.runInContext('TargetPicker',page).mount(root,{id:'work'},[{id:'issue'}],{options});
  const select=root.children[0];select.value='0';select.onchange();
  const confirm=root.all().find(e=>e.textContent==='在项目中新建任务');
  await new Promise(setImmediate);
  assert.equal(root.children[0],select);assert.equal(select.value,'0');
  assert.ok(root.all().includes(confirm));assert.equal(root.all().some(e=>e.textContent==='测试群'),false);
  close();
});
