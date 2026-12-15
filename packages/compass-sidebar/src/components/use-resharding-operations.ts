import { useEffect, useState } from 'react';
import { isEqual } from 'lodash';
import type { DataService } from '@mongodb-js/compass-connections/provider';

export type ReshardingOperation = Awaited<
  ReturnType<DataService['reshardingOperations']>
>[number];

export const RESHARDING_POLLING_INTERVAL_MS = 1000;
export const FINISHED_OPERATION_DISPLAY_MS = 10_000;

// From https://github.com/mongodb/mongo/blob/master/src/mongo/base/error_codes.yml#L206
const ERROR_CODE_UNAUTHORIZED = 13;

export function isReshardingNotAuthorizedError(err: unknown): boolean {
  if (!err) {
    return false;
  }
  if ((err as { code?: unknown }).code === ERROR_CODE_UNAUTHORIZED) {
    return true;
  }
  const message = (err as Error).message;
  if (typeof message !== 'string') {
    return false;
  }
  return new RegExp('not (authorized|allowed)', 'i').test(message);
}

export type ReshardingOperationGroup = {
  key: string;
  namespace: string;
  operationType: string;
  coordinatorState?: string;
  shards: { shard?: string; role: 'donor' | 'recipient'; state?: string }[];
  documentsCopied?: number;
  approxDocumentsToCopy?: number;
  oplogLag?: number;
  etaSecs?: number;
  rawOperations: ReshardingOperation[];
};

function getOriginatingCommandTarget(op: ReshardingOperation): {
  namespace?: string;
  operationType?: string;
} {
  const command = op.originatingCommand ?? {};
  const [operationType] = Object.keys(command);
  const target = command.reshardCollection;
  return {
    namespace: typeof target === 'string' ? target : undefined,
    operationType,
  };
}

export function groupReshardingOperations(
  operations: ReshardingOperation[]
): ReshardingOperationGroup[] {
  const groups = new Map<string, ReshardingOperationGroup>();
  for (const op of operations) {
    // Group by UUID + resharding target (not ns: recipients report the temp
    // system.resharding.<uuid> namespace)
    const target = getOriginatingCommandTarget(op);
    const key = `${op.reshardingUUID ?? 'unknown'}:${target.namespace ?? ''}`;
    let group = groups.get(key);
    if (!group) {
      group = {
        key,
        namespace: target.namespace ?? op.ns ?? 'unknown',
        operationType: target.operationType ?? 'resharding',
        shards: [],
        rawOperations: [],
      };
      groups.set(key, group);
    }
    group.rawOperations.push(op);
    if (op.coordinatorState !== undefined) {
      group.coordinatorState = op.coordinatorState;
    }
    const role = op.desc.startsWith('ReshardingMetricsDonorService')
      ? ('donor' as const)
      : op.desc.startsWith('ReshardingMetricsRecipientService')
      ? ('recipient' as const)
      : undefined;
    if (role) {
      group.shards.push({
        shard: op.shard,
        role,
        state: role === 'donor' ? op.donorState : op.recipientState,
      });
    }
    if (op.documentsCopied !== undefined) {
      group.documentsCopied = (group.documentsCopied ?? 0) + op.documentsCopied;
    }
    if (op.approxDocumentsToCopy !== undefined) {
      group.approxDocumentsToCopy =
        (group.approxDocumentsToCopy ?? 0) + op.approxDocumentsToCopy;
    }
    if (
      op.oplogEntriesFetched !== undefined ||
      op.oplogEntriesApplied !== undefined
    ) {
      group.oplogLag =
        (group.oplogLag ?? 0) +
        Math.max(
          (op.oplogEntriesFetched ?? 0) - (op.oplogEntriesApplied ?? 0),
          0
        );
    }
    if (op.remainingOperationTimeEstimatedSecs !== undefined) {
      group.etaSecs = Math.max(
        group.etaSecs ?? 0,
        op.remainingOperationTimeEstimatedSecs
      );
    }
  }
  return [...groups.values()];
}

export type ReshardingOperationsError = 'not-authorized' | 'fetch-failed';

export type ReshardingOperationsState = {
  groups: ReshardingOperationGroup[];
  // Groups whose UUID vanished from $currentOp recently, kept around briefly
  // so the card doesn't silently disappear
  finishedGroups: ReshardingOperationGroup[];
  error: ReshardingOperationsError | null;
};

const INITIAL_STATE: ReshardingOperationsState = {
  groups: [],
  finishedGroups: [],
  error: null,
};

export function useReshardingOperations(
  dataService: Pick<DataService, 'reshardingOperations'> | null,
  {
    pollingIntervalMs = RESHARDING_POLLING_INTERVAL_MS,
    finishedOperationDisplayMs = FINISHED_OPERATION_DISPLAY_MS,
  }: { pollingIntervalMs?: number; finishedOperationDisplayMs?: number } = {}
): ReshardingOperationsState {
  const [state, setState] = useState<ReshardingOperationsState>(INITIAL_STATE);

  useEffect(() => {
    if (!dataService) {
      setState(INITIAL_STATE);
      return;
    }

    let inFlight = false;
    let stopped = false;
    let cancelled = false;
    let interval: ReturnType<typeof setInterval> | null = null;
    let lastGroups: ReshardingOperationGroup[] = [];
    const finished = new Map<
      string,
      { group: ReshardingOperationGroup; vanishedAt: number }
    >();

    const tick = async () => {
      if (inFlight || stopped) {
        return;
      }
      inFlight = true;
      const t0 = performance.now();
      try {
        const operations = await dataService.reshardingOperations();
        // PoC instrumentation: round-trip latency of the $currentOp call
        // through whatever transport the connection uses (CCS in Atlas).
        (window as unknown as Record<string, unknown>).__reshardingPerf = {
          ms: Math.round(performance.now() - t0),
          ops: operations.length,
          at: new Date().toISOString(),
        };
        if (cancelled) {
          return;
        }
        const groups = groupReshardingOperations(operations);
        const now = Date.now();
        const activeKeys = new Set(groups.map((group) => group.key));
        for (const lastGroup of lastGroups) {
          if (!activeKeys.has(lastGroup.key) && !finished.has(lastGroup.key)) {
            finished.set(lastGroup.key, { group: lastGroup, vanishedAt: now });
          }
        }
        for (const [key, entry] of finished) {
          if (
            activeKeys.has(key) ||
            now - entry.vanishedAt > finishedOperationDisplayMs
          ) {
            finished.delete(key);
          }
        }
        lastGroups = groups;
        const next: ReshardingOperationsState = {
          groups,
          finishedGroups: [...finished.values()].map(({ group }) => group),
          error: null,
        };
        // Keep the previous reference when nothing changed so idle polling
        // doesn't re-render
        setState((prev) => (isEqual(prev, next) ? prev : next));
      } catch (err) {
        (window as unknown as Record<string, unknown>).__reshardingPerf = {
          ms: Math.round(performance.now() - t0),
          error: true,
          at: new Date().toISOString(),
        };
        if (cancelled) {
          return;
        }
        if (isReshardingNotAuthorizedError(err)) {
          // Distinguish "no permission" from "no operations" and stop
          // hammering until remount
          stopped = true;
          stopPolling();
          setState((prev) =>
            prev.error === 'not-authorized'
              ? prev
              : { ...prev, error: 'not-authorized' }
          );
        } else {
          setState((prev) =>
            prev.error === 'fetch-failed'
              ? prev
              : { ...prev, error: 'fetch-failed' }
          );
        }
      } finally {
        inFlight = false;
      }
    };

    const startPolling = () => {
      if (!interval && !stopped && !document.hidden) {
        interval = setInterval(() => void tick(), pollingIntervalMs);
        void tick();
      }
    };
    const stopPolling = () => {
      if (interval) {
        clearInterval(interval);
        interval = null;
      }
    };
    const onVisibilityChange = () => {
      if (document.hidden) {
        stopPolling();
      } else {
        startPolling();
      }
    };

    startPolling();
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      cancelled = true;
      stopPolling();
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [dataService, pollingIntervalMs, finishedOperationDisplayMs]);

  return state;
}
