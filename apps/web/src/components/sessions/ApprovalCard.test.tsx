import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createAgent } from '@ui-sdk/react/agent';
import { describe, expect, it, vi } from 'vitest';
import { DaemonHttpError } from '@animaos/sdk';

import { approvalFixture } from '../../test/live';
import { ApprovalCard } from './ApprovalCard';
import { daemon } from '../../lib/daemon-api';
import { decideApproval } from '../../lib/approvals';

describe('ApprovalCard', () => {
  it.each([true, false])(
    'declines to offer approval with a missing destination (inline %s)',
    (inline) => {
      const onDecide = vi.fn();
      const approval = approvalFixture('target-cut', {
        tool: 'execution_run',
        arguments: '{"targetId":"build-host","command":"pwd"}',
        argumentsTruncated: true,
      });
      render(
        <ApprovalCard
          approval={approval}
          inline={inline}
          onDecide={onDecide}
        />,
      );
      expect(screen.getByText(/target unavailable/i)).toBeVisible();
      expect(
        screen.queryByRole('button', { name: 'Ask less often' }),
      ).toBeNull();
      expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();
      expect(
        screen.queryByRole<HTMLButtonElement>('button', { name: 'Run it' })
          ?.disabled,
      ).toBe(inline ? true : undefined);
      expect(
        screen.getByRole('button', { name: inline ? 'Don’t run it' : 'Deny' }),
      ).toBeEnabled();
      expect(onDecide).not.toHaveBeenCalled();
    },
  );

  it.each([true, false])(
    'withdraws a rejected repeat offer without deciding the call (inline %s)',
    async (inline) => {
      const user = userEvent.setup();
      const request = approvalFixture('expired-scope', {
        arguments: '{"command":"pwd"}',
        canAllowRun: true,
      });
      const send = vi
        .spyOn(daemon, 'decideApproval')
        .mockRejectedValueOnce(
          new DaemonHttpError(409, { error: 'Repeat access expired' }),
        );
      try {
        render(
          <ApprovalCard
            inline={inline}
            approval={request}
            onDecide={decideApproval}
          />,
        );
        if (inline)
          await user.click(
            screen.getByRole('button', { name: 'Ask less often' }),
          );
        await user.click(
          screen.getByRole('button', { name: /Allow exact repeats this run/ }),
        );
        expect(await screen.findByRole('alert')).toHaveTextContent(
          /Repeat access/,
        );
        expect(
          screen.queryByRole('button', {
            name: /Allow exact repeats this run/,
          }),
        ).toBeNull();
        expect(
          screen.getByRole('button', {
            name: inline ? 'Run it' : 'Allow once',
          }),
        ).toBeEnabled();
        expect(send).toHaveBeenCalledExactlyOnceWith(request.id, {
          decision: 'allow_run',
          revision: request.revision,
        });
      } finally {
        send.mockRestore();
      }
    },
  );

  it.each([true, false])(
    'keeps exact repeats owner-only and independent of matchers (inline %s)',
    async (inline) => {
      const user = userEvent.setup();
      const onDecide = vi.fn().mockResolvedValue(null);
      const approval = approvalFixture('repeat', {
        arguments: '{"command":"pwd"}',
        canAllowRun: true,
        suggestedMatcher: { kind: 'command_prefix', value: '' },
      });
      render(
        <ApprovalCard
          inline={inline}
          approval={approval}
          onDecide={onDecide}
          canPersist
        />,
      );
      if (inline)
        await user.click(
          screen.getByRole('button', { name: 'Ask less often' }),
        );
      const repeat = screen.getByRole('button', {
        name: /Allow exact repeats this run/,
      });
      expect(repeat).toBeEnabled();
      expect(
        screen.getByText(/Same command, arguments and folder/),
      ).toBeVisible();
      expect(
        screen.getByRole('button', {
          name: inline ? 'Change what the broader rules cover' : 'Edit',
        }),
      ).toBeVisible();
      const agent = createAgent({ allow: () => true });
      expect(
        agent
          .snapshot()
          .some((entry) => entry.label?.includes('Allow exact repeats')),
      ).toBe(false);
      repeat.focus();
      await user.keyboard('{Enter}');
      expect(onDecide).toHaveBeenCalledExactlyOnceWith(approval, {
        decision: 'allow_run',
      });
      expect(await screen.findByRole('status')).toHaveTextContent('this run');
    },
  );

  it.each(['desktop_observe', 'desktop_act'])(
    'restricts %s to one-time decisions everywhere',
    async (tool) => {
      const user = userEvent.setup();
      const onDecide = vi.fn().mockResolvedValue(null);
      const approval = approvalFixture('desktop', { tool, canAllowRun: true });
      const view = render(
        <ApprovalCard
          inline
          approval={approval}
          onDecide={onDecide}
          canPersist
        />,
      );
      expect(
        screen.queryByRole('button', { name: 'Ask less often' }),
      ).toBeNull();
      expect(screen.getByRole('button', { name: 'Allow once' })).toBeEnabled();
      expect(screen.getByRole('button', { name: 'Deny' })).toBeEnabled();
      view.rerender(
        <ApprovalCard approval={approval} onDecide={onDecide} canPersist />,
      );
      expect(
        screen.getAllByRole('button').map((button) => button.textContent),
      ).toEqual(['Allow once', 'Deny']);
      await user.click(screen.getByRole('button', { name: 'Allow once' }));
      expect(onDecide).toHaveBeenCalledExactlyOnceWith(approval, {
        decision: 'allow_once',
      });
    },
  );

  it('asks in chat with the command and answers named by what they do', async () => {
    const user = userEvent.setup();
    const approval = approvalFixture('inline');
    const onDecide = vi.fn().mockResolvedValue(null);
    render(
      <ApprovalCard
        inline
        canPersist
        approval={approval}
        onDecide={onDecide}
      />,
    );
    expect(
      screen.getByRole('heading', { name: 'Run this command?' }),
    ).toBeVisible();
    expect(screen.getByLabelText('Command').textContent).toBe('git status');
    expect(screen.getByText(/Waits until/)).toBeVisible();
    expect(screen.queryByRole('dialog')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Don’t run it' }));
    expect(onDecide).toHaveBeenCalledExactlyOnceWith(approval, {
      decision: 'deny',
    });
    expect(
      await screen.findByText('Not allowed. I’ll carry on without it.'),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Run it' })).toBeNull();
  });

  it('offers to ask less often in place, and says what that covers', async () => {
    const user = userEvent.setup();
    const approval = approvalFixture('less', {
      suggestedMatcher: { kind: 'command_prefix', value: 'ls -la' },
    });
    const onDecide = vi.fn().mockResolvedValue(null);
    render(
      <ApprovalCard
        inline
        canPersist
        approval={approval}
        onDecide={onDecide}
      />,
    );
    const more = screen.getByRole('button', { name: 'Ask less often' });
    expect(more).toHaveAttribute('aria-expanded', 'false');
    await user.click(more);
    expect(more).toHaveAttribute('aria-expanded', 'true');
    const session = screen.getByRole('button', {
      name: /Don’t ask again in this chat/,
    });
    expect(session).toHaveTextContent('Commands starting with “ls -la”');
    expect(
      screen.getByRole('button', { name: /Always allow this/ }),
    ).toHaveTextContent('You can undo this in Permissions');
    expect(screen.queryByText(/almost anything run/)).toBeNull();

    await user.click(
      screen.getByRole('button', { name: 'Change what this covers' }),
    );
    await user.clear(screen.getByLabelText('Match value'));
    expect(session).toBeDisabled();
    await user.selectOptions(
      screen.getByLabelText('Match by'),
      'Any call of this tool',
    );
    expect(screen.getByText(/almost anything run/)).toBeVisible();
    expect(onDecide).not.toHaveBeenCalled();
    await user.click(session);
    expect(onDecide).toHaveBeenCalledExactlyOnceWith(approval, {
      decision: 'allow_session',
      matcher: { kind: 'any', value: '' },
    });
  });

  it('never offers to stop asking about a request that was cut', () => {
    render(
      <ApprovalCard
        inline
        canPersist
        approval={approvalFixture('cut', { argumentsTruncated: true })}
        onDecide={vi.fn()}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Ask less often' })).toBeNull();
    expect(screen.getByText(/cut at 16 KiB/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Run it' })).toBeEnabled();
  });

  it.each([
    { arguments: '{"command":"git status","command":"pwd"}' },
    { arguments: '{"command":' },
    { arguments: '{"command": "git status"}' },
    { arguments: '{"command":"git status"}', argumentsTruncated: true },
  ])(
    'shows a request it cannot lay out exactly as it was made (%j)',
    (change) => {
      render(
        <ApprovalCard inline approval={approvalFixture('full', change)} />,
      );
      expect(screen.getByLabelText('Full request').textContent).toBe(
        change.arguments,
      );
      expect(screen.queryByLabelText('Command')).toBeNull();
    },
  );

  it('shows every part of a request that is more than a command', () => {
    render(
      <ApprovalCard
        inline
        approval={approvalFixture('parts', {
          arguments: '{"command":"git status","cwd":"elsewhere"}',
        })}
      />,
    );
    const request = screen.getByLabelText('Request');
    expect(
      [...request.querySelectorAll('dt')].map((term) => term.textContent),
    ).toEqual(['Command', 'Cwd']);
    expect(request).toHaveTextContent('git status');
    expect(request).toHaveTextContent('elsewhere');
  });

  it('leaves hidden characters visible and never treats the command as markup', () => {
    const { container } = render(
      <ApprovalCard
        inline
        approval={approvalFixture('hidden', {
          arguments: '{"command":"<img src=x>\u202E"}',
        })}
      />,
    );
    expect(screen.getByLabelText('Full request')).toHaveTextContent(
      '<img src=x>\\u{202e}',
    );
    expect(container.querySelector('img')).toBeNull();
  });

  it('keeps any new approval reason next to the full request', () => {
    const approval = approvalFixture('reason', {
      reason: 'scope_changed',
      reasonDetail: 'This request uses a different folder.',
    });
    render(<ApprovalCard inline approval={approval} />);
    expect(
      screen.getByText('This request uses a different folder.'),
    ).toBeVisible();
    expect(screen.getByLabelText('Command').textContent).toBe('git status');
  });

  const imageArgs = {
    _anima_exact_image: true,
    prompt: '<img src=x> A blue bird',
    sourceAttachmentId: null,
    sourceName: null,
    sourceSha256: null,
    provider: 'openai',
    model: 'gpt-image-2.5-sunburst',
    size: '1024x1024',
    quality: 'medium',
    count: 1,
    disclosure: 'OpenAI API charges apply.',
  };
  it('offers an exact single-use image request with plain prompt and transfer disclosure', async () => {
    const request = approvalFixture('image', {
      tool: 'generate_image',
      arguments: JSON.stringify(imageArgs),
      expiresAtMs: 4_000_000_000_000,
    });
    const onDecide = vi.fn().mockResolvedValue(null);
    const { container } = render(
      <ApprovalCard approval={request} onDecide={onDecide} canPersist />,
    );
    expect(screen.getByLabelText('Image prompt')).toHaveTextContent(
      '<img src=x> A blue bird',
    );
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByText(/sent to OpenAI/)).toHaveTextContent(
      'API charges apply',
    );
    expect(screen.queryByRole('button', { name: 'Always allow' })).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Allow for this session' }),
    ).toBeNull();
    await userEvent.click(
      screen.getByRole('button', { name: 'Allow once and generate' }),
    );
    expect(onDecide).toHaveBeenCalledWith(request, { decision: 'allow_once' });
  });
  it.each([
    { arguments: '{}' },
    {
      arguments: JSON.stringify({ ...imageArgs, sourceAttachmentId: 'source' }),
    },
    { arguments: JSON.stringify({ ...imageArgs, extra: true }) },
    { arguments: JSON.stringify(imageArgs), argumentsTruncated: true },
  ])('blocks incomplete image approval without reusable grants', (change) => {
    render(
      <ApprovalCard
        approval={approvalFixture('image', {
          tool: 'generate_image',
          ...change,
        })}
        onDecide={vi.fn()}
        canPersist
      />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('incomplete');
    expect(
      screen.getByRole('button', { name: 'Allow once and generate' }),
    ).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Deny' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Always allow' })).toBeNull();
  });
  it('previews the exact edit source through authenticated bytes and denies a failed preview', async () => {
    let finish!: (blob: Blob) => void;
    const download = vi.spyOn(daemon, 'downloadAttachment').mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const create = vi
      .spyOn(URL, 'createObjectURL')
      .mockReturnValue('blob:source');
    const revoke = vi
      .spyOn(URL, 'revokeObjectURL')
      .mockImplementation(() => {});
    const request = approvalFixture('edit-image', {
      tool: 'edit_image',
      arguments: JSON.stringify({
        ...imageArgs,
        sourceAttachmentId: 'source-id',
        sourceName: 'Original.png',
        sourceSha256: 'a'.repeat(64),
      }),
      expiresAtMs: 4_000_000_000_000,
    });
    const onDecide = vi.fn().mockResolvedValue(null);
    const { unmount } = render(
      <ApprovalCard approval={request} onDecide={onDecide} />,
    );
    expect(
      screen.getByRole('button', { name: 'Allow once and edit' }),
    ).toBeDisabled();
    expect(download).toHaveBeenCalledWith(request.agentId, 'source-id', {
      signal: expect.any(AbortSignal),
    });
    const sourceReview = screen.getByLabelText('Selected input image');
    expect(sourceReview).toHaveTextContent('Original.png');
    expect(sourceReview).not.toHaveTextContent('source-id');
    expect(sourceReview).not.toHaveTextContent('a'.repeat(64));
    await act(async () => finish(new Blob(['png'], { type: 'image/png' })));
    const image = screen.getByRole('img', { name: 'Original.png' });
    expect(create).toHaveBeenCalledOnce();
    expect(
      screen.getByRole('button', { name: 'Allow once and edit' }),
    ).toBeEnabled();
    fireEvent.error(image);
    expect(
      screen.getByRole('button', { name: 'Allow once and edit' }),
    ).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Deny' }));
    expect(onDecide).toHaveBeenCalledWith(request, { decision: 'deny' });
    unmount();
    expect(revoke).toHaveBeenCalledWith('blob:source');
    download.mockRestore();
    create.mockRestore();
    revoke.mockRestore();
  });
  it('does not fetch image bytes for a read-only approval', () => {
    const download = vi.spyOn(daemon, 'downloadAttachment');
    const request = approvalFixture('edit-image', {
      tool: 'edit_image',
      arguments: JSON.stringify({
        ...imageArgs,
        sourceAttachmentId: 'source-id',
        sourceName: 'Original.png',
        sourceSha256: 'a'.repeat(64),
      }),
    });
    render(<ApprovalCard approval={request} />);
    expect(download).not.toHaveBeenCalled();
    expect(
      screen.getByText('Image approval is available to the owner.'),
    ).toBeVisible();
    download.mockRestore();
  });
  it('shows the call’s arguments as text, never as markup', () => {
    const approval = approvalFixture('apr_1', {
      arguments: '{"command":"<img src=x onerror=alert(1)> **bold**"}',
      argumentsTruncated: true,
    });
    const { container } = render(
      <ApprovalCard canPersist approval={approval} />,
    );

    const card = screen.getByRole('region', { name: 'Approval needed: bash' });
    expect(within(card).getByLabelText('Arguments')).toHaveTextContent(
      '{"command":"<img src=x onerror=alert(1)> **bold**"}',
    );
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('strong')?.textContent).toBe('bash');
    expect(
      within(card).getByText('Arguments shortened to 16 KiB.'),
    ).toBeVisible();
    expect(within(card).getByText('Runs commands')).toBeVisible();
    expect(within(card).getByLabelText('Note (optional)')).toHaveAttribute(
      'maxLength',
      '1000',
    );
    for (const name of [
      'Allow once',
      'Allow for this session',
      'Always allow',
      'Deny',
    ])
      expect(within(card).getByRole('button', { name })).toBeDisabled();
  });

  it('makes hidden characters in the arguments visible', () => {
    const approval = approvalFixture('apr_1', {
      arguments: '{"command":"ls\u202E"}',
    });
    render(<ApprovalCard approval={approval} />);

    expect(screen.getByLabelText('Arguments')).toHaveTextContent(
      '{"command":"ls\\u{202e}"}',
    );
  });

  it('makes hidden characters in the tool name and the scope visible', () => {
    const approval = approvalFixture('apr_1', {
      tool: 'ba\u202Esh',
      suggestedMatcher: { kind: 'command_prefix', value: 'git\u200B status' },
    });
    render(<ApprovalCard approval={approval} />);

    const card = screen.getByRole('region');
    expect(card.querySelector('.approval-card-tool')).toHaveTextContent(
      'ba\\u{202e}sh',
    );
    expect(card.querySelector('.approval-card-scope')).toHaveTextContent(
      'ba\\u{202e}sh commands starting with “git\\u{200b} status”',
    );
  });

  it('sends a trimmed note with a denial and no matcher', async () => {
    const user = userEvent.setup();
    const approval = approvalFixture('apr_1');
    const onDecide = vi.fn().mockResolvedValue(null);
    render(<ApprovalCard approval={approval} onDecide={onDecide} />);

    await user.type(screen.getByLabelText('Note (optional)'), '  not now  ');
    await user.click(screen.getByRole('button', { name: 'Deny' }));

    expect(onDecide).toHaveBeenCalledWith(approval, {
      decision: 'deny',
      note: 'not now',
    });
    expect(
      await screen.findByText('Not allowed. I’ll carry on without it.'),
    ).toBeVisible();
    expect(
      screen.queryByRole('button', { name: 'Allow once' }),
    ).not.toBeInTheDocument();
  });

  it('sends the suggested scope, or the edited one, with the scoped decisions', async () => {
    const user = userEvent.setup();
    const approval = approvalFixture('apr_1');
    const onDecide = vi.fn().mockResolvedValue(null);
    const { unmount } = render(
      <ApprovalCard canPersist approval={approval} onDecide={onDecide} />,
    );
    expect(
      screen.getByText(/bash commands starting with “git status”/),
    ).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Edit' }));
    const value = screen.getByLabelText('Match value');
    await user.clear(value);
    await user.type(value, 'git');
    await user.click(screen.getByRole('button', { name: 'Always allow' }));
    expect(onDecide).toHaveBeenLastCalledWith(approval, {
      decision: 'allow_always',
      matcher: { kind: 'command_prefix', value: 'git' },
    });
    unmount();

    render(<ApprovalCard approval={approval} onDecide={onDecide} />);
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    await user.selectOptions(
      screen.getByLabelText('Match by'),
      'Any call of this tool',
    );
    expect(screen.queryByLabelText('Match value')).not.toBeInTheDocument();
    await user.click(
      screen.getByRole('button', { name: 'Allow for this session' }),
    );
    expect(onDecide).toHaveBeenLastCalledWith(approval, {
      decision: 'allow_session',
      matcher: { kind: 'any', value: '' },
    });
  });

  it('shows why a decision did not go through and lets the owner try again', async () => {
    const user = userEvent.setup();
    const approval = approvalFixture('apr_1');
    const onDecide = vi
      .fn()
      .mockResolvedValueOnce('This approval was already resolved')
      .mockResolvedValueOnce(null);
    render(<ApprovalCard approval={approval} onDecide={onDecide} />);

    await user.click(screen.getByRole('button', { name: 'Allow once' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This approval was already resolved',
    );
    await user.click(screen.getByRole('button', { name: 'Allow once' }));
    expect(await screen.findByText('Allowed. Continuing…')).toBeVisible();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('warns beside the scoped buttons when the scope is broad', async () => {
    const user = userEvent.setup();
    const warning =
      'A rule this broad lets your companion run almost anything, including changing its own approval settings.';
    render(
      <ApprovalCard
        canPersist
        approval={approvalFixture('apr_1', {
          suggestedMatcher: { kind: 'command_prefix', value: 'ls -la' },
        })}
        onDecide={vi.fn()}
      />,
    );
    expect(screen.queryByText(warning)).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Edit' }));
    await user.selectOptions(
      screen.getByLabelText('Match by'),
      'Any call of this tool',
    );
    expect(screen.getByText(warning)).toBeVisible();
  });

  it('keeps cut arguments and an empty scope from being saved as a rule', async () => {
    const user = userEvent.setup();
    const onDecide = vi.fn().mockResolvedValue(null);
    const { unmount } = render(
      <ApprovalCard
        canPersist
        approval={approvalFixture('apr_1', { argumentsTruncated: true })}
        onDecide={onDecide}
      />,
    );
    expect(
      screen.getByText('Arguments were cut; only Allow once or Deny.'),
    ).toBeVisible();
    expect(
      screen.getByRole('button', { name: 'Allow for this session' }),
    ).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Always allow' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Allow once' })).toBeEnabled();
    unmount();

    render(
      <ApprovalCard
        canPersist
        approval={approvalFixture('apr_2', {
          suggestedMatcher: { kind: 'command_prefix', value: '' },
        })}
        onDecide={onDecide}
      />,
    );
    expect(screen.queryByText(/starting with “”/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Always allow' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    await user.type(screen.getByLabelText('Match value'), 'ls');
    expect(screen.getByRole('button', { name: 'Always allow' })).toBeEnabled();
  });

  it('offers no rule for another agent’s approval', () => {
    render(
      <ApprovalCard
        approval={approvalFixture('apr_1', { agentId: 'helper-7' })}
        onDecide={vi.fn()}
      />,
    );

    expect(
      screen.queryByRole('button', { name: 'Always allow' }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText('Rules for other agents are not managed here yet.'),
    ).toBeVisible();
    for (const name of ['Allow once', 'Allow for this session', 'Deny'])
      expect(screen.getByRole('button', { name })).toBeEnabled();
  });
});

describe('ApprovalCard for an external agent', () => {
  it('shows what the external agent wants as labelled rows and keeps the full request one click away', () => {
    const approval = approvalFixture('apr_acp', {
      tool: 'acp_edit',
      class: 'write',
      arguments: JSON.stringify({
        agent: 'Claude Agent',
        title: 'Edit sum.js',
        file_path: '/Users/ana/work/calc/sum.js',
        locations: ['/Users/ana/work/calc/sum.js'],
        sessionId: 'acp-1',
      }),
    });
    render(<ApprovalCard canPersist approval={approval} />);
    const card = screen.getByRole('region', {
      name: 'Approval needed: acp_edit',
    });
    expect(
      within(card).getByText(
        'Claude Agent wants to edit sum.js. It waits until you answer.',
      ),
    ).toBeVisible();
    expect(within(card).getByText('File')).toBeVisible();
    expect(within(card).getByText('~/work/calc/sum.js')).toBeVisible();
    expect(within(card).getByText('acp-1')).toBeVisible();
    const raw = within(card).getByText('Full request').closest('details');
    expect(raw).not.toHaveAttribute('open');
    expect(within(card).getByLabelText('Arguments')).toHaveTextContent(
      '"file_path"',
    );
  });
});

describe('ApprovalCard reason', () => {
  it('says why a dangerous command asks, and nothing for other approvals', () => {
    const { rerender } = render(
      <ApprovalCard
        approval={approvalFixture('apr_1', { reason: 'dangerous_command' })}
      />,
    );
    expect(screen.getByText('This command is hard to undo.')).toBeVisible();
    rerender(<ApprovalCard approval={approvalFixture('apr_2')} />);
    expect(screen.queryByText('This command is hard to undo.')).toBeNull();
  });

  it('names the specific risk when the floor gave one', () => {
    render(
      <ApprovalCard
        approval={approvalFixture('apr_1', {
          reason: 'dangerous_command',
          reasonDetail: 'runs hidden (encoded) commands',
        })}
      />,
    );
    expect(
      screen.getByText('This command runs hidden (encoded) commands.'),
    ).toBeVisible();
    expect(screen.queryByText('This command is hard to undo.')).toBeNull();
  });
});
