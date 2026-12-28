import type { AgentToolCatalog } from '../admin';

/** The deployed memory preset's tool catalog as of 2026-11-23, with `request_connector` in place of the two skill tools it replaced, and `memory_forget` and `memory_fix`. */
export const PROD_TOOL_CATALOG: AgentToolCatalog = {
  tools: [
    'request_connector',
    'skill_propose',
    'connector_propose',
    'artifact_publish',
    'show_visual',
    'web_search',
    'web_extract',
    'update_identity',
    'complete_bootstrap',
    'routine_list',
    'routine_get',
    'routine_create',
    'routine_update',
    'routine_delete',
    'routine_fire_now',
    'routine_report',
    'routine_read_update',
    'memory_recall',
    'memory_use',
    'memory_note',
    'memory_forget',
    'memory_fix',
  ],
  builtins: ['Bash', 'Read', 'Write', 'Edit', 'Glob', 'Grep'],
};
