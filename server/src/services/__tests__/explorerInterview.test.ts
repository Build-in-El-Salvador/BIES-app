/**
 * Buildy's Explorer interview, replayed against recorded conversations.
 *
 * The fixtures were recorded from the interview prototype the design was tuned
 * in: each turn holds what the applicant sent and what Buildy replied. Any
 * change to the interview that alters a reply shows up here as a diff, so the
 * fixtures double as a readable spec of how Buildy talks.
 */

import { describe, it, expect } from 'vitest';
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

    it('answers a help request with the support address and keeps its place', () => {
        const state = newInterview('Ana Rivera');
        const result = runTurn(state, 'I want to talk to a human', options);
        expect(result.messages[0]).toContain('info@buildinelsalvador.com');
        expect(result.messages[1]).toMatch(/^Happy to keep going here too: tell me a bit about yourself/);
        expect(state.answers).toEqual([]);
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

    it('starts over cleanly from missing or broken stored state', () => {
        expect(deserialize('not json', 'Ana Rivera').question).toBe('local');
        expect(deserialize('', 'Ana Rivera').asked.has('local')).toBe(true);
    });
});
