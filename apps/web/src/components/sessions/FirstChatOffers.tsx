import {
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { Button } from '@ui-sdk/react/button';
import type { SystemStatus } from '@animaos/sdk';

import { systemApi } from '../../lib/daemon-api';
import type { FirstChatOffer } from '../../lib/first-chat';
import { PhosphorIcon } from '../PhosphorIcon';

export interface FirstChatOffersProps {
  /** Dismissed or taken before. */
  closed: readonly FirstChatOffer[];
  onClose: (offer: FirstChatOffer) => void;
  /** This chat is on screen: what the Anima app says is read again. */
  active: boolean;
  /** Known to have no Telegram connection. */
  offerTelegram: boolean;
  onOpenTelegram: () => void;
  onOpenProfile: () => void;
  client?: {
    status(): Promise<SystemStatus>;
    setAutostart(enabled: boolean): Promise<SystemStatus>;
  };
}

/** A keyboard press removes the row it came from: move to a neighbour's
 *  action, or the message box. A pointer leaves focus, and the phone
 *  keyboard, alone. */
function focusNext(event: MouseEvent<HTMLElement>) {
  if (event.detail !== 0) return;
  const row = event.currentTarget.closest('li');
  const neighbour = row?.nextElementSibling ?? row?.previousElementSibling;
  const next = neighbour
    ? neighbour.querySelector('button')
    : document.querySelector<HTMLElement>('[data-workspace-composer]');
  next?.focus();
}

function Offer({
  title,
  text,
  action,
  onDismiss,
}: {
  title: string;
  text: ReactNode;
  action: ReactNode;
  onDismiss: () => void;
}) {
  return (
    <li>
      <span className="first-chat-offer-text">
        <span>{title}</span>
        {text}
      </span>
      {action}
      <Button
        className="first-chat-dismiss"
        aria-label={`Dismiss ${title}`}
        onClick={(event) => {
          focusNext(event);
          onDismiss();
        }}
      >
        <PhosphorIcon name="close" />
      </Button>
    </li>
  );
}

/** A few optional next steps under a new agent's greeting. */
export function FirstChatOffers({
  closed,
  onClose,
  active,
  offerTelegram,
  onOpenTelegram,
  onOpenProfile,
  client = systemApi,
}: FirstChatOffersProps) {
  const [autostart, setAutostart] = useState<'unknown' | 'off' | 'busy' | 'on'>(
    'unknown',
  );
  const [error, setError] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState(false);
  // The owner's own change is newer than any read still on its way.
  const taken = useRef(false);
  const offered = !closed.includes('autostart');

  useEffect(() => {
    if (!active || !offered || taken.current) return;
    let current = true;
    client.status().then(
      (status) => {
        if (current && !taken.current)
          setAutostart(
            status.supervised !== false && !status.autostart
              ? 'off'
              : 'unknown',
          );
      },
      // Without the Anima app there is nothing to offer.
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [active, offered, client]);

  const turnOn = async () => {
    if (autostart !== 'off') return;
    taken.current = true;
    setAutostart('busy');
    setError(null);
    try {
      const status = await client.setAutostart(true);
      if (status.supervised === false || !status.autostart)
        throw new Error('Start at login is still off.');
      setAutostart('on');
      onClose('autostart');
    } catch (caught) {
      taken.current = false;
      setAutostart('off');
      setError(
        caught instanceof Error ? caught.message : 'Something went wrong.',
      );
    }
  };

  // Once turned on here, it stays to say so until the page is left.
  const showAutostart =
    !dismissed && autostart !== 'unknown' && (offered || autostart === 'on');
  const showTelegram = offerTelegram && !closed.includes('telegram');
  const showProfile = !closed.includes('profile');
  if (!showAutostart && !showTelegram && !showProfile) return null;

  return (
    <ul className="first-chat-offers" aria-label="Optional next steps">
      {showAutostart && (
        <Offer
          title="Keep me running"
          text={
            <>
              <small>Start at login so check-ins work after a restart.</small>
              {error && (
                <small role="alert" className="first-chat-error">
                  {error}
                </small>
              )}
            </>
          }
          action={
            // The same button then says it is on, so focus stays put.
            <Button
              aria-label={
                autostart === 'on'
                  ? 'On: start at login'
                  : 'Turn on start at login'
              }
              aria-disabled={autostart !== 'off' || undefined}
              aria-busy={autostart === 'busy' || undefined}
              data-on={autostart === 'on' || undefined}
              onClick={() => void turnOn()}
            >
              {autostart === 'on' && <PhosphorIcon name="check" />}
              {autostart === 'on' ? 'On' : 'Turn on'}
            </Button>
          }
          onDismiss={() => {
            setDismissed(true);
            onClose('autostart');
          }}
        />
      )}
      {showTelegram && (
        <Offer
          title="Reach me on Telegram"
          text={<small>Talk to me from your phone.</small>}
          action={
            <Button aria-label="Set up Telegram" onClick={onOpenTelegram}>
              Set up
            </Button>
          }
          onDismiss={() => onClose('telegram')}
        />
      )}
      {showProfile && (
        <Offer
          title="Make it yours"
          text={<small>Change my name, picture, personality or voice.</small>}
          action={
            <Button
              aria-label="Open profile settings"
              onClick={() => {
                onClose('profile');
                onOpenProfile();
              }}
            >
              Open
            </Button>
          }
          onDismiss={() => onClose('profile')}
        />
      )}
    </ul>
  );
}
