import { Checkbox, CheckboxIndicator } from '@ui-sdk/react/checkbox';
import { PhosphorIcon } from '../PhosphorIcon';
import './unrestricted-notice.css';

type Props =
  | { active: true }
  | { active?: false; confirmed: boolean; onConfirm(value: boolean): void };

export function UnrestrictedNotice(props: Props) {
  return (
    <div className="unrestricted-notice" data-agent-hidden>
      <strong>
        <PhosphorIcon name="alert" size={16} />
        {props.active ? 'Unrestricted is on' : 'Use at your own risk'}
      </strong>
      <p>
        This agent and its helpers can change or delete files outside your
        workspace, send data and incur charges without asking, including during
        automations. In direct chats it can also send email and change your
        calendar using connected accounts. Plan still waits for you. Blocked
        commands and system restrictions still apply.
      </p>
      {props.active ? (
        <p>Choose another mode and save to turn this off.</p>
      ) : (
        <label>
          <Checkbox
            checked={props.confirmed}
            onCheckedChange={(checked, details) => {
              if (details.source === 'agent') return details.cancel();
              props.onConfirm(checked === true);
            }}
          >
            <CheckboxIndicator aria-hidden="true">
              <PhosphorIcon name="check" size={14} />
            </CheckboxIndicator>
          </Checkbox>
          I understand the risks and allow autonomous actions.
        </label>
      )}
    </div>
  );
}
