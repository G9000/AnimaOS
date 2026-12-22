const OWNER_NAME_LINE = /^The owner's name is (.+)\.$/m;

export function ownerNameFromSystem(system: string | null | undefined): string {
  return system?.match(OWNER_NAME_LINE)?.[1]?.trim() ?? '';
}

export function systemWithOwnerName(
  system: string | null | undefined,
  ownerName: string,
): string {
  const existing = system ?? '';
  const nextLine = `The owner's name is ${ownerName}.`;
  if (ownerName) {
    if (OWNER_NAME_LINE.test(existing)) {
      return existing.replace(OWNER_NAME_LINE, nextLine);
    }
    return `${nextLine}\n\n${existing || 'You are a helpful task agent.'}`;
  }

  const withoutOwnerName = existing
    .replace(/^The owner's name is .+\.(?:\r?\n){0,2}/m, '')
    .trim();
  return withoutOwnerName === 'You are a helpful task agent.'
    ? ''
    : withoutOwnerName;
}
