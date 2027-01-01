// Content-Security-Policy guard for every browser test. Loaded by tests/isolation.js, which every e2e test requires.
// It wraps playwright-core's chromium.launch so each browser context records CSP violations: the page's own
// `securitypolicyviolation` events (listener added by an init script, which the page's policy does not govern)
// and Chromium's console reports. Closing a context that saw a violation rejects with the list, failing that test;
// any context left open fails the test file at exit. A test that triggers violations on purpose (tests/csp.e2e.test.js)
// marks its context with expectViolations(ctx) and reads them with violations(ctx).
'use strict';
const seen=new WeakMap(),expected=new WeakSet(),open=new Set();
const MARK='[curiven-csp-violation]';
const INIT=`addEventListener('securitypolicyviolation',e=>console.error(${JSON.stringify(MARK)}+' '+e.violatedDirective+' '+(e.blockedURI||'')+' '+(e.sourceFile||'')+':'+(e.lineNumber||0)),true);`;

function watch(ctx){
 const list=[];seen.set(ctx,list);open.add(ctx);
 ctx.on('console',m=>{const t=m.text();if(t.startsWith(MARK)||/Content Security Policy/.test(t))list.push(t.slice(0,300))});
 const close=ctx.close.bind(ctx);
 ctx.close=async(...a)=>{open.delete(ctx);await close(...a);
  if(list.length&&!expected.has(ctx))throw Object.assign(Error('CSP violations on a normal page:\n'+[...new Set(list)].join('\n')),{code:'ERR_CSP_VIOLATION'})};
 return ctx.addInitScript(INIT).then(()=>ctx);
}

function install(){
 let pw;try{pw=require('playwright-core')}catch{return}   // unit-test processes without a browser driver
 const chromium=pw.chromium;if(chromium.__curivenCsp)return;chromium.__curivenCsp=true;
 const launch=chromium.launch.bind(chromium);
 chromium.launch=async(...a)=>{const browser=await launch(...a);
  const newContext=browser.newContext.bind(browser);
  browser.newContext=async(...o)=>watch(await newContext(...o));
  browser.newPage=async(...o)=>{const ctx=await browser.newContext(...o);const page=await ctx.newPage();page.close=ctx.close;return page};
  return browser};
}
install();
process.on('exit',()=>{const bad=[...open].filter(c=>!expected.has(c)).flatMap(c=>seen.get(c));
 if(bad.length){console.error('CSP violations on a normal page (context not closed):\n'+[...new Set(bad)].join('\n'));process.exitCode=1}});

module.exports={expectViolations:ctx=>expected.add(ctx),violations:ctx=>[...(seen.get(ctx)||[])]};
