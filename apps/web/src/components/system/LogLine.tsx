import { memo } from 'react';
import type { LogLine as LogLineData } from '@animaos/sdk';

import { LOG_LEVEL_LABELS, formatLogTime } from '../../lib/logs';
import { RevealedText } from '../memory/RevealedText';

// Why: a model or provider may have written this, so it is shown only as text.
export const LogLine = memo(function LogLine({ line }: { line: LogLineData }) {
  return (
    <div className="system-log-row" data-level={line.level}>
      <time className="system-log-time">{formatLogTime(line.at)}</time>
      <span className={`system-log-level system-log-level-${line.level}`}>
        {LOG_LEVEL_LABELS[line.level] ?? line.level}
      </span>
      <span className="system-log-target-cell" title={line.target}>
        <RevealedText text={line.target} className="system-log-target" />
      </span>
      <RevealedText text={line.message} className="system-log-message" />
    </div>
  );
});
