#!/usr/bin/env node
// Browser regression for usable composers and reachable welcome content in the
// redesigned frame. Uses the existing preset-k8s Playwright dependency.
// It asserts behaviour, not look: the package Composer is fully visible, nothing scrolls sideways, and its textarea
// stops growing at its cap (min(25vh, 200px) below md, min(40vh, 320px) from md) and scrolls instead.
// Run against `pnpm --filter @ax/channel-web dev` (port 5173; Vite binds `localhost`, so use that name, not 127.0.0.1).
// AX_BROWSER_EXECUTABLE_PATH=/path/to/chrome node scripts/check-workspace-composer-layout.mjs http://localhost:5173
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const { chromium } = createRequire(new URL('../presets/k8s/package.json', import.meta.url))('playwright');
const origin = new URL(process.argv[2] ?? 'http://localhost:5173').origin;
const browser = await chromium.launch({
  headless: true,
  ...(process.env.AX_BROWSER_EXECUTABLE_PATH ? { executablePath: process.env.AX_BROWSER_EXECUTABLE_PATH } : {}),
});
const agent = { id: 'layout-agent', name: 'Quill', state: 'resting', now: null, counter: null, startedAt: null, stoppedReason: null };
const detail = { agent, conversationId: 'c1', thread: [], decisions: { status: 'ok' }, past: [], memory: { rules: { status: 'unavailable', doc: null }, factsAvailable: false } };
const failures=[];
try {
 for (const [width,theme,height] of [[320,'light',960],[390,'dark',844],[768,'light',960],[768,'light',400],[900,'dark',400],[1024,'light',400],[1440,'light',960],[1440,'dark',960]]) {
  const context=await browser.newContext({viewport:{width,height},colorScheme:theme});
  await context.addCookies([{name:'mock-session',value:'u2',url:origin}]);
  await context.addInitScript(theme=>localStorage.setItem('ax-theme',theme),theme);
  const page=await context.newPage(); const errors=[]; page.on('pageerror',e=>errors.push(e.message));
      await page.route('**/admin/bootstrap-status', (r) => r.fulfill({ json: { status: 'completed' } }));
      await page.route('**/api/workspace/**', (r) => {
        const path = new URL(r.request().url()).pathname;
        const json = path.endsWith('/state') ? { agents: [agent] }
          : path.endsWith('/decisions') ? { decisions: [] }
          : path.endsWith('/grants') ? { grants: [] }
          : path.endsWith('/activity') ? { events: [], hasMore: false }
          : path.endsWith('/rail') ? { activity: { status: 'ok', items: [] }, permissions: { status: 'ok', rows: [], incomplete: false, unrestrictedTools: false }, grants: { status: 'ok', rows: [], incomplete: false }, counters: { status: 'ok', rows: [], windowDays: 7 } }
          : path.endsWith('/abilities') ? { abilities: { webSearch: true, readPages: true, runCode: true } }
          : path.endsWith('/connectors') ? { connectors: [], shared: false, manageable: true, connectorsSupported: true, sharedCredentials: false }
          : detail;
        return r.fulfill({ json });
      });


  await page.goto(`${origin}/workspace/agents/layout-agent/chat`);
  await page.getByText('Nothing here yet',{exact:true}).waitFor();
  await page.evaluate(()=>document.fonts.ready);
  const composer=page.getByRole('group',{name:'Message Quill',exact:true});
  const geometry=await composer.evaluate(el=>{
    const box=e=>{const r=e.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width};};
    return {composer:box(el),input:box(el.querySelector('textarea')),send:box(el.querySelector('button[aria-label=Send]')),attach:box(el.querySelector('button[aria-label="Attach a file"]'))};
  });
  const label=`${width}x${height} ${theme}`;
  if(geometry.input.width<100) failures.push(`${label}: textbox squeezed to ${geometry.input.width}px`);
  for(const [name,box] of Object.entries(geometry)){
    if(name==='composer')continue;
    if(box.left<geometry.composer.left || box.right>geometry.composer.right || box.top<geometry.composer.top || box.bottom>geometry.composer.bottom)failures.push(`${label}: ${name} outside composer: ${JSON.stringify(geometry)}`);
  }
  const scrolled=await page.getByRole('region',{name:'Conversation with Quill'}).evaluate(el=>{
    el.scrollTop=-10000;
    return {scrollTop:el.scrollTop,top:el.getBoundingClientRect().top};
  });
  // The empty state's title is bold text, not a heading, so find it by its words.
  const welcome={...scrolled,titleTop:(await page.getByText('Nothing here yet',{exact:true}).boundingBox()).y};
  if(welcome.titleTop<welcome.top) failures.push(`${label}: welcome title above scroll origin: ${JSON.stringify(welcome)}`);
  // Behaviour at every size: the composer is fully in the viewport, and nothing scrolls sideways. On a phone (320 and
  // 390 are in the list) it is visible as it stands. On the short desktop viewports (400px tall) the welcome content can
  // push it below the fold, as it always could, so there it must be fully visible once scrolled to (it is shorter than
  // the viewport, so scrolling can always bring all of it into view).
  const sideways=async()=>page.evaluate(()=>({page:document.documentElement.scrollWidth-document.documentElement.clientWidth,body:document.body.scrollWidth-document.documentElement.clientWidth}));
  const fullyVisible=async(where)=>{
    if(width>=768)await composer.scrollIntoViewIfNeeded();
    const b=await composer.boundingBox();
    if(b.x<0 || b.y<0 || b.x+b.width>width || b.y+b.height>height)failures.push(`${label}: ${where}: composer not fully visible: ${JSON.stringify(b)}`);
    const s=await sideways();
    if(s.page>0 || s.body>0)failures.push(`${label}: ${where}: scrolls sideways: ${JSON.stringify(s)}`);
  };
  await fullyVisible('empty');
  // A long draft (40 lines): the textarea stops at its cap and scrolls, and the composer stays whole on screen.
  const area=composer.getByRole('textbox');
  await area.fill(Array.from({length:40},(_,i)=>`line ${i+1}`).join('\n'));
  const grown=await area.evaluate(el=>({h:el.getBoundingClientRect().height,scrolls:el.scrollHeight>el.clientHeight}));
  const cap=width<768?Math.min(0.25*height,200):Math.min(0.4*height,320);
  if(grown.h>cap+1)failures.push(`${label}: textarea ${grown.h}px is over its ${cap}px cap`);
  if(!grown.scrolls)failures.push(`${label}: a 40-line draft does not scroll inside the textarea`);
  await fullyVisible('40-line draft');
  await area.fill('Retained draft');
  const send=composer.getByRole('button',{name:'Send',exact:true});
  assert(await send.isEnabled(),`${label}: draft cannot be sent`);
  await send.scrollIntoViewIfNeeded();
  const bounds=await send.boundingBox();
  if(bounds.y<0 || bounds.y+bounds.height>height) failures.push(`${label}: Send is unreachable in the viewport`);
  // Settings is reached from the sidebar's agent menu (on a phone the sidebar is behind "Open navigation").
  if(width<768) await page.getByRole('button',{name:'Open navigation'}).click();
  await page.getByRole('button',{name:'Options for Quill',exact:true}).click();
  await page.getByRole('menuitem',{name:'Agent settings',exact:true}).click();
  if(width<768) await page.getByRole('list',{name:'Settings sections'}).getByRole('button',{name:'Instructions',exact:true}).click();
  await page.getByRole('heading',{name:'Instructions',exact:true}).waitFor();
  if(width<768){await page.getByRole('button',{name:'Settings',exact:true}).click();await page.getByRole('button',{name:'Chat',exact:true}).click();}
  else await page.getByRole('button',{name:'Back to chat',exact:true}).click();
  assert.equal(await page.getByRole('textbox').inputValue(),'Retained draft',`${label}: draft lost after settings`);
  assert.equal(errors.length,0,errors.join('\n'));
  console.log(`${label}: textbox ${geometry.input.width}px, 40 lines ${grown.h}px (cap ${cap}px), welcome ${JSON.stringify(welcome)}`);
  await context.close();
 }
 assert.deepEqual(failures,[],failures.join('\n'));
}finally{await browser.close();}
