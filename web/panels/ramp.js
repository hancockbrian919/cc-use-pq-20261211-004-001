import { actionForm, facts, node, reason, waitingNames } from '../components.js';

function observationText(observation) {
  const state = observation.status === 'claimed'
    ? '已认领至 ' + observation.target
    : observation.status === 'writeoff' ? '已核销为重复采集' : '仍待处置';
  const basis = observation.reason ? ' · ' + observation.reason + '（' + observation.actor + '）' : '';
  return observation.id + ' · 设备 ' + observation.device + ' · 原始标签 ' + observation.label
    + ' · ' + observation.units + ' 件 · ' + state + basis;
}

export function receiptView(receipt) {
  const panel = node('div');
  panel.append(node('h3', '已冻结的承运回执'),
    facts([
      '回执 ' + receipt.receipt,
      '航班 ' + receipt.flight + ' · 封签 ' + receipt.seal,
      '申报第 ' + receipt.revision + ' 版 · ' + receipt.grams + ' g',
      '交接时点 ' + receipt.occurredAt,
      ...receipt.lines.map(line => line.id + ' · ' + line.label + ' · ' + line.units + ' 件 · ' + line.checked.reason),
      '安检依据 ' + receipt.inspection.reason
    ]));
  const observations = receipt.observations ?? receipt.scan?.observations ?? [];
  if (Array.isArray(observations) && observations.length) {
    panel.append(node('h3', '待归属观察认领核销依据'));
    panel.append(facts(observations.map(observationText)));
  }
  return panel;
}

export async function render(parcel, context) {
  if (parcel.dispatch) return receiptView(await context.request('/api/receipts/' + parcel.dispatch.receipt));
  const panel = node('div');
  panel.append(node('h3', '航班额度与装载'));
  if (parcel.allocation) {
    const { seal, flight } = parcel.allocation;
    panel.append(node('p', '已预留 ' + flight + ' · ' + parcel.allocation.grams + ' g'));
    panel.append(actionForm('确认交接', [
      { name: 'seal', label: '交接封签', initial: seal },
      { name: 'receipt', label: '承运回执编码' }
    ], form => context.submit('dispatch', { ...form, flight })));
    panel.append(actionForm('解除预留', [reason('解除依据')], form => context.submit('release', form)));
    return panel;
  }
  const flights = await context.request('/api/flights');
  panel.append(facts(flights.map(flight => flight.id + ' · ' + flight.gate
    + ' · 剩余 ' + (flight.allowance - flight.grams) + ' g · 受限额度 '
    + (flight.controlledAllowance - flight.controlledGrams) + ' g')));
  if (!parcel.readiness.ready) {
    const waiting = waitingNames[parcel.readiness.waiting] ?? parcel.readiness.waiting;
    const extra = parcel.readiness.pendingObservations
      ? '（' + parcel.readiness.pendingObservations + ' 条待归属观察未处置）' : '';
    panel.append(node('p', '当前卡点：' + waiting + extra + '。全部观察处置、清单查验和整箱安检通过后才可预留。', 'note'));
    return panel;
  }
  panel.append(actionForm('预留航班', [{
    name: 'flight', label: '装载航班',
    options: flights.map(flight => [flight.id, flight.id + ' · ' + flight.gate]), initial: flights[0].id
  }], form => context.submit('allocate', form)));
  return panel;
}
