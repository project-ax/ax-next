/**
 * S6b-3c, until Task 3: the remote MCP server form is still a dialog, so its suites drive it the way the connector
 * router used to: an edit reads the full connector first (and shows nothing until it has), and a request's prefill is
 * cut to what the form shows. The router itself is a page now (`ConnectorEditorPage`), tested on its own. Task 3 puts
 * the form on that page, moves these suites there and deletes this file. Not a test file.
 */
import { useEffect, useState, type ComponentProps } from 'react';
import { getConnector, type Connector } from '@/lib/connectors';
import { prefillForRemoteForm } from '@/lib/connector-request-prefill';
import { RemoteMcpConnectorForm } from '../RemoteMcpConnectorForm';

export function RemoteFormDialog({ target, prefill, ...props }: ComponentProps<typeof RemoteMcpConnectorForm>) {
  const [connector, setConnector] = useState<Connector | null>(null);
  const id = target === 'new' ? null : target.id;
  useEffect(() => {
    if (id === null) return;
    let stale = false;
    void getConnector(id, '/admin/connectors').then(
      (loaded) => {
        if (!stale) setConnector(loaded);
      },
      () => {},
    );
    return () => {
      stale = true;
    };
  }, [id]);
  if (target === 'new')
    return <RemoteMcpConnectorForm {...props} target="new" {...(prefill ? { prefill: prefillForRemoteForm(prefill) } : {})} />;
  return connector === null ? null : <RemoteMcpConnectorForm {...props} target={target} connector={connector} />;
}
