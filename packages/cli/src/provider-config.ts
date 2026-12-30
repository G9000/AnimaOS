export const DETERMINISTIC_PROVIDER = 'deterministic';

// Offline scaffolding only checks that a key is present. The daemon owns connections.
const KEY_NAMES: Record<string, readonly string[]> = {
  openai: ['OPENAI_API_KEY', 'OPENAI_KEY', 'OPENAI_TOKEN'],
  anthropic: [
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_KEY',
    'ANTHROPIC_TOKEN',
    'CLAUDE_API_KEY',
  ],
  google: [
    'GOOGLE_API_KEY',
    'GOOGLE_KEY',
    'GOOGLE_AI_KEY',
    'GEMINI_API_KEY',
    'GOOGLE_GENERATIVE_AI_API_KEY',
  ],
  ollama: ['OLLAMA_API_KEY'],
  vllm: ['VLLM_API_KEY'],
  chatgpt: [],
  groq: ['GROQ_API_KEY', 'GROQ_KEY', 'GROQ_TOKEN'],
  xai: ['XAI_API_KEY', 'XAI_KEY', 'GROK_API_KEY'],
  openrouter: ['OPENROUTER_API_KEY', 'OPENROUTER_KEY', 'OPENROUTER_TOKEN'],
  mistral: ['MISTRAL_API_KEY', 'MISTRAL_KEY', 'MISTRAL_TOKEN'],
  together: ['TOGETHER_API_KEY', 'TOGETHER_KEY', 'TOGETHER_TOKEN'],
  deepseek: ['DEEPSEEK_API_KEY'],
  fireworks: ['FIREWORKS_API_KEY'],
  perplexity: ['PERPLEXITY_API_KEY'],
  moonshot: [
    'MOONSHOT_API_KEY',
    'MOONSHOT_KEY',
    'MOONSHOT_TOKEN',
    'KIMI_API_KEY',
  ],
};
const ALIASES = new Map([
  ['gemini', 'google'],
  ['grok', 'xai'],
  ['kimi', 'moonshot'],
]);

export const REMOTE_PROVIDER_IDS = [
  ...Object.keys(KEY_NAMES),
  ...ALIASES.keys(),
];

export const PROVIDER_HELP_TEXT =
  'Choose a provider from ' +
  [DETERMINISTIC_PROVIDER, ...REMOTE_PROVIDER_IDS].join(', ');

export function normalizeProvider(
  provider: string | undefined,
): string | undefined {
  return provider?.trim().toLowerCase() || undefined;
}

export function canonicalProvider(provider: string): string {
  const name = normalizeProvider(provider) ?? '';
  return ALIASES.get(name) ?? name;
}

export function defaultModel(provider: string): string | undefined {
  const id = canonicalProvider(provider);
  return id === 'openai' || id === DETERMINISTIC_PROVIDER
    ? 'gpt-4o-mini'
    : undefined;
}

export function providerKeyEnvNames(
  provider: string | undefined,
): readonly string[] {
  const id = canonicalProvider(provider ?? '');
  return Object.hasOwn(KEY_NAMES, id) ? KEY_NAMES[id] : [];
}

export function providerRequiresApiKey(provider: string | undefined): boolean {
  const id = canonicalProvider(provider ?? '');
  return id !== 'ollama' && id !== 'vllm' && providerKeyEnvNames(id).length > 0;
}

export function hasProviderApiKey(
  provider: string | undefined,
  apiKey?: string,
): boolean {
  return (
    !providerRequiresApiKey(provider) ||
    !!apiKey?.trim() ||
    providerKeyEnvNames(provider).some((key) => !!process.env[key]?.trim())
  );
}
