import { List, ListPage } from '@project-ax/ui';
import { CredentialSlotRow } from '../credentials/CredentialSlotRow';
import { useAdminPage } from './admin-page';

// Mirrors the canonical PROVIDER_ENDPOINTS table in @ax/core (`name`,
// `credentialEnvVar`, `description`), which @ax/chat-orchestrator's
// KNOWN_PROVIDERS also derives from.
//
// Deliberately a hand-kept copy rather than an import: nothing under
// `components/` pulls in the kernel today, and dragging @ax/core into the
// browser bundle to save a handful of lines is the worse trade. The cost is
// this comment — when a provider is added to PROVIDER_ENDPOINTS, add its row
// here too, and the ProvidersPanel test will tell you if the two disagree.
const KNOWN_PROVIDERS = [
  {
    provider: 'anthropic' as const,
    name: 'Anthropic',
    slot: 'ANTHROPIC_API_KEY' as const,
    description: 'API key from console.anthropic.com.',
  },
  {
    provider: 'openrouter' as const,
    name: 'OpenRouter',
    slot: 'OPENROUTER_API_KEY' as const,
    description: 'API key from openrouter.ai/keys — one key, dozens of models.',
  },
] as const;

export function ProvidersPanel() {
  return (
    <ListPage {...useAdminPage('providers')}>
      <List label="Model providers">
        {KNOWN_PROVIDERS.map((p) => (
          <CredentialSlotRow key={p.provider} displayName={p.name}
            destination={{ kind: 'provider', provider: p.provider }}
            slot={{ label: p.slot, kind: 'api-key', description: p.description }}
            scope={{ scope: 'global', ownerId: null }} />
        ))}
      </List>
    </ListPage>
  );
}
