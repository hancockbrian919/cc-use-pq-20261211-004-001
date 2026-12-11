import { actionForm, facts, node } from '../components.js';

const seal = initial => ({ name: 'seal', label: '封签编码', initial });
const itemsField = initial => ({
  name: 'items', label: '申报清单 JSON', initial, type: 'textarea',
  help: ' 填写 id、label、units、grams、regime、handling。申报口径为 rebate 或 standard，装载类别为 general 或 controlled。'
});
const observationsField = initial => ({
  name: 'observations', label: '待归属观察 JSON（设备号 / 原始标签码 / 件数）', initial, type: 'textarea',
  help: ' 数组，每项含 id、device、label、units；两把枪采到但映射不到清单的散签填这里，没有时填 []。'
});

function dataForDeclaration(form) {
  return { seal: form.seal, items: JSON.parse(form.items) };
}

function observationStatus(observation) {
  if (observation.status === 'claimed') {
    return '已认领至 ' + observation.target + ' · ' + observation.reason + '（' + observation.actor + '）';
  }
  if (observation.status === 'writeoff') {
    return '已核销为重复采集 · ' + observation.reason + '（' + observation.actor + '）';
  }
  return '待认领或核销';
}

function observationSection(parcel, context) {
  const list = parcel.scan?.observations ?? [];
  if (!list.length) return null;
  const section = node('div', undefined, 'obs-section');
  section.append(node('h3', '待归属实扫观察'));
  const listNode = node('ul', undefined, 'fact-list obs-list');
  for (const observation of list) {
    const item = node('li');
    item.append(node('strong',
      observation.id + ' · 设备 ' + observation.device + ' · 原始标签 ' + observation.label
      + ' · ' + observation.units + ' 件'));
    item.append(node('p', observationStatus(observation),
      observation.status === 'open' ? 'obs-open' : 'obs-done'));
    listNode.append(item);
  }
  section.append(listNode);
  const open = list.filter(observation => observation.status === 'open');
  if (!open.length) {
    section.append(node('p', '待归属观察已全部认领或核销，可继续清单查验与安检。', 'meta'));
    return section;
  }
  section.append(actionForm('认领待归属观察', [
    {
      name: 'observation', label: '待归属观察',
      options: open.map(observation => [observation.id,
        observation.id + ' · ' + observation.device + ' · ' + observation.label + ' · ' + observation.units + ' 件'])
    },
    {
      name: 'declaration', label: '认领至申报清单',
      options: parcel.items.map(item => [item.id,
        item.id + ' · ' + item.label + '（申报 ' + item.units + ' 件）'])
    },
    { name: 'reason', label: '认领依据' }
  ], form => context.submit('claim', {
    observation: form.observation,
    declaration: form.declaration,
    reason: form.reason
  })));
  section.append(actionForm('核销重复采集', [
    {
      name: 'observation', label: '重复采集观察',
      options: open.map(observation => [observation.id,
        observation.id + ' · ' + observation.device + ' · ' + observation.label + ' · ' + observation.units + ' 件'])
    },
    { name: 'reason', label: '核销依据（如同两把枪扫到同一袋）' }
  ], form => context.submit('writeoff', {
    observation: form.observation,
    reason: form.reason
  })));
  return section;
}

export function registration(submit) {
  const data = [
    { id: 'LIST-1', label: '合成品名', units: 1, grams: 1000, regime: 'standard', handling: 'general' }
  ];
  return actionForm('登记新货箱', [
    { name: 'id', label: '货箱编码' },
    seal(''),
    itemsField(JSON.stringify(data, null, 2))
  ], form => submit(form.id, dataForDeclaration(form)));
}

export function render(parcel, context) {
  const panel = node('div');
  panel.append(node('h3', '清单和封签'), node('p', '当前封签 ' + parcel.seal, 'meta'));
  panel.append(facts(parcel.items.map(item =>
    item.id + ' · ' + item.label + ' · ' + item.units + ' 件 · 单件 ' + item.grams + ' g · '
      + (item.regime === 'rebate' ? '退税申报' : '普通申报'))));
  if (parcel.scan) {
    panel.append(node('p', '实扫总克重 ' + parcel.scan.grams + ' g · 第 ' + parcel.scan.generation + ' 代实扫', 'meta'));
    panel.append(facts(parcel.scan.counts.map(count => '已匹配清单实扫 ' + count.id + ' · ' + count.units + ' 件')));
    const basis = parcel.basis;
    const badLines = basis?.lines.filter(line => !line.match) ?? [];
    if (badLines.length) {
      panel.append(node('p', '当前确认件数差异（含已认领观察）', 'danger'));
      panel.append(facts(badLines.map(line => line.id + ' · 应有 ' + line.expected + ' · 确认 ' + line.confirmed)));
    }
    if (basis && !basis.weight.within) {
      panel.append(node('p', '总克重容差', 'danger'));
      panel.append(facts([
        '总克重 · 应有 ' + basis.weight.expected + ' · 实扫 ' + basis.weight.measured
        + ' · 容差 ±' + basis.weight.allowance
      ]));
    }
    if (!badLines.length && basis?.weight.within) {
      panel.append(node('p', '确认件数与整箱总克重均在申报容差内', 'meta'));
    }
  }
  const observations = observationSection(parcel, context);
  if (observations) panel.append(observations);
  if (parcel.stage !== 'open') return panel;
  const counts = parcel.items.map(item => ({
    name: 'count-' + item.id, label: item.id + ' 已匹配实扫件数', type: 'number',
    initial: parcel.scan?.counts.find(row => row.id === item.id)?.units ?? ''
  }));
  panel.append(actionForm('记录实扫', [
    seal(parcel.seal),
    { name: 'grams', label: '实测总克重', type: 'number', initial: parcel.scan?.grams ?? '' },
    ...counts,
    observationsField('[]')
  ], form => context.submit('scan', {
    seal: form.seal,
    grams: Number(form.grams),
    counts: parcel.items.map(item => ({ id: item.id, units: Number(form['count-' + item.id]) })),
    observations: JSON.parse(form.observations || '[]')
  })));
  panel.append(actionForm('更正申报', [
    seal(''), itemsField(JSON.stringify(parcel.items, null, 2)), { name: 'reason', label: '更正依据' }
  ], form => context.submit('revise', { ...dataForDeclaration(form), reason: form.reason })));
  return panel;
}
