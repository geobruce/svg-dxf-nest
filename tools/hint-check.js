#!/usr/bin/env node
/* Has every button and setting an explanation when the mouse rests on it (js/hints.js)? Walks through the screens and windows of the app
 * in headless Chrome and lists the controls without one. Usage: node tools/hint-check.js   Exit code 1 when something is missing. */
'use strict';
const path = require('path'), { open, sl } = require('./animations/chrome');
const FIND = `const vis=(e)=>{const r=e.getBoundingClientRect();if(r.width<1||r.height<1)return false;for(let p=e;p&&p!==document.documentElement;p=p.parentElement){const c=getComputedStyle(p);if(c.display==='none'||c.visibility==='hidden')return false}return true};
  const out=[];for(const e of document.querySelectorAll('button,input,select,textarea,summary,[role=button],a.btn-link')){if(!vis(e)||e.closest('#tourBack'))continue;if(!Hints.find(e))out.push(e.tagName.toLowerCase()+(e.id?'#'+e.id:'')+(e.name?'[name='+e.name+']':'')+(typeof e.className==='string'&&e.className?'.'+e.className.trim().replace(/\\s+/g,'.'):'')+' "'+(e.textContent||e.value||'').trim().slice(0,30)+'" in '+(e.closest('[id]:not(button):not(input):not(select)')||{}).id)}return out`;
const STATES = [
  ['start', 'document.body.classList.add("x")'],
  ['settings menu', "document.getElementById('manageStock').click();document.getElementById('btnSettings').click()"],
  ['parts, easy', "document.getElementById('btnSettings').click();const A=NestApp;await A.loadExample('gussets');A.newJob();await A.loadExample('brackets');A.newJob();A.openJob(1)"],
  ['parts, advanced', "document.querySelector('[data-mode=advanced]').click();document.querySelector('#parts [role=row][data-id], #parts .pt-row, #parts .prow')?.click()"],
  ['several parts selected', "document.querySelectorAll('#parts input[type=checkbox]')[0]?.click()"],
  ['sheet forms', "document.getElementById('matSave').click()"],
  ['L shape', "document.querySelector('.shape-btn[data-shape=L]').click()", 1],
  ['photo', "document.querySelector('.shape-btn[data-shape=photo]').click()", 1],
  ['library', "document.getElementById('btnStock').click()", 1],
  ['no-cut zones', "const s=[...document.querySelectorAll('#sheets select')].find(e=>[...e.options].some(o=>o.value==='manual'));if(s){s.value='manual';s.dispatchEvent(new Event('change',{bubbles:true}))}"],
  ['zone editor', "[...document.querySelectorAll('#sheets button')].find(b=>b.textContent===I18n.t('ko.edit'))?.click()"],
  ['import window', "SheetEditor.close&&SheetEditor.isOpen()&&SheetEditor.close();[...document.querySelectorAll('button')].find(b=>b.textContent===I18n.t('chip.options'))?.click()", 1],
  ['geometry check', "[...document.querySelectorAll('button')].find(b=>/geometry OK|issue|note/.test(b.textContent)&&b.offsetWidth)?.click()", 1],
  ['nest screen', "document.getElementById('sn3').click()"],
  ['nesting', "document.getElementById('btnStart2').click();await new Promise(r=>setTimeout(r,5000))"],
  ['settings changed', "const i=document.getElementById('spacing');i.value=4;i.dispatchEvent(new Event('change',{bubbles:true}))"],
  ['paused', "document.getElementById('btnRestartKeep').offsetWidth&&document.getElementById('btnRestartKeep').click();const p=document.getElementById('btnStop2');if(!p.hidden)p.click();document.getElementById('cutterBox').open=true"],
  ['debug mode', "document.getElementById('debugMode').click()"],
  ['export', "document.getElementById('sn4').click()"],
  ['report a problem', "document.getElementById('btnSettings').click();document.getElementById('btnReportIssue').click()", 1],
];
(async () => {
  const c = await open({ root: path.join(__dirname, '..'), width: 1700, height: 1300 });
  const seen = new Set(); let bad = 0;
  await c.go('/index.html', 'window.NestApp&&window.Hints');
  await c.run("localStorage.setItem('svgdxfnest.tourSeen','1');return 1");
  await c.go('/index.html?1', 'window.NestApp&&window.Hints');
  for (const [name, js, closeIt] of STATES) {
    try { await c.run(js + ';await new Promise(r=>setTimeout(r,700));return 1'); } catch (e) { console.log('FAIL ' + name + ': ' + e.message.slice(0, 300)); bad++; }
    const list = (await c.run(FIND)).filter((x) => !seen.has(x)); list.forEach((x) => seen.add(x));
    console.log((list.length ? 'FAIL ' : 'ok   ') + name); for (const x of list) console.log('     ' + x);
    bad += list.length;
    if (process.env.SHOTS) require('fs').writeFileSync(path.join(process.env.SHOTS, name.replace(/\W+/g, '-') + '.png'), Buffer.from((await c.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
    if (closeIt) { await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await sl(300); await c.run("for(const d of document.querySelectorAll('.gm-back,.ip-back,.io-back,[role=dialog]'))if(!d.closest('#settingsMenu')&&d.offsetWidth){const b=[...d.querySelectorAll('button')].find(b=>/×|✕|Close|Cancel/.test(b.textContent));b&&b.click()}return 1"); }
  }
  await c.close();
  console.log(bad ? bad + ' missing' : 'clean'); process.exit(bad ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
