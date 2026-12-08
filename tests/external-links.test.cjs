const { test } = require('node:test');
const assert = require('node:assert/strict');
const { isExternalCommit, externalBounds, promotePopupTab, createExternalLinkController } = require('../external-links.js');
const defaults = {"externalLinks":"tab","externalEscape":true,"externalCloseOnBlur":true,"externalRememberBounds":true,"externalWidth":1100,"externalHeight":800};
const base = {"frameId":0,"url":"https://example.test","transitionType":"start_page","transitionQualifiers":[],"documentLifecycle":"active","tabId":5};
function assert(x,msg){if(!x)throw new Error(msg)}
function equal(a,b,msg){assert(a===b,`${msg}: expected ${b}, got ${a}`)}
function fakeApi({oneTab=false,moveFails=false,createFails=false}={}) {
  let session={},local={},calls=[],next=10; 
  const tab={id:5,windowId:1,active:true,pinned:false,incognito:false,url:base.url};
  const windows={1:{id:1,type:'normal',focused:true,left:0,top:0,width:1440,height:900}};
  const storage=o=>({get:async k=>k===null?{...o}:{[k]:o[k]},set:async v=>Object.assign(o,v),remove:async k=>{delete o[k]}});
  const api={storage:{session:storage(session),local:storage(local)},tabs:{
    get:async id=>{if(id!==tab.id)throw Error('missing');return {...tab}},
    query:async()=>oneTab?[{...tab}]:[{...tab},{id:6,windowId:1}],
    sendMessage:async(id,msg)=>{calls.push(['notify',id,msg]);},
    move:async(id,p)=>{calls.push(['move',id,p]);if(moveFails)throw Error('popup move unsupported');tab.windowId=p.windowId;return {...tab}},
    create:async p=>{calls.push(['newtab',p]);if(createFails)throw Error('failed');return {id:20,...p}},
    update:async(id,p)=>{calls.push(['tabupdate',id,p]);return {...tab}},
    remove:async id=>{calls.push(['removetab',id])}
  },windows:{
    WINDOW_ID_NONE:-1,
    get:async id=>{if(!windows[id])throw Error('missing');return {...windows[id]}},
    getLastFocused:async()=>({...windows[1]}),
    create:async p=>{calls.push(['window',p]);const w={...p,id:next++,state:'normal'};windows[w.id]=w;if(p.tabId===tab.id)tab.windowId=w.id;return w},
    update:async(id,p)=>{calls.push(['focus',id,p]);Object.assign(windows[id],p);if(p.focused)for(const w of Object.values(windows))if(w.id!==id)w.focused=false;return windows[id]},
    remove:async id=>{calls.push(['removeWindow',id]);delete windows[id]}
  }};
  return {api,tab,calls,session,local,windows};
}
const activeSettings = {...defaults, externalLinks:'popup'};
test('only likely external main-frame navigation',()=>{equal(isExternalCommit(base),true,'external');for(const t of ['link','typed','reload','auto_bookmark','generated','form_submit'])equal(isExternalCommit({...base,transitionType:t}),false,t);for(const q of ['from_address_bar','forward_back','client_redirect'])equal(isExternalCommit({...base,transitionQualifiers:[q]}),false,q);equal(isExternalCommit({...base,frameId:1}),false,'subframe');equal(isExternalCommit({...base,url:'chrome://settings'}),false,'non-http');equal(isExternalCommit({...base,documentLifecycle:'prerender'}),false,'prerender');});

test('external popup moves existing tab',async()=>{const f=fakeApi(),c=createExternalLinkController(f.api,async()=>activeSettings);c.onCreated(f.tab);equal(await c.onCommitted(base),true,'routed');const p=f.calls.find(x=>x[0]==='window')[1];equal(p.tabId,5,'same tab');equal(p.type,'popup','native popup');equal(p.url,undefined,'no reload URL');assert(await c.get(f.tab.windowId),'managed popup');equal(await c.onCommitted(base),false,'no duplicate');});

test('default off, no candidate, startup and last tab',async()=>{for(const variant of ['off','not-new','startup','single','ordinary']){const f=fakeApi({oneTab:variant==='single'}),c=createExternalLinkController(f.api,async()=>variant==='off'?defaults:activeSettings,()=>100000);if(variant==='startup')await c.onStartup();if(variant!=='not-new')c.onCreated(f.tab);equal(await c.onCommitted(variant==='ordinary'?{...base,transitionType:'link'}:base),false,variant);assert(!f.calls.some(x=>x[0]==='window'),variant);}});

test('promotion preserves tab when move works',async()=>{const f=fakeApi(),c=createExternalLinkController(f.api,async()=>activeSettings);c.onCreated(f.tab);await c.onCommitted(base);const old=f.tab.windowId;const r=await c.promote({...f.tab});equal(r.ok,true,'success');equal(r.reloaded,false,'same tab');equal(f.tab.windowId,1,'normal destination');equal(await c.get(old),null,'cleared');});

test('promotion falls back safely if popup move is rejected',async()=>{const f=fakeApi({moveFails:true}),c=createExternalLinkController(f.api,async()=>activeSettings);c.onCreated(f.tab);await c.onCommitted(base);const r=await c.promote({...f.tab});equal(r.ok,true,'fallback');equal(r.reloaded,true,'reload');assert(f.calls.findIndex(x=>x[0]==='newtab')<f.calls.findIndex(x=>x[0]==='removetab'),'open before close');});

test('failed promotion keeps popup and state',async()=>{const f=fakeApi({moveFails:true,createFails:true}),c=createExternalLinkController(f.api,async()=>activeSettings);c.onCreated(f.tab);await c.onCommitted(base);const r=await c.promote({...f.tab});equal(r.ok,false,'failed');assert(await c.get(f.tab.windowId),'still tracked');assert(!f.calls.some(x=>x[0]==='removetab'||x[0]==='removeWindow'),'no destructive fallback');});

test('blur to another application does not close, main window does',async()=>{const f=fakeApi(),c=createExternalLinkController(f.api,async()=>activeSettings);c.onCreated(f.tab);await c.onCommitted(base);const id=f.tab.windowId;await c.onFocusChanged(-1);assert(await c.get(id),'keep across app switch');await f.api.windows.update(1,{focused:true});await c.onFocusChanged(1);equal(await c.get(id),null,'closed on return');});

test('bounds and remembered state',()=>{const source={left:0,top:0,width:1440,height:900};const b=externalBounds(activeSettings,source,null);equal(b.width,1100,'width');equal(b.left,170,'center');const r=externalBounds(activeSettings,source,{width:800,height:650,left:80,top:70,sourceLeft:0,sourceTop:0});equal(r.width,800,'remember width');equal(r.left,80,'remember pos');const b2=externalBounds({...activeSettings,externalRememberBounds:false},source,{width:800,height:650});equal(b2.width,1100,'reset');});
