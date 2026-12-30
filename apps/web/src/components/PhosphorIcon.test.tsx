import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';

import { AnimaWordmark } from './AnimaWordmark';
import { PhosphorIcon, type PhosphorIconName } from './PhosphorIcon';

const library = join(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../design/phosphor/icons',
);

it('renders every local Phosphor asset on its own pixel grid', () => {
  const files = readdirSync(library).filter((file) => file.endsWith('.svg'));
  const { container } = render(
    <>
      {files.map((file) => (
        <PhosphorIcon key={file} name={file.slice(0, -4) as PhosphorIconName} />
      ))}
    </>,
  );
  const icons = container.querySelectorAll('svg');
  expect(icons.length).toBe(files.length);
  expect(screen.queryByRole('img')).toBeNull();
  files.forEach((file, index) => {
    const viewBox = readFileSync(join(library, file), 'utf8').match(
      /viewBox="([^"]+)"/,
    )?.[1];
    expect(icons[index], file).toHaveAttribute('viewBox', viewBox);
    expect(icons[index].querySelector('image'), file).toHaveAttribute(
      'href',
      expect.stringMatching(/^(data:image\/svg\+xml|\/)/),
    );
  });
});

it('uses compact key and computer glyphs at 16px and preserves the wordmark name', () => {
  const { container } = render(
    <>
      <AnimaWordmark alt="Anima" />
      <PhosphorIcon name="key" size={16} />
      <PhosphorIcon name="key-small" />
      <PhosphorIcon name="computer" size={16} />
      <PhosphorIcon name="computer-small" />
    </>,
  );
  expect(screen.getByRole('img', { name: 'Anima' })).toBeVisible();
  const glyphs = [...container.querySelectorAll('image')].map((image) =>
    image.getAttribute('href'),
  );
  expect(glyphs[0]).toBe(glyphs[1]);
  expect(glyphs[2]).toBe(glyphs[3]);
  expect(glyphs[0]).not.toBe(glyphs[2]);
});
