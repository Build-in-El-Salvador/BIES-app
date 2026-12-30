// The Media Engine screening on WhatsApp: the media team's five questions, one at a
// time. The wording here is theirs. When Buildy has looked at the business's
// website and social pages first (mediaLeads.service.ts), it asks the same
// questions in words that fit that business (`Tailored`, checked before it's
// kept); the start-date question always stays as written. Claude (or the
// simple rules below) reads each answer and writes the short line before the
// next question. Price is never brought up: it's for the call.

import { normal } from './explorerInterview';

export const QUESTIONS = ['lacking', 'goals', 'camera', 'place', 'start'] as const;
export type QuestionKey = typeof QUESTIONS[number];
export type Lang = 'en' | 'es';

export interface MediaInterview {
    phase: 'interview' | 'done';
    lang: Lang;
    /** The question waiting for an answer, and how often it was put to them. */
    asking: QuestionKey;
    tries: number;
    turns: number;
    answers: Partial<Record<QuestionKey, string>>;
    /** Buildy's question as they last saw it, for follow-ups. */
    lastPrompt: string;
    /** The team handed the chat back and Buildy has said nothing since: its next message says it's back. */
    back?: boolean;
    /** They came straight to WhatsApp (no form): the questions haven't been put to them. */
    unasked?: boolean;
}

export type Wording = { en: string; es: string };
/** Buildy's words for one business, from what it saw on their pages: a line after hello, and the questions. */
export interface Tailored { hook?: Wording; questions?: Partial<Record<QuestionKey, Wording>> }

/** What one message said: by Claude, or by the rules (readAnswer). */
export interface AnswerRead {
    answers: Partial<Record<QuestionKey, string>>;
    /** A short line before the next question: thanks, or an answer to theirs. */
    reply: string;
    wantsTeam: boolean;
    lang?: Lang;
    /** They only asked for the other language: the same question again, in it. */
    switched?: boolean;
}

export interface MediaTurn { message: string; outcome: 'continue' | 'finished' | 'asked' }

/** After this many messages the team takes it from there, whatever is missing. */
const MAX_TURNS = 14;

/** Who a lead is when WhatsApp gave neither a name nor a number. */
export const NO_NAME = 'Someone';
/** Whether we know their name: someone who came straight from WhatsApp may only be a number. */
export const named = (name: string) => name.trim() !== NO_NAME && !/^[+\d]/.test(name.trim()) && /\p{L}/u.test(name);
/** Their first name after `before` (", " or a space), or nothing when we don't know it: "Hi Ana!", "Hi!". `none`: said instead. */
const who = (name: string, before: string, none = '') => (named(name) ? before + name.trim().split(/\s+/)[0] : none && before + none);

/** "2027-02" as "February 2027" or "febrero de 2027"; '' for no month, or one that has passed. */
export function kickoff(month: string, lang: Lang, now = new Date()): string {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || month < now.toISOString().slice(0, 7)) return '';
    return new Intl.DateTimeFormat(lang === 'es' ? 'es' : 'en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(month + '-15T00:00:00Z'));
}

export function questionText(key: QuestionKey, lang: Lang, startMonth: string, tailored?: Tailored | null): string {
    // The start month is the team's setting, so that question is never reworded.
    const theirs = key === 'start' ? '' : tailored?.questions?.[key]?.[lang]?.trim();
    if (theirs) return theirs;
    const month = kickoff(startMonth, lang);
    const words: Record<Lang, Record<QuestionKey, string>> = {
        en: {
            lacking: 'What do you feel is lacking in your current social media marketing?',
            goals: 'What do you want from this: more leads, more trust, a launch, or something else?',
            camera: 'Who would be on camera?',
            place: 'Where is your business, or where would you primarily like to film?',
            start: month ? 'We’re starting this media partnership in ' + month + '. Does that work for you?' : 'When would you like to start?',
        },
        es: {
            lacking: '¿Qué siente que le falta hoy a su marketing en redes sociales?',
            goals: '¿Qué busca con esto: más clientes potenciales, más confianza, un lanzamiento u otra cosa?',
            camera: '¿Quién saldría en cámara?',
            place: '¿Dónde está su negocio, o dónde le gustaría filmar principalmente?',
            start: month ? 'Empezaremos esta alianza de medios en ' + month + '. ¿Le funciona?' : '¿Cuándo le gustaría empezar?',
        },
    };
    return words[lang][key];
}

export function newMediaInterview(startMonth: string, tailored?: Tailored | null): MediaInterview {
    return { phase: 'interview', lang: 'en', asking: 'lacking', tries: 1, turns: 0, answers: {}, lastPrompt: questionText('lacking', 'en', startMonth, tailored) };
}

/** The business as they typed it, unless it's more than a name (a link, a price, a whole text): Buildy doesn't repeat that. */
const plain = (business: string, none: string) => (!business || business.length > 80 || /:\/\/|[a-z0-9-]{2,}\.[a-z]{2,}|[$€£\n]|\d\s?(?:usd|dollars?|d[oó]lares)\b/i.test(business) ? none : business);
const HELLO = (name: string, business: string) => 'Hi' + who(name, ' ') + '! I’m Buildy, the AI assistant at Build in El Salvador. Thanks for applying to the BIES Media Engine for ' + plain(business, 'your business') + '.';
const FIVE = 'I have five quick questions, and then our media team takes it from here. You can type or send a voice message, and ask for a person at any time.';

/** Buildy's first message: hello, what it saw on their pages (when it looked), and the first question. */
export function mediaGreeting(name: string, business: string, s: MediaInterview, hook = ''): string {
    return [HELLO(name, business), hook.trim(), FIVE, s.lastPrompt].filter(Boolean).join('\n\n');
}

/** When Buildy is still looking at their pages: hello now, the questions in a moment (mediaFirstQuestion). */
export function mediaHello(name: string, business: string): string {
    return HELLO(name, business) + '\n\nGive me a moment while I take a look at your website and social pages.';
}
export function mediaFirstQuestion(s: MediaInterview, hook = ''): string {
    return [hook.trim() || 'Thanks for waiting!', FIVE, s.lastPrompt].filter(Boolean).join('\n\n');
}

/** Buildy's opening when the team asks it to screen someone who came straight to WhatsApp, in their language. `hello`: how it greets them (it may have talked to them before). */
export function mediaOpening(hello: string, business: string, s: MediaInterview): string {
    return (s.lang === 'es'
        ? [hello + 'A nuestro equipo de medios le gustaría saber un poco más sobre ' + plain(business, 'su negocio') + ' para el BIES Media Engine.',
            'Tengo cinco preguntas rápidas, y luego nuestro equipo de medios sigue con usted. Puede escribir o mandar un mensaje de voz, y pedir hablar con una persona cuando quiera.', s.lastPrompt]
        : [hello + 'Our media team would like to know a little more about ' + plain(business, 'your business') + ' for the BIES Media Engine.', FIVE, s.lastPrompt]).join('\n\n');
}

const TEAM = /\b(?:(?:talk|speak|chat) (?:to|with) (?:a |an |the |your |some)?(?:real )?(?:person|human|team|someone|somebody|agent|mattias|michael)|(?:real|actual) (?:person|human)|human please|hablar con (?:una? |el |la |su |alguien)?(?:persona|humano|equipo|alguien|mattias|michael)?|una persona real)\b/;
/** "Español por favor", "can we speak English?": only the language, no answer. */
const LANGUAGE = /^(?:(?:hola|hi|hello|perdon|sorry|please|por favor|porfa) )?(?:(?:can|could) (?:we|you|i) (?:please )?(?:speak|talk|write|chat|continue|do(?: this| it)?|switch to) |podemos (?:hablar|escribir|seguir|continuar) |puede(?:s|n)? (?:hablar|escribir) |habla[sn]? |do you speak |prefiero |i prefer |mejor )?(?:in |en )?(espanol|spanish|castellano|ingles|english)(?: (?:please|pls|por favor|por fa|porfa|porfis|mejor|better))?$/;
const SPANISH = /\b(?:hola|gracias|tengo|somos|soy|estamos|queremos|quiero|nuestr[oa]s?|negocio|empresa|clientes|tambien|falta|porque|para|pero|buen[oa]s)\b/g;

/** Reading an answer without Claude: the message is the answer, unless it only asks something or asks for a person. */
export function readAnswer(s: MediaInterview, text: string): AnswerRead {
    const t = normal(text);
    const asks = LANGUAGE.exec(t.replace(/[^\p{L}\d\s]/gu, ' ').replace(/\s+/g, ' ').trim());
    if (asks) return { answers: {}, reply: '', wantsTeam: false, switched: true, lang: /^(?:ingles|english)$/.test(asks[1]!) ? 'en' : 'es' };
    // Two Spanish words, or one in a short message ("hola", "somos dos").
    const found = t.match(SPANISH)?.length ?? 0;
    const lang: Lang = found >= 2 || (found === 1 && t.split(/\s+/).length <= 4) ? 'es' : s.lang;
    if (TEAM.test(t)) return { answers: {}, reply: '', wantsTeam: true, lang };
    const es = lang === 'es';
    if (/\?\s*$/.test(t) && !/[.!]\s/.test(t)) {
        return { answers: {}, wantsTeam: false, lang, reply: es ? '¡Buena pregunta! El equipo se la responderá en persona.' : 'Good question! Our team will answer that with you directly.' };
    }
    const thanks = es ? ['Entendido, gracias.', 'Muy bien.', 'Perfecto.', 'Gracias.'] : ['Got it, thanks.', 'That helps.', 'Great.', 'Thanks.'];
    return { answers: { [s.asking]: text.trim() }, reply: thanks[QUESTIONS.indexOf(s.asking) % thanks.length]!, wantsTeam: false, lang };
}

/** One turn: keep what they said, then ask the next question or finish. Changes `s`. */
export function mediaTurn(s: MediaInterview, text: string, read: AnswerRead, startMonth: string, name: string, tailored?: Tailored | null): MediaTurn {
    s.turns += 1;
    if (read.lang) s.lang = read.lang;
    const es = s.lang === 'es';
    for (const key of QUESTIONS) {
        const said = read.answers[key]?.trim();
        if (said) s.answers[key] = s.answers[key] && s.answers[key] !== said && key !== s.asking ? s.answers[key] + ' ' + said : said;
    }
    if (read.wantsTeam) return { outcome: 'asked', message: es
        ? 'Claro. Ya le avisé a nuestro equipo de medios, y alguien le escribirá aquí.'
        : 'Of course. I’ve let our media team know, and someone will message you here.' };
    if (!s.answers[s.asking] && !read.switched) {
        // Asked twice without an answer: keep what they wrote, and move on.
        if (s.tries >= 2) s.answers[s.asking] = text.trim().slice(0, 1000);
        else s.tries += 1;
    }
    const next = QUESTIONS.find(key => !s.answers[key]);
    if (!next || s.turns >= MAX_TURNS) {
        s.phase = 'done';
        return { outcome: 'finished', message: es
            ? '¡Gracias' + who(name, ', ') + '! Eso es todo por ahora. Nuestro equipo de medios revisará su solicitud y le escribirá aquí en el transcurso de un día.'
            : 'Thanks' + who(name, ', ') + '! That’s everything for now. Our media team will review your application and message you here within a day.' };
    }
    if (next !== s.asking) { s.asking = next; s.tries = 1; }
    s.lastPrompt = questionText(next, s.lang, startMonth, tailored);
    return { outcome: 'continue', message: [read.reply.trim(), s.lastPrompt].filter(Boolean).join('\n\n') };
}

/** When they stop answering: 'first' about two hours on, 'last' before WhatsApp's 24 hours end. */
export function mediaFollowUp(name: string, s: MediaInterview, which: 'first' | 'last'): string {
    if (s.lang === 'es') return (which === 'first'
        ? '¡Hola' + who(name, ', ') + '! Cuando pueda, seguimos con su solicitud del BIES Media Engine:'
        : 'Hola' + who(name, ', ') + ', un último recordatorio de Buildy: su solicitud del BIES Media Engine aún no está terminada. Seguimos donde la dejamos:') + '\n\n' + s.lastPrompt;
    return (which === 'first'
        ? 'Hi' + who(name, ' ') + '! Whenever you’re ready, we can carry on with your BIES Media Engine application:'
        : 'Hi' + who(name, ' ') + ', one last reminder from Buildy: your BIES Media Engine application isn’t finished yet. Here’s where we left off:') + '\n\n' + s.lastPrompt;
}

export function mediaResume(name: string, s: MediaInterview): string {
    return (s.lang === 'es' ? '¡Aquí Buildy de nuevo' + who(name, ', ') + '! Sigamos:' : 'Buildy here again' + who(name, ', ') + '! Let’s carry on:') + '\n\n' + s.lastPrompt;
}

/** The team said yes: the link to book the call. */
export function mediaCallText(name: string, callWith: string, link: string, lang: Lang): string {
    return lang === 'es'
        ? 'Hola' + who(name, ', ') + ': ¡gracias por contarnos sobre su negocio! Nos gustaría conocerle mejor.\n\nAquí puede agendar una llamada de 30 minutos con ' + callWith + ':\n' + link + '\n\n¡Hasta pronto! 🇸🇻'
        : 'Hi' + who(name, ' ') + ', thanks for telling us about your business! We’d love to talk.\n\nHere’s the link to book a 30-minute call with ' + callWith + ':\n' + link + '\n\nTalk soon! 🇸🇻';
}

export function mediaDeclineText(name: string, lang: Lang): string {
    return lang === 'es'
        ? 'Hola' + who(name, ', ') + ': gracias por postularse al BIES Media Engine. Hemos revisado su solicitud y en esta ocasión no seguiremos adelante. ¡Le deseamos mucho éxito con su negocio!'
        : 'Hi' + who(name, ' ') + ', thanks for applying to the BIES Media Engine. We’ve reviewed your application, and we won’t be moving forward. We wish you all the best with your business!';
}

/** Why "Not yet": not now, but could be a client later. */
export const NOT_YET_CODES = ['budget', 'later', 'not_ready', 'other'] as const;
export type NotYetCode = typeof NOT_YET_CODES[number];
/** What they're sent with each reason, unless the team rewrites it. It never brings up the price. */
export function mediaNotYetText(name: string, code: NotYetCode, lang: Lang): string {
    const es = lang === 'es';
    const hi = es ? '¡Hola' + who(name, ', ') + '! Gracias por contarnos sobre su negocio. ' : 'Hi' + who(name, ' ') + ', thanks for telling us about your business! ';
    const rest: Record<NotYetCode, [string, string]> = {
        budget: ['Whenever the Media Engine makes sense for you, just message us here and we’ll pick things up.', 'Cuando el Media Engine tenga sentido para usted, escríbanos por aquí y lo retomamos.'],
        later: ['Once you’re ready to start, just message us here and we’ll pick things up.', 'Cuando quiera empezar, escríbanos por aquí y lo retomamos.'],
        not_ready: ['We think the Media Engine will do more for you a little further along, so let’s stay in touch. Message us here any time.', 'Creemos que el Media Engine le servirá más dentro de un tiempo, así que sigamos en contacto. Escríbanos por aquí cuando quiera.'],
        other: ['The timing isn’t quite right just now, but we’d like to stay in touch. Message us here any time.', 'Por ahora no es el mejor momento, pero nos gustaría seguir en contacto. Escríbanos por aquí cuando quiera.'],
    };
    return hi + rest[code][es ? 1 : 0] + ' 🇸🇻';
}

/**
 * A nudge to book the call, for someone sent the call link who hasn't. Within
 * WhatsApp's 24 hours the team can edit it. After that it goes as the template
 * Meta approved with exactly these words (WHATSAPP_TEMPLATE_MEDIA_CALL_REMINDER:
 * {{1}} the first name, {{2}} the link, which carries their code).
 */
export function mediaCallReminderText(name: string, link: string, lang: Lang, none = ''): string {
    return lang === 'es'
        ? '¡Hola' + who(name, ', ', none) + '! Le escribimos para dar seguimiento a su solicitud del BIES Media Engine con Build in El Salvador. Vimos que aún no ha reservado su llamada, y nos encantaría conversar.\n\n'
            + 'Puede reservar una hora aquí:\n' + link + '\n\nSi ninguna de las horas disponibles le funciona, responda aquí y buscamos una que sí.\n\n¡Esperamos conocer más sobre su negocio!'
        : 'Hi' + who(name, ' ', none) + '! Just following up on your BIES Media Engine application with Build in El Salvador. We noticed you haven’t scheduled your call yet, and we’d love to connect.\n\n'
            + 'You can book a time here:\n' + link + '\n\nIf none of the available times work for you, just reply here and we’ll find a time that does.\n\nLooking forward to hearing more about your business!';
}

export function readMediaInterview(json: string, startMonth: string): MediaInterview {
    try {
        const s = JSON.parse(json || '') as MediaInterview;
        if (s && QUESTIONS.includes(s.asking) && s.answers) return s;
    } catch { /* a new one */ }
    return newMediaInterview(startMonth);
}
