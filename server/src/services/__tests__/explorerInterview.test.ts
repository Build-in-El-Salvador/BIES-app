/**
 * Buildy's Explorer interview, replayed against recorded conversations.
 *
 * The fixtures were recorded from the interview prototype the design was tuned
 * in: each turn holds what the applicant sent and what Buildy replied. Any
 * change to the interview that alters a reply shows up here as a diff, so the
 * fixtures double as a readable spec of how Buildy talks.
 */

import { describe, it, expect, vi } from 'vitest';
import fixtures from './fixtures/explorer-interviews.json';
import {
    newInterview, greeting, runTurn, serialize, deserialize, summarize, introduction,
    approvalText, declineText, paidInterest,
} from '../explorerInterview';

const options = { autoApprove: true, supportEmail: 'info@buildinelsalvador.com' };

describe('Explorer interview replays the recorded conversations', () => {
    for (const conversation of fixtures) {
        it(conversation.id, () => {
            // Round-trip through storage between turns, as the server does.
            let state = newInterview(conversation.name);
            expect(greeting(state)).toBe(conversation.greeting);
            let outcome = 'continue';
            for (const turn of conversation.turns) {
                state = deserialize(serialize(state), conversation.name);
                const result = runTurn(state, turn.answer, options);
                expect(result.messages, turn.answer).toEqual(turn.replies);
                outcome = result.outcome;
            }
            expect(outcome).toBe(conversation.outcome);
            // The group introduction Buildy drafts for approved applicants.
            if ('introduction' in conversation) expect(introduction(state)).toBe(conversation.introduction);
        });
    }
});

describe('Explorer interview', () => {
    it('sends a clear interview to the team when auto-approval is off', () => {
        const state = newInterview('Carlos Mena');
        const result = runTurn(state, "I've lived in Suchitoto for 2 years, I run a pottery workshop and teach classes to tourists. I'd love to meet hotel owners who want local crafts", { ...options, autoApprove: false });
        expect(result.outcome).toBe('review');
        expect(result.reviewReason).toMatch(/auto-approval is switched off/);
        // Still records what it would have done, for its score against the team.
        expect(result).toMatchObject({ call: 'approve', callReason: expect.stringMatching(/tie to El Salvador/) });
    });

    it('makes a call only when an interview ends on its judgement', () => {
        const approved = newInterview('Ana Rivera');
        expect(runTurn(approved, 'I live in San Salvador and I run a small bakery. I teach baking classes and want to meet flour suppliers', options).call).toBe('approve');

        const abroad = newInterview('Lena Ortiz');
        expect(runTurn(abroad, "No I'm in Canada", options).call).toBe('');
        const ended = runTurn(abroad, 'not really, maybe someday', options);
        expect(ended).toMatchObject({ outcome: 'review', call: 'decline' });
        expect(ended.callReason).toBe(ended.reviewReason);

        // Handing over because of the language isn't a judgement of the applicant.
        const spanish = newInterview('Rosa Paz');
        expect(runTurn(spanish, 'Hola, vivo en Santa Ana y tengo una panadería', options)).toMatchObject({ outcome: 'review', call: '' });
    });

    it('hands over to a person when asked, and only then gives the email', () => {
        const state = newInterview('Ana Rivera');
        runTurn(state, 'I live in Santa Ana', options);
        const result = runTurn(state, 'I want to talk to a human', options);
        expect(result.messages).toEqual(['No problem — I’ve passed our chat to the BIES team, and a person will pick it up right here. You can also reach them at info@buildinelsalvador.com.']);
        // Not a judgement of the applicant, so no call is scored.
        expect(result).toMatchObject({ outcome: 'review', reviewReason: 'The applicant asked to talk to a person.', call: '' });
        expect(runTurn(state, 'hello?', options).messages).toEqual([]);
    });

    it('answers a question tacked onto an answer, then follows up on the answer', () => {
        const state = newInterview('Leo Marsh');
        expect(runTurn(state, 'I want to move to El Salvador. Is that a good idea?', options).messages).toEqual([
            'That’s great news! The atmosphere here in El Salvador is electric right now, and there are lots of opportunities to grab.',
            'So, when do you plan to move here, and what do you want to build?',
        ]);
        expect(state.facts.moving).toBe(true);
        // The same with a comma instead of a full stop, and for someone already here.
        const local = newInterview('Ana Rivera');
        const reply = runTurn(local, 'I live in San Salvador, what is this group about?', options).messages;
        expect(reply[0]).toMatch(/^San Salvador — nice\. Build in El Salvador is a community/);
        expect(reply[1]).toMatch(/^So, what do you do/);
    });

    it('never gives the email while the interview is still going', () => {
        const questions = ['Do you know a good dentist?', 'are you a bot?', 'Do you offer sponsorship?', 'How do I get residency?', 'Is it safe there?', 'How do I start a business there?', 'Is there an app?'];
        for (const question of questions) {
            const state = newInterview('Ana Rivera');
            const result = runTurn(state, question, options);
            expect(result.outcome, question).toBe('continue');
            expect(result.messages.join(' '), question).not.toMatch(/@|email/i);
            // It comes back to the open question instead of leaving it there.
            expect(result.messages.at(-1), question).toMatch(/^So, /);
        }
    });

    it('says so in a line when it can’t answer, and carries on', () => {
        const state = newInterview('Ana Rivera');
        expect(runTurn(state, 'I’m moving in May. What’s your favourite colour?', options).messages).toEqual([
            'In May — exciting! That one’s beyond what I know, so I won’t guess.',
            'So, what do you do for work — and is that what you’d like to do here too?',
        ]);
    });

    it('answers about BIES from what BIES has published', () => {
        const ask = (question: string, opts = options) => runTurn(newInterview('Ana Rivera'), question, opts).messages[0];
        expect(ask('What does BIES stand for?')).toBe('BIES stands for Building In El Salvador.');
        expect(ask('Can I host a workshop?')).toMatch(/BIES helps organise it and promotes it/);
        expect(ask('When is the next event?')).toMatch(/buildinelsalvador\.com\/events/);
        expect(ask('How much does it cost?')).toMatch(/^Explorer is free/);
        // A question about the cost of living isn't one about Explorer's price.
        expect(ask('how much is rent there?')).not.toMatch(/Explorer is free/);
        // What happens next depends on who decides.
        expect(ask('what happens after this?')).toMatch(/I’ll send your invitation/);
        expect(ask('what happens after this?', { ...options, autoApprove: false })).toMatch(/then the BIES team takes a look/);
    });

    it('stops when asked to, without making a call', () => {
        const state = newInterview('Ana Rivera');
        runTurn(state, 'I live in Santa Ana', options);
        expect(runTurn(state, 'not interested anymore, thanks', options)).toMatchObject({ outcome: 'review', reviewReason: 'The applicant asked to stop the interview.', call: '' });
    });

    it('ends the chat however someone asks to stop or asks for a person', () => {
        const end = (message: string) => {
            const state = newInterview('Ana Rivera');
            runTurn(state, 'I live in Santa Ana', options);
            return runTurn(state, message, options);
        };
        for (const message of ['stop', 'unsubscribe me please', 'ok bye', 'no thanks', 'nah I’m done, this is too many questions', 'thanks, I’ll think about it']) {
            expect(end(message), message).toMatchObject({ outcome: 'review', reviewReason: 'The applicant asked to stop the interview.', call: '' });
        }
        // A request to delete their details is passed on as one.
        expect(end('please remove my number')).toMatchObject({ outcome: 'review', reviewReason: 'The applicant asked to stop and to have their details removed.' });
        for (const message of ['agent please', 'I want a real person', 'What’s your email?', 'can someone call me instead? I hate typing', 'I don’t want to talk to a bot']) {
            expect(end(message), message).toMatchObject({ outcome: 'review', reviewReason: 'The applicant asked to talk to a person.', call: '' });
        }
        // Neither is said by someone who is only answering.
        for (const message of ['I’m not interested in sponsorship, I’m a teacher', 'I’d like to talk to investors', 'I’m done with my degree and teach maths']) {
            expect(end(message).outcome, message).toBe('continue');
        }
    });

    it('records what was said, not what a word in it suggests', () => {
        const facts = (...messages: string[]) => {
            const state = newInterview('Ana Rivera');
            for (const message of messages) runTurn(state, message, options);
            return { ...state.facts, ...summarize(state), considering: state.ctx.considering, visiting: state.ctx.visiting };
        };
        // Short month names and other date shapes.
        expect(facts('we’re moving in Feb')).toMatchObject({ moving: true, where: 'Moving here in Feb' });
        expect(facts('Arriving 15.01.2027, one way ticket booked')).toMatchObject({ moving: true });
        // “Abroad” about clients doesn't move a resident abroad.
        expect(facts('I live in Santa Ana', 'I’m a translator', 'I can translate documents', 'clients abroad mostly')).toMatchObject({ present: true });
        // Plans change.
        expect(facts('I’m moving in August', 'actually we decided to stay in Spain')).toMatchObject({ moving: false, noMove: true });
        // A correction counts whatever question is open.
        expect(facts('I live in San Salvador', 'actually I meant I’m moving there, not living there yet')).toMatchObject({ present: false, moving: true });
        // A resident's residency isn't a move; a holiday isn't residence.
        expect(facts('Living here for 10+ years. Got my residency in 2019 and run a consulting firm.')).toMatchObject({ present: true, moving: false, venture: 'consulting firm' });
        expect(facts('I’m in El Salvador right now on vacation')).toMatchObject({ present: false, visiting: true });
        expect(facts('I’m in Costa Rica comparing El Salvador and Panama').present).not.toBe(true);
        // Local shorthand.
        expect(facts('Yeah living in SS since covid')).toMatchObject({ present: true, where: 'San Salvador' });
        // A spouse's business isn't the applicant's; a partner who comes along doesn't hide the move.
        expect(facts('My wife is opening a bakery in Santa Ana, I work remote for a bank in Toronto')).toMatchObject({ venture: '', localBusiness: false });
        expect(facts('Moving here in January with my wife and two kids')).toMatchObject({ moving: true });
        // Other people's moves and projects aren't theirs either.
        expect(facts('I live in San Salvador', 'I’m a designer', 'UX reviews', 'founders building apps')).toMatchObject({ venture: '', moving: false });
        // A hedge is thinking about it, not a plan.
        expect(facts('I guess I’m kind of planning to move? not 100% though')).toMatchObject({ moving: false, considering: true });
    });

    it('matches its tone to the news', () => {
        const reply = (message: string) => runTurn(newInterview('Ana Rivera'), message, options).messages[0];
        expect(reply('I live here, lost my job last month')).toMatch(/^Sorry to hear that\./);
        expect(reply('Moving next month, honestly kind of scared')).toMatch(/^That’s understandable — it’s a big step\./);
        expect(reply('I run an NGO in Soyapango')).toBe('An NGO in Soyapango — nice. How long has your NGO been running?');
        // A question it can't answer follows a reaction without “Good … Good …”.
        expect(reply('I live in San Salvador. Do you know a good dentist?')).toBe('San Salvador — nice. That one’s beyond what I know, so I won’t guess.');
    });

    it('leaves it to the team when someone asks about selling in the group', () => {
        const state = newInterview('Ana Rivera');
        runTurn(state, 'I live in San Salvador and run a design studio', options);
        runTurn(state, '4 years', options);
        expect(runTurn(state, 'can I promote my services in the group?', options).messages[0]).toMatch(/that’s one for the team to answer/);
        expect(runTurn(state, 'founders who need branding', options)).toMatchObject({ outcome: 'review', call: '', reviewReason: 'Asked about promoting or selling in the group. The team should check the fit.' });
    });

    it('takes a one-word pick from its opening question as an answer', () => {
        const reply = (answer: string) => runTurn(newInterview('Ana Rivera'), answer, options).messages[0];
        expect(reply('living')).toMatch(/^Nice! What do you do/);
        expect(reply('moving')).toBe('That’s great news! When do you plan to move here, and what do you want to build?');
        expect(reply('building')).toBe('Nice! What are you building?');
        expect(reply('the second one')).toBe(reply('moving'));
    });

    it('follows up on thinking about a move without counting it as one', () => {
        const state = newInterview('Ana Rivera');
        expect(runTurn(state, 'thinking about moving to El Salvador', options).messages).toEqual(['Good to hear you’re thinking about it! What’s drawing you to El Salvador — and do you have a rough timeline in mind?']);
        expect(state.facts.moving).toBe(false);
        expect(summarize(state).where).toBe('Thinking about moving');
        // A date turns it into a plan.
        runTurn(state, 'Next year, I work remotely in marketing', options);
        expect(state.facts.moving).toBe(true);
    });

    it('reads how people type on WhatsApp', () => {
        const state = newInterview('Rob Diaz');
        expect(runTurn(state, 'im movin to el salvador nxt year', options).messages[0]).toMatch(/^Next year — exciting!/);
        expect(state.facts.moving).toBe(true);
    });

    it('doesn’t take other people’s move for the applicant’s', () => {
        const state = newInterview('Ana Rivera');
        runTurn(state, 'I’m a lawyer in San Salvador helping foreigners with residency', options);
        runTurn(state, 'I can answer residency questions', options);
        const result = runTurn(state, 'people who are moving here', options);
        expect(state.facts.moving).toBe(false);
        expect(result.messages[0]).not.toMatch(/great news/);
    });

    it('ignores messages once the interview has finished', () => {
        const state = newInterview('Ana Rivera');
        runTurn(state, 'I live in San Salvador and I run a small bakery. I teach baking classes and want to meet flour suppliers', options);
        expect(state.phase).toBe('approved');
        expect(runTurn(state, 'thanks!', options).messages).toEqual([]);
    });

    it('summarises what it learned for the admin screen', () => {
        const state = newInterview('Ana Rivera');
        runTurn(state, "We're opening a surf hostel in El Tunco this summer", options);
        expect(summarize(state)).toMatchObject({ where: 'Building in El Tunco', venture: 'surf hostel', sector: 'stay' });
    });

    it('flags paid interest only when asked for, not when ruled out', () => {
        expect(paidInterest(['I would like to know about event sponsorship'])).toBe('event sponsorship');
        expect(paidInterest(["I'm not interested in sponsorship"])).toBe('');
    });

    it('writes the approval and decline messages', () => {
        expect(approvalText('Ana Rivera', 'https://chat.whatsapp.com/x', false)).toMatch(/^Welcome to Explorer, Ana! .*\nhttps:\/\/chat\.whatsapp\.com\/x\n/s);
        expect(declineText('Ana Rivera', ' Not yet. ')).toContain('\n\nNot yet.\n\n');
    });

    it('introduces from a public bio when one was given, and by name only when asked to', () => {
        const withBio = newInterview('Ana Rivera');
        expect(introduction(withBio, 'Designer from Santa Tecla')).toContain('Designer from Santa Tecla');
        const offRecord = newInterview('Ana Rivera');
        runTurn(offRecord, "I'm in El Zonte, I run a surf school. Please keep this off the record", options);
        expect(introduction(offRecord)).toMatch(/^Hey everyone! 👋🇸🇻\n\n@Ana just joined us as an Explorer member/);
    });

    it('drafts an introduction with no turn in progress', async () => {
        const state = newInterview('Dan Cruz');
        for (const answer of ['living', 'I’m a software developer, does that count?', 'I can help with websites', 'other founders']) runTurn(state, answer, options);
        const stored = serialize(state);
        // A fresh copy of the engine, as when the admin page asks for the draft after a restart.
        vi.resetModules();
        const fresh = await import(['..', 'explorerInterview'].join('/'));
        expect(fresh.introduction(fresh.deserialize(stored, 'Dan Cruz'))).toContain('They are a software developer. They can help with websites.');
    });

    it('starts over cleanly from missing or broken stored state', () => {
        expect(deserialize('not json', 'Ana Rivera').question).toBe('local');
        expect(deserialize('', 'Ana Rivera').asked.has('local')).toBe(true);
    });
});
