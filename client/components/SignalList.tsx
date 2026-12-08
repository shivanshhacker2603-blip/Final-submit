import type { ReactElement } from 'react';
import { CATEGORY_LABELS } from '../../src/shared/constants';
import type { SignalRecord } from '../../src/shared/schemas';
import { severityTone } from '../lib/badges';
import { formatDateTime, titleCase } from '../lib/format';
import { Badge } from './ui';

/** Read-only rendering of independent signals, newest first. */
export function SignalList({ signals }: { signals: SignalRecord[] }): ReactElement {
  return (
    <ul className="signal-list">
      {signals.map((signal) => (
        <li key={signal.id}>
          <div className="signal-list__head">
            <Badge tone={severityTone(signal.severity)}>
              {titleCase(signal.kind)} · {titleCase(signal.severity)}
            </Badge>
            <time dateTime={signal.observedAt} className="muted">
              {formatDateTime(signal.observedAt)}
            </time>
          </div>
          <h3>{signal.headline}</h3>
          <p>{signal.body}</p>
          <p className="muted">
            {signal.area} · {signal.sourceName}
            {signal.category ? ` · ${CATEGORY_LABELS[signal.category]}` : ''}
          </p>
          <Badge tone={signal.origin === 'connector' ? 'info' : 'neutral'}>
            {signal.origin === 'connector' ? 'Live feed · independent' : 'Operator entry · context only'}
          </Badge>
          {signal.sourceUrl ? (
            <a href={signal.sourceUrl} rel="noopener noreferrer nofollow" target="_blank">
              Source
            </a>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
