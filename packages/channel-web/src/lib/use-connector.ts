/** One connector's full record, read when it's wanted: the key form needs its slots. */
import { useCallback, useEffect, useState } from 'react';
import { getConnector, type Connector } from './connectors';

export interface ConnectorRead {
  /** `null` until it loads. */
  connector: Connector | null;
  failed: boolean;
  retry: () => void;
}

/** `isAdmin` picks the read route, same as every connector dialog. */
export function useConnector(connectorId: string, isAdmin: boolean): ConnectorRead {
  const base = isAdmin ? '/admin/connectors' : '/settings/connectors';
  const [connector, setConnector] = useState<Connector | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setConnector(null);
    setFailed(false);
    getConnector(connectorId, base)
      .then((c) => {
        if (!cancelled) setConnector(c);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [connectorId, base, attempt]);

  return { connector, failed, retry: useCallback(() => setAttempt((n) => n + 1), []) };
}
