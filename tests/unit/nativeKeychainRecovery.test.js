// Exercise the native bridge contract, including iOS returning null while locked.
import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = globalThis;
globalThis.webkit = {messageHandlers:{bridge:{}}};
const methods = ['setSynchronizeKeychain','internalGetItem','internalSetItem','internalRemoveItem'];
globalThis.Capacitor = {
    isNativePlatform:()=>true,
    PluginHeaders:[{name:'SecureStorage',methods:methods.map(name=>({name,rtype:'promise'}))}],
};

function installWebStorage() {
    const storage = new Map([['bies_installed','1']]);
    globalThis.localStorage = globalThis.sessionStorage = {
        getItem:key=>storage.get(key) ?? null, setItem:(key,value)=>storage.set(key,value), removeItem:key=>storage.delete(key),
    };
    return storage;
}

test('a late Keychain read retains the session and reconciles writes and removals made during launch', async (t) => {
    const storage = installWebStorage();
    storage.set('bies_token','cached-session');
    const keychain = new Map([['bies_refresh','original'],['bies_nsec','old-key'],['bies_readCheck','1']]);
    let release, notify;
    const locked = new Promise(resolve=>{release=resolve;});
    const reading = new Promise(resolve=>{notify=resolve;});
    globalThis.Capacitor.nativePromise=async (_plugin,method,{prefixedKey,data})=>{
        if (method==='internalGetItem') {
            notify();
            await locked;
            return {data:keychain.get(prefixedKey) ?? null};
        }
        if (method==='internalSetItem') keychain.set(prefixedKey,data);
        if (method==='internalRemoveItem') keychain.delete(prefixedKey);
        return {};
    };
    const store=await import('../../src/services/secureStore.js');
    const session=await import('../../src/services/session.js');
    t.mock.timers.enable({apis:['setTimeout']});
    const startup=store.loadSecureStore();
    const refreshing=session.refreshSession();
    await reading;
    t.mock.timers.tick(3000);
    assert.equal(await startup,false);
    await assert.rejects(refreshing,/temporarily unavailable/);
    assert.equal(storage.get('bies_token'),'cached-session');
    store.secureRemove('nsec');
    store.secureSet('refresh','rotated');
    release();
    assert.equal(await store.loadSecureStore(),true);
    assert.equal(await store.flushSecureWrites(),true);
    assert.equal(await store.secureRead('refresh'),'rotated');
    assert.equal(keychain.get('bies_refresh'),'rotated');
    assert.equal(keychain.has('bies_nsec'),false);
    assert.equal(storage.has('bies_refresh'),false);
});

test('iOS null reads while locked do not mark the Keychain empty; failed writes can be retried', async (t) => {
    const storage = installWebStorage();
    const keychain = new Map([['bies_refresh','saved'],['bies_readCheck','1']]);
    let locked=true;
    const original=globalThis.Capacitor.nativePromise;
    t.after(()=>{globalThis.Capacitor.nativePromise=original;});
    globalThis.Capacitor.nativePromise=async (_plugin,method,{prefixedKey,data})=>{
        if (method==='internalGetItem') return {data:locked ? null : keychain.get(prefixedKey) ?? null};
        if (method==='internalSetItem') {
            if (locked) throw new Error('Device locked');
            keychain.set(prefixedKey,data);
        }
        return {};
    };
    const store=await import('../../src/services/secureStore.js?locked-device');
    t.mock.timers.enable({apis:['setTimeout']});
    assert.equal(await store.loadSecureStore(),false);
    await assert.rejects(store.secureRead('refresh'),/temporarily unavailable/);
    locked=false;
    assert.equal(await store.secureRead('refresh'),'saved');
    locked=true;
    store.secureSet('refresh','new-token');
    assert.equal(await store.flushSecureWrites(),false);
    assert.equal(keychain.get('bies_refresh'),'saved');
    locked=false;
    assert.equal(await store.flushSecureWrites(),true);
    assert.equal(keychain.get('bies_refresh'),'new-token');
    assert.equal(storage.has('bies_refresh'),false);
});
