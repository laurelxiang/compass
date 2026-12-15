import React, { useEffect, useState } from 'react';
import { MongoClient } from 'mongodb';
import {
  adaptReshardingOperation,
  buildReshardingOperationsPipeline,
  type ReshardingOperation,
} from 'mongodb-data-service';
import {
  isReshardingNotAuthorizedError,
  ReshardingOperationCard,
  useReshardingOperations,
} from '@mongodb-js/compass-sidebar';
import {
  Description,
  Subtitle,
  css,
  spacing,
} from '@mongodb-js/compass-components';
import { Link, setMultiplexLink } from './multiplex-link';

const panelStyles = css({
  display: 'flex',
  flexDirection: 'column',
  gap: spacing[200],
});

// Standalone version of DataService.reshardingOperations for a bare
// MongoClient (no connections store) — same pipeline, same retry semantics.
async function reshardingOperationsWithClient(
  client: MongoClient
): Promise<ReshardingOperation[]> {
  const db = client.db('admin');
  const options = { maxTimeMS: 5000 };
  try {
    const ops = await db
      .aggregate(buildReshardingOperationsPipeline(true), options)
      .toArray();
    return (ops as Parameters<typeof adaptReshardingOperation>[0][]).map(
      adaptReshardingOperation
    );
  } catch (err) {
    if (!isReshardingNotAuthorizedError(err)) {
      throw err;
    }
    const ops = await db
      .aggregate(buildReshardingOperationsPipeline(false), options)
      .toArray();
    return (ops as Parameters<typeof adaptReshardingOperation>[0][]).map(
      adaptReshardingOperation
    );
  }
}

export type ReshardingInsightsPanelProps = {
  /** Atlas project id; the CCS websocket is <webSocketBaseUrl>/<projectId>. */
  projectId: string;
  /** mongodb:// connection string for the cluster's mongos (x509 over CCS). */
  connectionString: string;
  /** Defaults to ws(s)://<page host>/ccs — the MMS gateway route. */
  webSocketBaseUrl?: string;
};

/**
 * Self-contained resharding progress panel for embedding in Atlas pages
 * outside Data Explorer (e.g. Sharding Insights). Opens its own CCS
 * connection on mount; closes it on unmount. PoC for CLOUDP-450870.
 */
export function ReshardingInsightsPanel({
  projectId,
  connectionString,
  webSocketBaseUrl,
}: ReshardingInsightsPanelProps) {
  const [adapter, setAdapter] = useState<{
    reshardingOperations: () => Promise<ReshardingOperation[]>;
  } | null>(null);
  const [connectError, setConnectError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const baseUrl =
      webSocketBaseUrl ??
      `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ccs`;
    const link = new Link({ baseUrls: [`${baseUrl}/${projectId}`] });
    setMultiplexLink(link);
    const client = new MongoClient(connectionString);

    void (async () => {
      await link.connect();
      await client.connect();
      if (!cancelled) {
        setAdapter({
          reshardingOperations: () => reshardingOperationsWithClient(client),
        });
      }
    })().catch((err: Error) => {
      if (!cancelled) {
        setConnectError(err.message);
      }
    });

    return () => {
      cancelled = true;
      setAdapter(null);
      void client.close();
      link.close('ReshardingInsightsPanel unmount');
      setMultiplexLink(null);
    };
  }, [projectId, connectionString, webSocketBaseUrl]);

  const { groups, finishedGroups, error } = useReshardingOperations(adapter);

  if (connectError) {
    return (
      <div className={panelStyles} data-testid="resharding-insights-panel">
        <Subtitle>Resharding</Subtitle>
        <Description data-testid="resharding-insights-connect-error">
          Could not connect to the cluster: {connectError}
        </Description>
      </div>
    );
  }

  return (
    <div className={panelStyles} data-testid="resharding-insights-panel">
      <Subtitle>Resharding</Subtitle>
      {error === 'not-authorized' ? (
        <Description data-testid="resharding-progress-error">
          Insufficient permissions to monitor resharding operations (requires
          $currentOp access).
        </Description>
      ) : groups.length === 0 && finishedGroups.length === 0 ? (
        <Description data-testid="resharding-progress-empty">
          No active resharding operations
        </Description>
      ) : (
        <>
          {groups.map((group) => (
            <ReshardingOperationCard key={group.key} group={group} />
          ))}
          {finishedGroups.map((group) => (
            <ReshardingOperationCard key={group.key} group={group} finished />
          ))}
          {error === 'fetch-failed' && (
            <Description data-testid="resharding-progress-error">
              Failed to refresh resharding progress. Retrying…
            </Description>
          )}
        </>
      )}
    </div>
  );
}
