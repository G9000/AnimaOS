import { useState } from 'react';
import {
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
} from '@ui-sdk/react/collapsible';
import type { ApprovalPolicy, PermissionMode } from '@animaos/sdk';
import {
  DEFAULT_PERMISSION_MODE,
  PERMISSION_MODES,
} from '../../lib/agent-access';
import {
  CustomApprovalRules,
  CustomCommandNotice,
  CustomToolGrants,
  PERMISSION_ICONS,
} from '../settings/CustomPermissions';
import { PhosphorIcon } from '../PhosphorIcon';
import { Choice } from './Choice';
import { UnrestrictedNotice } from '../settings/UnrestrictedNotice';
import { Note } from './Note';

export interface Permissions {
  mode: PermissionMode;
  confirmUnrestricted?: boolean;
  /** Used only in Custom. */
  tools: string[];
  policy: ApprovalPolicy;
}

/** One row with the current mode; it opens the full list of modes. */
export function PermissionsField({
  value,
  onChange,
}: {
  value: Permissions;
  onChange(value: Permissions): void;
}) {
  const [open, setOpen] = useState(false);
  const { mode, tools, policy } = value;
  const current = PERMISSION_MODES.find((item) => item.value === mode)!;
  return (
    <div className="onboarding__section">
      <Collapsible open={open} onOpenChange={setOpen}>
        <CollapsibleTrigger className="onboarding__setting">
          <PhosphorIcon name={PERMISSION_ICONS[mode]} />
          <span>Permissions</span>
          <strong>{current.label}</strong>
          <PhosphorIcon name="down" />
        </CollapsibleTrigger>
        <CollapsiblePanel>
          <div
            role="radiogroup"
            aria-label="Permission mode"
            data-agent-hidden
            className="onboarding__options"
          >
            {PERMISSION_MODES.map((item) => (
              <Choice
                key={item.value}
                name="onboarding-access"
                checked={mode === item.value}
                onChange={() =>
                  onChange({
                    ...value,
                    mode: item.value,
                    confirmUnrestricted: false,
                  })
                }
                title={
                  <>
                    {item.label}
                    {item.value === DEFAULT_PERMISSION_MODE && (
                      <span className="onboarding__tag">Recommended</span>
                    )}
                  </>
                }
                summary={item.summary}
                icon={<PhosphorIcon name={PERMISSION_ICONS[item.value]} />}
              />
            ))}
          </div>
          {mode === 'custom' && (
            <div className="onboarding__section onboarding__custom">
              <CustomCommandNotice tools={tools} policy={policy} />
              <span className="onboarding__label">When to ask</span>
              <CustomApprovalRules
                policy={policy}
                onChange={(klass, action) =>
                  onChange({ ...value, policy: { ...policy, [klass]: action } })
                }
              />
              <span className="onboarding__label">Tools</span>
              <CustomToolGrants
                tools={tools}
                mode={mode}
                execution={policy.exec}
                onChange={(next) => onChange({ ...value, tools: next })}
              />
            </div>
          )}
        </CollapsiblePanel>
      </Collapsible>
      {/* The open list already says what each mode allows. */}
      {!open && <Note>{current.summary}</Note>}
      {mode === 'unrestricted' && (
        <UnrestrictedNotice
          confirmed={!!value.confirmUnrestricted}
          onConfirm={(confirmed) =>
            onChange({ ...value, confirmUnrestricted: confirmed })
          }
        />
      )}
      {mode === 'full_access' && (
        <Note tone="warning">
          Programs can read and change files outside this folder. Choose this
          only for an agent you trust.
        </Note>
      )}
    </div>
  );
}
