import assert from 'node:assert/strict';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { build } from './build.js';
import { handset, launch, measurements } from './browser.js';
import { gateway } from '../station/gateway.js';
import { Ledger } from '../station/ledger.js';
import { seedNight, HERO } from '../station/scenario.js';

const KIB = 1024;
const QUEUE_SCRIPT_CAP = 12 * KIB;   // 进入 /split/ 到队列可点选
const QUEUE_API_CAP = 4 * KIB;       // /api/ 正文
const EARLY_REVIEW_SCRIPT_CAP = 15 * KIB; // 已符清单先审完成时累计脚本
const CLS_CAP = 0.05;

async function section(page, title, heading) {
  await page.getByRole('button', { name: title, exact: true }).click();
  await page.getByRole('heading', { name: heading, exact: true }).waitFor();
}

async function operation(page, title, fields, summary) {
  const form = page.locator('form').filter({ has: page.getByRole('heading', { name: title, exact: true }) });
  for (const [name, value] of Object.entries(fields)) {
    const control = form.locator('[name="' + name + '"]');
    if (await control.evaluate(element => element.tagName === 'SELECT')) await control.selectOption(value);
    else await control.fill(value);
  }
  await Promise.all([
    page.waitForResponse(response => response.url().endsWith('/api/commands') && response.status() === 201),
    form.getByRole('button', { name: title, exact: true }).click()
  ]);
  await page.locator('#workspace .meta').getByText(summary, { exact: false }).waitFor();
  await page.locator('#workspace .tablist button[aria-pressed="true"]').waitFor({ state: 'detached' });
}

async function horizontalOverflow(page) {
  return page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
}

async function run(browser, mode) {
  const ledger = new Ledger(':memory:', () => new Date('2026-12-11T04:00:00.000Z'));
  const plan = seedNight(ledger, 47);
  const server = gateway(ledger, resolve('dist'));
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;
    const { context, page } = await handset(browser, origin);
    try {
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));

      // 样本级护栏：BOX-002 账面三份清单全通过，但两条观察未处置，安检/预留必须被拦。
      const guarded = ledger.detail('BOX-002');
      assert.throws(() => ledger.execute({
        request: 'ACCEPT-BLOCK-INSPECT-002', parcel: 'BOX-002', version: guarded.version,
        role: 'security', action: 'inspect',
        data: { method: 'xray', outcome: 'pass', reason: '样本护栏' }
      }), error => error.code === 'PENDING_OBSERVATIONS' && error.facts.openObservations === 2);
      assert.throws(() => ledger.execute({
        request: 'ACCEPT-BLOCK-ALLOC-002', parcel: 'BOX-002', version: guarded.version,
        role: 'ramp', action: 'allocate', data: { flight: 'ZX-610' }
      }), error => error.code === 'NOT_CLEARED' && error.facts.waiting === 'pending-claims');

      await page.goto(origin + '/' + mode + '/');
      await page.getByRole('button', { name: 'BOX-001', exact: true }).waitFor();
      const initial = await measurements(page, 'queue-selectable');
      const queueOverflow = await horizontalOverflow(page);

      assert.equal(initial.api.requests, 1);
      assert.ok(initial.api.bytes <= QUEUE_API_CAP,
        'queue /api bytes ' + initial.api.bytes + ' > ' + QUEUE_API_CAP);
      assert.deepEqual(initial.resources.filter(resource => resource.path.startsWith('/api/')).map(r => r.path),
        ['/api/queue']);
      assert.equal(initial.scripts.requests, 1);
      assert.ok(initial.scripts.bytes > 0);
      if (mode === 'split') {
        assert.ok(initial.scripts.bytes <= QUEUE_SCRIPT_CAP,
          'queue script bytes ' + initial.scripts.bytes + ' > ' + QUEUE_SCRIPT_CAP);
      }
      assert.ok(queueOverflow <= 0, 'queue horizontal overflow ' + queueOverflow + 'px');

      // 队列一眼分辨：待归属行有独立状态文案与条数徽标；过滤器只留三箱。
      const heroRow = page.locator('#queue-list .ticket', {
        has: page.getByRole('button', { name: 'BOX-001', exact: true })
      });
      assert.match(await heroRow.locator('small').innerText(), /待归属实扫核销/);
      assert.equal(await heroRow.locator('.pending-tag').textContent(), '3 条待归属');
      await page.selectOption('#filter', 'pending-claims');
      await page.locator('#queue-status').filter({ hasText: '本页 3 箱' }).waitFor();
      assert.equal(await page.locator('#queue-list .ticket').count(), 3);
      assert.equal(await page.locator('#queue-list .ticket .pending-tag').count(), 3);
      await page.selectOption('#filter', '');
      await page.locator('#queue-status').filter({ hasText: '本页 12 箱' }).waitFor();

      // 进入主角箱，直接到清单查验工位，先审件数已吻合的 LIST-1。
      await page.getByRole('button', { name: 'BOX-001', exact: true }).click();
      await page.getByRole('heading', { name: 'BOX-001', exact: true }).waitFor();
      await section(page, '清单查验', '逐份清单查验');
      const decisionOptions = await page.locator('form').filter({
        has: page.getByRole('heading', { name: '保存清单裁决', exact: true })
      }).locator('[name="id"] option').evaluateAll(options => options.map(option => option.value));
      assert.deepEqual(decisionOptions, ['LIST-1']);
      await operation(page, '保存清单裁决',
        { id: HERO.earlyDecision.id, outcome: 'pass', reason: HERO.earlyDecision.reason },
        '待归属实扫核销');
      const early = await measurements(page, 'customs-early-review');
      const earlyOverflow = await horizontalOverflow(page);
      if (mode === 'split') {
        assert.ok(early.scripts.bytes <= EARLY_REVIEW_SCRIPT_CAP,
          'early review script bytes ' + early.scripts.bytes + ' > ' + EARLY_REVIEW_SCRIPT_CAP);
        assert.ok(early.scripts.requests === 2, 'expected entry + customs chunk, got ' + early.scripts.requests);
      }
      assert.ok(early.cls <= CLS_CAP, 'early CLS ' + early.cls);
      assert.ok(earlyOverflow <= 0, 'early review horizontal overflow ' + earlyOverflow + 'px');

      // 仓内工位处置三条观察：两条认领、一条按重复采集核销。
      await section(page, '仓内核对', '清单和封签');
      const warehouse = await measurements(page, 'warehouse-panel');
      if (mode === 'split') {
        assert.ok(warehouse.resources.some(resource => /\/warehouse-[\w-]+\.js$/.test(resource.path)));
        assert.ok(!warehouse.resources.some(resource => /\/(ramp|history|security|manifest)-[\w-]+\.js$/.test(resource.path)));
      }
      let warehouseText = await page.locator('#workspace').innerText();
      for (const code of ['OBS-N01-A', 'OBS-N01-B', 'OBS-N01-C', 'GUN-A', 'GUN-B', 'SUB-LBL-7781', 'SUB-LBL-7782']) {
        assert.match(warehouseText, new RegExp(code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
      }

      await operation(page, '认领待归属观察', {
        observation: HERO.claims[0].observation, declaration: HERO.claims[0].declaration, reason: HERO.claims[0].reason
      }, '待归属实扫核销');
      await section(page, '仓内核对', '清单和封签');
      await operation(page, '认领待归属观察', {
        observation: HERO.claims[1].observation, declaration: HERO.claims[1].declaration, reason: HERO.claims[1].reason
      }, '待归属实扫核销');
      await section(page, '仓内核对', '清单和封签');
      await operation(page, '核销重复采集', {
        observation: HERO.writeoffs[0].observation, reason: HERO.writeoffs[0].reason
      }, '待清单查验');
      await section(page, '仓内核对', '清单和封签');
      warehouseText = await page.locator('#workspace').innerText();
      assert.match(warehouseText, /待归属观察已全部认领或核销/);
      assert.match(warehouseText, /OBS-N01-A[\s\S]*已认领至 LIST-2/);
      assert.match(warehouseText, /OBS-N01-C[\s\S]*已认领至 LIST-3/);
      assert.match(warehouseText, /OBS-N01-B[\s\S]*已核销为重复采集/);
      assert.equal(await page.getByRole('heading', { name: '认领待归属观察', exact: true }).count(), 0);
      assert.equal(await page.getByRole('heading', { name: '核销重复采集', exact: true }).count(), 0);
      const resolved = await measurements(page, 'observations-resolved');

      // 观察处置完毕：补齐 LIST-2 / LIST-3 查验，再安检、预留、交接。
      await section(page, '清单查验', '逐份清单查验');
      await operation(page, '保存清单裁决', {
        id: HERO.laterDecisions[0].id, outcome: 'pass', reason: HERO.laterDecisions[0].reason
      }, '待清单查验');
      await section(page, '清单查验', '逐份清单查验');
      await operation(page, '保存清单裁决', {
        id: HERO.laterDecisions[1].id, outcome: 'pass', reason: HERO.laterDecisions[1].reason
      }, '待安检');
      await section(page, '航空安检', '整箱航空安检');
      await operation(page, '保存安检', { method: HERO.inspection.method, reason: HERO.inspection.reason }, '可预留');
      await section(page, '装载交接', '航班额度与装载');
      await page.getByText(/ZX-610 .*18000 g/).waitFor();
      await operation(page, '预留航班', { flight: HERO.flight }, '已预留');
      await section(page, '装载交接', '航班额度与装载');
      await operation(page, '确认交接', { seal: HERO.seal, receipt: HERO.receipt }, '已交接');
      await section(page, '装载交接', '已冻结的承运回执');
      const receiptText = await page.locator('#workspace > .detail').innerText();
      for (const fragment of [
        HERO.receipt, HERO.earlyDecision.reason, HERO.claims[0].reason, HERO.claims[1].reason,
        HERO.writeoffs[0].reason, HERO.inspection.reason, 'OBS-N01-A', 'OBS-N01-B', 'OBS-N01-C',
        '已认领至 LIST-2', '已认领至 LIST-3', '已核销为重复采集'
      ]) {
        assert.match(receiptText, new RegExp(HERO_SAFE(fragment)));
      }
      const receiptOverflow = await horizontalOverflow(page);
      assert.ok(receiptOverflow <= 0, 'receipt horizontal overflow ' + receiptOverflow + 'px');

      // 历史中认领/核销依据可逐条回看。
      await section(page, '处理记录', '货箱操作历史');
      const claimTitle = '第 4 次变更 · 仓内 · 认领待归属';
      const writeoffTitle = '第 6 次变更 · 仓内 · 核销重复采集';
      await page.getByRole('button', { name: claimTitle, exact: true }).click();
      await page.getByRole('heading', { name: claimTitle, exact: true }).waitFor();
      const claimFactText = await page.locator('#workspace').innerText();
      assert.match(claimFactText, /OBS-N01-A/);
      assert.match(claimFactText, /LIST-2/);
      await page.getByRole('button', { name: writeoffTitle, exact: true }).click();
      await page.getByRole('heading', { name: writeoffTitle, exact: true }).waitFor();
      const writeoffFactText = await page.locator('#workspace').innerText();
      assert.match(writeoffFactText, /OBS-N01-B/);
      assert.match(writeoffFactText, /重复采集/);

      // 航班交接单中的冻结回执同样带认领核销依据。
      await page.getByRole('button', { name: '航班交接单', exact: true }).click();
      await page.getByRole('heading', { name: '航班交接单' }).waitFor();
      await page.getByRole('button', { name: HERO.receipt, exact: true }).click();
      await page.getByRole('heading', { name: '已冻结的承运回执' }).waitFor();
      const manifestText = await page.locator('#workspace').innerText();
      assert.match(manifestText, /待归属观察认领核销依据/);
      assert.match(manifestText, /OBS-N01-C[\s\S]*SUB-LBL-7782/);
      const complete = await measurements(page, 'manifest-receipt');
      const finalOverflow = await horizontalOverflow(page);
      assert.ok(finalOverflow <= 0, 'final horizontal overflow ' + finalOverflow + 'px');
      assert.ok(complete.cls <= CLS_CAP, 'full run CLS ' + complete.cls);
      assert.deepEqual(errors, []);

      // 同一套确定性依据供 /split/ 与 /single/ 两次会话逐字比对。
      const handoff = ledger.receipt(HERO.receipt);
      const flights = ledger.flights();
      const historyEvents = ledger.history(HERO.id).events;
      const basis = historyEvents
        .filter(event => event.action === 'claim' || event.action === 'writeoff')
        .sort((left, right) => left.seq - right.seq)
        .map(event => ledger.historyFact(HERO.id, event.seq));
      const pendingLeft = ledger.page({ waiting: 'pending-claims', limit: 25 }).records.map(record => record.id);

      return {
        mode, plan,
        initial: summarize(initial), early: summarize(early), warehouse: summarize(warehouse),
        resolved: summarize(resolved), complete: summarize(complete),
        overflow: { queue: queueOverflow, early: earlyOverflow, receipt: receiptOverflow, final: finalOverflow },
        receiptText, manifestText, handoff, flights, basis, pendingLeft, errors
      };
    } finally {
      await context.close();
    }
  } finally {
    if (server.listening) {
      const closed = once(server, 'close');
      server.close();
      await closed;
    }
    ledger.close();
  }
}

function HERO_SAFE(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function summarize(measurement) {
  return {
    stage: measurement.stage,
    dom: measurement.dom,
    firstContent: measurement.firstContent,
    cls: measurement.cls,
    scripts: measurement.scripts,
    api: measurement.api
  };
}

await build();
const browser = await launch();
try {
  const split = await run(browser, 'split');
  const single = await run(browser, 'single');

  // 拆包入口必须显著小于内联单包，且满足任务给定的冷缓存手持基线预算。
  assert.ok(split.initial.scripts.bytes * 1.55 < single.initial.scripts.bytes,
    'split entry should stay well below the inlined single build');
  assert.ok(split.initial.scripts.bytes <= QUEUE_SCRIPT_CAP);
  assert.ok(split.initial.api.bytes <= QUEUE_API_CAP);
  assert.ok(split.early.scripts.bytes <= EARLY_REVIEW_SCRIPT_CAP);
  assert.ok(split.early.cls <= CLS_CAP && single.complete.cls <= CLS_CAP);
  for (const [label, overflow] of Object.entries(split.overflow)) {
    assert.ok(overflow <= 0, 'split ' + label + ' horizontal overflow ' + overflow + 'px');
  }
  for (const [label, overflow] of Object.entries(single.overflow)) {
    assert.ok(overflow <= 0, 'single ' + label + ' horizontal overflow ' + overflow + 'px');
  }

  // 两种构建对同一确定性业务路径生成完全一致的冻结回执、航班占用与认领核销依据。
  assert.deepEqual(split.handoff, single.handoff);
  assert.deepEqual(split.flights, single.flights);
  assert.deepEqual(split.basis, single.basis);
  assert.equal(split.receiptText, single.receiptText);
  assert.deepEqual(split.pendingLeft, ['BOX-002', 'BOX-003']);
  assert.deepEqual(split.errors, []);
  assert.deepEqual(single.errors, []);

  const report = {
    chromium: browser.version(),
    sample: { boxes: 47, observationBoxes: split.plan.pendingBoxes },
    budgets: {
      queueScriptCapKiB: 12,
      queueScriptBytes: split.initial.scripts.bytes,
      queueApiCapKiB: 4,
      queueApiBytes: split.initial.api.bytes,
      earlyReviewScriptCapKiB: 15,
      earlyReviewScriptBytes: split.early.scripts.bytes,
      clsCap: CLS_CAP,
      splitCls: { early: split.early.cls, complete: split.complete.cls },
      singleCls: { early: single.early.cls, complete: single.complete.cls },
      overflow: split.overflow
    },
    identicalFrozenBasis: true,
    pendingLeftAfterHandoff: split.pendingLeft,
    profile: {
      split: [split.initial, split.early, split.warehouse, split.resolved, split.complete],
      single: [single.initial, single.early, single.warehouse, single.resolved, single.complete]
    }
  };
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser.close();
}
