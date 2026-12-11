import { actionForm, facts, node, resultChoices, reason } from '../components.js';

function confirmedOf(parcel, id) {
  return parcel.basis?.lines.find(line => line.id === id)?.confirmed
    ?? parcel.scan?.counts.find(row => row.id === id)?.units ?? 0;
}

export function render(parcel, context) {
  const panel = node('div');
  panel.append(node('h3', '逐份清单查验'));
  panel.append(facts(parcel.items.map(item => {
    const decision = parcel.decisions[item.id];
    const result = decision ? (decision.outcome === 'pass' ? '通过' : '待复查') + ' · ' + decision.reason : '未裁决';
    return item.id + ' · ' + item.label + ' · 确认 ' + confirmedOf(parcel, item.id)
      + '/' + item.units + ' 件 · ' + result;
  })));
  if (parcel.stage !== 'open') return panel;
  if (!parcel.scan) {
    panel.append(node('p', '先由仓内核对岗位提交实扫记录。', 'note'));
    return panel;
  }
  const weightOk = parcel.basis?.weight.within ?? parcel.scan.discrepancies.length === 0;
  const eligible = parcel.items.filter(item => {
    const line = parcel.basis?.lines.find(candidate => candidate.id === item.id);
    return line ? line.match && weightOk : parcel.scan.discrepancies.length === 0;
  });
  if (!eligible.length) {
    panel.append(node('p',
      '当前没有清单的确认件数与申报吻合且整箱重量在容差内；请先完成实扫或处置待归属观察。', 'note'));
    return panel;
  }
  panel.append(node('p',
    '件数已吻合且整箱重量在容差内的清单可先审；箱内未处置的待归属观察不影响本份结论。', 'note'));
  panel.append(actionForm('保存清单裁决', [
    {
      name: 'id', label: '查验清单',
      options: eligible.map(item => [item.id,
        item.id + '（确认 ' + confirmedOf(parcel, item.id) + '/' + item.units + ' 件）']),
      initial: eligible[0].id
    },
    { name: 'outcome', label: '裁决', options: resultChoices, initial: 'pass' },
    reason('查验依据')
  ], form => context.submit('decide', form)));
  return panel;
}
