/**
 * DecisionRequestBlock — which tool a held call names and the input the agent
 * wrote for it (TASK-699).
 *
 * An approval that does not show what it approves is a rubber stamp: before
 * this, a held MCP call read "Wants to use mcp.github.create_issue" over
 * "Yes, go ahead / No", and the person had no way to see WHAT issue. Both
 * renderers of an open decision — the in-thread `ApprovalCard` and the Today
 * queue's `DecisionRow` — draw this one block, so they cannot disagree.
 *
 * EVERY STRING HERE IS AGENT-AUTHORED DATA, not our voice. It is drawn as text
 * nodes in the package `CodeBlock`, which scrolls and never clips (React escapes
 * it; there is no HTML and no markdown path), it is already fenced and capped on
 * the server (`wireRequest` in `server/routes-workspace.ts`), and nothing here
 * ever hands it back anywhere as if a person had written it — which is why
 * "Edit first" stays keyed to the host-authored `preview`, never to this.
 */
import { CodeBlock, CustomSection, InsetBlock, Stack, Text } from '@project-ax/ui';
import { DecisionScope } from '@/composites/DecisionScope';
import type { Decision } from '@/lib/workspace-api';

export const DECISION_REQUEST_HEADING = 'What it wants to run';
export const DECISION_REQUEST_NO_INPUT = 'No details were sent with this one.';
export const DECISION_REQUEST_TRUNCATED = 'This is only the beginning. The full request is longer.';
export const DECISION_REQUEST_PROVENANCE =
  'Written by the agent. Have a read before you say yes.';

export function DecisionRequestBlock({ request }: { request: NonNullable<Decision['request']> }) {
  return (
    <CustomSection reason="No package part carries data attributes: tests find this decision part, and read its status, by them.">
      <DecisionScope testId="decision-request">
        <InsetBlock>
          <Stack gap="sm">
            <Text role="meta">{DECISION_REQUEST_HEADING}</Text>
            <Text role="code">{request.tool}</Text>
            {request.input !== null ? (
              <CodeBlock text={request.input} bounded />
            ) : (
              <Text role="meta">{DECISION_REQUEST_NO_INPUT}</Text>
            )}
            {request.truncated && <Text role="meta">{DECISION_REQUEST_TRUNCATED}</Text>}
            <Text role="meta">{DECISION_REQUEST_PROVENANCE}</Text>
          </Stack>
        </InsetBlock>
      </DecisionScope>
    </CustomSection>
  );
}
