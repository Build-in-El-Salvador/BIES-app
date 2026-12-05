import { describe, it, expect } from 'vitest';
import { deskTurn, storedBody, menuRows, teamTopicRows, backReply, readDesk, languageOf, choiceId, wantsDesk, type DeskState, type DeskResult, type DeskOptions } from '../buildyDesk';
import { normal } from '../explorerInterview';

const withLink: DeskOptions = { partnerLink: 'https://calendly.com/example/partners', partnerWith: '', callWith: 'Michael Ruiz' };
const noLink: DeskOptions = { partnerLink: '', partnerWith: '' };

/** A conversation: each message is text, { tap } for a menu row, or { id } for any other button or list row. */
function chat(messages: (string | { tap: string } | { id: string })[], options = withLink, name = 'Ana Rivera', number = '50370000000') {
    let state: DeskState | null = null;
    const turns: DeskResult[] = [];
    for (const m of messages) {
        const input = typeof m === 'string' ? { text: m } : 'tap' in m ? { text: '', choice: choiceId(m.tap as never) } : { text: '', choice: m.id };
        const result: DeskResult = deskTurn(state, { ...input, name, number }, options);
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
            for (const row of [...rows, ...teamTopicRows(lang)]) {
                expect(row.title.length).toBeLessThanOrEqual(24);
                expect(row.description!.length).toBeLessThanOrEqual(72);
                expect(row.id).toMatch(/^desk\./);
            }
            // List buttons, section titles and reply buttons.
            const team = chat([lang === 'es' ? 'Hola' : 'Hello', { tap: 'team' }])[1]!.replies[0]!;
            expect(team.button!.length).toBeLessThanOrEqual(20);
            expect(team.section!.length).toBeLessThanOrEqual(24);
            const join = chat([lang === 'es' ? 'Hola' : 'Hello', { tap: 'join' }, { id: 'desk.signup.yes' }, 'Ana Rivera', 'ana@example.com']);
            for (const reply of [join[1]!.replies[0]!, join[4]!.replies[0]!]) {
                expect(reply.kind).toBe('buttons');
                for (const b of reply.options!) expect(b.title.length).toBeLessThanOrEqual(20);
            }
        }
        // Answers go out as interactive messages, whose text is capped at 1,024 characters.
        for (const tap of ['about', 'join', 'events', 'team']) {
            for (const first of ['Hello', 'Hola']) {
                const turns = chat([first, { tap }]);
                expect(turns[1]!.replies[0]!.body.length).toBeLessThan(1024);
            }
        }
    });

    it('answers a topic straight away, with the whole menu one tap away', () => {
        const turns = chat(['Hello', { tap: 'events' }]);
        expect(turns[1]!.replies).toEqual([{ kind: 'menu', lang: 'en', body: 'We host networking nights, roundtables, workshops and other meetups. See what’s coming up and get tickets here: https://buildinelsalvador.com/events' }]);
        // Under the answer: the Menu button, which opens every topic, Ask a question and Talk to the team among them.
        expect(storedBody(turns[1]!.replies[0]!)).toMatch(/\n\n☰ Menu: What is BIES\? · Join BIES · Events · Ask a question · Sponsor an event · Media & advertising · Talk to the team · Español$/);
    });

    it('answers a typed question about a topic, introducing itself first', () => {
        const [turn] = chat(['What is BIES?']);
        expect(turn!.replies[0]!.kind).toBe('menu');
        expect(turn!.replies[0]!.body).toMatch(/^Hi Ana! 👋 I’m Buildy, BIES’s AI assistant\. BIES \(Build in El Salvador\) is a network/);
        expect(chat(['How can I become a member?'])[0]!.state.step).toBe('joinOffer');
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
        expect(chat(['Hi', { tap: 'sponsor' }, { tap: 'events' }]).at(-1)!.replies[0]!.kind).toBe('menu');
        // A deck or photo while they're answering goes to the team with what Buildy has.
        expect(chat(['Hi', { tap: 'sponsor' }, 'Acme', '']).at(-1)!).toMatchObject({ handOff: 'partner', state: { company: 'Acme', idea: '(sent a file)' } });
    });

    it('asks what it’s about before passing them to the team, and tells the team', () => {
        const turns = chat(['Hello', { tap: 'team' }, { id: 'desk.team.events' }, 'Can I change the name on my ticket for Friday?']);
        expect(turns[1]!).toMatchObject({ handOff: '', state: { step: 'teamTopic' }, replies: [{ kind: 'list', button: 'Choose a topic', section: 'Talk to the team',
            body: 'Sure! What would you like to talk to the team about? Tap Choose a topic.' }] });
        expect(turns[1]!.replies[0]!.options!.map(o => o.title)).toEqual(['Membership', 'Events', 'Sponsorship', 'Media & advertising', 'Something else']);
        expect(turns[2]!).toMatchObject({ handOff: '', state: { step: 'teamDetails', teamTopic: 'events' }, replies: [{ kind: 'text', body: 'Got it. Please write your question, or a few details about what you need, and I’ll pass it to the team.' }] });
        expect(turns[3]!).toMatchObject({ handOff: 'team', reason: 'asked', state: { step: 'done', teamTopic: 'events', teamDetails: 'Can I change the name on my ticket for Friday?' },
            replies: [{ kind: 'text', body: 'Thanks, Ana! I’ve passed this to the team, and someone will reply here soon.' }] });
        expect(storedBody(turns[1]!.replies[0]!)).toMatch(/☰ Choose a topic: Membership · Events · Sponsorship · Media & advertising · Something else$/);
    });

    it('asks for a topic when they type that they want a person, and takes what they write instead', () => {
        for (const text of ['Can I talk to a real person?', 'quiero hablar con alguien del equipo', 'Please have Michael call me']) {
            const [turn] = chat([text]);
            expect(turn!, text).toMatchObject({ handOff: '', state: { step: 'teamTopic' }, replies: [{ kind: 'list' }] });
        }
        expect(chat(['quiero hablar con alguien del equipo'])[0]!.replies[0]!.body).toMatch(/^¡Hola, Ana! 👋 Soy Buildy, el asistente de IA de BIES\.\n\n¡Claro! ¿Sobre qué tema quiere hablar con el equipo\?/);
        // Writing what they need instead of picking a topic is enough.
        expect(chat(['Hi', { tap: 'team' }, 'I need a refund for my ticket']).at(-1)!).toMatchObject({ handOff: 'team', state: { teamTopic: 'events', teamDetails: 'I need a refund for my ticket' } });
        // A word or two gets the topics again; "menu" goes back.
        expect(chat(['Hi', { tap: 'team' }, 'ok']).at(-1)!).toMatchObject({ handOff: '', replies: [{ kind: 'list' }] });
        expect(chat(['Hi', { tap: 'team' }, { id: 'desk.team.other' }, 'menu']).at(-1)!).toMatchObject({ handOff: '', state: { step: 'menu' }, replies: [{ kind: 'menu' }] });
        // A photo as the details still goes to the team.
        expect(chat(['Hi', { tap: 'team' }, { id: 'desk.team.media' }, '']).at(-1)!).toMatchObject({ handOff: 'team', state: { teamTopic: 'media', teamDetails: '(sent a photo or file)' } });
    });

    it('lets them type a question, and passes one the set answers can’t cover to the team', () => {
        const turns = chat(['Hi', { tap: 'ask' }, 'Do you know a good accountant?']);
        expect(turns[1]!).toMatchObject({ state: { step: 'ask' }, replies: [{ kind: 'text', body: 'Sure! Type your question, and I’ll answer it here.' }] });
        expect(turns[2]!).toMatchObject({ handOff: 'team', reason: 'unclear' });
        expect(chat(['Hi', { tap: 'ask' }, 'When is the next event?']).at(-1)!).toMatchObject({ handOff: '', replies: [{ kind: 'menu' }] });
    });

    it('signs them up for Explorer in the chat: name, email, number', () => {
        const turns = chat(['Hello', { tap: 'join' }, { id: 'desk.signup.yes' }, 'Ana Rivera', 'my email is Ana@Example.com', { id: 'desk.number.yes' }]);
        const offer = turns[1]!.replies[0]!;
        expect(offer).toMatchObject({ kind: 'buttons', options: [{ id: 'desk.signup.yes', title: 'Sign me up' }, { id: 'desk.signup.no', title: 'Not now' }] });
        expect(offer.body).toContain('a short call with Michael Ruiz');
        expect(offer.body).toContain('https://buildinelsalvador.com/membership-terms');
        expect(offer.body).toContain('https://buildinelsalvador.com/privacy');
        expect(turns[2]!.replies[0]!.body).toBe('Great! What’s your full name?');
        expect(turns[3]!.replies[0]!.body).toBe('Thanks, Ana! What’s your email address?');
        expect(turns[4]!.replies[0]).toMatchObject({ kind: 'buttons', body: 'And is +503 7000 0000 the best number to reach you?', options: [{ title: 'Yes' }, { title: 'Another number' }] });
        // The server makes the application and starts the interview; Buildy says nothing more here.
        expect(turns[5]!).toMatchObject({ replies: [], handOff: '', state: { step: 'applied' }, signUp: { name: 'Ana Rivera', email: 'ana@example.com', phone: '+50370000000' } });
        expect(turns.slice(0, 5).every(t => !t.signUp)).toBe(true);
    });

    it('checks what they type while signing up, and lets them use another number or stop', () => {
        const other = chat(['Hi', { tap: 'join' }, { id: 'desk.signup.yes' }, 'ana@example.com', 'Ana Rivera', 'not an email', 'ana@example.com', { id: 'desk.number.other' }, '7000', '+1 (415) 555-0100']);
        expect(other[3]!.replies[0]!.body).toBe('Could you send me your full name?');
        expect(other[5]!.replies[0]!.body).toMatch(/^That doesn’t look like an email address/);
        expect(other[7]!.replies[0]!.body).toBe('What number should we use? Please include the country code, for example +503 7000 0000.');
        expect(other[8]!.replies[0]!.body).toMatch(/^That doesn’t look like a phone number/);
        expect(other[9]!.signUp).toEqual({ name: 'Ana Rivera', email: 'ana@example.com', phone: '+14155550100' });
        // A local number without the country code is El Salvador's; typing yes works like the button.
        expect(chat(['Hi', { tap: 'join' }, 'yes', 'Ana Rivera', 'ana@example.com', '7000 1234']).at(-1)!.signUp!.phone).toBe('+50370001234');
        expect(chat(['Hi', { tap: 'join' }, 'yes', 'Ana Rivera', 'ana@example.com', 'yes']).at(-1)!.signUp!.phone).toBe('+50370000000');
        // No number from WhatsApp: Buildy asks for it.
        expect(chat(['Hi', { tap: 'join' }, { id: 'desk.signup.yes' }, 'Ana', 'ana@example.com'], withLink, 'Ana', '').at(-1)!.state.step).toBe('joinNumber');
        // Not now, cancel or menu: back to the menu.
        expect(chat(['Hi', { tap: 'join' }, { id: 'desk.signup.no' }]).at(-1)!).toMatchObject({ state: { step: 'menu' }, replies: [{ kind: 'menu', body: 'No problem! Anything else I can help with? Tap Menu to pick a topic.' }] });
        expect(chat(['Hi', { tap: 'join' }, 'yes', 'cancel']).at(-1)!).toMatchObject({ state: { step: 'menu' }, replies: [{ kind: 'menu' }] });
        expect(chat(['Hi', { tap: 'join' }, 'yes', 'Ana', 'menu']).at(-1)!.replies[0]!.kind).toBe('menu');
        // A name with Spanish words in it doesn't switch the language.
        expect(chat(['Hello', { tap: 'join' }, 'yes', 'María de los Ángeles']).at(-1)!.state.lang).toBe('en');
    });

    it('signs them up in Spanish, saying the questions are in English unless Claude runs the interview', () => {
        const offer = chat(['Hola', { tap: 'join' }])[1]!.replies[0]!;
        expect(offer.options!.map(o => o.title)).toEqual(['Inscribirme', 'Ahora no']);
        expect(offer.body).toContain('Las preguntas son en inglés');
        expect(offer.body).toContain('https://buildinelsalvador.com/privacidad');
        expect(chat(['Hola', { tap: 'join' }], { ...withLink, spanishInterview: true })[1]!.replies[0]!.body).not.toContain('en inglés');
    });

    it('keeps the set questions away from Claude', () => {
        const at = (step: DeskState['step']) => ({ ...chat(['Hi'])[0]!.state, step });
        expect(wantsDesk(at('joinEmail'), 'ana@example.com')).toBe(true);
        expect(wantsDesk(at('teamDetails'), 'I need help with my ticket')).toBe(true);
        expect(wantsDesk(at('joinOffer'), 'yes')).toBe(true);
        expect(wantsDesk(at('joinOffer'), 'how much does it cost?')).toBe(false);
        expect(wantsDesk(at('ask'), 'Do you know a good accountant?')).toBe(false);
        expect(wantsDesk(null, 'hi')).toBe(false);
    });

    it('offers the menu once for a message it can’t place, then passes the next one on', () => {
        const turns = chat(['Do you know a good accountant?', 'An accountant for company taxes']);
        expect(turns[0]!.replies[0]!.kind).toBe('menu');
        expect(turns[0]!.handOff).toBe('');
        expect(turns[1]).toMatchObject({ handOff: 'team', reason: 'unclear', replies: [{ body: 'Thanks! I’ve passed your message to the team, and someone will reply here soon.' }] });
        // After a greeting, the first miss gets the menu again with a nudge.
        const later = chat(['Hi', 'what about parking?']);
        expect(later[1]!.replies[0]).toMatchObject({ kind: 'menu', body: 'Sorry, I didn’t quite catch that. Tap Menu to pick a topic, or type your question another way.' });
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
