/**
 * `/workspace/skills`: every skill your agents have, yours first, then your team's. There is nothing to install or
 * switch on: a skill is taught to one agent in chat, and then they all have it.
 *
 * Titles, descriptions and names are other people's text, so they are only ever text here.
 */
import { useState } from 'react';
import { Plus, Search } from 'lucide-react';
import type { SkillItem, SkillsPageData } from '@ax/skills';
import { AsyncState, Button, Card, EmptyState, List, ListPage, ListRow, Section, Text, TextField } from '@project-ax/ui';
import { HTTP_SESSION_ENDED } from '@/lib/http';
import { readNoticeTone } from '@/lib/read-register';
import { linkOf, routeLinkProps } from '@/lib/route-link';
import { useSkills } from '@/lib/skills-api';
import type { WorkspaceRoute } from '@/lib/workspace-route';

/** With more skills than this, the list gets a search field. */
const A_LOT = 8;

interface Props {
  onNavigate: (route: WorkspaceRoute) => void;
  /** Starts the chat a skill is taught in. Left out when there is no agent to teach. */
  onTeach?: (() => void) | undefined;
}

export function SkillsPage({ onNavigate, onTeach }: Props) {
  const { state, reload } = useSkills();
  const data = state.kind === 'ready' ? state.data : null;
  const teach = data?.canTeach === true ? onTeach : undefined;
  const firstDay = teach !== undefined && data?.skills.length === 0;
  return (
    <ListPage
      title={firstDay ? 'Teach it once' : 'Skills'}
      description={
        firstDay
          ? 'Show one agent how you like something done. All your agents will know it.'
          : teach && 'Teach it once. All your agents will know it.'
      }
      primaryAction={teach && <Button intent="primary" icon={Plus} onClick={teach}>Teach a skill</Button>}
    >
      {state.kind === 'loading' && <AsyncState status="loading" skeleton="rows" loadingLabel="Loading skills" />}
      {state.kind === 'failed' && (
        <AsyncState
          status="error"
          skeleton="rows"
          loadingLabel="Loading skills"
          error={{
            message: state.error === 'expired' ? HTTP_SESSION_ENDED : 'We couldn’t load your skills just now. Nothing was lost.',
            tone: readNoticeTone(state.error),
            ...(state.error === 'failed' ? { onRetry: () => void reload() } : {}),
          }}
        />
      )}
      {data !== null && data.skills.length > 0 && <Skills data={data} onNavigate={onNavigate} />}
      {data?.skills.length === 0 && !firstDay && <EmptyState title="No skills yet" />}
    </ListPage>
  );
}

function matches(skill: SkillItem, words: string): boolean {
  return [skill.title, skill.description, skill.author ?? ''].some((text) => text.toLowerCase().includes(words));
}

function Skills({ data: { skills }, onNavigate }: { data: SkillsPageData; onNavigate: Props['onNavigate'] }) {
  const [search, setSearch] = useState('');
  const many = skills.length > A_LOT;
  // Always in the server's order, which is the agents' own.
  const found = many ? skills.filter((s) => matches(s, search.trim().toLowerCase())) : skills;
  const mine = found.filter((s) => s.mine);
  const team = found.filter((s) => !s.mine);
  return (
    <>
      {many && (
        <>
          <TextField label="Search skills" hideLabel type="search" icon={Search} placeholder="Search" value={search} onChange={setSearch} />
          <Text role="meta" live="polite">
            {found.length === 0 && <>Nothing called “{search.trim()}”.</>}
          </Text>
        </>
      )}
      {mine.length > 0 && <SkillList label="Your skills" skills={mine} onNavigate={onNavigate} />}
      {team.length > 0 && (
        <Section title="From your team">
          <SkillList label="From your team" skills={team} onNavigate={onNavigate} />
        </Section>
      )}
    </>
  );
}

function SkillList({ label, skills, onNavigate }: { label: string; skills: SkillItem[]; onNavigate: Props['onNavigate'] }) {
  return (
    <Card flush>
      <List label={label}>
        {skills.map((skill) => (
          <ListRow
            key={skill.id}
            title={skill.title}
            description={skill.description}
            meta={skill.author !== null && <>From <bdi>{skill.author}</bdi></>}
            {...linkOf(routeLinkProps({ kind: 'skill', id: skill.id }, onNavigate))}
          />
        ))}
      </List>
    </Card>
  );
}
