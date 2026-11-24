// Saturday at 7 PM in El Salvador is Sunday at 01:00 UTC. Keep the event and
// its proposal deadline in the future regardless of when the suite runs.
const night = new Date();
night.setUTCHours(1, 0, 0, 0);
night.setUTCDate(night.getUTCDate() + 14 - night.getUTCDay());

export function eventNight(dayOffset = 0) {
    return new Date(night.getTime() + dayOffset * 86_400_000).toISOString();
}

export function shortEventDay(iso: string) {
    const options: Intl.DateTimeFormatOptions = {timeZone:'America/El_Salvador', weekday:'short', day:'numeric', month:'short'};
    const parts = new Intl.DateTimeFormat('en-US',options).formatToParts(new Date(iso));
    return ['weekday','day','month'].map(type => parts.find(part => part.type === type)?.value).join(' ');
}
