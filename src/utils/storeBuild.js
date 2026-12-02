/**
 * What the store builds (the iOS and Android apps, every flavour) leave out,
 * by Mike's decision of 2026-12-01:
 *
 * - The wallet is "Tickets" there: event tickets and saved passes only. No
 *   Bitcoin, Lightning, sats, wallet connections, send, receive, scan or
 *   wallet settings (App Store guideline 3.1.5(i): the Apple account is an
 *   individual's, not an organisation's).
 * - No "Join BIES" or "Manage membership on Satlantis": only a neutral
 *   membership check (guideline 3.1.1).
 *
 * The website keeps the full wallet and the membership links.
 */
import { isNativePlatform } from './platform.js';

/** The wallet is Tickets only: no Bitcoin anywhere. */
export const ticketsOnly = () => isNativePlatform();

/** Links that sell or manage a membership may show. */
export const membershipLinks = () => !isNativePlatform();
