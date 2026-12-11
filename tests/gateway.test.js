import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { gateway } from '../station/gateway.js';
import { seed, demoData } from '../station/sample.js';
import { fixture } from './workflow.js';

async function service(context) {
  const assets = await mkdtemp(join(tmpdir(), 'freight-gateway-'));
  const data = fixture();
  const server = gateway(data.ledger, assets);
  context.after(async () => {
    if (server.listening) {
      const shutdown = once(server, 'close');
      server.close();
      await shutdown;
    }
    data.ledger.close();
    await rm(assets, { recursive: true, force: true });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const send = (path, options) => fetch(origin + path, options);
  return { ...data, origin, assets, send };
}

async function payload(send, path, status, options) {
  const response = await send(path, options);
  assert.equal(response.status, status);
  assert.match(response.headers.get('content-type'), /^application\/json/);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  return response.json();
}

function post(value, type = 'application/json') {
  return {
    method: 'POST',
    headers: { 'Content-Type': type },
    body: typeof value === 'string' ? value : JSON.stringify(value)
  };
}

test('queue contains only page summaries and selected detail contains declared quantities', async context => {
  const { ledger, send } = await service(context);
  seed(ledger, 42);
  const first = await payload(send, '/api/queue?limit=3&waiting=scan', 200);
  assert.deepEqual(first.records.map(row => row.id), ['BOX-001', 'BOX-002', 'BOX-003']);
  assert.deepEqual(first.counts, [{ waiting: 'scan', quantity: 42 }]);
  assert.equal(first.next, 'BOX-003');
  for (const record of first.records) {
    assert.equal(record.lines, 2);
    assert.equal(record.items, undefined);
    assert.equal(record.seal, undefined);
    assert.equal(record.decisions, undefined);
  }
  const continued = await payload(send, '/api/queue?limit=3&waiting=scan&after='
    + first.next + '&epoch=' + first.epoch, 200);
  assert.deepEqual(continued.records.map(row => row.id), ['BOX-004', 'BOX-005', 'BOX-006']);
  const open = await payload(send, '/api/parcels/BOX-007', 200);
  assert.equal(open.seal, 'SEAL-007');
  assert.equal(open.items.length, 2);
  assert.equal(open.items[1].handling, 'controlled');
  assert.equal(open.items[0].units, 2);
  assert.equal(open.readiness.waiting, 'scan');
  assert.equal((await payload(send, '/api/parcels/BOX-099', 404)).code, 'NOT_FOUND');
  assert.equal((await payload(send, '/api/queue?limit=one', 400)).code, 'INVALID_NUMBER');
  assert.equal((await payload(send, '/api/queue?limit=26', 422)).code, 'INVALID_NUMBER');
});

test('HTTP rejects malformed input, wrong office and stale writes, leaving a readable journal', async context => {
  const { send, command } = await service(context);
  const registration = command('BOX-NET', 'register', demoData());
  assert.equal((await payload(send, '/api/commands', 405)).code, 'BAD_METHOD');
  assert.equal((await payload(send, '/api/commands', 415, post(registration, 'text/plain'))).code, 'CONTENT_TYPE');
  assert.equal((await payload(send, '/api/commands', 400, post('{'))).code, 'INVALID_JSON');
  assert.equal((await payload(send, '/api/commands', 413, post(' '.repeat(18100)))).code, 'BODY_LIMIT');
  assert.equal((await payload(send, '/api/commands', 422, post({ ...registration, role: 'customs' }))).code, 'WRONG_ROLE');
  const first = await payload(send, '/api/commands', 201, post(registration));
  assert.equal(first.replayed, false);
  const data = registration.data;
  const reordered = { ...registration, data: { items: data.items, seal: data.seal } };
  assert.deepEqual(await payload(send, '/api/commands', 200, post(reordered)), { ...first, replayed: true });
  const scan = command('BOX-NET', 'scan', {
    seal: 'SEAL-1',
    grams: 2100,
    counts: [{ id: 'LIST-1', units: 2 }, { id: 'LIST-2', units: 1 }]
  });
  const result = await payload(send, '/api/commands', 201, post(scan));
  assert.equal(result.parcel.waiting, 'customs');
  const outdated = await payload(send, '/api/commands', 409, post({ ...scan, request: 'REQ-STALE' }));
  assert.deepEqual(outdated.facts, { currentVersion: 2 });
  assert.equal(outdated.code, 'STALE_VERSION');
  const history = await payload(send, '/api/parcels/BOX-NET/history', 200);
  assert.deepEqual(history.events.map(event => event.action), ['scan', 'register']);
  assert.equal(history.next, null);
  assert.equal((await payload(send, '/api/queue', 405, post({}))).code, 'BAD_METHOD');
});

test('immutable manifest cursor and receipt queries share a single committed handoff', async context => {
  const { send, prepare, reserve, handOver } = await service(context);
  for (const id of ['BOX-ONE', 'BOX-TWO', 'BOX-THREE']) {
    prepare(id);
    reserve(id);
  }
  handOver('BOX-ONE', 'RCPT-A');
  handOver('BOX-TWO', 'RCPT-C');
  const first = await payload(send, '/api/flights/ZX-610/receipts?limit=1', 200);
  assert.equal(first.next, 'RCPT-A');
  assert.equal(first.records[0].parcel, 'BOX-ONE');
  assert.equal(first.records[0].grams, 2100);
  assert.equal(first.records[0].lines, undefined);
  handOver('BOX-THREE', 'RCPT-B');
  const continued = await payload(send, '/api/flights/ZX-610/receipts?after=RCPT-A&cutoff=' + first.cutoff, 200);
  assert.deepEqual(continued.records.map(record => record.receipt), ['RCPT-C']);
  const current = await payload(send, '/api/flights/ZX-610/receipts', 200);
  assert.deepEqual(current.records.map(record => record.receipt), ['RCPT-A', 'RCPT-B', 'RCPT-C']);
  const receipt = await payload(send, '/api/receipts/RCPT-B', 200);
  assert.equal(receipt.parcelId, 'BOX-THREE');
  assert.equal(receipt.flight, 'ZX-610');
  assert.equal(receipt.lines[0].checked.outcome, 'pass');
  assert.equal(receipt.inspection.outcome, 'pass');
  const flights = await payload(send, '/api/flights', 200);
  const active = flights.find(flight => flight.id === 'ZX-610');
  assert.equal(active.grams, 6300);
  assert.equal(active.handedOver, 3);
  assert.equal(active.reserved, 0);
});

test('pending observations get their own queue stage and claim or write-off is warehouse-only once', async context => {
  const { send, command } = await service(context);
  const registration = command('BOX-CLAIM', 'register', demoData());
  await payload(send, '/api/commands', 201, post(registration));
  const scan = command('BOX-CLAIM', 'scan', {
    seal: 'SEAL-1', grams: 2100,
    counts: [{ id: 'LIST-1', units: 2 }, { id: 'LIST-2', units: 0 }],
    observations: [{ id: 'OBS-1', device: 'GUN-A', label: 'SUB-7781', units: 1 }]
  });
  await payload(send, '/api/commands', 201, post(scan));
  const pending = await payload(send, '/api/queue?waiting=pending-claims', 200);
  assert.deepEqual(pending.records.map(record => record.id), ['BOX-CLAIM']);
  assert.equal(pending.records[0].pendingObservations, 1);

  const wrongRole = command('BOX-CLAIM', 'claim', {
    observation: 'OBS-1', declaration: 'LIST-2', reason: '岗位不符'
  });
  await payload(send, '/api/commands', 422, post({ ...wrongRole, role: 'customs', request: 'REQ-CLAIM-WRONG-ROLE' }));

  const claim = command('BOX-CLAIM', 'claim', {
    observation: 'OBS-1', declaration: 'LIST-2', reason: 'HTTP 认领到合并袋'
  });
  const claimed = await payload(send, '/api/commands', 201, post(claim));
  assert.equal(claimed.parcel.waiting, 'customs');
  assert.equal(claimed.parcel.pendingObservations, 0);
  const replay = await payload(send, '/api/commands', 200, post(claim));
  assert.equal(replay.replayed, true);

  const reuse = command('BOX-CLAIM', 'claim', {
    observation: 'OBS-1', declaration: 'LIST-1', reason: '同一条观察再充抵'
  });
  const rejected = await payload(send, '/api/commands', 409, post(reuse));
  assert.equal(rejected.code, 'OBSERVATION_RESOLVED');
  assert.equal(rejected.facts.status, 'claimed');

  const detail = await payload(send, '/api/parcels/BOX-CLAIM', 200);
  assert.equal(detail.scan.observations[0].status, 'claimed');
  assert.equal(detail.scan.observations[0].target, 'LIST-2');
  assert.equal(detail.basis.lines[1].confirmed, 1);
  const pendingAfter = await payload(send, '/api/queue?waiting=pending-claims', 200);
  assert.deepEqual(pendingAfter.records, []);
});

test('browser assets expose only built public resources with mode-specific caching', async context => {
  const { send, assets } = await service(context);
  for (const mode of ['split', 'single']) {
    const folder = join(assets, mode);
    await mkdir(folder);
    await writeFile(join(folder, 'index.html'), '<title>' + mode + '</title>');
    await writeFile(join(folder, 'desk.js'), 'export const mode = ' + JSON.stringify(mode));
    await writeFile(join(folder, 'warehouse-a1234567.js'), 'export const mode = "warehouse"');
    await writeFile(join(folder, 'private.txt'), 'never served');
  }
  const root = await send('/');
  assert.equal(root.status, 200);
  assert.equal(await root.text(), '<title>split</title>');
  const single = await send('/single/');
  assert.equal(single.status, 200);
  assert.equal(await single.text(), '<title>single</title>');
  const entry = await send('/split/desk.js');
  assert.equal(entry.status, 200);
  assert.match(entry.headers.get('content-type'), /^text\/javascript/);
  assert.equal(entry.headers.get('cache-control'), 'no-cache');
  const chunk = await send('/split/warehouse-a1234567.js');
  assert.equal(chunk.status, 200);
  assert.match(chunk.headers.get('cache-control'), /immutable/);
  assert.match(chunk.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(chunk.headers.get('x-content-type-options'), 'nosniff');
  assert.equal((await payload(send, '/split/private.txt', 404)).code, 'NOT_FOUND');
  assert.equal((await payload(send, '/node_modules/package.js', 404)).code, 'NOT_FOUND');
  assert.equal((await payload(send, '/split/absent.js', 404)).code, 'NOT_FOUND');
});
