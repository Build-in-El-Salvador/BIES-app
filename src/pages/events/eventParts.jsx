// Parts the event pages share: loading one event (shown at once from the
// page it was opened from), and the study's agenda (a day line, then each
// event as an art card on a dashed timeline).
import { Fragment, useCallback, useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { CalendarDays } from 'lucide-react';
import { eventsApi } from '../../services/api';
import { dayLine, timeOf } from '../../utils/eventFormat';
import { ArtCard, STROKE } from '../../design/kit';
import Avatar from '../../components/Avatar';
import '../../design/areas/events.css';

/** An event by id: { event, missing, failed, reload }. */
export function useEvent(id) {
    const location = useLocation();
    const preview = location.state?.preview?.id === id ? location.state.preview : null;
    const [state, setState] = useState({ event: preview, missing: false, failed: false });
    const reload = useCallback(async () => {
        try {
            const event = await eventsApi.get(id);
            setState({ event, missing: false, failed: false });
        } catch (err) {
            setState((s) => ({ ...s, missing: err?.status === 404 || err?.status === 403, failed: !(err?.status === 404 || err?.status === 403) }));
        }
    }, [id]);
    useEffect(() => { reload(); }, [reload]);
    return { ...state, reload };
}

/**
 * An event's picture in a card: its card image or cover (`frame` / `position`:
 * the square chosen for lists, utils/coverFrame.js eventSquare), else the calendar mark.
 */
export const eventArt = (x) => (x.photo
    ? <span className="lk-art"><Avatar src={x.photo} frame={x.frame} position={x.position} fallback={null} /></span>
    : <span className="lk-art lke-art-blank" aria-hidden="true"><CalendarDays strokeWidth={STROKE} /></span>);

/**
 * The agenda: events (memberCatalog's eventItem) by day, each an art card
 * with "time · place · Official BIES event". `groupDays` false: no day
 * lines, the day goes in each card's line instead.
 */
export function Agenda({ items, groupDays = true, note, onOpen }) {
    const { t, i18n } = useTranslation();
    const lang = i18n.language;
    let day = '';
    return items.map((x) => {
        const stamp = groupDays && x.day !== day ? <div className="lk-dayline">{dayLine(x.date, lang)}</div> : null;
        day = x.day;
        const line = [note?.(x), !groupDays && dayLine(x.date, lang), timeOf(x.date, lang), x.place, x.featured && t('lk.discovery.officialEvent')].filter(Boolean).join(' · ');
        return <Fragment key={x.key}>{stamp}<div className="lk-timeline">
            <ArtCard to={x.path} state={x.state} onClick={onOpen} art={eventArt(x)} title={x.title} meta={line} />
        </div></Fragment>;
    });
}
