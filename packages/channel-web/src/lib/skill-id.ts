/** Whether this can be a skill's id. An id goes into a path and into a link, so it is checked before either is built. */
export const isSkillId = (id: string): boolean => /^[a-z][a-z0-9-]{0,63}$/.test(id);
