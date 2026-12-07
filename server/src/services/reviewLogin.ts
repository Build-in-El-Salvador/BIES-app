import { config } from '../config';

/** The fixed review code: six digits. */
export const REVIEW_CODE_RE = /^\d{6}$/;

/**
 * App Review's address (REVIEW_LOGIN_EMAIL, normalized): it signs in with
 * the fixed REVIEW_LOGIN_CODE (emailCode.service.ts) and always has app
 * access (memberAccess.ts). Off unless both are set, and on the staging
 * member server.
 */
export function isReviewAddress(email: string): boolean {
    return (
        process.env.BIES_MEMBER_TEST !== '1' && !!config.reviewLogin.email &&
        REVIEW_CODE_RE.test(config.reviewLogin.code) &&
        email === config.reviewLogin.email
    );
}

/** Whether an account's stored email is App Review's address. */
export function isReviewAccount(email: string | null | undefined): boolean {
    return !!email && isReviewAddress(email.trim().toLowerCase());
}
