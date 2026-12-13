import { expect, it } from 'vitest';
import { applyDictationDictionary, cleanDictation } from './dictation-cleanup';

it.each([
  ['Do we need, um, another library? I know, I know we did this.', 'Do we need another library? I know we did this.'],
  ['Um, uh, can we try Nibs?', 'Can we try Nibs?'],
  ['Um, iOS runs it.', 'iOS runs it.'],
  ['I, I think, I think it works, um.', 'I think it works.'],
  ['um uh', 'um uh'],
  ['Use UM and uh-huh. It is very, very good.', 'Use UM and uh-huh. It is very, very good.'],
  ['日本語でも大丈夫？', '日本語でも大丈夫？'],
  ['Do you think, do you think we can fix it?', 'Do you think we can fix it?'],
  ['Can we, can we check the repo?', 'Can we check the repo?'],
  ['No, no. Keep very, very and foo foo.', 'No, no. Keep very, very and foo foo.'],
])('cleans %s conservatively', (original, cleaned) => {
  expect(cleanDictation(original)).toBe(cleaned);
});

it('uses the longest whole spoken term once, with literal punctuation and no cascading substitutions', () => {
  const dictionary = [
    'tea = Tea', 'tea three code = T3 Code', 'T3 Code = another phrase',
    'see plus plus = C++', 'cash = $1', 'git hub = GitHub', 'invalid line',
  ].join('\n');
  expect(applyDictationDictionary(
    'Check TEA three code, git hub, see plus plus and cash. Leave teaRoom alone.',
    dictionary,
  )).toBe('Check T3 Code, GitHub, C++ and $1. Leave teaRoom alone.');
});

it('does not let a correction expand a transcript beyond a bounded size', () => {
  const repeated = 'a '.repeat(5000);
  expect(applyDictationDictionary(repeated, 'a = ' + 'x'.repeat(50))).toBe(repeated);
});
