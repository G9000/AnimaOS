import { describe, expect, it } from 'vitest';
import type { TelegramConnector } from './daemon-api';
import {
  automationDestinations,
  destinationKey,
} from './automation-destinations';

function pair(id: string, chatId: string, group: boolean): TelegramConnector {
  return {
    id,
    agentId: 'owner',
    roomId: 'room-' + id,
    type: 'telegram',
    enabled: true,
    status: 'ready',
    createdAtMs: 1,
    updatedAtMs: 1,
    pendingPairing: null,
    bot: { id, username: null, displayName: null },
    approvedChat: {
      id: chatId,
      kind: group ? 'supergroup' : 'private',
      title: 'Check-ins',
      username: null,
    },
  };
}

function key(item: TelegramConnector) {
  return destinationKey(automationDestinations([item], [])[0].target);
}

describe('automation recipients', () => {
  it('keeps every exact audience distinguishable without offering disabled or unpaired bots', () => {
    const first = pair('1', '-111', true);
    const privateChat = pair('2', '55', false);
    const choices = automationDestinations(
      [
        first,
        privateChat,
        pair('3', '-111', true),
        { ...first, approvedChat: null },
        { ...privateChat, enabled: false },
      ],
      [],
    );
    expect(choices.map((item) => item.label)).toEqual([
      'Telegram · Check-ins · Group · -111 · Bot 1',
      'Telegram · Check-ins · Private · 55',
      'Telegram · Check-ins · Group · -111 · Bot 3',
    ]);
    expect(
      new Set(choices.map((item) => destinationKey(item.target))).size,
    ).toBe(3);
    const reversed = automationDestinations(
      [pair('3', '-111', true), privateChat, first],
      [],
    );
    expect(reversed).toEqual([choices[2], choices[1], choices[0]]);
    expect(choices.map((item) => item.target.recipient.allowGroup)).toEqual([
      true,
      false,
      true,
    ]);
  });

  it('survives a rename but invalidates a changed bot, chat or audience type', () => {
    const old = pair('1', '44', false);
    expect(
      key({ ...old, approvedChat: { ...old.approvedChat!, title: 'Renamed' } }),
    ).toBe(key(old));
    expect(key({ ...old, bot: { ...old.bot, id: '100' } })).not.toBe(key(old));
    expect(key(pair('1', '99', false))).not.toBe(key(old));
    expect(key(pair('1', '44', true))).not.toBe(key(old));
  });
});
