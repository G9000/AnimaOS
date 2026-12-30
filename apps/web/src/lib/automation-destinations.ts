import type {
  Automation,
  AutomationRecipient,
  AutomationTarget,
  DiscordConnector,
} from '@animaos/sdk';
import type { TelegramConnector } from './daemon-api';
import { revealInvisible } from './skills';

export type AutomationDestination = {
  target: Extract<AutomationTarget, { type: 'connector' }>;
  label: string;
};

export const NO_DESTINATIONS: readonly AutomationDestination[] = [];

export function recipientLabel(
  recipient: AutomationRecipient,
  name?: string | null,
) {
  const service = recipient.kind === 'discordChannel' ? 'Discord' : 'Telegram';
  const kind =
    recipient.kind === 'private'
      ? 'Private'
      : recipient.kind === 'group' || recipient.kind === 'supergroup'
        ? 'Group'
        : 'Channel';
  return [
    service,
    name ? revealInvisible(name).text : null,
    kind,
    recipient.chatId,
  ]
    .filter(Boolean)
    .join(' · ');
}

export function automationDestinations(
  telegram: readonly TelegramConnector[],
  discord: readonly DiscordConnector[],
): AutomationDestination[] {
  const choices: AutomationDestination[] = [];
  for (const connector of telegram) {
    const chat = connector.approvedChat;
    if (!connector.enabled || !chat || !chat.id || !connector.bot.id) continue;
    const ids = { botId: connector.bot.id, chatId: chat.id };
    const recipient: AutomationRecipient =
      chat.kind === 'private'
        ? { ...ids, kind: chat.kind, allowGroup: false }
        : { ...ids, kind: chat.kind, allowGroup: true };
    const name = chat.title ?? (chat.username ? '@' + chat.username : null);
    choices.push({
      target: { type: 'connector', connectorId: connector.id, recipient },
      label: recipientLabel(recipient, name),
    });
  }
  for (const connector of discord) {
    const chatId = connector.settings?.homeChannelId;
    if (!chatId || !connector.enabled || !connector.bot.id) continue;
    const channel = connector.conversations?.find(
      (c) => c.channelId === chatId,
    );
    if (!channel && connector.channel?.id !== chatId) continue;
    const name =
      channel?.name ??
      (connector.channel?.id === chatId ? connector.channel.name : null);
    const recipient: AutomationRecipient = {
      chatId,
      botId: connector.bot.id,
      kind: 'discordChannel',
      allowGroup: true,
    };
    choices.push({
      target: { type: 'connector', connectorId: connector.id, recipient },
      label: recipientLabel(recipient, name ? '#' + name : null),
    });
  }
  const labels = new Set<string>();
  const duplicates = new Set<string>();
  for (const { label } of choices) {
    if (labels.has(label)) duplicates.add(label);
    labels.add(label);
  }
  return choices.map((item) =>
    duplicates.has(item.label)
      ? { ...item, label: item.label + ' · Bot ' + item.target.recipient.botId }
      : item,
  );
}

export function destinationKey(target?: Automation['target']) {
  if (target?.type !== 'connector') return 'workspace';
  const { connectorId, recipient } = target;
  if (!recipient) return 'unbound';
  return JSON.stringify([
    connectorId,
    recipient.botId,
    recipient.chatId,
    recipient.kind,
  ]);
}

export function needsRecipient(
  automation: Pick<Automation, 'target' | 'lastOutcome'>,
) {
  return (
    automation.target.type === 'connector' &&
    (!automation.target.recipient ||
      automation.lastOutcome?.errorCode === 'schedule_recipient_changed')
  );
}
