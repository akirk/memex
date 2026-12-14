const {test} = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {chromium} = require('playwright');
const worker = execFileSync('php', [path.join(__dirname, 'offline-worker-fixture.php')], {encoding: 'utf8', env: {...process.env, TEST_APP_SHELL: '1'}});
const shellContent=execFileSync('php',[path.join(__dirname,'shell-content-fixture.php')],{encoding:'utf8'});
async function fixture(t, {beforeOpen, sidebarSaveDelay=0, contextOptions={}} = {}) {
    const records = new Map([['1', {id:'1', postId:1, slug:'project', title:'Project', content:'Original note', html:'<p>Original note</p>', parent:0, status:'publish', version:'v1', modified:'2026-01-01', tags:[], links:[], editable:true}]]);
    let account = 7, sidebar = null; const receipts = new Map(), sent = [];
    const server = http.createServer(async (req, res) => {
        const origin = `http://127.0.0.1:${server.address().port}`, address = new URL(req.url, origin);
        const config = {userId:7, scope:origin+'/memex/', ajaxUrl:origin+'/ajax', timezone:'UTC', workerUrl:origin+'/memex/offline-worker',sidebar};
        if (address.pathname === '/memex/offline-worker') { res.setHeader('Content-Type','application/javascript'); return res.end(worker.replaceAll('http://placeholder',origin)); }
        if (address.pathname.startsWith('/assets/')) {
            res.setHeader('Content-Type',address.pathname.endsWith('.css')?'text/css':'application/javascript');
            const name = path.basename(address.pathname);
            const file = ['memex-shell.js','memex-sidebar.js','memex.css'].includes(name) ? path.join(__dirname,'../assets',name) : name === 'marked.js' ? path.join(__dirname,'../assets/vendor/marked/marked.umd.js') : name === 'overtype.js' ? path.join(__dirname,'../assets/vendor/overtype/overtype.min.js') : path.join(__dirname,'../vendor/akirk/wp-app/assets',address.pathname.slice('/assets/'.length));
            return res.end(fs.readFileSync(file));
        }
        if (address.pathname === '/bootstrap') { res.setHeader('Content-Type','application/json'); return res.end(JSON.stringify({...config,userId:account})); }
        if (address.pathname === '/ajax') {
            res.setHeader('Content-Type','application/json');
            let body=''; for await (const chunk of req) body += chunk;
            const params = req.method === 'POST' ? new URLSearchParams(body) : address.searchParams;
            const action = params.get('action');
            const success = data => res.end(JSON.stringify({success:true,data}));
            if (action === 'memex_capture_session') return success({userId:account,nonce:'fresh'});
            if (action === 'memex_shell_notes') {
                const id=params.get('id');
                if (id) { const note=records.get(id)||Array.from(records.values()).find(n=>n.slug===id); if(note) return success({userId:account,note}); res.statusCode=404; return res.end(JSON.stringify({success:false,data:{message:'Not found'}})); }
                return success({userId:account,notes:Array.from(records.values()).map(({content,html,...note})=>note),next:null});
            }
            if(action==='memex_sidebar_save'){if(sidebarSaveDelay)await new Promise(resolve=>setTimeout(resolve,sidebarSaveDelay));sidebar=JSON.parse(params.get('sidebar'));return success({userId:account,sidebar});}
            const entry=JSON.parse(params.get('capture')); sent.push(entry);
            if (receipts.has(entry.id)) return success(receipts.get(entry.id));
            if (entry.kind==='note') {
                const id=String(records.size+1), note={...records.get('1'),id,postId:Number(id),slug:entry.daily?'daily-'+entry.daily:'note-'+id,daily:entry.daily||'',title:entry.title,content:entry.content,html:'<p>'+entry.content+'</p>',version:'v1',status:entry.publish?'publish':'draft'};records.set(id,note);
                const receipt={id:entry.id,postId:Number(id),note};receipts.set(entry.id,receipt);return success(receipt);
            }
            const prior=receipts.get(entry.baseOperation), target=String(Number(entry.noteId)||prior&&prior.postId), note=records.get(target);
            const baseline=prior?prior.note.version:entry.baseVersion;
            if (!note || baseline!==note.version) {res.statusCode=409;return res.end(JSON.stringify({success:false,data:{code:'conflict',message:'Server changed; review both versions.',note}}));}
            const saved={...note,title:entry.title,content:entry.content,html:'<p>'+entry.content+'</p>',version:'v'+(Number(note.version.slice(1))+1)};records.set(target,saved);
            const receipt={id:entry.id,postId:Number(target),note:saved};receipts.set(entry.id,receipt);return success(receipt);
        }
        const settings={url:origin+'/bootstrap',offline:config,worker:{url:config.workerUrl,scope:config.scope}};
        const generated=worker.replaceAll('http://placeholder',origin), workerConfig=JSON.parse(generated.split('\n')[0].slice('self.wpAppWorker = '.length,-1));
        Object.assign(settings.worker,{cacheMessageType:workerConfig.cacheMessageType,cacheStatusMessageType:workerConfig.cacheStatusMessageType,cacheName:workerConfig.cacheName,offlineUrl:workerConfig.offlineUrl,requiredUrls:workerConfig.precache});
        const runtimes=workerConfig.precache.filter(url=>url.includes('/assets/offline/'));
        res.setHeader('Content-Type','text/html');res.setHeader('X-Wp-App-Offline','7');
        res.end(`<!doctype html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/assets/memex.css">${runtimes.map(url=>'<script src="'+url+'"></script>').join('')}</head><body class="memex"><div data-wp-app-bootstrap='${JSON.stringify(settings)}'>${shellContent.replaceAll('http://placeholder',origin).replace('data-shell-offline>', 'data-shell-offline open>')}</div><script src="/assets/overtype.js"></script><script src="/assets/marked.js"></script><script src="/assets/memex-sidebar.js"></script><script src="/assets/memex-shell.js"></script></body>`);
    });
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const browser=await chromium.launch(), context=await browser.newContext(contextOptions), page=await context.newPage();
    t.after(async()=>{await browser.close();await new Promise(resolve=>server.close(resolve));});
    if(beforeOpen)await beforeOpen(page);
    await page.goto(`http://127.0.0.1:${server.address().port}/memex/`);
    await page.waitForFunction(()=>document.querySelector('[data-shell-view]').textContent.includes('Project'));
    await page.waitForFunction(()=>navigator.serviceWorker.controller);
    await page.waitForFunction(()=>document.querySelector('[data-shell-cache-status]').textContent==='App shell is available offline.');
    return {page,context,records,sent,sidebar(){return sidebar;},account(value){account=value;},async go(route){await page.goto(new URL('/memex/'+route,page.url()).href);}};
}
async function edit(f,title,content) {
    await f.page.locator('[data-shell-view] input[name=title]').fill(title);
    await f.page.locator('.overtype-input').fill(content);
    await f.page.getByRole('button',{name:'Save note',exact:true}).click();
    await f.page.waitForFunction(()=>!document.querySelector('[data-shell-editor]'));
}
test('opened notes have an editor offline without caching the editor page; edits survive a cold reload and sync',async t=>{
    const f=await fixture(t);await f.go('note/1');await f.page.getByRole('heading',{name:'Project',exact:true}).waitFor();
    await f.context.setOffline(true);await f.go('edit/1');await f.page.locator('.overtype-input').waitFor();
    await edit(f,'Offline project','Written offline');await f.page.reload();
    await f.page.waitForFunction(()=>document.querySelector('[data-shell-view]').textContent.includes('Written offline'));
    assert.match(await f.page.locator('[data-shell-pending]').innerText(),/1/);
    if(process.env.SHELL_SCREENSHOTS){await f.page.screenshot({path:'/tmp/memex-shell-desktop.png',fullPage:true});await f.page.setViewportSize({width:390,height:844});await f.page.screenshot({path:'/tmp/memex-shell-mobile.png',fullPage:true});}
    await f.context.setOffline(false);await f.page.getByRole('button',{name:'Sync now'}).click();
    await f.page.waitForFunction(()=>document.querySelector('[data-shell-pending]').textContent==='');
    assert.equal(f.records.get('1').content,'Written offline');
});
test('conflicting edits retain local content and require explicit review before overwriting the server',async t=>{
    const f=await fixture(t);await f.go('note/1');await f.page.getByRole('heading',{name:'Project',exact:true}).waitFor();await f.context.setOffline(true);await f.go('edit/1');await edit(f,'My title','My local edit');
    f.records.set('1',{...f.records.get('1'),content:'Other device edit',html:'<p>Other device edit</p>',version:'v2'});
    await f.context.setOffline(false);await f.page.getByRole('button',{name:'Sync now'}).click();await f.page.getByRole('link',{name:'Review versions'}).waitFor();
    assert.equal(f.records.get('1').content,'Other device edit');await f.page.getByRole('link',{name:'Review versions'}).click();await f.page.locator('[data-shell-conflict]').waitFor();
    assert.match(await f.page.locator('[data-shell-conflict]').innerText(),/Other device edit/);
    assert.equal(await f.page.locator('.overtype-input').inputValue(),'My local edit');
    await f.page.getByRole('button',{name:'Save my reviewed version'}).click();
    await f.page.waitForFunction(()=>document.querySelector('[data-shell-pending]').textContent==='');
    assert.equal(f.records.get('1').content,'My local edit');
    assert.equal(await f.page.locator('[data-shell-available-count]').textContent(),'(1)');
});
test('multiple offline edits replay in order using the preceding acknowledgment as the baseline',async t=>{
    const f=await fixture(t);await f.go('note/1');await f.page.getByRole('heading',{name:'Project',exact:true}).waitFor();await f.context.setOffline(true);await f.go('edit/1');await edit(f,'First edit','First edit');await f.go('edit/1');await edit(f,'Second edit','Second edit');
    await f.context.setOffline(false);await f.page.getByRole('button',{name:'Sync now'}).click();await f.page.waitForFunction(()=>document.querySelector('[data-shell-pending]').textContent==='');assert.equal(f.records.get('1').content,'Second edit');assert.ok(f.sent[1].baseOperation);
});
test('offline drafts restore and a changed signed-in account cannot open another account local data',async t=>{
    const f=await fixture(t);await f.go('note/1');await f.page.getByRole('heading',{name:'Project',exact:true}).waitFor();await f.context.setOffline(true);await f.go('edit/1');await f.page.locator('.overtype-input').fill('Unsubmitted draft');await f.page.getByText('Draft saved on this device.',{exact:true}).waitFor();await f.page.reload();await f.page.locator('.overtype-input').waitFor();assert.equal(await f.page.locator('.overtype-input').inputValue(),'Unsubmitted draft');
    f.account(8);await f.context.setOffline(false);await f.page.reload();await f.page.waitForFunction(()=>document.querySelector('[data-shell-status]').textContent.includes('account changed'));assert.doesNotMatch(await f.page.locator('[data-shell-view]').innerText(),/Unsubmitted draft/);
});


test('a new offline note can be edited again before its server ID exists',async t=>{
    const f=await fixture(t);await f.context.setOffline(true);await f.go('new');await f.page.locator('[data-shell-view] input[name=title]').fill('Local creation');await f.page.locator('.overtype-input').fill('Initial local content');await f.page.getByRole('button',{name:'Save draft',exact:true}).click();await f.page.getByRole('link',{name:'Edit note',exact:true}).click();await edit(f,'Local creation','Updated before upload');
    await f.context.setOffline(false);await f.page.getByRole('button',{name:'Sync now'}).click();await f.page.waitForFunction(()=>document.querySelector('[data-shell-pending]').textContent==='');assert.equal(f.records.get('2').content,'Updated before upload');assert.equal(f.records.size,2);assert.equal(new URL(f.page.url()).pathname,'/memex/note/2');
});

test('separate tabs preserve independent drafts for the same note',async t=>{
    const f=await fixture(t);await f.go('edit/1');await f.page.locator('.overtype-input').fill('First tab draft');await f.page.getByText('Draft saved on this device.',{exact:true}).waitFor();
    const second=await f.context.newPage();await second.goto(new URL('/memex/edit/1',f.page.url()).href);await second.locator('.overtype-input').fill('Second tab draft');await second.getByText('Draft saved on this device.',{exact:true}).waitFor();
    await f.page.reload();await f.page.locator('.overtype-input').waitFor();assert.equal(await f.page.locator('.overtype-input').inputValue(),'First tab draft');assert.equal(await second.locator('.overtype-input').inputValue(),'Second tab draft');
});

test('locally rendered Markdown cannot execute scripts or javascript links',async t=>{
    const f=await fixture(t);await f.go('note/1');await f.page.getByRole('heading',{name:'Project',exact:true}).waitFor();await f.context.setOffline(true);await f.go('edit/1');await edit(f,'Unsafe markup','<script>window.memexInjected=true</script>\n\n[bad](javascript:alert(1))');await f.page.waitForFunction(()=>document.querySelector('[data-shell-view] h1').textContent==='Unsafe markup');
    assert.equal(await f.page.evaluate(()=>!!window.memexInjected),false);assert.equal(await f.page.locator('[data-shell-view] script, [data-shell-view] a[href^="javascript:"]').count(),0);
});


test('an editor opened before a prior save is acknowledged retains the operation baseline',async t=>{
    const f=await fixture(t);await f.go('note/1');await f.page.getByRole('heading',{name:'Project',exact:true}).waitFor();await f.context.setOffline(true);await f.go('edit/1');await edit(f,'First edit','First edit');await f.go('edit/1');await f.page.locator('.overtype-input').fill('Second edit while first syncs');await f.page.getByText('Draft saved on this device.',{exact:true}).waitFor();
    await f.context.setOffline(false);await f.page.waitForFunction(()=>document.querySelector('[data-shell-pending]').textContent==='');
    await f.page.getByRole('button',{name:'Save note',exact:true}).click();await f.page.waitForFunction(()=>!document.querySelector('[data-shell-editor]'));await f.page.waitForFunction(()=>document.querySelector('[data-shell-pending]').textContent==='');assert.equal(f.records.get('1').content,'Second edit while first syncs');assert.equal(await f.page.locator('[data-shell-conflicts] li').count(),0);
});

test('failed local draft writes keep the editor open when navigating within the app',async t=>{
    const f=await fixture(t);await f.go('edit/1');await f.page.locator('.overtype-input').waitFor();
    await f.page.evaluate(()=>{const original=IDBObjectStore.prototype.put;IDBObjectStore.prototype.put=function(){if(this.name==='drafts')throw new DOMException('Storage quota exceeded','QuotaExceededError');return original.apply(this,arguments);};});
    await f.page.locator('.overtype-input').fill('Keep this unsaved text');await f.page.getByText('Could not save locally. Keep this page open and copy your text.',{exact:true}).waitFor();await f.page.getByRole('link',{name:'All notes',exact:true}).click();
    assert.equal(new URL(f.page.url()).pathname,'/memex/edit/1');assert.equal(await f.page.locator('.overtype-input').inputValue(),'Keep this unsaved text');
});

test('sidebar lists only folders and collapses nested branches', {timeout:15000}, async t => {
    const f = await fixture(t);
    const base = f.records.get('1');
    f.records.set('2', {...base,id:'2',postId:2,slug:'subfolder',title:'Subfolder',parent:1});
    f.records.set('3', {...base,id:'3',postId:3,slug:'leaf',title:'Leaf note',parent:2});
    await f.page.reload();
    const folders = f.page.locator('[data-shell-folders]');
    await folders.getByRole('link', {name:'Subfolder',exact:true,includeHidden:true}).waitFor({state:'attached'});
    assert.equal(await folders.getByRole('link', {name:'Leaf note',exact:true,includeHidden:true}).count(), 0);
    assert.equal(await folders.locator('details').count(), 1);
    assert.equal(await folders.locator('details').evaluate(el => el.open), false);
});


test('sidebar capture stays mounted on today and shares its draft with the daily input', {timeout:20000}, async t => {
    const f=await fixture(t);
    await f.context.setOffline(true);
    const sidebar=f.page.locator('[data-shell-quick-capture]');
    const area=sidebar.locator('textarea[name=content]');
    await area.fill('Remember this');
    await area.evaluate(el=>el.dataset.stableCapture='yes');
    const sidebarBefore=await sidebar.boundingBox();
    assert.equal(await area.getAttribute('rows'),'2');
    await sidebar.getByRole('button',{name:'Toggle checkbox at start of entry'}).click();
    assert.equal(await area.inputValue(),'[ ] Remember this');
    assert.match(await sidebar.locator('time').textContent(),/^\d{2}:\d{2}$/);
    await f.page.getByRole('link',{name:'Today',exact:true}).click();
    const input=f.page.locator('#selected-note-content input[name=content]');
    await input.waitFor();
    assert.equal(await input.inputValue(),'[ ] Remember this');
    assert.equal(await sidebar.locator('form').count(),1);
    assert.equal(await area.getAttribute('data-stable-capture'),'yes');
    assert.deepEqual(await sidebar.boundingBox(),sidebarBefore);
    await input.fill('[ ] Updated from the daily input');
    assert.equal(await area.inputValue(),'[ ] Updated from the daily input');
    await input.evaluate(el=>el.dataset.stableCapture='daily');
    await f.page.evaluate(()=>window.dispatchEvent(new Event('online')));
    await f.page.waitForFunction(()=>document.querySelector('[data-shell-status]').textContent.includes('fetch'));
    assert.equal(await input.getAttribute('data-stable-capture'),'daily');
    await f.page.reload();
    await f.page.waitForFunction(()=>document.querySelector('#selected-note-content input[name=content]')?.value==='[ ] Updated from the daily input');
    await f.page.locator('#selected-note-content').getByRole('button',{name:'Capture',exact:true}).click();
    await f.page.locator('#selected-note-content p').filter({hasText:'[ ] Updated from the daily input'}).waitFor();
    assert.equal(f.sent.length,0);
    await f.page.getByRole('link',{name:'All notes',exact:true}).click();
    await sidebar.locator('textarea').waitFor();
    assert.equal(await sidebar.locator('textarea').inputValue(),'');
});

test('daily notes retain calendar, existing-day links, backfill drafts, and no future links', {timeout:20000}, async t => {
    const f=await fixture(t),today=new Date().toISOString().slice(0,10),month=today.slice(0,7),past=month+'-01';
    f.records.set('2',{...f.records.get('1'),id:'2',postId:2,slug:'daily-'+today,title:today,daily:today,content:'Existing daily entry',html:'<p>Existing daily entry</p>'});
    await f.page.reload();await f.page.getByRole('link',{name:'Today',exact:true}).click();
    await f.page.locator('#selected-note-content').filter({hasText:'Existing daily entry'}).waitFor();
    assert.match(new URL(f.page.url()).pathname,/note\/daily-/);
    await f.page.locator('#selected-note-content input[name=content]').waitFor();
    const calendar=f.page.getByRole('region',{name:'Daily notes calendar'});
    await calendar.getByRole('link',{name:'Open daily note for '+today,exact:true}).waitFor();
    assert.equal(await calendar.locator('[aria-label="Next month"]').getAttribute('aria-disabled'),'true');
    await calendar.getByRole('link',{name:'Write a draft daily note for '+past,exact:true}).click();
    await f.page.getByText('Unsaved daily draft. Save to keep it unpublished, or publish when ready.',{exact:true}).waitFor();
    assert.equal(await f.page.locator('[data-shell-view] input[name=title]').inputValue(),past);
    assert.equal(f.records.size,2);assert.equal(f.sent.length,0);
    await f.page.getByRole('button',{name:'Publish',exact:true}).waitFor();
    await f.context.setOffline(true);
    await f.page.locator('.overtype-input').fill('Backfilled daily');
    await f.page.getByRole('button',{name:'Save draft',exact:true}).click();
    await f.page.waitForFunction(()=>!document.querySelector('[data-shell-editor]'));
    await f.context.setOffline(false);
    await f.page.waitForFunction(()=>document.querySelector('[data-shell-pending]').textContent==='');
    assert.equal(f.sent[0].daily,past);assert.equal(f.sent[0].publish,false);
});

test('Orphans retains the shared navigation and includes notes with outgoing but no incoming links', {timeout:20000}, async t => {
    const f=await fixture(t),base=f.records.get('1');
    f.records.set('1',{...base,links:[2]});f.records.set('2',{...base,id:'2',postId:2,slug:'target',title:'Target',links:[]});
    await f.page.reload();
    const before=await f.page.locator('.memex-nav a').allTextContents();
    assert.deepEqual(before,['Home','All notes','Today','Reminders','Search','Graph','Tags','Orphans','Broken links','Import','Export']);
    await f.page.getByRole('link',{name:'Orphans',exact:true}).click();
    await f.page.getByRole('heading',{name:'Orphan notes',exact:true}).waitFor();
    await f.page.locator('[data-shell-view]').getByRole('link',{name:'Project',exact:true}).waitFor();
    assert.equal(await f.page.locator('[data-shell-view]').getByRole('link',{name:'Target',exact:true}).count(),0);
    assert.deepEqual(await f.page.locator('.memex-nav a').allTextContents(),before);
});

test('graph preserves main linked-note filtering, counts, and unlinked list', {timeout:20000}, async t => {
    const f=await fixture(t),base=f.records.get('1');
    f.records.set('1',{...base,links:[1,2,2,999]});f.records.set('2',{...base,id:'2',postId:2,title:'Beta',links:[]});f.records.set('3',{...base,id:'3',postId:3,title:'Lonely',links:[]});
    await f.go('graph');
    await f.page.getByText('2 linked notes, 1 links; 1 notes without links are not shown.',{exact:true}).waitFor();
    const graph=JSON.parse(await f.page.locator('[data-graph]').getAttribute('data-graph'));
    assert.deepEqual(graph.nodes.map(note=>note.id),['1','2']);assert.deepEqual(graph.edges,[{from:'1',to:'2'}]);
    await f.page.locator('.memex-graph-unlinked').getByRole('link',{name:'Lonely',exact:true}).waitFor();
    f.records.delete('2');await f.page.reload();
    await f.page.getByText('0 linked notes, 0 links; 2 notes without links are not shown.',{exact:true}).waitFor();
    assert.equal(await f.page.locator('[data-graph]').count(),0);
    await f.page.getByRole('link',{name:'by tag',exact:true}).waitFor();
});

test('graph shows the latest ten unlinked notes and its original empty state', {timeout:20000}, async t => {
    const f=await fixture(t),base=f.records.get('1');f.records.clear();
    for(let i=1;i<=12;i++)f.records.set(String(i),{...base,id:String(i),postId:i,title:'Note '+i,links:[],created:'2026-01-'+String(i).padStart(2,'0')+' 12:00:00'});
    await f.go('graph');await f.page.getByRole('heading',{name:'Latest 10 of 12 notes without links',exact:true}).waitFor();
    assert.equal(await f.page.locator('.memex-graph-unlinked li').count(),10);
    assert.equal(await f.page.locator('.memex-graph-unlinked li').first().textContent(),'Note 12');
    assert.equal(await f.page.locator('.memex-graph-unlinked').getByRole('link',{name:'Note 2',exact:true}).count(),0);
    f.records.clear();await f.page.reload();await f.page.getByText('No notes to graph yet.',{exact:true}).waitFor();
});

test('older dailies retain sidebar capture and the calendar follows leap years and month selection', {timeout:20000}, async t => {
    const f=await fixture(t),base=f.records.get('1');
    f.records.set('2',{...base,id:'2',postId:2,slug:'daily-2024-02-29',daily:'2024-02-29',title:'February day'});
    await f.go('note/2?month=2024-02');await f.page.getByRole('heading',{name:'February day daily',exact:true}).waitFor();
    const calendar=f.page.locator('[data-daily-calendar]');
    await calendar.getByRole('link',{name:'Open daily note for 2024-02-29',exact:true}).waitFor();
    assert.equal(await calendar.locator('[data-calendar-date="2024-02-30"]').count(),0);
    await f.page.locator('[data-shell-quick-capture] textarea').waitFor();
    assert.equal(await f.page.locator('#selected-note-content form').count(),0);
    await calendar.getByRole('link',{name:'Previous month',exact:true}).click();
    assert.equal(await calendar.getAttribute('data-month'),'2024-01');
    await calendar.getByRole('link',{name:'Next month',exact:true}).click();
    assert.equal(await calendar.getAttribute('data-month'),'2024-02');
});


test('fresh previews replace encoded cached excerpts without replacing offline bodies or pending edits', {timeout:20000}, async t => {
    const f=await fixture(t);
    f.records.set('1',{...f.records.get('1'),excerpt:'04:53 &middot; Existing entry'});
    await f.go('note/1');await f.page.getByRole('heading',{name:'Project',exact:true}).waitFor();
    f.records.set('1',{...f.records.get('1'),excerpt:'04:53 · Existing entry'});
    await f.go('');
    const preview=f.page.locator('[data-shell-view] .memex-note-list-item p');
    await preview.filter({hasText:'04:53 · Existing entry'}).waitFor();
    assert.equal(await preview.textContent(),'04:53 · Existing entry');
    await f.context.setOffline(true);await f.page.reload();
    await preview.filter({hasText:'04:53 · Existing entry'}).waitFor();
    await f.go('edit/1');await edit(f,'Local preview','Unsynced local body');
    await f.go('');await preview.filter({hasText:'Unsynced local body'}).waitFor();
    assert.equal(await preview.textContent(),'Unsynced local body');
});

test('backlink previews use refreshed text on both note and backlinks pages offline', {timeout:20000}, async t => {
    const f=await fixture(t),base=f.records.get('1');
    f.records.set('1',{...base,links:[2],excerpt:'04:53 &middot; Refers to target'});
    f.records.set('2',{...base,id:'2',postId:2,slug:'target',title:'Target',excerpt:'Target note'});
    await f.go('note/1');await f.page.getByRole('heading',{name:'Project',exact:true}).waitFor();
    f.records.set('1',{...f.records.get('1'),excerpt:'04:53 · Refers to target'});
    await f.go('note/2');
    const preview=f.page.locator('[data-shell-view] .memex-note-list-item p');
    await preview.filter({hasText:'04:53 · Refers to target'}).waitFor();
    assert.equal(await preview.textContent(),'04:53 · Refers to target');
    await f.page.getByRole('link',{name:'Backlinks',exact:true}).click();
    await f.page.getByRole('heading',{name:'Backlinks: Target',exact:true}).waitFor();
    assert.equal(await preview.textContent(),'04:53 · Refers to target');
    await f.context.setOffline(true);await f.page.reload();
    await preview.filter({hasText:'04:53 · Refers to target'}).waitFor();
    assert.equal(await preview.textContent(),'04:53 · Refers to target');
});

async function storedNotes(f) {
    return f.page.evaluate(async()=>{
        const storage=new WpAppStorage({scope:location.origin+'/memex/',userId:7,databaseName:'memex-capture:'+location.origin+'/memex/:7'});
        try{return {records:await storage.rows('records'),entries:await storage.rows('entries'),drafts:await storage.rows('drafts')};}finally{await storage.close();}
    });
}

test('one notes collection distinguishes metadata from downloaded bodies', {timeout:20000}, async t=>{
    const f=await fixture(t);
    assert.equal(await f.page.locator('[data-shell-available-count]').textContent(),'(0)');
    f.records.set('2',{...f.records.get('1'),id:'2',postId:2,slug:'second',title:'Second note'});
    await f.go('note/1');await f.page.getByRole('heading',{name:'Project',exact:true}).waitFor();
    await f.go('');await f.page.locator('[data-shell-view]').getByRole('link',{name:'Second note',exact:true}).waitFor();
    const stored=await storedNotes(f),records=stored.records.map(row=>row.value);
    assert.equal(stored.records.every(row=>row.collection==='notes'),true);
    assert.equal(records.length,2);assert.equal(records.filter(note=>note.body).length,1);
    assert.equal(records.find(note=>note.id==='1').body.content,'Original note');
    assert.equal(records.some(note=>Object.hasOwn(note,'content')),false);
    assert.equal(await f.page.locator('[data-shell-available-count]').textContent(),'(1)');
    await f.context.setOffline(true);await f.go('note/2');
    await f.page.getByText('This note has not been downloaded. Open it online once to make its content and editor available offline.',{exact:true}).waitFor();
    await f.go('note/1');await f.page.locator('#selected-note-content').filter({hasText:'Original note'}).waitFor();
});

test('metadata refresh preserves the downloaded body version used for offline conflict checks', {timeout:20000}, async t=>{
    const f=await fixture(t);await f.go('note/1');await f.page.getByRole('heading',{name:'Project',exact:true}).waitFor();await f.page.waitForLoadState('networkidle');
    f.records.set('1',{...f.records.get('1'),content:'Changed elsewhere',html:'<p>Changed elsewhere</p>',excerpt:'New server preview',version:'v2'});
    await f.go('');await f.page.getByText('New server preview',{exact:true}).waitFor();
    const note=(await storedNotes(f)).records.find(row=>row.collection==='notes').value;
    assert.equal(note.version,'v2');assert.equal(note.body.version,'v1');assert.equal(note.body.content,'Original note');
    await f.context.setOffline(true);await f.go('edit/1');await edit(f,'My version','Offline edit from older body');
    await f.context.setOffline(false);await f.page.getByRole('link',{name:'Review versions',exact:true}).waitFor();
    assert.equal(f.sent[0].baseVersion,'v1');assert.equal(f.records.get('1').content,'Changed elsewhere');
});

test('consolidation preserves cached bodies, pending creations, drafts, and stable local IDs offline', {timeout:20000}, async t=>{
    const f=await fixture(t);await f.context.setOffline(true);
    await f.page.evaluate(async()=>{
        const scope=location.origin+'/memex/',storage=new WpAppStorage({scope,userId:7,databaseName:'memex-capture:'+scope+':7'}),local=new WpAppLocalData(storage);
        const base={id:'1',postId:1,slug:'project',title:'Project',parent:0,status:'publish',editable:true,links:[],tags:[],version:'v1'};
        try{
            await local.replace('index',[{...base,excerpt:'Fresh preview',version:'v2'},{...base,id:'2',postId:2,slug:'second',title:'Second note'}]);
            await local.replace('notes',[{...base,content:'Cached original body',html:'<p>Cached original body</p>',excerpt:'Old preview'},{...base,id:'local-new',postId:0,title:'Unsynced creation',content:'Pending text',html:'',pending:true,lastOperation:'operation-1'}]);
            await storage.transaction(['entries','drafts'],'readwrite',tx=>{
                tx.objectStore('entries').put({id:'operation-1',localId:'local-new',kind:'note',title:'Unsynced creation',content:'Pending text',parent:0,userId:7,createdAt:'2026-01-01T12:00:00Z'});
                tx.objectStore('drafts').put({id:'shell-edit:1:existing-tab',title:'Unsubmitted draft',content:'Keep this draft',baseVersion:'v1'});
            });
        }finally{await storage.close();}
    });
    await f.page.reload();await f.page.locator('[data-shell-view]').getByRole('link',{name:'Unsynced creation',exact:true}).waitFor();
    const stored=await storedNotes(f),records=stored.records.map(row=>row.value),note=records.find(note=>note.id==='1');
    assert.equal(stored.records.every(row=>row.collection==='notes'),true);
    assert.equal(records.length,3);assert.equal(note.excerpt,'Fresh preview');assert.equal(note.version,'v2');assert.equal(note.body.version,'v1');
    assert.equal(note.body.content,'Cached original body');assert.equal(records.find(note=>note.id==='local-new').body.content,'Pending text');
    assert.equal(stored.entries.length,1);assert.equal(stored.drafts.find(draft=>draft.id==='shell-edit:1:existing-tab').content,'Keep this draft');
    await f.page.reload();await f.page.locator('[data-shell-view]').getByRole('link',{name:'Unsynced creation',exact:true}).waitFor();
    assert.equal((await storedNotes(f)).records.length,3);
    await f.go('note/1');await f.page.locator('#selected-note-content').filter({hasText:'Cached original body'}).waitFor();
});

test('acknowledging a creation collapses metadata discovered under its server ID into the local record', {timeout:20000}, async t=>{
    const f=await fixture(t);await f.context.setOffline(true);await f.go('new');
    await f.page.locator('[data-shell-view] input[name=title]').fill('Created offline');
    await f.page.locator('.overtype-input').fill('Local creation body');
    await f.page.getByRole('button',{name:'Save draft',exact:true}).click();
    await f.page.getByRole('heading',{name:'Created offline',exact:true}).waitFor();
    const localId=(await storedNotes(f)).entries[0].localId;
    await f.page.route('**/ajax',async route=>{
        const params=new URLSearchParams(route.request().postData()||'');
        if(params.get('action')!=='memex_capture_sync')return route.continue();
        const response=await route.fetch(),receipt=(await response.json()).data;
        await f.page.evaluate(async note=>{
            const scope=location.origin+'/memex/',storage=new WpAppStorage({scope,userId:7,databaseName:'memex-capture:'+scope+':7'});
            try{const {content,html,...metadata}=note;await new WpAppLocalData(storage).put('notes',metadata);}finally{await storage.close();}
        },receipt.note);
        await route.fulfill({response});
    });
    await f.context.setOffline(false);await f.page.getByRole('button',{name:'Sync now',exact:true}).click();
    await f.page.waitForFunction(()=>document.querySelector('[data-shell-pending]').textContent==='');
    const records=(await storedNotes(f)).records.filter(row=>row.collection==='notes'&&row.value.postId===2);
    assert.equal(records.length,1);assert.equal(records[0].value.id,localId);assert.equal(records[0].value.body.content,'Local creation body');
});

test('a failed consolidation rolls back before deleting existing notes or metadata', {timeout:20000}, async t=>{
    const f=await fixture(t);await f.context.setOffline(true);
    await f.page.evaluate(async()=>{
        const scope=location.origin+'/memex/',storage=new WpAppStorage({scope,userId:7,databaseName:'memex-capture:'+scope+':7'}),local=new WpAppLocalData(storage);
        try{await local.replace('notes',[{id:'1',postId:1,title:'Project',content:'Keep cached text',html:'<p>Keep cached text</p>',version:'v1'}]);await local.replace('index',[{id:'1',postId:1,title:'Project',excerpt:'Preview',version:'v1'}]);}finally{await storage.close();}
        sessionStorage.setItem('fail-consolidation','1');
    });
    await f.page.addInitScript(()=>{
        const put=IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put=function(value){if(sessionStorage.getItem('fail-consolidation')==='1'&&this.name==='records'&&value.value?.body)throw new DOMException('Quota exceeded','QuotaExceededError');return put.apply(this,arguments);};
    });
    await f.page.reload();await f.page.getByText('The app could not open its local data or verify the session. Your saved work has not been cleared. Reopen Memex online with the same account.',{exact:true}).waitFor();
    const before=await storedNotes(f);
    assert.equal(before.records.length,2);assert.equal(before.records.find(row=>row.collection==='notes').value.content,'Keep cached text');
    await f.page.evaluate(()=>sessionStorage.removeItem('fail-consolidation'));await f.page.reload();
    await f.page.locator('[data-shell-view]').getByRole('link',{name:'Project',exact:true}).waitFor();
    const after=await storedNotes(f);assert.equal(after.records.length,1);assert.equal(after.records[0].value.body.content,'Keep cached text');
});


test('sidebar capture is visible before app JavaScript starts and is enhanced without moving navigation', {timeout:20000}, async t=>{
    let initial;
    const f=await fixture(t,{beforeOpen:async page=>{
        await page.route('**/assets/memex-shell.js',async route=>{
            await page.locator('[data-shell-quick-capture] textarea').waitFor();
            initial=await page.evaluate(()=>{
                const field=document.querySelector('[data-shell-quick-capture] textarea'),form=field.form;
                field.dataset.initialCapture='yes';
                return {disabled:field.disabled,busy:form.getAttribute('aria-busy'),navTop:document.querySelector('.memex-nav').getBoundingClientRect().top,height:form.getBoundingClientRect().height};
            });
            await route.continue();
        });
    }});
    const after=await f.page.evaluate(()=>{
        const field=document.querySelector('[data-shell-quick-capture] textarea');
        return {same:field.dataset.initialCapture==='yes',disabled:field.disabled,navTop:document.querySelector('.memex-nav').getBoundingClientRect().top,height:field.form.getBoundingClientRect().height};
    });
    assert.equal(initial.disabled,true);assert.equal(initial.busy,'true');
    assert.equal(after.same,true);assert.equal(after.disabled,false);
    assert.equal(after.navTop,initial.navTop);assert.equal(after.height,initial.height);
});


test('a new ordinary note can be published directly from its editor', async t => {
    const f = await fixture(t);
    await f.go('new');
    await f.page.locator('[data-shell-view] input[name=title]').fill('Published from new');
    await f.page.locator('.overtype-input').fill('Ready to share');
    const synced = f.page.waitForResponse(response => response.request().method() === 'POST' && response.request().postData().includes('action=memex_capture_sync'));
    await f.page.getByRole('button', {name:'Publish', exact:true}).click();
    assert.equal((await (await synced).json()).success, true);
    assert.equal(f.sent.length, 1);
    assert.equal(f.sent[0].publish, true);
    assert.equal(Array.from(f.records.values()).find(note => note.title === 'Published from new').status, 'publish');
});


test('task clicks stay interactive and formatted while offline, then sync immediately online', {timeout:15000}, async t => {
    const f = await fixture(t);
    f.records.set('1', {...f.records.get('1'), slug:'welcome-to-memex', content:'## Things to try\n\n- [x] Open a note\n- [ ] Tick a checkbox here', html:'<h2>Things to try</h2><ul><li><input type="checkbox" checked> Open a note</li><li><input type="checkbox"> Tick a checkbox here</li></ul>'});
    await f.go('note/welcome-to-memex/');
    await f.page.locator('#selected-note-content input[type=checkbox]').nth(1).waitFor();
    await f.context.setOffline(true);
    await f.page.locator('#selected-note-content input[type=checkbox]').nth(1).click();
    await f.page.getByRole('status').filter({hasText:'Saved locally'}).waitFor();
    const tasks = f.page.locator('#selected-note-content input[type=checkbox]');
    assert.equal(await tasks.count(), 2);
    assert.equal(await tasks.nth(1).isChecked(), true);
    assert.equal(await f.page.locator('#selected-note-content .syntax-marker').count(), 0);
    assert.equal(await f.page.locator('#selected-note-content h2').textContent(), 'Things to try');
    await tasks.nth(0).click();
    await f.page.waitForFunction(()=>document.querySelector('[data-shell-pending]').textContent==='(2)');
    await f.page.reload();
    await f.page.locator('#selected-note-content input[type=checkbox]').nth(1).waitFor();
    assert.equal(await tasks.nth(0).isChecked(), false);
    assert.equal(await tasks.nth(1).isChecked(), true);
    await f.context.setOffline(false);
    await f.page.getByRole('button',{name:'Sync now'}).click();
    await f.page.waitForFunction(()=>document.querySelector('[data-shell-pending]').textContent==='');
    assert.equal(f.records.get('1').content, '## Things to try\n\n- [ ] Open a note\n- [x] Tick a checkbox here');
});


test('standalone and daily task markers become live checkboxes after saving', {timeout:15000}, async t => {
    const f = await fixture(t);
    await f.go('note/1');
    await f.page.getByRole('link',{name:'Edit note',exact:true}).click();
    await f.context.setOffline(true);
    const content = '```\n[ ] Code sample\n```\n\n[ ] Buy milk\n[x] Call back\n\n**06:16** · [ ] Launch Shared Workers\n\n- [ ] List task\n\n`[ ] Literal`\n\n\\[ ] Escaped';
    await edit(f, 'Tasks', content);
    const tasks = f.page.locator('#selected-note-content input[type=checkbox]');
    assert.equal(await tasks.count(), 4);
    assert.equal(await tasks.nth(1).isChecked(), true);
    await tasks.nth(0).click();
    await f.page.waitForFunction(()=>document.querySelector('[data-shell-pending]').textContent==='(2)');
    await tasks.nth(2).click();
    await f.page.waitForFunction(()=>document.querySelector('[data-shell-pending]').textContent==='(3)');
    await f.page.reload();
    await tasks.nth(3).waitFor();
    assert.equal(await tasks.nth(0).isChecked(), true);
    assert.equal(await tasks.nth(2).isChecked(), true);
    assert.equal(await f.page.locator('#selected-note-content pre').textContent(), '[ ] Code sample\n');
    await f.page.getByRole('link',{name:'Edit note',exact:true}).click();
    assert.equal(await f.page.locator('.overtype-input').inputValue(), content.replace('[ ] Buy milk','[x] Buy milk').replace('· [ ]','· [x]'));
});

test('sidebar settings save a search-only layout, order links, and remain available offline', {timeout:15000}, async t => {
    const f=await fixture(t,{sidebarSaveDelay:120});
    await f.go('settings');
    const form=f.page.locator('[data-sidebar-settings]');
    await form.getByLabel('Search form',{exact:true}).check();
    assert.equal(await f.page.locator('.memex-sidebar-search').isVisible(),true);
    assert.equal(await form.getByRole('button',{name:'Save settings',exact:true}).count(),0);
    for(const label of ['Quick capture','Navigation','Folders','New note','Offline & sync'])await form.getByLabel(label,{exact:true}).uncheck();
    const handle=await form.getByRole('button',{name:'Move Search form',exact:true}).boundingBox();
    const target=await form.locator('fieldset').first().locator('li').first().boundingBox();
    await f.page.mouse.move(handle.x+handle.width/2,handle.y+handle.height/2);
    await f.page.mouse.down();
    await f.page.mouse.move(target.x+target.width/2,target.y+target.height/2,{steps:8});
    assert.equal(await f.page.locator('.memex-sidebar-body > [data-sidebar-section]').first().getAttribute('data-sidebar-section'),'search');
    await f.page.mouse.up();
    await form.getByRole('button',{name:'Move Today',exact:true}).dragTo(form.locator('fieldset').nth(1).locator('li').first());
    await form.getByLabel('Graph',{exact:true}).uncheck();
    await form.getByText('Settings saved.',{exact:true}).waitFor();
    assert.deepEqual(await f.page.locator('.memex-sidebar-body > [data-sidebar-section]:visible').evaluateAll(items=>items.map(item=>item.dataset.sidebarSection)),['search']);
    assert.deepEqual(f.sidebar().navigation[0],{id:'daily',visible:true});
    assert.equal(f.sidebar().navigation.find(item=>item.id==='graph').visible,false);
    const search=f.page.getByRole('search',{name:'Search notes'});
    await search.getByRole('searchbox').fill('Project');
    await search.getByRole('button',{name:'Search',exact:true}).click();
    await f.page.locator('[data-shell-view]').getByRole('link',{name:'Project',exact:true}).waitFor();
    assert.equal(await f.page.getByRole('searchbox',{name:'Search your notes'}).inputValue(),'Project');
    // Remove the local copy to exercise the account's saved server preference.
    await f.page.evaluate(async()=>{
        const db=await new Promise((resolve,reject)=>{const request=indexedDB.open('memex-capture:'+location.origin+'/memex/:7');request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});
        await new Promise((resolve,reject)=>{const tx=db.transaction('meta','readwrite');tx.objectStore('meta').delete('sidebar-settings');tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);});db.close();
    });
    await f.go('settings');
    await form.getByLabel('Search form',{exact:true}).waitFor();
    assert.equal(await form.getByLabel('Quick capture',{exact:true}).isChecked(),false);
    assert.equal(await form.getByLabel('Search form',{exact:true}).isChecked(),true);
    await f.context.setOffline(true);
    await f.page.reload();
    await form.getByLabel('Search form',{exact:true}).waitFor();
    assert.equal(await form.getByLabel('Search form',{exact:true}).isChecked(),true);
    await form.getByRole('button',{name:'Restore defaults',exact:true}).click();
    await form.getByText('Saved on this device. Your settings will sync when you are online.',{exact:true}).waitFor();
    assert.equal(await f.page.locator('[data-shell-quick-capture]').isVisible(),true);
    assert.equal(await search.isVisible(),false);
});

test('idle sync preserves list nodes and text selection while row backgrounds open notes', {timeout:15000}, async t => {
    const f=await fixture(t);
    const base=f.records.get('1');
    f.records.set('1',{...base,excerpt:'A selectable preview with several words.'});
    f.records.set('2',{...base,id:'2',postId:2,title:'Child',slug:'child',parent:1});
    await f.page.reload();
    const row=f.page.locator('li.memex-note-list-item').filter({has:f.page.getByRole('link',{name:'Project',exact:true})});
    await row.locator('p').waitFor();
    await row.evaluate(element=>{window.noteRowBeforeSync=element;window.folderBeforeSync=document.querySelector('[data-shell-folders] a');});
    const box=await row.locator('p').boundingBox();
    await f.page.mouse.move(box.x+2,box.y+box.height/2);
    await f.page.mouse.down();
    await f.page.mouse.move(box.x+130,box.y+box.height/2,{steps:12});
    await f.page.mouse.up();
    const selected=await f.page.evaluate(()=>window.getSelection().toString());
    assert.ok(selected.length>0);
    assert.equal(new URL(f.page.url()).pathname,'/memex/');
    // The real retry timer runs every five seconds, even with an empty queue.
    await f.page.waitForTimeout(6000);
    assert.equal(await row.evaluate(element=>element===window.noteRowBeforeSync),true);
    assert.equal(await f.page.evaluate(()=>document.querySelector('[data-shell-folders] a')===window.folderBeforeSync),true);
    assert.equal(await f.page.evaluate(()=>window.getSelection().toString()),selected);
    await row.locator('p').dblclick({position:{x:30,y:10}});
    assert.equal(new URL(f.page.url()).pathname,'/memex/');
    const bounds=await row.boundingBox();
    await row.click({position:{x:bounds.width-8,y:8}});
    await f.page.locator('[data-shell-view]').getByRole('heading',{name:'Project',exact:true}).waitFor();
});

test('sidebar order saves after touch dragging and keyboard moves; cancelled drags restore the layout', {timeout:15000}, async t => {
    const f=await fixture(t,{contextOptions:{hasTouch:true,isMobile:true,viewport:{width:390,height:844}}});
    await f.go('settings');
    const form=f.page.locator('[data-sidebar-settings]'), sections=form.locator('fieldset').first();
    const touch=await f.context.newCDPSession(f.page);
    async function drag(from, to, cancel=false) {
        await from.scrollIntoViewIfNeeded();
        const start=await from.boundingBox(), end=await to.boundingBox();
        const x=start.x+start.width/2,y=start.y+start.height/2,tx=end.x+end.width/2,ty=end.y+end.height/2;
        await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
        for(let i=1;i<=6;i++)await touch.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:x+(tx-x)*i/6,y:y+(ty-y)*i/6}]});
        await touch.send('Input.dispatchTouchEvent',{type:cancel?'touchCancel':'touchEnd',touchPoints:[]});
    }
    await drag(form.getByRole('button',{name:'Move Search form',exact:true}),sections.locator('li').first());
    await form.getByText('Settings saved.',{exact:true}).waitFor();
    assert.equal(f.sidebar().sections[0].id,'search');
    await form.getByRole('button',{name:'Move Quick capture',exact:true}).press('ArrowUp');
    await form.getByText('Settings saved.',{exact:true}).waitFor();
    assert.equal(f.sidebar().sections[0].id,'quick-capture');
    await drag(form.getByRole('button',{name:'Move Quick capture',exact:true}),sections.locator('li').nth(1),true);
    assert.equal(await sections.locator('li').first().getAttribute('data-setting-id'),'quick-capture');
    assert.equal(await f.page.locator('.memex-sidebar-body > [data-sidebar-section]').first().getAttribute('data-sidebar-section'),'quick-capture');
});

test('note previews retain read-only checked and unchecked tasks, including offline edits', {timeout:15000}, async t => {
    const f=await fixture(t);
    f.records.set('1',{...f.records.get('1'),excerpt:'Tasks ☐ Open task ☑ Done & <unsafe>'});
    await f.page.reload();
    const row=f.page.locator('li.memex-note-list-item').filter({has:f.page.getByRole('link',{name:'Project',exact:true})});
    const checks=row.locator('input[type=checkbox]');
    await row.locator('p').waitFor();
    assert.equal(await checks.count(),2);
    assert.equal(await checks.nth(0).isChecked(),false);
    assert.equal(await checks.nth(1).isChecked(),true);
    assert.equal(await checks.nth(0).isDisabled(),true);
    assert.equal(await checks.nth(1).isDisabled(),true);
    assert.match(await row.locator('p').textContent(),/Done & <unsafe>/);
    assert.equal(await row.locator('unsafe').count(),0);
    await f.go('edit/1');
    await f.page.locator('.overtype-input').waitFor();
    await f.context.setOffline(true);
    await edit(f,'Project','- [x] Open task\n- [ ] Done task');
    await f.page.getByRole('link',{name:'All notes',exact:true}).click();
    await checks.nth(1).waitFor();
    assert.equal(await checks.nth(0).isChecked(),true);
    assert.equal(await checks.nth(1).isChecked(),false);
    assert.equal(await checks.nth(0).isDisabled(),true);
});
