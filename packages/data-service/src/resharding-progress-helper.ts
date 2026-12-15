import type { Document, Long } from 'mongodb';

/**
 * A single in-progress resharding operation as reported by the $currentOp
 * aggregation stage (desc matches ReshardingMetricsCoordinatorService /
 * ReshardingMetricsDonorService / ReshardingMetricsRecipientService,
 * verified on 8.0.34).
 */
export interface ReshardingOperation {
  ns?: string;
  reshardingUUID?: string;
  shard?: string;
  desc: string;
  recipientState?: string;
  donorState?: string;
  coordinatorState?: string;
  approxDocumentsToCopy?: number;
  documentsCopied?: number;
  approxBytesToCopy?: number;
  bytesCopied?: number;
  oplogEntriesFetched?: number;
  oplogEntriesApplied?: number;
  remainingOperationTimeEstimatedSecs?: number;
  originatingCommand?: Document;
}

// Numeric progress fields arrive as BSON Long over the wire; coerce so UI
// arithmetic works.
type RawNumeric = number | Long | undefined;

export type ReshardingOperationResult = Omit<
  ReshardingOperation,
  'reshardingUUID'
> & {
  approxDocumentsToCopy?: RawNumeric;
  documentsCopied?: RawNumeric;
  approxBytesToCopy?: RawNumeric;
  bytesCopied?: RawNumeric;
  oplogEntriesFetched?: RawNumeric;
  oplogEntriesApplied?: RawNumeric;
  remainingOperationTimeEstimatedSecs?: RawNumeric;
};

function toNumber(value: RawNumeric): number | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  return typeof value === 'number' ? value : value.toNumber();
}

// $currentOp does not carry a separate reshardingUUID field (verified on
// 8.0.34); the UUID is the second token of desc.
function uuidFromDesc(desc: string): string | undefined {
  return desc.split(' ')[1];
}

// Shared by DataServiceImpl.reshardingOperations and the standalone
// compass-web embed used on the Atlas Sharding Insights page.
export function buildReshardingOperationsPipeline(allUsers: boolean) {
  return [
    { $currentOp: { allUsers, localOps: false, idleSessions: false } },
    {
      $match: {
        desc: {
          $regex: '^ReshardingMetrics(Coordinator|Donor|Recipient)Service',
        },
      },
    },
    {
      $project: {
        ns: 1,
        shard: 1,
        desc: 1,
        recipientState: 1,
        donorState: 1,
        coordinatorState: 1,
        approxDocumentsToCopy: 1,
        documentsCopied: 1,
        approxBytesToCopy: 1,
        bytesCopied: 1,
        oplogEntriesFetched: 1,
        oplogEntriesApplied: 1,
        remainingOperationTimeEstimatedSecs: 1,
        originatingCommand: 1,
      },
    },
  ];
}

export function adaptReshardingOperation(
  op: ReshardingOperationResult
): ReshardingOperation {
  return {
    ...op,
    reshardingUUID: uuidFromDesc(op.desc),
    approxDocumentsToCopy: toNumber(op.approxDocumentsToCopy),
    documentsCopied: toNumber(op.documentsCopied),
    approxBytesToCopy: toNumber(op.approxBytesToCopy),
    bytesCopied: toNumber(op.bytesCopied),
    oplogEntriesFetched: toNumber(op.oplogEntriesFetched),
    oplogEntriesApplied: toNumber(op.oplogEntriesApplied),
    remainingOperationTimeEstimatedSecs: toNumber(
      op.remainingOperationTimeEstimatedSecs
    ),
  };
}
