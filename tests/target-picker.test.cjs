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
  for(const file of ['group-ui.js','target-picker.js'])vm.runInContext(fs.readFileSync(path.join(__dirname,'../plugin/board',file),'utf8'),page);
  const root=new Element('div'), options=['isolated','project','task','partner','group'].map((kind,i)=>({kind,id:String(i),name:kind}));
  const pick=vm.runInContext('TargetPicker',page).mount(root,{id:'ws'},[{id:'a'},{id:'b'}],{options,groupSyncedAt:1});
  const selects=root.all().filter(e=>e.tag==='select');assert.equal(selects.length,1);const select=selects[0];
  assert.equal(root.all().filter(e=>e.tag==='optgroup').length,5);assert.equal(operations.length,0);
  select.value='4';select.onchange();assert.equal(operations[0].method,'groupPreview');
  assert.equal(operations[0].args.groupId,'4');assert.deepEqual([...operations[0].args.issueIds],['a','b']);
  select.value='1';select.onchange();pending.shift()({groupName:'样例群',text:'预览',count:2,token:'draft'});
  await new Promise(setImmediate);assert.ok(!root.all().some(e=>e.textContent==='确认发送到此群'));
  select.value='4';select.onchange();pending.shift()({groupName:'样例群',text:'预览',count:2,token:'draft'});
  await new Promise(setImmediate);assert.ok(root.all().some(e=>e.textContent==='确认发送到此群'));
  assert.deepEqual(operations.map(x=>x.method),['groupPreview','groupPreview']);pick();
});

test('late group list augments the same picker without replacing the selected project or its confirmation control',async()=>{
  let finish;
  const page = vm.createContext({document:{createElement:tag=>new Element(tag)},
    Option:class extends Element{constructor(t,v){super('option');this.textContent=t;this.value=v;}},
    BoardBridge:{read:async(method)=>{assert.equal(method,'boardDestinations');return new Promise(r=>{finish=r;});}}});
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../plugin/board/target-picker.js'),'utf8'),page);
  const options=[{kind:'project',id:'example',name:'示例项目'}], root=new Element('div');
  const close=vm.runInContext('TargetPicker',page).mount(root,{id:'work'},[{id:'issue'}],{options,groupSource:'loading'});
  const select=root.children[0];select.value='0';select.onchange();
  const confirm=root.all().find(e=>e.textContent==='在项目中新建任务');
  finish({options:[...options,{kind:'group',id:'group',name:'测试群'}],groupSource:'cli'});
  await new Promise(setImmediate);
  assert.equal(root.children[0],select);assert.equal(select.value,'0');
  assert.ok(root.all().includes(confirm));assert.ok(root.all().some(e=>e.textContent==='测试群'));
  close();
});
