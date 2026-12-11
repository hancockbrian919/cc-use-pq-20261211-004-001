import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Ledger } from '../station/ledger.js';
import { demoData } from '../station/sample.js';
import { seedNight, NIGHT_CLOCK } from '../station/scenario.js';
import { fixture, refuses } from './workflow.js';

function nightBox(ledger, id = 'BOX-NIGHT') {
  const data = demoData(); // LIST-1 2x600=1200；LIST-2 1x900=900；合计 2100，容差 ±105
  ledger.execute({
    request: 'T-REG-' + id, parcel: id, version: 0, role: 'warehouse', action: 'register', data
  });
  ledger.execute({
    request: 'T-SCAN-' + id, parcel: id, version: 1, role: 'warehouse', action: 'scan',
    data: {
      seal: data.seal, grams: 2100,
      counts: [{ id: 'LIST-1', units: 2 }, { id: 'LIST-2', units: 0 }],
      observations: [
        { id: 'OBS-1', device: 'GUN-A', label: 'SUB-7781', units: 1 },
        { id: 'OBS-2', device: 'GUN-B', label: 'SUB-7781', units: 1 }
      ]
    }
  });
}

test('matched line is reviewed early while observations stay open and queue shows pending-claims', context => {
  const { decide, inspect, reserve, ledger } = fixture();
  context.after(() => ledger.close());
  nightBox(ledger);
  const early = decide('BOX-NIGHT', 'LIST-1');
  assert.equal(early.parcel.waiting, 'pending-claims');
  const view = ledger.detail('BOX-NIGHT');
  assert.equal(view.decisions['LIST-1'].outcome, 'pass');
  assert.equal(view.readiness.waiting, 'pending-claims');
  assert.equal(view.readiness.pendingObservations, 2);
  assert.equal(view.basis.openCount, 2);
  assert.equal(view.basis.lines[0].match, true);
  assert.equal(view.basis.lines[1].confirmed, 0);
  const page = ledger.page({ waiting: 'pending-claims', limit: 25 });
  assert.deepEqual(page.records.map(row => row.id), ['BOX-NIGHT']);
  assert.equal(page.records[0].pendingObservations, 2);
  assert.deepEqual(page.counts, [{ waiting: 'pending-claims', quantity: 1 }]);
  refuses(() => decide('BOX-NIGHT', 'LIST-2'), 'SCAN_REQUIRED', { id: 'LIST-2', confirmed: 0 });
  refuses(() => inspect('BOX-NIGHT'), 'PENDING_OBSERVATIONS', { openObservations: 2 });
  refuses(() => reserve('BOX-NIGHT'), 'NOT_CLEARED', { waiting: 'pending-claims', pendingObservations: 2 });
});

test('claim plus duplicate write-off preserves the early pass and completes the box with frozen basis', context => {
  const { decide, claim, writeoff, inspect, reserve, handOver, ledger } = fixture();
  context.after(() => ledger.close());
  nightBox(ledger);
  decide('BOX-NIGHT', 'LIST-1');
  const claimResult = claim('BOX-NIGHT', 'OBS-1', 'LIST-2', '磨损标签核对为合并袋');
  assert.equal(claimResult.invalidatedLines, undefined);
  let view = ledger.detail('BOX-NIGHT');
  assert.equal(view.scan.observations[0].status, 'claimed');
  assert.equal(view.scan.observations[0].target, 'LIST-2');
  assert.equal(view.scan.observations[0].actor, 'warehouse');
  assert.equal(view.decisions['LIST-1'].outcome, 'pass'); // 未被推翻的原结论保留
  assert.equal(view.readiness.waiting, 'pending-claims');
  assert.equal(view.basis.lines[1].confirmed, 1);

  const epochBefore = ledger.epoch();
  writeoff('BOX-NIGHT', 'OBS-2', '两把枪扫到同一袋，重复采集');
  view = ledger.detail('BOX-NIGHT');
  assert.equal(view.scan.observations[1].status, 'writeoff');
  assert.deepEqual(view.scan.discrepancies, []);
  assert.equal(view.readiness.waiting, 'customs');
  assert.equal(view.decisions['LIST-1'].outcome, 'pass');

  // 同一条观察最多处置一次，且不能拿去充抵两份清单
  refuses(() => claim('BOX-NIGHT', 'OBS-1', 'LIST-2', '重复认领'), 'OBSERVATION_RESOLVED',
    { status: 'claimed' });
  refuses(() => claim('BOX-NIGHT', 'OBS-1', 'LIST-1', '再充抵一份'), 'OBSERVATION_RESOLVED');
  refuses(() => writeoff('BOX-NIGHT', 'OBS-1', '已认领再核销'), 'OBSERVATION_RESOLVED');
  refuses(() => writeoff('BOX-NIGHT', 'OBS-2', '重复核销'), 'OBSERVATION_RESOLVED',
    { status: 'writeoff' });
  assert.equal(ledger.epoch(), epochBefore + 1); // 仅成功的核销写入，失败全部回滚

  decide('BOX-NIGHT', 'LIST-2');
  inspect('BOX-NIGHT');
  reserve('BOX-NIGHT', 'ZX-610');
  handOver('BOX-NIGHT', 'RCPT-NIGHT-1');
  const receipt = ledger.receipt('RCPT-NIGHT-1');
  assert.deepEqual(receipt.observations.map(o => [o.id, o.status, o.target ?? null]), [
    ['OBS-1', 'claimed', 'LIST-2'],
    ['OBS-2', 'writeoff', null]
  ]);
  assert.match(receipt.observations[0].reason, /磨损标签/);
  assert.match(receipt.observations[1].reason, /重复采集/);
  const events = ledger.history('BOX-NIGHT').events;
  const claimEvent = events.find(event => event.action === 'claim');
  const writeoffEvent = events.find(event => event.action === 'writeoff');
  const claimFact = ledger.historyFact('BOX-NIGHT', claimEvent.seq);
  assert.equal(claimFact.evidence.observation, 'OBS-1');
  assert.equal(claimFact.evidence.declaration, 'LIST-2');
  assert.equal(claimFact.result.waiting, 'pending-claims');
  const writeoffFact = ledger.historyFact('BOX-NIGHT', writeoffEvent.seq);
  assert.equal(writeoffFact.evidence.observation, 'OBS-2');
  assert.equal(writeoffFact.result.waiting, 'customs');
});

test('claim that changes an already passed line count invalidates that conclusion and never touches others', context => {
  const { box, scan, decide, claim, reserve, ledger } = fixture();
  context.after(() => ledger.close());
  box('BOX-OVER');
  scan('BOX-OVER', 2100, {
    counts: [{ id: 'LIST-1', units: 2 }, { id: 'LIST-2', units: 1 }],
    observations: [{ id: 'OBS-X', device: 'GUN-A', label: 'SUB-9001', units: 1 }]
  });
  decide('BOX-OVER', 'LIST-1');
  decide('BOX-OVER', 'LIST-2');
  assert.equal(ledger.detail('BOX-OVER').readiness.waiting, 'pending-claims');
  const result = claim('BOX-OVER', 'OBS-X', 'LIST-1', '误把散签认到已齐清单');
  assert.deepEqual(result.invalidatedLines, ['LIST-1']);
  const view = ledger.detail('BOX-OVER');
  assert.equal(view.decisions['LIST-1'], undefined);
  assert.equal(view.decisions['LIST-2'].outcome, 'pass');
  assert.deepEqual(view.scan.discrepancies.find(entry => entry.id === 'LIST-1'),
    { id: 'LIST-1', expected: 2, measured: 3 });
  assert.equal(view.readiness.waiting, 'discrepancy');
  refuses(() => decide('BOX-OVER', 'LIST-1'), 'SCAN_REQUIRED', { id: 'LIST-1', expected: 2, confirmed: 3 });
  refuses(() => reserve('BOX-OVER'), 'NOT_CLEARED', { waiting: 'discrepancy' });
});

test('all lines passed but open observations still block security pass and reservation', context => {
  const { box, scan, decide, inspect, reserve, ledger } = fixture();
  context.after(() => ledger.close());
  box('BOX-GUARD');
  scan('BOX-GUARD', 2100, {
    counts: [{ id: 'LIST-1', units: 2 }, { id: 'LIST-2', units: 1 }],
    observations: [
      { id: 'OBS-A', device: 'GUN-A', label: 'SUB-9101', units: 1 },
      { id: 'OBS-B', device: 'GUN-B', label: 'SUB-9102', units: 1 }
    ]
  });
  decide('BOX-GUARD', 'LIST-1');
  decide('BOX-GUARD', 'LIST-2');
  const detail = ledger.detail('BOX-GUARD');
  assert.equal(Object.values(detail.decisions).every(d => d.outcome === 'pass'), true);
  refuses(() => inspect('BOX-GUARD', 'xray', 'pass'), 'PENDING_OBSERVATIONS');
  refuses(() => reserve('BOX-GUARD'), 'NOT_CLEARED', { waiting: 'pending-claims', pendingObservations: 2 });
});

test('night sample seeds 47 boxes with three observation-bearing boxes and deterministic queue stages', context => {
  const ledger = new Ledger(':memory:', () => new Date(NIGHT_CLOCK));
  context.after(() => ledger.close());
  const plan = seedNight(ledger, 47);
  assert.equal(plan.hero, 'BOX-001');
  assert.deepEqual(plan.pendingBoxes, ['BOX-001', 'BOX-002', 'BOX-003']);
  const all = ledger.page({ limit: 25 });
  assert.equal(all.records.length, 25);
  const counts = Object.fromEntries(all.counts.map(row => [row.waiting, row.quantity]));
  assert.equal(counts['pending-claims'], 3);
  assert.equal(counts.scan, 44);
  const pending = ledger.page({ waiting: 'pending-claims', limit: 25 });
  assert.deepEqual(pending.records.map(row => row.id), ['BOX-001', 'BOX-002', 'BOX-003']);
  assert.deepEqual(pending.records.map(row => row.pendingObservations), [3, 2, 2]);
  const hero = ledger.detail('BOX-001');
  assert.equal(hero.scan.observations.length, 3);
  assert.equal(hero.readiness.waiting, 'pending-claims');
  const guarded = ledger.detail('BOX-002');
  assert.equal(guarded.decisions['LIST-1'].outcome, 'pass');
  assert.equal(guarded.readiness.waiting, 'pending-claims');
  assert.equal(ledger.detail('BOX-047').readiness.waiting, 'scan');
});
