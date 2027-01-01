// Run with node --test tests/*.test.cjs. Uses the shipped HTML, script and synthetic feeds only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = file => fs.readFileSync(path.join(__dirname,'..','on-call-dashboard',file),'utf8');

function boot({time='2027-01-01T16:10:00Z',data=new Map(),unavailable=false}={}) {
  const html = read('index.html');
  const elements = new Map();
  const byId = id => elements.get(id);
  const buttons = [];
  function node(id) {
    const listeners = {};
    return {id, hidden:false, open:false, dataset:{}, textContent:'', innerHTML:'', value:'',
      classList:{toggle(){}}, setAttribute(k,v){this[k]=v}, removeAttribute(k){delete this[k]},
      addEventListener(k,fn){(listeners[k]??=[]).push(fn)},
      emit(k,event={}){for(const fn of listeners[k]||[])fn({target:this,preventDefault(){},...event})},
      click(){if(!this.disabled)this.emit('click')}, closest(){return this},
      showModal(){this.open=true}, close(){this.open=false}, contains(){return false},
      focus(){}, scrollIntoView(){this.seen=true},
      querySelector(q){return q.startsWith('#') ? null : node(q)},
      querySelectorAll(q){
        if(q==='[data-next-filter]')return buttons;
        if(q.includes('calendar-day')||q==='[data-search-date]'){
          const key=q.includes('calendar-day')?'date':'search-date';
          const field=key==='date'?'date':'searchDate';
          return [...this.innerHTML.matchAll(new RegExp('data-'+key+'="([0-9-]+)"','g'))].map(([,day])=>{
            const b=node(key+day); b.dataset[field]=day; elements.set(b.id,b); return b;
          });
        }
        return [];
      }
    };
  }
  for(const [,id] of html.matchAll(/ id="([^"]+)"/g)){
    assert.ok(!byId(id),id);
    elements.set(id,node(id));
  }
  for(const [,site] of html.matchAll(/data-next-filter="(\w+)"/g)){
    const b=node(site); b.dataset.nextFilter=site; buttons.push(b);
  }
  const document={...node('document'),documentElement:node('html'),getElementById:byId,
    querySelector(q){if(!q.startsWith('.'))return null;assert.ok(html.includes(q.slice(1)),q);return node(q)}};
  const window={...node('window'),location:{search:''},innerWidth:390,setInterval(fn,ms){if(ms===60000)this.tick=fn},ROTA_CONFIG:{dateLookaheadDays:90}};
  const localStorage=unavailable ? {getItem(){throw Error('Blocked')},setItem(){throw Error('Blocked')}} : {getItem:key=>data.get(key),setItem:(key,value)=>data.set(key,value)};
  const days=Array.from({length:96},(_,i)=>new Date(Date.UTC(2026,11,29+i)).toISOString().slice(0,10));
  const sites=Object.fromEntries(buttons.slice(1).map(b=>[b.id,{status:'fresh',rows:days.map(date=>({
    date,consultants:[{label:'Consultant',value:'Alpha / Bravo after 5pm'}],
    registrars:[{label:'Registrar day',value:b.id+' Blue '+date},{label:'Registrar night',value:'Green'}]
  }))}]));
  let fixed=Date.parse(time);
  class Clock extends Date{constructor(...args){super(...(args.length?args:[fixed]))}static now(){return fixed}}
  let fail=false;
  const fetch=async()=>{if(fail)throw Error('Offline');return {ok:true,json:async()=>({sites,generatedAt:fixed})}};
  vm.runInNewContext(read('app.js'),{navigator:{onLine:true},document,window,localStorage,fetch,Date:Clock,URLSearchParams,console});
  return {byId,buttons,advance:time=>{fixed=Date.parse(time);window.tick()},fail:()=>{fail=true},flush:()=>new Promise(resolve=>setImmediate(resolve))};
}

test('live view, date controls, keyboard, swipes, calendar, search and saved data',async()=>{
  const {byId:$,buttons,fail,flush}=boot();
  await flush();
  assert.match($('now-rota-list').innerHTML,/Alpha/);
  assert.match($('now-rota-list').innerHTML,/Bravo/);
  assert.match($('now-rota-list').innerHTML,/17:00/);
  $('settings-button').click();
  $('theme-button').value='dark';
  $('save-settings').click();
  $('month-tab').click();
  const list=$('next-days-list'), panel=$('sheet'), title=$('selected-date-title'), body=$('month-rota-list');
  assert.equal(list.innerHTML.match(/data-next-date=/g).length,30);
  buttons[2].click();
  const select=day=>list.emit('click',{target:{closest(){return {dataset:{nextDate:day}}}}});
  select('2027-01-30');
  assert.equal(panel.open,true);
  $('next-date').click(); $('next-date').click();
  assert.equal(title.dateTime,'2027-02-01');
  assert.match(title.innerHTML,/Monday.*1 February 2027/);
  assert.match(body.innerHTML,/Blue 2027-02-01/);
  assert.ok(body.innerHTML.includes(buttons[2].id));
  assert.ok(!body.innerHTML.includes(buttons[1].id+' Blue'));
  panel.emit('keydown',{key:'ArrowLeft'});
  assert.equal(title.dateTime,'2027-01-31');
  const swipe=(x,y)=>{panel.emit('touchstart',{touches:[{clientX:170,clientY:170}]});panel.emit('touchend',{touches:[],changedTouches:[{clientX:x,clientY:y}]})};
  swipe(70,175); assert.equal(title.dateTime,'2027-02-01');
  swipe(65,340); assert.equal(title.dateTime,'2027-02-01');
  swipe(270,170); assert.equal(title.dateTime,'2027-01-31');
  $('jump-date').click();
  assert.equal($('date-selection-content').open,true);
  $('date2027-01-12').click();
  assert.equal(title.dateTime,'2027-01-12');
  $('go-today').click();
  assert.equal(title.dateTime,'2027-01-01');
  for(let i=0;i<6;i++)$('previous-date').click();
  assert.equal(title.dateTime,'2026-12-29');
  assert.ok($('previous-date').disabled);
  $('close-day').click();
  assert.equal(panel.open,false);
  $('search-input').value='Blue 2027-01-14';
  $('search-input').emit('input');
  $('search-date2027-01-14').click();
  $('next-date').click();
  assert.equal(title.dateTime,'2027-01-15');
  assert.equal($('search-input').value,'Blue 2027-01-14');
  $('close-day').click();
  $('clear-search').click();
  buttons[0].click();
  select('2027-01-04');
  for(const b of buttons.slice(1))assert.ok(body.innerHTML.includes(b.id+' Blue'));
  for(let i=0;i<90;i++)$('next-date').click();
  assert.equal(title.dateTime,'2027-04-03');
  assert.ok($('next-date').disabled);
  $('close-day').click();
  fail(); $('refresh-button').click(); await flush();
  assert.match($('network-state').innerHTML,/Saved/);
  assert.doesNotMatch($('updated-label').textContent,/Updated/);
  select('2027-01-01');
  assert.match($('sheet-warning').innerHTML,/Saved/);
});

async function searchApp(opts) {
  const app=boot(opts);
  await app.flush();
  const $=app.byId, input=$('search-input'), toggle=$('hide-past-shifts');
  $('month-tab').click();
  function dates() {
    return [...$('search-results').innerHTML.matchAll(/data-search-date="([^"]+)"/g)].map(m=>m[1]);
  }
  function search(value) { input.value=value; input.emit('input'); return dates(); }
  function hide(checked) { toggle.checked=checked; toggle.emit('change'); return dates(); }
  return {...app, $, input, toggle, dates, search, hide};
}

test('search hides earlier shifts before pagination; switching it off restores history',async()=>{
  const { $, toggle, search, hide, buttons, dates }=await searchApp();
  assert.equal(toggle.checked,true);
  assert.equal($('search-options').hidden,true);
  const shown=search('Blue');
  assert.equal($('search-options').hidden,false);
  assert.equal(shown.length,12);
  assert.equal(shown[0],'2027-01-01');
  assert.equal(shown[11],'2027-01-12');
  assert.equal(hide(false)[0],'2026-12-29');
  assert.deepEqual(search('31/12/2026'),['2026-12-31']);
  assert.deepEqual(hide(true),[]);
  assert.match($('search-results').innerHTML,/Turn off/);
  assert.deepEqual(search('today'),['2027-01-01']);
  assert.deepEqual(search('tomorrow'),['2027-01-02']);
  buttons[2].click();
  assert.doesNotMatch($('search-results').innerHTML,new RegExp(buttons[1].id+' Blue'));
  assert.deepEqual(dates(),['2027-01-02']);
  $('clear-search').click();
  assert.equal($('search-options').hidden,true);
  assert.equal($('next-days-list').hidden,false);
  assert.equal($('next-days-list').innerHTML.match(/data-next-date=/g).length,30);
});

test('the filter uses actual cover changes for split cells, day and night, including the 08:00 boundary',async()=>{
  const {search,advance,dates,hide,$}=await searchApp();
  assert.equal(search('Bravo')[0],'2027-01-01'); // upcoming
  assert.equal(search('Alpha')[0],'2027-01-01'); // in progress
  advance('2027-01-01T17:00:00Z');
  assert.equal(dates()[0],'2027-01-02');
  assert.equal(search('Blue')[0],'2027-01-02');
  assert.equal(search('Bravo')[0],'2027-01-01');
  assert.doesNotMatch($('search-results').innerHTML.split('</button>')[0],/Alpha|Blue/);
  advance('2027-01-02T07:59:00Z');
  assert.equal(dates()[0],'2027-01-01');
  assert.equal(search('Green')[0],'2027-01-01');
  advance('2027-01-02T08:00:00Z');
  assert.equal(dates()[0],'2027-01-02');
  assert.equal(search('Alpha')[0],'2027-01-02');
  assert.equal(hide(false)[0],'2026-12-29');
  assert.match($('search-results').innerHTML,/Bravo/);
});

test('the choice survives reload, hospital filters and settings; search terms are not saved',async()=>{
  const data=new Map();
  const a=await searchApp({data});
  a.search('Blue');
  a.hide(false);
  a.buttons[1].click();
  a.$('settings-button').click();
  a.$('save-settings').click();
  const b=await searchApp({data});
  assert.equal(b.toggle.checked,false);
  assert.equal(b.input.value,'');
  assert.equal(b.search('Green')[0],'2026-12-29');
  b.hide(true);
  const c=await searchApp({data});
  assert.equal(c.toggle.checked,true);
  assert.equal(c.search('Green')[0],'2027-01-01');
  const blocked=await searchApp({unavailable:true});
  assert.equal(blocked.search('Green')[0],'2027-01-01');
  assert.equal(blocked.hide(false)[0],'2026-12-29');
});
