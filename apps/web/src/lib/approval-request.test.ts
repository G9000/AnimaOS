import { describe, expect, it } from 'vitest';

import { approvalFixture } from '../test/live';
import {
  coverage,
  matcherReady,
  requestContent,
  requestWords,
} from './approval-request';

const request = (tool: string, args: unknown, extra = {}) =>
  approvalFixture('apr_1', {
    tool,
    class: 'write',
    arguments: JSON.stringify(args),
    ...extra,
  });

describe('requestWords', () => {
  it('names the selected target without guessing from a partial request', () => {
    const args = { command: 'pwd', targetId: 'ci-box' };
    expect(
      requestWords(request('execution_run', args, { class: 'exec' })).question,
    ).toBe('Run this command on target “ci-box”?');
    for (const extra of [
      { argumentsTruncated: true },
      { arguments: '{"targetId":"local","targetId":"ci-box"}' },
      { arguments: '{"targetId":"bad\\u202eid"}' },
    ]) {
      expect(
        requestWords(request('execution_run', args, extra)).question,
      ).toMatch(/target unavailable/i);
    }
  });

  it('names the answers after what they do', () => {
    expect(requestWords(approvalFixture('apr_1'))).toMatchObject({
      question: 'Run this command?',
      yes: 'Run it',
      no: 'Don’t run it',
    });
    expect(requestWords(request('mail_send_message', {}))).toMatchObject({
      question: 'Send this email?',
      yes: 'Send email',
    });
  });

  it('asks plainly about a tool it does not know, showing hidden characters', () => {
    const words = requestWords(request('to\u202Eol', {}));
    expect(words.question).toMatch(/^Allow “.*\\u\{202e\}.*”\?$/);
    expect(words.specific).toBe(false);
    // Names from an object's prototype are not known tools.
    expect(requestWords(request('constructor', {})).yes).toBe('Allow');
  });
});

describe('requestContent', () => {
  it('shows a lone command as itself', () => {
    expect(requestContent(approvalFixture('apr_1'))).toEqual({
      kind: 'command',
      text: 'git status',
    });
  });

  it('labels the parts of any other request and leaves none out', () => {
    expect(
      requestContent(
        request('write_file', {
          filePath: 'notes/plan.md',
          content: 'One\n\tTwo',
          overwrite: true,
        }),
      ),
    ).toEqual({
      kind: 'rows',
      partial: false,
      rows: [
        { label: 'File path', value: 'notes/plan.md' },
        { label: 'Content', value: 'One\n\tTwo' },
        { label: 'Overwrite', value: 'true' },
      ],
    });
  });

  it.each([
    [
      'cut short',
      request('write_file', { a: 'b' }, { argumentsTruncated: true }),
    ],
    ['a repeated name', request('x', {}, { arguments: '{"a":"1","a":"2"}' })],
    ['not an object', request('x', ['a'])],
    ['empty', request('x', {})],
    ['a blank value', request('x', { path: ' ' })],
    ['a direction change', request('x', { path: 'a\u202Eb' })],
    ['a joiner', request('x', { path: 'a\u2060b' })],
    ['an escape code', request('x', { path: 'a\u001b[2Kb' })],
    ['a carriage return', request('x', { path: 'safe\rrm' })],
    ['an odd name', request('x', { 'pa\u200Bth': 'a' })],
  ])('shows the original when it is %s', (_, approval) => {
    expect(requestContent(approval)).toEqual({ kind: 'raw' });
  });
});

describe('what not being asked again covers', () => {
  it('says it in words, with hidden characters written out', () => {
    expect(
      coverage('bash', { kind: 'command_prefix', value: 'git\u200B' }),
    ).toBe('Commands starting with “git\\u{200b}”');
    expect(coverage('web_fetch', { kind: 'domain', value: 'a.test' })).toBe(
      'a.test and its subdomains',
    );
    expect(
      coverage('discord_change', {
        kind: 'command_prefix',
        value: 'POST channels/:id/messages',
      }),
    ).toBe('Discord actions like “POST channels/:id/messages”');
    expect(
      coverage('telegram_change', {
        kind: 'command_prefix',
        value: 'sendPoll',
      }),
    ).toBe('Telegram action “sendPoll”');
  });

  it('needs a value unless it covers everything', () => {
    expect(matcherReady({ kind: 'any', value: '' })).toBe(true);
    expect(matcherReady({ kind: 'domain', value: ' ' })).toBe(false);
    expect(matcherReady({ kind: 'domain', value: 'a.test' })).toBe(true);
  });
});
