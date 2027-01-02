// Why: the owner key must never be saved in URLs, browser storage or cookies.
let ownerKey = '';

export function setOwnerApiKey(key: string): void {
  ownerKey = key;
}

export function clearOwnerApiKey(): void {
  ownerKey = '';
}

export function ownerApiKeyHeaders(): Record<string, string> {
  return ownerKey ? { 'x-api-key': ownerKey } : {};
}
