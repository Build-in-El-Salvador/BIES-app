import test from 'node:test';
import assert from 'node:assert/strict';
import { calendarEvent, readCatalog } from '../../src/services/satlantisCatalog.js';

test('only verified Satlantis event links survive the mixed public website feed', () => {
    const event={provider:'satlantis',provider_id:22,title:'Meetup',tickets_url:'https://www.satlantis.io/events/22/meetup?ref=web'};
    const invalid=[{...event,provider:'pretix'},{...event,provider_id:23},{...event,tickets_url:'https://othersite.test/events/22/meetup'},{...event,tickets_url:'https://untrusted@www.satlantis.io/events/22/meetup'}];
    const result=readCatalog({satlantis_synced:true,upcoming:[...invalid,event],past:[event],upcoming_stale:true});
    assert.deepEqual(result.upcoming.map(e=>e.url),['https://www.satlantis.io/events/22/meetup']);
    assert.equal(result.past.length,0);
    assert.equal(result.stale,true);
    assert.throws(()=>readCatalog({upcoming:[],past:[]}));
    assert.deepEqual(readCatalog({satlantis_synced:true,upcoming:[],past:[]}).upcoming,[]);
});

test('original event screens receive the Satlantis dates, image, host, ticket link and public attendance', () => {
    const row = { provider: 'satlantis', provider_id: 22, tickets_url: 'https://www.satlantis.io/events/22/meetup',
        title: 'Meetup', start: '2026-12-01T18:00:00Z', end: '2026-12-01T20:00:00Z',
        cover: 'https://cdn.satlantis.io/cover.webp', host: 'Build In El Salvador', location: 'El Zonte',
        description_html: '<p>Beach meetup</p>', attendee_count: 3, is_online: false };
    const { upcoming } = readCatalog({ satlantis_synced: true, upcoming: [row], past: [] });
    const event = calendarEvent(upcoming[0]);
    assert.equal(event.id, 'satlantis-22');
    assert.equal(event.isOfficial, true);
    assert.equal(event.ticketUrl, row.tickets_url);
    assert.equal(event.thumbnail, row.cover);
    assert.equal(event.startDate, row.start);
    assert.equal(event.endDate, row.end);
    assert.equal(event.locationName, row.location);
    assert.equal(event.description, row.description_html);
    assert.equal(event.goingCount, 3);
    assert.equal(event.priceLabel, undefined);
    assert.equal(calendarEvent({ ...upcoming[0], host: 'A local group' }).isOfficial, false);
    assert.equal(calendarEvent({ ...upcoming[0], start: null }), null);
});
