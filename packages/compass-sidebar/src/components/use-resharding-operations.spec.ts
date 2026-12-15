import Sinon from 'sinon';
import { expect } from 'chai';
import { renderHook, waitFor } from '@mongodb-js/testing-library-compass';
import {
  groupReshardingOperations,
  isReshardingNotAuthorizedError,
  useReshardingOperations,
  type ReshardingOperation,
} from './use-resharding-operations';

const coordinatorOp: ReshardingOperation = {
  ns: 'test.coll',
  reshardingUUID: 'uuid-1',
  desc: 'ReshardingMetricsCoordinatorService0',
  coordinatorState: 'cloning',
  originatingCommand: { reshardCollection: 'test.coll', key: { _id: 1 } },
};

const donorOp: ReshardingOperation = {
  ns: 'test.coll',
  reshardingUUID: 'uuid-1',
  shard: 'shard0',
  desc: 'ReshardingMetricsDonorService0',
  donorState: 'donating-initial-data',
  originatingCommand: { reshardCollection: 'test.coll', key: { _id: 1 } },
};

const recipientOp: ReshardingOperation = {
  ns: 'test.system.resharding.uuid-1',
  reshardingUUID: 'uuid-1',
  shard: 'shard1',
  desc: 'ReshardingMetricsRecipientService0',
  recipientState: 'cloning',
  approxDocumentsToCopy: 100,
  documentsCopied: 40,
  oplogEntriesFetched: 12,
  oplogEntriesApplied: 10,
  remainingOperationTimeEstimatedSecs: 90,
  originatingCommand: { reshardCollection: 'test.coll', key: { _id: 1 } },
};

describe('groupReshardingOperations', function () {
  it('groups coordinator, donor and recipient by UUID and resharding target', function () {
    const groups = groupReshardingOperations([
      coordinatorOp,
      donorOp,
      recipientOp,
    ]);
    expect(groups).to.have.lengthOf(1);
    const [group] = groups;
    expect(group.namespace).to.equal('test.coll');
    expect(group.operationType).to.equal('reshardCollection');
    expect(group.coordinatorState).to.equal('cloning');
    expect(group.shards).to.deep.equal([
      { shard: 'shard0', role: 'donor', state: 'donating-initial-data' },
      { shard: 'shard1', role: 'recipient', state: 'cloning' },
    ]);
    expect(group.documentsCopied).to.equal(40);
    expect(group.approxDocumentsToCopy).to.equal(100);
    expect(group.oplogLag).to.equal(2);
    expect(group.etaSecs).to.equal(90);
    expect(group.rawOperations).to.have.lengthOf(3);
  });

  it('falls back to ns and a generic operation type without originatingCommand', function () {
    const groups = groupReshardingOperations([
      { ns: 'test.other', reshardingUUID: 'uuid-2', desc: 'other' },
    ]);
    expect(groups[0].namespace).to.equal('test.other');
    expect(groups[0].operationType).to.equal('resharding');
  });

  it('keeps operations with different UUIDs in separate groups', function () {
    const groups = groupReshardingOperations([
      coordinatorOp,
      { ...coordinatorOp, reshardingUUID: 'uuid-2' },
    ]);
    expect(groups).to.have.lengthOf(2);
  });
});

describe('isReshardingNotAuthorizedError', function () {
  it('detects driver authorization errors', function () {
    expect(isReshardingNotAuthorizedError({ code: 13 })).to.equal(true);
    expect(
      isReshardingNotAuthorizedError(new Error('not authorized on admin'))
    ).to.equal(true);
    expect(isReshardingNotAuthorizedError(new Error('Not Allowed'))).to.equal(
      true
    );
    expect(isReshardingNotAuthorizedError({ code: 42 })).to.equal(false);
    expect(isReshardingNotAuthorizedError(null)).to.equal(false);
    expect(
      isReshardingNotAuthorizedError(new Error('network timeout'))
    ).to.equal(false);
  });
});

describe('useReshardingOperations', function () {
  const fastPolling = {
    pollingIntervalMs: 10,
    finishedOperationDisplayMs: 300,
  };

  it('polls immediately and then on the interval', async function () {
    const dataService = { reshardingOperations: Sinon.stub().resolves([]) };
    const { result, unmount } = renderHook(() =>
      useReshardingOperations(dataService, fastPolling)
    );
    await waitFor(() => {
      expect(dataService.reshardingOperations.callCount).to.be.greaterThan(2);
    });
    expect(result.current).to.deep.equal({
      groups: [],
      finishedGroups: [],
      error: null,
    });
    unmount();
  });

  it('does not start a new fetch while the previous one is in flight', async function () {
    let resolveFetch: (ops: ReshardingOperation[]) => void = () => {};
    const dataService = {
      reshardingOperations: Sinon.stub().callsFake(
        () =>
          new Promise<ReshardingOperation[]>((resolve) => {
            resolveFetch = resolve;
          })
      ),
    };
    const { unmount } = renderHook(() =>
      useReshardingOperations(dataService, fastPolling)
    );
    await waitFor(() => {
      expect(dataService.reshardingOperations.callCount).to.equal(1);
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(dataService.reshardingOperations.callCount).to.equal(1);
    resolveFetch([]);
    await waitFor(() => {
      expect(dataService.reshardingOperations.callCount).to.be.greaterThan(1);
    });
    unmount();
  });

  it('keeps the previous state reference when results are deep-equal', async function () {
    const dataService = {
      reshardingOperations: Sinon.stub().callsFake(() =>
        Promise.resolve([{ ...coordinatorOp }, { ...donorOp }])
      ),
    };
    const { result, unmount } = renderHook(() =>
      useReshardingOperations(dataService, fastPolling)
    );
    await waitFor(() => {
      expect(result.current.groups).to.have.lengthOf(1);
    });
    const reference = result.current;
    await waitFor(() => {
      expect(dataService.reshardingOperations.callCount).to.be.greaterThan(5);
    });
    expect(result.current).to.equal(reference);
    unmount();
  });

  it('groups fetched operations for rendering', async function () {
    const dataService = {
      reshardingOperations: Sinon.stub().resolves([
        coordinatorOp,
        donorOp,
        recipientOp,
      ]),
    };
    const { result, unmount } = renderHook(() =>
      useReshardingOperations(dataService, fastPolling)
    );
    await waitFor(() => {
      expect(result.current.groups).to.have.lengthOf(1);
    });
    const [group] = result.current.groups;
    expect(group.namespace).to.equal('test.coll');
    expect(group.coordinatorState).to.equal('cloning');
    expect(group.shards).to.have.lengthOf(2);
    unmount();
  });

  it('keeps vanished operations in a finished state briefly', async function () {
    const dataService = {
      reshardingOperations: Sinon.stub().resolves([coordinatorOp, donorOp]),
    };
    const { result, unmount } = renderHook(() =>
      useReshardingOperations(dataService, fastPolling)
    );
    await waitFor(() => {
      expect(result.current.groups).to.have.lengthOf(1);
    });

    dataService.reshardingOperations.resolves([]);
    await waitFor(() => {
      expect(result.current.groups).to.have.lengthOf(0);
      expect(result.current.finishedGroups).to.have.lengthOf(1);
    });
    expect(result.current.finishedGroups[0].namespace).to.equal('test.coll');

    await waitFor(() => {
      expect(result.current.finishedGroups).to.have.lengthOf(0);
    });
    unmount();
  });

  it('restores an active card when a vanished operation reappears', async function () {
    const dataService = {
      reshardingOperations: Sinon.stub().resolves([coordinatorOp]),
    };
    const { result, unmount } = renderHook(() =>
      useReshardingOperations(dataService, fastPolling)
    );
    await waitFor(() => {
      expect(result.current.groups).to.have.lengthOf(1);
    });

    dataService.reshardingOperations.resolves([]);
    await waitFor(() => {
      expect(result.current.finishedGroups).to.have.lengthOf(1);
    });

    dataService.reshardingOperations.resolves([coordinatorOp]);
    await waitFor(() => {
      expect(result.current.groups).to.have.lengthOf(1);
      expect(result.current.finishedGroups).to.have.lengthOf(0);
    });
    unmount();
  });

  it('stops polling and reports once on not-authorized errors', async function () {
    const dataService = {
      reshardingOperations: Sinon.stub().rejects(
        Object.assign(new Error('not authorized on admin'), { code: 13 })
      ),
    };
    const { result, unmount } = renderHook(() =>
      useReshardingOperations(dataService, fastPolling)
    );
    await waitFor(() => {
      expect(result.current.error).to.equal('not-authorized');
    });
    const callCount = dataService.reshardingOperations.callCount;
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(dataService.reshardingOperations.callCount).to.equal(callCount);
    expect(result.current.error).to.equal('not-authorized');
    unmount();
  });

  it('keeps polling and flags other errors as transient', async function () {
    const dataService = {
      reshardingOperations: Sinon.stub().rejects(new Error('network timeout')),
    };
    const { result, unmount } = renderHook(() =>
      useReshardingOperations(dataService, fastPolling)
    );
    await waitFor(() => {
      expect(result.current.error).to.equal('fetch-failed');
    });
    await waitFor(() => {
      expect(dataService.reshardingOperations.callCount).to.be.greaterThan(2);
    });
    unmount();
  });

  it('pauses polling while the document is hidden', async function () {
    let hidden = false;
    Object.defineProperty(document, 'hidden', {
      configurable: true,
      get: () => hidden,
    });

    try {
      const dataService = { reshardingOperations: Sinon.stub().resolves([]) };
      const { unmount } = renderHook(() =>
        useReshardingOperations(dataService, fastPolling)
      );
      await waitFor(() => {
        expect(dataService.reshardingOperations.callCount).to.be.greaterThan(1);
      });

      hidden = true;
      document.dispatchEvent(new Event('visibilitychange'));
      const callCount = dataService.reshardingOperations.callCount;
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(dataService.reshardingOperations.callCount).to.equal(callCount);

      hidden = false;
      document.dispatchEvent(new Event('visibilitychange'));
      await waitFor(() => {
        expect(dataService.reshardingOperations.callCount).to.be.greaterThan(
          callCount
        );
      });
      unmount();
    } finally {
      delete (document as { hidden?: boolean }).hidden;
    }
  });

  it('does not poll without a data service', async function () {
    const { result, unmount } = renderHook(() =>
      useReshardingOperations(null, fastPolling)
    );
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(result.current.groups).to.have.lengthOf(0);
    expect(result.current.error).to.equal(null);
    unmount();
  });
});
