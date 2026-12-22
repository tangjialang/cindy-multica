const {chromium}=require('playwright-core');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const create=require('../tests/fixtures/reference.cjs');
(async()=>{
 const f=await create();
 for(let i=0;i<4;i++)f.issues.push({...f.issues[0],id:require('node:crypto').randomUUID(),identifier:'EX-'+(20+i),title:'synthetic extra '+i});
 const browser=await chromium.launch({channel:'msedge',headless:true});
 const p=await browser.newPage({viewport:{width:320,height:720},colorScheme:'dark'});p.setDefaultTimeout(5000);
 const html=fs.readFileSync(path.join(__dirname,'../plugin/ui/reference.html'),'utf8');
 const sdk='export class App{connect(){window.app=this}getHostContext(){return {theme:"dark",cindy:window.ctx}}getHostCapabilities(){return {serverTools:true}}async callServerTool({name,arguments:args}){if(name==="reference_picker")return window.pick(args);return {content:[{type:"text",text:JSON.stringify({revision:"1"})}]}}}';
 await p.exposeFunction('pick',args=>f.pick(args));await p.route('**/*',r=>{const file=new URL(r.request().url()).pathname;if(file==='/sdk')return r.fulfill({contentType:'application/javascript',body:sdk});if(file==='/picker')return r.fulfill({contentType:'text/html',body:html.replace('@modelcontextprotocol/ext-apps','/sdk')});return r.abort()});
 await p.addInitScript(()=>{window.ctx={source:{viewId:'reference',sessionId:'s'},window:{visible:true,focused:true},capabilities:['draft']}});await p.goto('https://panel.invalid/picker');await p.locator('#items button').first().waitFor();
 assert.equal(await p.locator('#items button').count(),5);assert.ok((await p.locator('#range-note').textContent()).includes('5'));
 console.log(JSON.stringify({viewport:320,visible:await p.locator('#items button').count(),reachable:5,requests:f.referenceCounters}));await browser.close();
})().catch(e=>{console.error(e);process.exitCode=1});
