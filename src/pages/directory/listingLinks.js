/** A member's profile page, from a listing's owner, poster or team member. */
export const profilePath = (person) => (person ? `/builder/${person.nostrPubkey || person.id}` : undefined);
