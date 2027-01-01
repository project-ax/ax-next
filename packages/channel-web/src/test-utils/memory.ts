/** `correctMemory` as the server answers it: one new memory, with this id, for all it was sent. */
export const savedAs =
  (id: string) =>
  async (_agentId: string, { ids, value }: { ids: string[]; value: string }) => ({
    saved: [{ id, value, replaced: ids }],
  });
