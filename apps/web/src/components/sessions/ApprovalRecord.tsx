import type { Approval } from '@animaos/sdk';

import { revealHiddenCharacters } from '../../lib/approvals';
import { decidedText } from '../../lib/decided-approvals';
import { ChevronIcon } from '../icons';
import { formatTime } from '../ui-bits';
import { RequestDetails } from './ApprovalCard';

/** One line for an answered request; opening it shows what was asked. */
export function ApprovalRecord({ approval }: { approval: Approval }) {
  const note = approval.resolution?.note?.trim();
  return (
    <details className="approval-record">
      <summary>
        {decidedText(approval)} at{' '}
        {formatTime(approval.resolution?.resolvedAtMs ?? approval.createdAtMs)}
        <ChevronIcon size={12} />
      </summary>
      <RequestDetails approval={approval} />
      {note && <p>“{revealHiddenCharacters(note)}”</p>}
    </details>
  );
}
