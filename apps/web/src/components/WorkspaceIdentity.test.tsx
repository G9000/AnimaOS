import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';

import { render } from '../test/render-open';
import { WorkspaceIdentity } from './WorkspaceIdentity';

const workspace = {
  rootPath: 'C:/work/northwind',
  companyName: 'Northwind',
  mission: 'Map supply chains',
  values: ['rigor'],
  hasAvatar: false,
};
const uploadPicture = vi.fn();
const onRenamed = vi.fn();
const rename = vi.fn();

beforeEach(() => {
  vi.resetAllMocks();
  render(
    <WorkspaceIdentity
      workspace={workspace}
      uploadPicture={uploadPicture}
      onRenamed={onRenamed}
      rename={rename}
    />,
  );
});
const name = () => screen.getByRole('textbox', { name: 'Workspace name' });
const save = () => screen.getByRole('button', { name: 'Save' });

it('renames the workspace and leaves the rest of it as it was', async () => {
  const user = userEvent.setup();
  expect(save()).toBeDisabled();
  await user.clear(name());
  expect(save()).toBeDisabled();
  await user.type(name(), '  Southwind ');
  await user.click(save());
  expect(rename).toHaveBeenCalledExactlyOnceWith({
    rootPath: 'C:/work/northwind',
    mission: 'Map supply chains',
    values: ['rigor'],
    companyName: 'Southwind',
  });
  expect(await screen.findByText('Name changed.')).toBeVisible();
  expect(onRenamed).toHaveBeenCalledOnce();
});

it('keeps what was typed when it could not be saved', async () => {
  const user = userEvent.setup();
  rename.mockRejectedValue(new Error('The folder is read-only'));
  await user.clear(name());
  await user.type(name(), 'Southwind');
  await user.click(save());
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'The folder is read-only',
  );
  expect(name()).toHaveValue('Southwind');
  expect(onRenamed).not.toHaveBeenCalled();
});

it('takes a PNG, JPEG or WebP of up to 5 MB as the picture', async () => {
  const user = userEvent.setup({ applyAccept: false });
  const input = screen.getByLabelText('Workspace picture file');
  await user.upload(input, new File(['x'], 'a.gif', { type: 'image/gif' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Choose a PNG, JPEG, or WebP image.',
  );
  await user.upload(
    input,
    new File([new Uint8Array(5 * 1024 * 1024 + 1)], 'a.png', {
      type: 'image/png',
    }),
  );
  await waitFor(() =>
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Choose an image no larger than 5 MB.',
    ),
  );
  expect(uploadPicture).not.toHaveBeenCalled();

  const picture = new File(['ok'], 'a.webp', { type: 'image/webp' });
  await user.upload(input, picture);
  expect(await screen.findByText('Picture changed.')).toBeVisible();
  expect(uploadPicture).toHaveBeenCalledExactlyOnceWith(picture);
});
