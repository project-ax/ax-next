/**
 * A skill an agent wrote, as Today draws it. One the person asked for is a question that waits for them, with the whole
 * card open. One the agent thought of itself is only an idea: a line that opens onto the same card.
 */
import type { Offer } from '@ax/skills';
import { titleInQuotes } from '@ax/skills-parser';
import { SkillOfferCard } from './SkillOfferCard';

export function SkillOfferRow({ offer, agentName }: { offer: Offer; agentName?: string | null | undefined }) {
  const { kind, title, replaces, replacesTitle } = offer;
  const idea = replaces === null ? `“${titleInQuotes(title)}” could be a skill` : `A change to “${titleInQuotes(replacesTitle ?? title)}”`;
  return <SkillOfferCard offer={offer} agentName={agentName} line={kind === 'asked' ? undefined : idea} />;
}
