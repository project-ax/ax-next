/**
 * `/workspace/skill-offers/:offerId`: one skill an agent offered you, on its own. The link in Slack leads here.
 *
 * SECURITY: it knows only what the list of your own offers says. One that is somebody else's, that was answered or that
 * never was is not in it, and the page says the same for all three.
 */
import { useEffect, useState } from 'react';
import { AsyncState, Card, CustomSection, DetailPage, List } from '@project-ax/ui';
import { ConsentRegion } from '@/composites/ConsentRegion';
import { focusAfterRemoval } from '@/lib/focus-after-removal';
import { HTTP_SESSION_ENDED } from '@/lib/http';
import { readNoticeTone } from '@/lib/read-register';
import { linkOf, routeLinkProps } from '@/lib/route-link';
import { refreshSkillOffers, useSkillOffers } from '@/lib/skill-offers';
import { useStrayPressGuard } from '@/lib/stray-press';
import type { WorkspaceRoute } from '@/lib/workspace-route';
import type { WorkspaceAgent } from '@/lib/workspace-types';
import { SkillOfferCard } from './SkillOfferCard';

interface Props {
  offerId: string;
  agents: readonly Pick<WorkspaceAgent, 'id' | 'name'>[];
  onNavigate: (route: WorkspaceRoute, opts?: { replace?: boolean }) => void;
}

export function SkillOfferPage({ offerId, agents, onNavigate }: Props) {
  const { shown, waiting, read } = useSkillOffers();
  const offer = shown.find((o) => o.offerId === offerId);
  useStrayPressGuard(offer === undefined ? [] : [[offerId, waiting.includes(offer)]]);
  const [wasHere, setWasHere] = useState(false);
  if (offer !== undefined && !wasHere) setWasHere(true);

  // Answered, with nothing left to say about it: not a page to stay on, or to come Back to.
  const left = wasHere && offer === undefined;
  useEffect(() => {
    if (!left) return;
    onNavigate({ kind: 'today' }, { replace: true });
    focusAfterRemoval('h1');
  }, [left, onNavigate]);

  const failed = read === 'failed' || read === 'expired';
  return (
    <DetailPage
      title={offer === undefined ? 'Skill' : offer.replaces === null ? 'New skill' : 'Change to a skill'}
      back={{ label: 'Today', ...linkOf(routeLinkProps({ kind: 'today' }, onNavigate)) }}
    >
      {offer === undefined ? (
        <AsyncState
          status={read === 'loading' || left ? 'loading' : 'error'}
          skeleton="block"
          loadingLabel="Loading skill"
          error={{
            message: !failed
              ? 'We couldn’t find this skill. It may have been answered already.'
              : read === 'expired'
                ? HTTP_SESSION_ENDED
                : 'We couldn’t load this skill just now. Nothing was lost.',
            tone: readNoticeTone(failed ? read : 'gone'),
            ...(read === 'failed' ? { onRetry: () => void refreshSkillOffers() } : {}),
          }}
        />
      ) : (
        <CustomSection reason="No package part marks the box a consent answer hands focus back to: a named group that code can focus, drawn outside the gate so it outlives its rows.">
          <ConsentRegion label="A skill for you">
            <Card flush>
              <List label="A skill for you">
                <SkillOfferCard offer={offer} agentName={agents.find((a) => a.id === offer.agentId)?.name} />
              </List>
            </Card>
          </ConsentRegion>
        </CustomSection>
      )}
    </DetailPage>
  );
}
