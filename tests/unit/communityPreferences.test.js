import assert from 'node:assert/strict';
import test from 'node:test';
import { alertLevel, cursorOf, markRoomsRead } from '../../src/components/community/communityPreferences.js';

test('channel alerts inherit the category and respect either mute', () => {
    const room={id:'events',categoryId:'general'};
    assert.equal(alertLevel(room,{}),'mentions');
    const prefs={'category:general':{alerts:'mentions'},'room:events':{favorite:true}};
    assert.equal(alertLevel(room,prefs),'mentions');
    prefs['room:events'].alerts='all';
    assert.equal(alertLevel(room,prefs),'all');
    prefs['category:general'].muted=true;
    assert.equal(alertLevel(room,prefs),'none');
    prefs['category:general'].muted=false;
    prefs['room:events'].muted=true;
    assert.equal(alertLevel(room,prefs),'none');
});

test('mark as read advances only the selected channels and preserves personal settings', () => {
    const first=cursorOf({time:99,id:'b'}),second=cursorOf({time:100,id:'a'});
    const prefs={'room:events':{favorite:true,read:second},'room:staff':{read:first}};
    const result=markRoomsRead(prefs,['events','intros'],{events:first,intros:second,staff:second});
    assert.deepEqual(result,{'room:events':{favorite:true,read:second},'room:intros':{read:second},'room:staff':{read:first}});
    assert.equal(markRoomsRead(result,['intros'],{intros:second}),result);
});

test('community default and full @mentions match the same way in chat and push',async()=>{
    const { mentionsMember }=await import('../../server/src/shared/communityAlerts.ts');
    const room={id:'main',categoryId:'general'};
    assert.equal(alertLevel(room,{default:{alerts:'none'},'room:main':{alerts:'all'}}),'all');
    assert.equal(mentionsMember('Hello @ANA MARÍA!',['Ana María']),true);
    assert.equal(mentionsMember('Hello @Samantha or email me@sam.test',['Sam']),false);
});
