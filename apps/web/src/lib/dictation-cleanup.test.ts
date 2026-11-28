import { expect, it } from 'vitest';
import { cleanDictation } from './dictation-cleanup';

it.each([
  ['Do we need, um, another library? I know, I know we did this.', 'Do we need another library? I know we did this.'],
  ['Um, uh, can we try Nibs?', 'Can we try Nibs?'],
  ['Um, iOS runs it.', 'iOS runs it.'],
  ['I, I think, I think it works, um.', 'I think it works.'],
  ['um uh', 'um uh'],
  ['Use UM and uh-huh. It is very, very good.', 'Use UM and uh-huh. It is very, very good.'],
  ['日本語でも大丈夫？', '日本語でも大丈夫？'],
])('cleans %s conservatively', (original, cleaned) => {
  expect(cleanDictation(original)).toBe(cleaned);
});
