import React, { useEffect, useState } from 'react';
import {
  Badge,
  BadgeVariant,
  Body,
  Button,
  ButtonSize,
  Code,
  Description,
  Icon,
  Language,
  Subtitle,
  css,
  cx,
  formatDuration,
  palette,
  spacing,
  useDarkMode,
} from '@mongodb-js/compass-components';
import { createServiceProvider } from '@mongodb-js/compass-app-registry';
import {
  connectionsLocator,
  useConnectionsList,
  type ConnectionsService,
  type DataService,
} from '@mongodb-js/compass-connections/provider';
import {
  useReshardingOperations,
  type ReshardingOperationGroup,
} from './use-resharding-operations';

const panelStyles = css({
  flexShrink: 0,
  maxHeight: '50%',
  overflowY: 'auto',
  paddingLeft: spacing[400],
  paddingRight: spacing[400],
  display: 'flex',
  flexDirection: 'column',
  gap: spacing[200],
});

const headerStyles = css({
  marginTop: 0,
  marginBottom: 0,
  textTransform: 'uppercase',
  fontSize: '12px',
  lineHeight: `${spacing[800]}px`,
});

const cardStyles = css({
  borderRadius: `${spacing[200]}px`,
  padding: spacing[200],
  display: 'flex',
  flexDirection: 'column',
  gap: spacing[100],
});

const cardLightStyles = css({
  border: `1px solid ${palette.gray.light2}`,
});

const cardDarkStyles = css({
  border: `1px solid ${palette.gray.dark2}`,
});

const cardFinishedStyles = css({
  opacity: 0.6,
});

const cardHeaderStyles = css({
  display: 'flex',
  alignItems: 'center',
  gap: spacing[100],
  flexWrap: 'wrap',
});

const progressRowStyles = css({
  display: 'flex',
  alignItems: 'center',
  gap: spacing[100],
});

const progressTrackStyles = css({
  flexGrow: 1,
  height: 4,
  borderRadius: 2,
  overflow: 'hidden',
});

const progressTrackLightStyles = css({
  backgroundColor: palette.gray.light2,
});

const progressTrackDarkStyles = css({
  backgroundColor: palette.gray.dark2,
});

const progressFillStyles = css({
  height: '100%',
  backgroundColor: palette.blue.base,
});

const shardRowStyles = css({
  display: 'flex',
  gap: spacing[100],
});

const rawJsonStyles = css({
  maxHeight: 200,
  overflow: 'auto',
});

function CopyProgressBar({ group }: { group: ReshardingOperationGroup }) {
  const darkMode = useDarkMode();
  const percentage =
    group.approxDocumentsToCopy && group.documentsCopied !== undefined
      ? Math.min(
          Math.round(
            (group.documentsCopied / group.approxDocumentsToCopy) * 100
          ),
          100
        )
      : undefined;
  if (percentage === undefined) {
    return null;
  }
  return (
    <div
      className={progressRowStyles}
      data-testid="resharding-copy-progress"
      title={`${group.documentsCopied?.toLocaleString() ?? 0} / ${
        group.approxDocumentsToCopy?.toLocaleString() ?? 'unknown'
      } documents copied`}
    >
      <div
        className={cx(
          progressTrackStyles,
          darkMode ? progressTrackDarkStyles : progressTrackLightStyles
        )}
      >
        <div
          className={progressFillStyles}
          style={{ width: `${percentage}%` }}
        />
      </div>
      <Description>{percentage}%</Description>
    </div>
  );
}

export function ReshardingOperationCard({
  group,
  finished,
}: {
  group: ReshardingOperationGroup;
  finished?: boolean;
}) {
  const darkMode = useDarkMode();
  const [showRaw, setShowRaw] = useState(false);

  return (
    <div
      className={cx(
        cardStyles,
        darkMode ? cardDarkStyles : cardLightStyles,
        finished && cardFinishedStyles
      )}
      data-testid={
        finished ? 'resharding-operation-finished' : 'resharding-operation-card'
      }
    >
      <div className={cardHeaderStyles}>
        <Badge variant={BadgeVariant.Purple}>{group.operationType}</Badge>
        <Body weight="medium">{group.namespace}</Body>
        {finished ? (
          <Badge variant={BadgeVariant.LightGray}>completed or failed</Badge>
        ) : (
          group.coordinatorState && (
            <Badge variant={BadgeVariant.Blue}>{group.coordinatorState}</Badge>
          )
        )}
      </div>
      {!finished && <CopyProgressBar group={group} />}
      {group.shards.map(({ shard, role, state }, index) => (
        <div
          className={shardRowStyles}
          key={`${shard ?? 'unknown'}-${role}-${index}`}
        >
          <Description>
            {shard ?? 'unknown shard'} ({role}){state ? `: ${state}` : ''}
          </Description>
        </div>
      ))}
      {!finished && group.oplogLag !== undefined && (
        <Description>Oplog lag: {group.oplogLag.toLocaleString()}</Description>
      )}
      {!finished && group.etaSecs !== undefined && (
        <Description>
          Estimated time remaining: {formatDuration(Math.round(group.etaSecs))}
        </Description>
      )}
      <div>
        <Button
          size={ButtonSize.XSmall}
          rightGlyph={<Icon glyph={showRaw ? 'ChevronDown' : 'ChevronRight'} />}
          onClick={() => setShowRaw((value) => !value)}
          data-testid="resharding-raw-json-toggle"
        >
          Raw JSON
        </Button>
      </div>
      {showRaw && (
        <Code
          language={Language.Json}
          className={rawJsonStyles}
          data-testid="resharding-raw-json"
        >
          {JSON.stringify(group.rawOperations, null, 2)}
        </Code>
      )}
    </div>
  );
}

function ReshardingProgressPanelForConnection({
  connections,
  connectionId,
}: {
  connections: ConnectionsService;
  connectionId: string;
}) {
  // The DataService registers when the connection finishes connecting, which
  // may be after this panel first renders — retry the lookup until it lands.
  const [dataService, setDataService] = useState<DataService | null>(() => {
    try {
      return connections.getDataServiceForConnection(connectionId);
    } catch {
      return null;
    }
  });
  useEffect(() => {
    if (dataService) {
      return;
    }
    const interval = setInterval(() => {
      let ds: DataService | null = null;
      try {
        ds = connections.getDataServiceForConnection(connectionId);
      } catch {
        // not connected yet
      }
      if (ds) {
        setDataService(ds);
      }
    }, 1000);
    return () => clearInterval(interval);
  }, [connections, connectionId, dataService]);
  // The sidebar's instance store isn't populated in compass-web; ask the data
  // service directly. Topology is stable for the connection's lifetime.
  const isSharded = dataService?.getCurrentTopologyType() === 'Sharded';
  const { groups, finishedGroups, error } = useReshardingOperations(
    isSharded ? dataService : null
  );

  if (!isSharded) {
    return null;
  }

  return (
    <div className={panelStyles} data-testid="resharding-progress-panel">
      <Subtitle className={headerStyles}>Resharding</Subtitle>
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

// The sidebar sits outside any connection's ConnectionInfoProvider in
// compass-web, so dataServiceLocator() can't be used; locate the connections
// service instead (available during render via createServiceProvider). Render
// one self-gating panel per connection — each renders null unless its
// topology is sharded.
export const ReshardingProgressPanel = createServiceProvider(
  function ReshardingProgressPanel() {
    const connections = connectionsLocator();
    const all = useConnectionsList();
    return (
      <>
        {all.map((connection) => (
          <ReshardingProgressPanelForConnection
            key={connection.info.id}
            connections={connections}
            connectionId={connection.info.id}
          />
        ))}
      </>
    );
  }
);

export default ReshardingProgressPanel;
