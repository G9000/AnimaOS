import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';

import { row, toggleRow } from '../../test/render-open';
import {
  SettingsChoice,
  SettingsMore,
  SettingsRows,
  SettingsSection,
} from './SettingsKit';

it('names every section after its title', () => {
  render(
    <>
      <SettingsSection title="Voice" />
      <SettingsSection title="Look" part="look" />
    </>,
  );
  expect(screen.getByRole('region', { name: 'Voice' })).toBeVisible();
  expect(screen.getByRole('region', { name: 'Look' })).toHaveAttribute(
    'id',
    'settings-look',
  );
});

it('loads what a row holds when it first opens, and then keeps it', () => {
  const opened = vi.fn();
  render(
    <SettingsMore
      title="Project rules"
      description="From your folder"
      part="rules"
      onOpenChange={opened}
    >
      <input aria-label="Rule" />
    </SettingsMore>,
  );
  expect(row('Project rules')).toHaveAttribute('id', 'settings-rules');
  expect(row('Project rules').open).toBe(false);
  expect(screen.queryByLabelText('Rule')).toBeNull();

  toggleRow('Project rules');
  expect(opened).toHaveBeenLastCalledWith(true);
  fireEvent.change(screen.getByLabelText('Rule'), {
    target: { value: 'Half typed' },
  });
  toggleRow('Project rules');
  expect(opened).toHaveBeenLastCalledWith(false);
  toggleRow('Project rules');
  expect(screen.getByLabelText('Rule')).toHaveValue('Half typed');
});

const tasks = (active: boolean) => (
  <SettingsRows>
    <SettingsSection
      title="Tasks"
      defaultOpen={active}
      now={active ? '1 active' : 'None'}
    >
      <input aria-label="New task" />
    </SettingsSection>
  </SettingsRows>
);

it('reveals new work without closing an editor when the work settles', async () => {
  const view = render(tasks(false));
  expect(row('Tasks').open).toBe(false);
  view.rerender(tasks(true));
  expect(row('Tasks').open).toBe(true);
  const input = screen.getByRole('textbox', { name: 'New task' });
  await userEvent.type(input, 'Keep this');
  view.rerender(tasks(false));
  expect(input).toBeVisible();
  expect(input).toHaveValue('Keep this');
  toggleRow('Tasks');
  expect(row('Tasks').open).toBe(false);
  view.rerender(tasks(true));
  expect(row('Tasks').open).toBe(true);
});

it('has a small row ready before it opens', () => {
  render(
    <SettingsMore title="Name" eager>
      <input aria-label="Name" />
    </SettingsMore>,
  );
  expect(row('Name').open).toBe(false);
  expect(screen.getByLabelText('Name')).toBeInTheDocument();
});

it('does not take a row inside it opening for its own', () => {
  const opened = vi.fn();
  render(
    <SettingsMore title="Outside" eager onOpenChange={opened}>
      <SettingsMore title="Inside">Details</SettingsMore>
    </SettingsMore>,
  );
  toggleRow('Inside');
  expect(screen.getByText('Details')).toBeInTheDocument();
  expect(opened).not.toHaveBeenCalled();
});

it('shows a section as one row with how it stands now, and sections in it as sections', () => {
  render(
    <SettingsRows label="Tools">
      <SettingsSection
        title="Built-in tools"
        now="12 of 40 on"
        description="Turn them on or off."
        part="tools"
      >
        <SettingsSection title="Files" />
      </SettingsSection>
    </SettingsRows>,
  );
  expect(screen.getByRole('group', { name: 'Tools' })).toBeVisible();
  const tools = row('Built-in tools');
  expect(tools.querySelector('summary')).toHaveTextContent(
    'Built-in tools12 of 40 on',
  );
  expect(tools).toHaveAttribute('id', 'settings-tools');
  expect(tools.querySelector('.sk-more-body section h2')).toHaveTextContent(
    'Files',
  );
});

it('reports a new choice, and keeps an owner’s own choices from an agent', async () => {
  const change = vi.fn();
  const options = [
    { value: 'dark', label: 'Dark' },
    { value: 'light', label: 'Light' },
  ] as const;
  const view = render(
    <SettingsChoice
      label="Theme"
      options={options}
      value="dark"
      onChange={change}
    />,
  );
  await userEvent.click(screen.getByText('Light'));
  expect(change).toHaveBeenCalledExactlyOnceWith('light');
  expect(view.container.querySelector('[data-agent-hidden]')).toBeNull();

  view.rerender(
    <SettingsChoice
      label="Theme"
      options={options}
      value="dark"
      onChange={change}
      ownerOnly
    />,
  );
  expect(view.container.querySelector('[data-agent-hidden]')).not.toBeNull();
});
