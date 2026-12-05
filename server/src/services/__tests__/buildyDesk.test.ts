import { describe, it, expect } from 'vitest';
import { deskTurn, storedBody, menuRows, answerButtons, backReply, readDesk, languageOf, choiceId, type DeskState, type DeskResult } from '../buildyDesk';
import { normal } from '../explorerInterview';

const withLink = { partnerLink: 'https://calendly.com/example/partners', partnerWith: '' };
const noLink = { partnerLink: '', partnerWith: '' };

/** A conversation: each message is text, or { tap } for a menu row or button. */
function chat(messages: (string | { tap: string })[], options = withLink, name = 'Ana Rivera') {
    let state: DeskState | null = null;
    const turns: DeskResult[] = [];
    for (const m of messages) {
        const result: DeskResult = deskTurn(state, typeof m === 'string' ? { text: m, name } : { text: '', choice: choiceId(m.tap as never), name }, options);
        state = result.state;
        turns.push(result);
    }
    return turns;
}

describe('Buildy at the front desk', () => {
    it('greets a new conversation with the menu, in the language they wrote in', () => {
        const [en] = chat(['Hello']);
        expect(en!.replies).toEqual([{ kind: 'menu', lang: 'en', body: 'Hi Ana! 👋 I’m Buildy, BIES’s AI assistant. How can we help? Tap Menu to pick a topic, or type your question.' }]);
        const [es] = chat(['Hola, buenas tardes']);
        expect(es!.replies[0]).toMatchObject({ kind: 'menu', lang: 'es' });
        expect(es!.replies[0]!.body).toBe('¡Hola, Ana! 👋 Soy Buildy, el asistente de IA de BIES. ¿En qué le podemos ayudar? Toque Menú para elegir un tema, o escriba su pregunta.');
        expect(en!.handOff).toBe('');
    });

    it('keeps the menu inside WhatsApp’s limits', () => {
        for (const lang of ['en', 'es'] as const) {
            const rows = menuRows(lang);
            expect(rows.length).toBeLessThanOrEqual(10);
            for (const row of rows) {
                expect(row.title.length).toBeLessThanOrEqual(24);
                expect(row.description.length).toBeLessThanOrEqual(72);
                expect(row.id).toMatch(/^desk\./);
            }
            for (const button of answerButtons(lang)) expect(button.title.length).toBeLessThanOrEqual(20);
        }
        // Answers go out as interactive messages, whose text is capped at 1,024 characters.
        for (const tap of ['about', 'join', 'events']) {
            for (const first of ['Hello', 'Hola']) {
                const turns = chat([first, { tap }]);
                expect(turns[1]!.replies[0]!.body.length).toBeLessThan(1024);
            }
        }
    });

    it('answers a topic straight away, with Menu and Talk to the team buttons', () => {
        const turns = chat(['Hello', { tap: 'events' }]);
        expect(turns[1]!.replies).toEqual([{ kind: 'buttons', lang: 'en', body: 'We host networking nights, roundtables, workshops and other meetups. See what’s coming up and get tickets here: https://buildinelsalvador.com/events' }]);
        expect(storedBody(turns[1]!.replies[0]!)).toMatch(/\n\n\[Menu\] \[Talk to the team\]$/);
        const join = chat(['Hi', { tap: 'join' }])[1]!.replies[0]!.body;
        expect(join).toContain('https://buildinelsalvador.com/memberships');
        expect(join).toContain('Michael Ruiz');
    });

    it('answers a typed question about a topic, introducing itself first', () => {
        const [turn] = chat(['How can I become a member?']);
        expect(turn!.replies[0]!.kind).toBe('buttons');
        expect(turn!.replies[0]!.body).toMatch(/^Hi Ana! 👋 I’m Buildy, BIES’s AI assistant\.\n\nExplorer is our free membership\./);
        expect(chat(['Is there an event this week?'])[0]!.replies[0]!.body).toContain('/events');
        expect(chat(['¿Qué es BIES?'])[0]!.replies[0]!.body).toContain('BIES (Build in El Salvador) es una red');
        // "Join the event" is about the event, not membership.
        expect(chat(['Can I join the event on Friday?'])[0]!.replies[0]!.body).toContain('/events');
    });

    it('asks sponsors two questions, then sends the link to book a call with the team', () => {
        const turns = chat(['Hello', { tap: 'sponsor' }, 'Acme Coffee', 'Your March networking night']);
        expect(turns[1]!.replies[0]!.body).toBe('Great, thanks for thinking of BIES! Two quick questions so the team is ready for you. What’s the name of your company or brand?');
        expect(turns[2]!.replies[0]!.body).toBe('And what do you have in mind? For example, which event, and roughly when.');
        const last = turns[3]!;
        expect(last.replies[0]!.body).toBe('Thanks, Ana! The best next step is a short call with the BIES team. Pick a time that suits you:\nhttps://calendly.com/example/partners\n\nIf you’d rather keep chatting here, someone from the team will reply.');
        expect(last).toMatchObject({ handOff: 'partner', reason: 'partner', state: { topic: 'sponsor', company: 'Acme Coffee', idea: 'Your March networking night', linkSent: true, step: 'done' } });
    });

    it('names who they’ll meet, when the team set one', () => {
        const last = chat(['Hi', { tap: 'media' }, 'Acme', 'A feature in the newsletter'], { partnerLink: 'https://calendly.com/x', partnerWith: 'Dana Ortega' }).at(-1)!;
        expect(last.replies[0]!.body).toContain('a short call with Dana Ortega.');
        expect(last.state.topic).toBe('media');
    });

    it('passes a lead to the team when there is no booking link', () => {
        const last = chat(['Hi', { tap: 'sponsor' }, 'Acme', 'The January event'], noLink).at(-1)!;
        expect(last.replies[0]!.body).toBe('Thanks, Ana! I’ve passed this to the team, and someone will reply here soon.');
        expect(last).toMatchObject({ handOff: 'partner', state: { linkSent: false } });
    });

    it('spots sponsorship and media in a typed message, and skips the question it already answers', () => {
        const [first, second] = chat(['Hi, we would love to sponsor your next networking night in March', 'Acme Coffee']);
        expect(first!.replies[0]!.body).toMatch(/One quick question so the team is ready for you: What’s the name of your company or brand\?$/);
        expect(second).toMatchObject({ handOff: 'partner', state: { company: 'Acme Coffee', idea: 'Hi, we would love to sponsor your next networking night in March' } });
        for (const text of ['Do you sell advertising in your newsletter?', 'Quisiera información sobre publicidad', 'Can you give us media coverage for our launch?']) {
            expect(chat([text])[0]!.state.topic, text).toBe('media');
        }
        for (const text of ['Queremos patrocinar un evento', 'Interested in a partnership with BIES', 'sponsorship packages?']) {
            expect(chat([text])[0]!.state.topic, text).toBe('sponsor');
        }
        // Insurance cover isn't media coverage.
        expect(chat(['Do members get health coverage?'])[0]!.state.topic).toBe('');
    });

    it('lets them leave the questions for the menu or a person', () => {
        expect(chat(['Hi', { tap: 'sponsor' }, 'menu']).at(-1)!.replies[0]!.kind).toBe('menu');
        expect(chat(['Hi', { tap: 'sponsor' }, 'can I just talk to a person?']).at(-1)!).toMatchObject({ handOff: 'team', reason: 'asked' });
        expect(chat(['Hi', { tap: 'sponsor' }, { tap: 'events' }]).at(-1)!.replies[0]!.kind).toBe('buttons');
        // A deck or photo while they're answering goes to the team with what Buildy has.
        expect(chat(['Hi', { tap: 'sponsor' }, 'Acme', '']).at(-1)!).toMatchObject({ handOff: 'partner', state: { company: 'Acme', idea: '(sent a file)' } });
    });

    it('hands over when they ask for a person', () => {
        for (const text of ['Can I talk to a real person?', 'quiero hablar con alguien del equipo', 'Please have Michael call me']) {
            const [turn] = chat([text]);
            expect(turn!.handOff, text).toBe('team');
        }
        const tapped = chat(['Hello', { tap: 'team' }])[1]!;
        expect(tapped).toMatchObject({ handOff: 'team', reason: 'asked', replies: [{ kind: 'text', body: 'Sure! I’ve let the team know, and someone will reply here as soon as they can.' }] });
    });

    it('offers the menu once for a message it can’t place, then passes the next one on', () => {
        const turns = chat(['Do you know a good accountant?', 'An accountant for company taxes']);
        expect(turns[0]!.replies[0]!.kind).toBe('menu');
        expect(turns[0]!.handOff).toBe('');
        expect(turns[1]).toMatchObject({ handOff: 'team', reason: 'unclear', replies: [{ body: 'Thanks! I’ve passed your message to the team, and someone will reply here soon.' }] });
        // After a greeting, the first miss gets the menu again with a nudge.
        const later = chat(['Hi', 'what about parking?']);
        expect(later[1]!.replies[0]).toMatchObject({ kind: 'menu', body: 'Sorry, I didn’t quite catch that. Tap Menu to pick a topic, or Talk to the team and someone will reply here.' });
        expect(chat(['Hi', 'what about parking?', 'and wifi?'])[2]!.handOff).toBe('team');
        // An answer resets the count.
        expect(chat(['Hi', 'what about parking?', { tap: 'events' }, 'and wifi?'])[3]!.handOff).toBe('');
    });

    it('greets a photo or sticker, and passes one mid-conversation to the team', () => {
        expect(chat([''])[0]!.replies[0]!.kind).toBe('menu');
        expect(chat(['Hi', ''])[1]).toMatchObject({ handOff: 'team', reason: 'file' });
    });

    it('says you’re welcome, and switches language from the menu', () => {
        expect(chat(['Hi', { tap: 'events' }, 'thanks!'])[2]!.replies[0]!.body).toBe('You’re welcome! Message us here any time.');
        const turns = chat(['Hello', { tap: 'lang' }, { tap: 'about' }]);
        expect(turns[1]!.replies[0]).toMatchObject({ kind: 'menu', lang: 'es', body: '¿En qué más le puedo ayudar? Toque Menú para elegir un tema.' });
        expect(storedBody(turns[1]!.replies[0]!)).toContain('☰ Menú: ¿Qué es BIES?');
        expect(turns[2]!.replies[0]!.lang).toBe('es');
        // A short reply doesn't switch language; a clear sentence does.
        expect(chat(['Hola', 'ok events'])[1]!.state.lang).toBe('es');
        expect(chat(['Hola', 'When is the next event please?'])[1]!.state.lang).toBe('en');
    });

    it('reads language only when it’s clear', () => {
        expect(languageOf(normal('Hola, quiero información'))).toBe('es');
        expect(languageOf(normal('Hi, I would like some info'))).toBe('en');
        expect(languageOf(normal('👍'))).toBeNull();
    });

    it('leaves out a WhatsApp name that isn’t a first name', () => {
        expect(chat(['Hello'], withLink, '🌴 Surf Shop')[0]!.replies[0]!.body).toMatch(/^Hi! 👋 I’m Buildy/);
        expect(chat(['Hello'], withLink, '')[0]!.replies[0]!.body).toMatch(/^Hi! 👋/);
    });

    it('comes back with the menu when the team hands the chat back', () => {
        expect(storedBody(backReply('en'))).toMatch(/^Buildy here again! Anything else I can help with\? Tap Menu to pick a topic\.\n\n☰ Menu: What is BIES\?/);
        expect(readDesk('{"lang":"es","step":"done","topic":"media"}')).toMatchObject({ lang: 'es', step: 'done', topic: 'media', misses: 0, linkSent: false });
        expect(readDesk('not json')).toBeNull();
    });
});
