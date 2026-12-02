import { test, expect } from '@playwright/test';
import { encryptAttachment } from '../src/services/privateAttachment.js';

test('a browser reopens verified ciphertext across reloads without claiming phone delivery', async ({ page }) => {
    const owner = '1'.repeat(64), sender = '2'.repeat(64);
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=', 'base64');
    const photo = await encryptAttachment(new File([png], 'Local photo.png', {type:'image/png'}));
    const user = {id:'browser-recipient',nostrPubkey:owner,hostedKey:true,termsAccepted:true,communityAccess:true,
        role:'BUILDER',profile:{name:'Alex',avatar:'/icons/icon-192.png'}};
    const friend = {id:sender,userId:'friend',name:'Ana',following:true,followsYou:true};
    const directory = {rooms:[],people:[friend],categories:[],groups:[],permissions:{}};
    const message = {id:'3'.repeat(64),room:sender,recipient:owner,author:sender,name:'Ana',time:Date.now(),
        attachmentId:photo.id,fileTags:photo.tags};
    let downloads = 0, receipts = 0;
    await page.addInitScript(() => {
        localStorage.setItem('bies_token','test.'+btoa(JSON.stringify({exp:Math.floor(Date.now()/1000)+3600}))+'.local');
        localStorage.setItem('i18nextLng','en');
    });
    await page.route('**/api/**', async route => {
        const path = new URL(route.request().url()).pathname.replace(/^.*\/api/, '');
        if (path.endsWith('/received')) receipts++;
        if (path === '/community/attachments/'+photo.id) {
            downloads++;
            return route.fulfill({status:downloads===1?200:410,contentType:'application/octet-stream',body:Buffer.from(photo.bytes)});
        }
        // Switches answer with known slugs; until one does, guarded pages wait.
        const body = path==='/flags' ? {messages:true,community:true} : path==='/auth/me' ? user : path==='/community/rooms' ? directory
            : path==='/community/history' ? {directory,messages:[message]}
            : {data:[],count:0,flags:{},notifications:[]};
        await route.fulfill({json:body});
    });
    await page.goto('/messages?contact=friend');
    const open = page.getByRole('button',{name:'Open photo full screen'});
    await expect(open).toBeVisible();
    const stored = await page.evaluate(async ([owner,id]) => {
        const request = indexedDB.open('bies-encrypted-chat-media',1);
        const db = await new Promise(resolve=>{request.onsuccess=()=>resolve(request.result);});
        const get = db.transaction('files').objectStore('files').get([owner,id]);
        const bytes = await new Promise(resolve=>{get.onsuccess=()=>resolve(get.result);});
        db.close();
        return Array.from(new Uint8Array(bytes));
    }, [owner,photo.id]);
    expect(stored).toEqual([...new Uint8Array(photo.bytes)]);
    await page.reload();
    await expect(open).toBeVisible();
    await open.click();
    await expect(page.getByRole('button',{name:'Close photo'})).toBeVisible();
    expect(downloads).toBe(1);
    expect(receipts).toBe(0);
});
