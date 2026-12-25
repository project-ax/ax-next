/** "There’s already a “Meeting notes”, from Dana." and what to do about it. The names are other people's, so each is on its own. */
import type { ReactNode } from 'react';
import type { NameTaken } from '@ax/skills';

export function NameTakenText({ taken: { title, by }, then }: { taken: NameTaken; then: ReactNode }) {
  return (
    <>
      There’s already a “<bdi>{title}</bdi>”
      {by !== null && (
        <>
          , from <bdi>{by}</bdi>
        </>
      )}
      . {then}
    </>
  );
}
