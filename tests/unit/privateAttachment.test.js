import test from 'node:test';
import assert from 'node:assert/strict';
import { encryptAttachment, decryptAttachment, readAttachment, maxAttachmentBytes } from '../../src/services/privateAttachment.js';

test('voice notes round-trip after offline delivery and reject modified ciphertext',async()=>{
    const file=new File(['sample of test audio'],'Test.m4a',{type:'audio/mp4'});
    const encrypted=await encryptAttachment(file,true);
    const meta=readAttachment(encrypted.tags,encrypted.id);
    assert.equal(meta.voice,true);
    assert.equal(Buffer.from(encrypted.bytes).includes(Buffer.from('sample of test audio')),false);
    assert.equal(await (await decryptAttachment(meta,encrypted.bytes)).text(),await file.text());
    const altered=encrypted.bytes.slice(0);
    new Uint8Array(altered)[0]^=1;
    await assert.rejects(decryptAttachment(meta,altered));
    await assert.rejects(decryptAttachment({...meta,iv:'00'.repeat(12)},encrypted.bytes));
    assert.throws(()=>readAttachment(encrypted.tags,'f'.repeat(64)));
    assert.notEqual((await encryptAttachment(file,true)).id,encrypted.id);
});
test('enforces media sizes and safe preview types',async()=>{
    const file=new File(['<html>'],'../test.html',{type:'text/html'});
    const prepared=await encryptAttachment(file,true);
    const meta=readAttachment(prepared.tags,prepared.id);
    assert.equal(meta.voice,false);assert.equal(meta.name,'.._test.html');
    await assert.rejects(encryptAttachment(new File([],'empty')));
    await assert.rejects(encryptAttachment({size:maxAttachmentBytes+1}));
});

test('preserves voice waveforms and photo descriptions in attachment metadata',async()=>{
    const voice = new File(['encoded audio'], 'Voice message.m4a', {type:'audio/mp4'});
    const waveform = '0123456789abcdef'.repeat(2);
    const clip = await encryptAttachment(voice, true, {duration:4.25,waveform});
    const note = readAttachment(clip.tags, clip.id);
    assert.equal(note.duration, 4.25);
    assert.equal(note.waveform, waveform);

    const photo = new File(['image bytes'], 'Roundtable.jpg', {type:'image/jpeg'});
    const image = await encryptAttachment(photo, false, {description:'  Thursday roundtable  '});
    assert.equal(readAttachment(image.tags, image.id).description, 'Thursday roundtable');
});


test('documents and video attachments reopen with their original bytes and filename', async () => {
    for (const [name,type] of [['Agenda.pdf','application/pdf'],['Demo.mp4','video/mp4']]) {
        const bytes = Uint8Array.from([0,255,17,23,4,0,64]);
        const encrypted = await encryptAttachment(new File([bytes],name,{type}));
        const restored = await decryptAttachment(readAttachment(encrypted.tags,encrypted.id),encrypted.bytes);
        assert.equal(restored.name,name);
        assert.equal(restored.type,type);
        assert.deepEqual(new Uint8Array(await restored.arrayBuffer()),bytes);
    }
});
