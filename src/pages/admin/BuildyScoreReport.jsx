import { useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import { STROKE } from '../../design/kit';

// The report on Buildy's calls (AdminExplorer.jsx → BuildyScore): its
// agreement with the team after each decision against the 95% target, and the
// log of those decisions, which is also the chart's table view.

const W = 340, H = 190;
const M = { top: 14, right: 40, bottom: 28, left: 34 };

/**
 * One line: agreement over the team's last 50 decisions, after each decision,
 * with the target as a dashed line. Hover, touch or the arrow keys read out
 * any point; the decision log below lists every value.
 */
export function AgreementChart({ history, target }) {
    const { t, i18n } = useTranslation();
    const [active, setActive] = useState(null);
    const titleId = useId();
    if (history.length < 2) return <p className="lk-meta">{t('lks.explorer.score.chartEmpty')}</p>;

    const last = history.length - 1;
    const lo = Math.min(50, Math.floor(Math.min(...history.map((p) => p.percent)) / 10) * 10);
    const plotW = W - M.left - M.right, plotH = H - M.top - M.bottom;
    const x = (i) => M.left + (i / last) * plotW;
    const y = (v) => M.top + (1 - (v - lo) / (100 - lo)) * plotH;
    const line = history.map((p, i) => (i ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(p.percent).toFixed(1)).join(' ');
    const ticks = [];
    for (let v = lo; v <= 100; v += 25) ticks.push(v);
    const pick = (event) => {
        const box = event.currentTarget.getBoundingClientRect();
        const vx = ((event.clientX - box.left) / box.width) * W;
        setActive(Math.max(0, Math.min(last, Math.round(((vx - M.left) / plotW) * last))));
    };
    const keys = (event) => {
        const moves = { ArrowLeft: -1, ArrowRight: 1 };
        if (event.key === 'Home') setActive(0);
        else if (event.key === 'End') setActive(last);
        else if (moves[event.key]) setActive((i) => Math.max(0, Math.min(last, (i ?? last) + moves[event.key])));
        else return;
        event.preventDefault();
    };
    const point = active == null ? null : history[active];
    const date = new Intl.DateTimeFormat(i18n.language, { month: 'short', day: 'numeric' });
    const end = history[last];

    return <div className="lks-chart">
        <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-labelledby={titleId} tabIndex={0}
            onPointerMove={pick} onPointerDown={pick} onPointerLeave={() => setActive(null)}
            onFocus={() => setActive(last)} onBlur={() => setActive(null)} onKeyDown={keys}>
            <title id={titleId}>{t('lks.explorer.score.chartSummary', { first: history[0].percent, last: end.percent, target, count: history.length })}</title>
            {ticks.map((v) => <g key={v} className="lks-chart-grid">
                <line x1={M.left} x2={W - M.right} y1={y(v)} y2={y(v)} />
                {Math.abs(y(v) - y(target)) >= 11 && <text x={M.left - 6} y={y(v)} dy="0.32em" textAnchor="end">{v}%</text>}
            </g>)}
            {/* The target is named in the axis gutter, where the line can't run into it. */}
            <line className="lks-chart-target" x1={M.left} x2={W - M.right} y1={y(target)} y2={y(target)} />
            <text className="lks-chart-label" x={M.left - 6} y={y(target)} dy="0.32em" textAnchor="end">{target}%</text>
            <path className="lks-chart-line" d={line} />
            {point && <line className="lks-chart-cross" x1={x(active)} x2={x(active)} y1={M.top} y2={H - M.bottom} />}
            <circle className="lks-chart-dot" cx={x(point ? active : last)} cy={y((point || end).percent)} r="4" />
            <text className="lks-chart-end" x={x(last) + 7} y={y(end.percent)} dy="0.32em">{end.percent}%</text>
            <text className="lks-chart-axis" x={M.left} y={H - 8}>{'#' + history[0].n}</text>
            <text className="lks-chart-axis" x={W - M.right} y={H - 8} textAnchor="end">{'#' + end.n}</text>
            <text className="lks-chart-axis" x={M.left + plotW / 2} y={H - 8} textAnchor="middle">{t('lks.explorer.score.xAxis')}</text>
        </svg>
        {point && <div className={'lks-chart-tip' + (active > last * 0.6 ? ' is-left' : '')} style={{ left: (x(active) / W) * 100 + '%' }} aria-hidden="true">
            <strong>{point.percent}%</strong>
            <span>{t('lks.explorer.score.tipAfter', { n: point.n, date: point.at ? date.format(new Date(point.at)) : '' })}</span>
            <span>{point.name} · {t(point.agreed ? 'lks.explorer.score.same' : 'lks.explorer.score.different')}</span>
        </div>}
    </div>;
}

/** Every scored decision, newest first: the chart's values in a table, ten at a time. `onRemove` takes one out of the score. */
export function DecisionLog({ history, list, onRemove }) {
    const { t, i18n } = useTranslation();
    const [all, setAll] = useState(false);
    if (!history.length) return null;
    const rows = history.slice().reverse();
    const shown = all ? rows : rows.slice(0, 10);
    const date = new Intl.DateTimeFormat(i18n.language, { month: 'short', day: 'numeric' });
    const c = (key, options) => t('lks.explorer.score.log.' + key, options);
    return <>
        <div className="lks-table-wrap">
            <table className="lks-log">
                <thead><tr><th scope="col">#</th><th scope="col">{c('applicant')}</th><th scope="col">{c('buildy')}</th><th scope="col">{c('team')}</th><th scope="col" className="num">{c('score')}</th></tr></thead>
                <tbody>
                    {shown.map((p) => <tr key={p.id} className={p.agreed ? '' : 'is-different'}>
                        <td className="num">{p.n}</td>
                        <th scope="row"><div className="lks-log-who">
                            <span><Link to={list + '/' + encodeURIComponent(p.id)}>{p.name}</Link>{p.at && <small>{date.format(new Date(p.at))}</small>}</span>
                            {/* Next to the name, so it's in view on a phone without scrolling the table. */}
                            {onRemove && <button type="button" className="lks-log-remove" aria-label={c('remove', { name: p.name })} title={c('remove', { name: p.name })}
                                aria-haspopup="dialog" onClick={() => onRemove(p)}><X strokeWidth={STROKE} aria-hidden="true" /></button>}
                        </div></th>
                        <td>{t('lks.explorer.call.' + p.call)}</td>
                        <td>{t('lks.explorer.status.' + (p.decision === 'declined' && p.afterCall ? 'declinedAfterCall' : p.decision))}{!p.agreed && <small>{t('lks.explorer.score.different')}</small>}</td>
                        <td className="num">{p.percent}%</td>
                    </tr>)}
                </tbody>
            </table>
        </div>
        {rows.length > 10 && <button type="button" className="lks-more-link" onClick={() => setAll(!all)}>
            {all ? c('fewer') : c('all', { count: rows.length })}
        </button>}
    </>;
}
