/** The date under a memory, from `memoryDate`: a day in words, or a moment. */
import type { ReactElement } from 'react';
import { Timestamp } from '@project-ax/ui';
import type { MemoryDate } from '@/lib/memory-date';

export function MemoryDay({ date }: { date: MemoryDate }): ReactElement {
  return 'day' in date ? <>{date.day}</> : <Timestamp value={date.at} />;
}
