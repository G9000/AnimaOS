import { useState } from 'react';
import {
  showSystemNotification,
  useNotificationPermission,
} from '../lib/system-notifications';
import {
  SettingsCard,
  SettingsRow,
  SettingsSection,
} from './settings/SettingsKit';

const STATUS: Record<
  ReturnType<typeof useNotificationPermission>['permission'],
  string
> = {
  granted:
    'On. When an agent needs your OK or scheduled work finishes, and you are elsewhere',
  default:
    'Off. When an agent needs your OK or scheduled work finishes. Your browser asks once',
  denied:
    'Blocked by your browser. Allow notifications for this site in its settings, then come back',
  unsupported: 'This browser cannot show notifications',
};

/** Notifications of this browser, and what reaches the owner without it. */
export function NotificationsPage() {
  const { permission, request } = useNotificationPermission();
  const [tested, setTested] = useState<boolean | null>(null);
  return (
    <SettingsSection
      title="Notifications"
      part="notifications"
      note="For all agents"
    >
      <SettingsCard>
        <SettingsRow
          title="On this computer"
          description={
            <span role="status">
              {tested === false
                ? 'The test did not show. Check that your system allows notifications from your browser.'
                : STATUS[permission]}
            </span>
          }
          control={
            permission === 'default' ? (
              <button
                type="button"
                className="ui-button"
                onClick={() => void request()}
              >
                Turn on
              </button>
            ) : permission === 'granted' ? (
              <button
                type="button"
                className="ui-button"
                onClick={() =>
                  setTested(
                    showSystemNotification('Notifications are on', {
                      body: 'This is how anima reaches you while you are in another tab or app.',
                      tag: 'notifications-test',
                    }),
                  )
                }
              >
                Send a test
              </button>
            ) : null
          }
        />
        <SettingsRow
          title="When anima is closed"
          description="A connected chat app, such as Telegram, can still reach you"
          control={
            <a className="ui-button" href="#/connections">
              Connections
            </a>
          }
        />
      </SettingsCard>
    </SettingsSection>
  );
}
