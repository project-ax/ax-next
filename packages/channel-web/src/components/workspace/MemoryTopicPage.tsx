/** One topic of the Memory page: a heading for each thing in it, and what the agent knows about that. */
import { useRef, type ReactElement } from 'react';
import { DetailPage, Disclosure, Stack, Text } from '@project-ax/ui';
import { focusFirstWhenReady } from '@/lib/focus-when-ready';
import type { MemoryPagesRead } from '@/lib/use-memory-pages';
import type { MemoryPages, WorkspaceAgent } from '@/lib/workspace-types';
import { hasLineToPress, LineFold, MemoryLines, MemoryNotHere, thingIsHere, ThingSection, toldLines } from './MemoryLines';
import { MEMORY_FINISHED, MEMORY_PAGE_TITLE, MEMORY_PRESS_TO_FIX, memoryNothingHere, memoryTold } from './memory-copy';
import { named } from './memory-focus';

interface Props {
  agent: WorkspaceAgent;
  read: MemoryPagesRead;
  /** Its id, from the address. */
  topic: string;
  onBack: () => void;
}

export function MemoryTopicPage({ agent, read, topic: id, onBack }: Props): ReactElement {
  const { pages } = read;
  const topic = pages?.topics.find((one) => one.id === id);
  const title = useRef<HTMLHeadingElement>(null);
  /** It keeps its name when the last of it has gone, also when nobody answers any more. */
  const name = useRef<string>(undefined);
  name.current = (topic ?? pages?.emptyTopics.find((one) => one.id === id))?.name ?? name.current;
  // Nobody answers any more, and nothing is left on screen: that isn't the same as nothing being there.
  const isUnknown = pages === null || (read.failed && pages.topics.length === 0);
  const canFix = pages?.canChange === true && topic !== undefined && hasLineToPress(read, topic);
  return (
    <DetailPage
      title={name.current ?? MEMORY_PAGE_TITLE}
      titleRef={title}
      description={canFix ? MEMORY_PRESS_TO_FIX : undefined}
      back={{
        label: MEMORY_PAGE_TITLE,
        onBack: () => {
          onBack();
          focusFirstWhenReady([named('li button', name.current), 'input[type="search"]']);
        },
      }}
    >
      {isUnknown ? (
        <MemoryNotHere agentName={agent.name} read={read} />
      ) : (
        <MemoryLines agentName={agent.name} read={read} pages={pages} landing={title}>
          <Things agentName={agent.name} read={read} topic={topic} />
        </MemoryLines>
      )}
    </DetailPage>
  );
}

function Things({ agentName, read, topic }: { agentName: string; read: MemoryPagesRead; topic: MemoryPages['topics'][number] | undefined }) {
  const things = topic?.things.filter((thing) => thingIsHere(read, thing)) ?? [];
  const told = toldLines(topic?.told ?? []);
  const finished = things.filter((thing) => thing.over);
  if (things.length === 0 && told.every(({ memories }) => read.at(memories) === 'gone')) {
    return <Text role="meta">{memoryNothingHere(agentName)}</Text>;
  }
  return (
    <>
      {things.map((thing) => !thing.over && <ThingSection key={thing.id} thing={thing} />)}
      {finished.length > 0 && (
        <Disclosure summary={MEMORY_FINISHED}>
          <Stack gap="xl">
            {finished.map((thing) => (
              <ThingSection key={thing.id} thing={thing} />
            ))}
          </Stack>
        </Disclosure>
      )}
      <LineFold summary={memoryTold(agentName)} lines={told} />
    </>
  );
}
