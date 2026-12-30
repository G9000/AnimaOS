import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { ComposerMode } from './ComposerMode';

const model = (overrides = {}) => ({
  provider: 'openai',
  current: 'gpt-4.1',
  onPick: vi.fn(),
  ...overrides,
});

describe('ComposerMode', () => {
  it('keeps identical served IDs distinct and can release an override', async () => {
    const user = userEvent.setup();
    const onPick = vi.fn();
    const onInherit = vi.fn();
    render(
      <ComposerMode
        model={model({
          onPick,
          onInherit,
          connection: 'ready',
          catalog: [
            { provider: 'openai', model: 'gpt-4.1', source: 'discovered' },
            { provider: 'vllm', model: 'gpt-4.1', source: 'discovered' },
            {
              provider: 'anthropic',
              model: 'claude-test',
              source: 'suggested',
            },
          ],
        })}
      />,
    );
    const open = screen.getByRole('button', { name: /Change how it works/ });
    await user.click(open);
    expect(screen.getByText('OpenAI · Connected')).toBeVisible();
    expect(screen.getByText('vLLM · Running')).toBeVisible();
    expect(screen.getByText('Anthropic (Claude) · Suggestions')).toBeVisible();
    expect(
      screen.getByRole('menuitemradio', { name: 'gpt-4.1' }),
    ).toBeChecked();
    const other = screen.getByRole('menuitemradio', { name: 'vLLM · gpt-4.1' });
    expect(other).not.toBeChecked();
    await user.click(other);
    expect(onPick).toHaveBeenCalledWith('gpt-4.1', 'vllm');
    await user.click(open);
    await user.click(
      screen.getByRole('menuitem', { name: 'Use agent default' }),
    );
    expect(onInherit).toHaveBeenCalledOnce();
  });

  it('keeps large lists compact, exposes every model and respects an empty catalog', async () => {
    const user = userEvent.setup();
    const onPick = vi.fn();
    const catalog = Array.from({ length: 50 }, (_, i) => ({
      model: 'served-' + i,
      provider: 'vllm',
      source: 'discovered',
    }));
    const view = render(<ComposerMode model={model({ catalog, onPick })} />);
    const chip = screen.getByRole('button', { name: /Change how it works/ });
    await user.click(chip);
    expect(screen.getAllByRole('menuitemradio')).toHaveLength(3);
    await user.click(screen.getByRole('menuitem', { name: /Show 48 more/ }));
    await user.click(
      screen.getByRole('menuitemradio', { name: 'vLLM · served-49' }),
    );
    expect(onPick).toHaveBeenCalledWith('served-49', 'vllm');
    view.rerender(
      <ComposerMode model={model({ catalog: [], connection: 'auth' })} />,
    );
    await user.click(chip);
    expect(screen.getByText('OpenAI · Check API key')).toBeVisible();
    expect(screen.getAllByRole('menuitemradio')).toHaveLength(1);
  });

  it('shows how it works and the model in one chip', () => {
    render(
      <ComposerMode
        mode={{ plan: false, canPlan: true, onChange: vi.fn() }}
        model={model()}
      />,
    );
    const chip = screen.getByRole('button', { name: /^Do, gpt-4\.1/ });
    expect(chip).toHaveTextContent('Do');
    expect(chip).toHaveTextContent('gpt-4.1');
  });

  it('plans first when Plan is chosen', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <ComposerMode
        mode={{ plan: false, canPlan: true, onChange }}
        model={model()}
      />,
    );
    await user.click(screen.getByRole('button', { name: /^Do, gpt-4\.1/ }));
    expect(screen.getByRole('menuitemradio', { name: /^Do/ })).toBeChecked();
    await user.click(screen.getByRole('menuitemradio', { name: /^Plan/ }));
    expect(onChange).toHaveBeenCalledWith(true);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('shows Plan on the chip while planning', () => {
    render(
      <ComposerMode
        mode={{ plan: true, canPlan: true, onChange: vi.fn() }}
        model={model()}
      />,
    );
    expect(
      screen.getByRole('button', { name: /^Plan, gpt-4\.1/ }),
    ).toBeVisible();
  });

  it('keeps Plan off where the companion has no plan tool', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <ComposerMode
        mode={{ plan: true, canPlan: false, onChange }}
        model={model()}
      />,
    );
    // A stale Plan choice reads as Do: it cannot plan.
    await user.click(screen.getByRole('button', { name: /^Do, gpt-4\.1/ }));
    const plan = screen.getByRole('menuitemradio', { name: /^Plan/ });
    expect(plan).toBeDisabled();
    expect(plan).toHaveTextContent('Needs permission to propose plans');
    await user.click(plan);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('switches model, but not to the one already in use', async () => {
    const user = userEvent.setup();
    const onPick = vi.fn();
    render(<ComposerMode model={model({ onPick })} />);
    await user.click(screen.getByRole('button', { name: /gpt-4\.1/ }));
    await user.click(screen.getByRole('menuitemradio', { name: 'gpt-4.1' }));
    expect(onPick).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: /gpt-4\.1/ }));
    await user.click(screen.getByRole('menuitemradio', { name: 'gpt-4o' }));
    expect(onPick).toHaveBeenCalledWith('gpt-4o');
  });

  it('lists the current model even when no suggestion matches it', async () => {
    const user = userEvent.setup();
    render(<ComposerMode model={model({ current: 'gpt-5-custom' })} />);
    await user.click(screen.getByRole('button', { name: /gpt-5-custom/ }));
    expect(
      screen.getByRole('menuitemradio', { name: 'gpt-5-custom' }),
    ).toBeChecked();
  });

  it('skips an unavailable mode while moving through the model menu', async () => {
    const user = userEvent.setup();
    const onPick = vi.fn();
    render(
      <ComposerMode
        mode={{ plan: false, canPlan: false, onChange: vi.fn() }}
        model={model({ choices: ['gpt-4o'], onPick })}
      />,
    );
    const chip = screen.getByRole('button', { name: /^Do, gpt-4\.1/ });
    await user.click(chip);
    expect(screen.getByRole('menuitemradio', { name: /^Do/ })).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(
      screen.getByRole('menuitemradio', { name: 'gpt-4.1' }),
    ).toHaveFocus();
    await user.keyboard('{End}{Enter}');
    expect(onPick).toHaveBeenCalledWith('gpt-4o');
    expect(chip).toHaveFocus();
  });

  it('closes on Escape and gives the focus back to the chip', async () => {
    const user = userEvent.setup();
    render(
      <ComposerMode
        mode={{ plan: false, canPlan: true, onChange: vi.fn() }}
        model={model()}
      />,
    );
    const chip = screen.getByRole('button', { name: /^Do, gpt-4\.1/ });
    await user.click(chip);
    expect(screen.getByRole('menu')).toBeVisible();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(chip).toHaveFocus();
  });

  it('offers every other model in Settings and shows a failed save', async () => {
    const user = userEvent.setup();
    const onMore = vi.fn();
    render(
      <ComposerMode model={model({ onMore, error: 'daemon refused it' })} />,
    );
    await user.click(screen.getByRole('button', { name: /gpt-4\.1/ }));
    expect(screen.getByRole('alert')).toHaveTextContent('daemon refused it');
    await user.click(
      screen.getByRole('menuitem', { name: /All models and providers/ }),
    );
    expect(onMore).toHaveBeenCalledOnce();
  });

  it('renders nothing without a mode or a model', () => {
    const { container } = render(<ComposerMode />);
    expect(container).toBeEmptyDOMElement();
  });

  it('sets how hard the model thinks, with Auto for its default', async () => {
    const user = userEvent.setup();
    const onEffort = vi.fn();
    render(
      <ComposerMode
        model={model({
          efforts: ['low', 'medium', 'high'],
          effort: 'medium',
          onEffort,
        })}
      />,
    );
    await user.click(screen.getByRole('button', { name: /^Model, gpt-4\.1/ }));
    const thinking = screen.getByRole('radiogroup', { name: 'Thinking' });
    expect(screen.getByRole('radio', { name: 'Med' })).toBeChecked();
    expect(thinking).toHaveTextContent('Auto');
    await user.click(screen.getByRole('radio', { name: 'High' }));
    expect(onEffort).toHaveBeenLastCalledWith('high');
    await user.click(screen.getByRole('radio', { name: 'Auto' }));
    expect(onEffort).toHaveBeenLastCalledWith(null);
  });

  it('offers no thinking choice when the model has none', async () => {
    const user = userEvent.setup();
    render(<ComposerMode model={model({ efforts: [], onEffort: vi.fn() })} />);
    await user.click(screen.getByRole('button', { name: /^Model, gpt-4\.1/ }));
    expect(
      screen.queryByRole('radiogroup', { name: 'Thinking' }),
    ).not.toBeInTheDocument();
  });
});
