import { actionForm, facts, node, resultChoices, reason } from '../components.js';

const screeningMethods = [['xray', '通道判图'], ['manual', '人工复查']];

function openObservationCount(parcel) {
  return (parcel.scan?.observations ?? []).filter(observation => observation.status === 'open').length;
}

export function render(parcel, context) {
  const panel = node('div');
  const controlled = parcel.items.some(item => item.handling === 'controlled');
  panel.append(node('h3', '整箱航空安检'),
    node('p', controlled ? '受限货 · 须人工复查' : '普通货 · 支持通道判图或人工复查', 'note'));
  if (parcel.inspection) {
    const { method, outcome, reason: evidence } = parcel.inspection;
    panel.append(facts([
      screeningMethods.find(choice => choice[0] === method)[1],
      (outcome === 'pass' ? '通过' : '待复查') + ' · ' + evidence
    ]));
  }
  if (parcel.stage !== 'open') return panel;
  if (!parcel.scan) {
    panel.append(node('p', '先由仓内核对岗位提交实扫记录。', 'note'));
    return panel;
  }
  const pending = openObservationCount(parcel);
  if (pending > 0) {
    panel.append(node('p',
      '仍有 ' + pending + ' 条待归属观察未认领或核销；处置完毕前，整箱安检通过与航班预留均拦住。', 'danger'));
    return panel;
  }
  const basis = parcel.basis;
  if (basis && (!basis.linesMatch || !basis.weight.within)) {
    panel.append(node('p', '确认件数或整箱总克重仍有差异，先由仓内核对处理。', 'note'));
    return panel;
  }
  panel.append(actionForm('保存安检', [
    { name: 'method', label: '安检方式', options: screeningMethods, initial: controlled ? 'manual' : 'xray' },
    { name: 'outcome', label: '安检结论', options: resultChoices, initial: 'pass' },
    reason('安检依据')
  ], form => context.submit('inspect', form)));
  return panel;
}
