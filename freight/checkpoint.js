import { code, choice, conflict, object, text, requireFact, requireOpen } from './terms.js';
import { declarationSummary } from './declarations.js';
import { openObservations, confirmedUnits, weightEvaluation } from './observations.js';

const outcomes = ['pass', 'hold'];

function evidence(parcel, actor, outcome, reason) {
  return {
    actor,
    outcome,
    reason,
    revision: parcel.revision,
    scan: parcel.scan.generation
  };
}

// 单份清单可裁决的条件：该清单当前确认件数（已匹配 + 已认领）等于申报件数，
// 且整箱实测总克重仍在当前申报总重容差内。箱内尚有未处置观察不影响
// 已经吻合的清单先行出具结论。
function requireLineBasis(parcel, item) {
  conflict(parcel.scan, 'SCAN_REQUIRED', '须先由仓内核对岗位提交实扫记录');
  const confirmed = confirmedUnits(parcel, item.id);
  const weight = weightEvaluation(parcel);
  conflict(confirmed === item.units && weight.within, 'SCAN_REQUIRED',
    '该清单确认件数与申报不符，或整箱实测总克重超出容差，暂不能出具结论',
    {
      id: item.id,
      expected: item.units,
      confirmed,
      ...(weight.within ? {} : { expectedGrams: weight.expected, measuredGrams: weight.measured, allowance: weight.allowance })
    });
}

export function decideDeclaration(parcel, input, actor) {
  requireOpen(parcel);
  object(input, '清单裁决', ['id', 'outcome', 'reason']);
  const id = code(input.id, '裁决清单号');
  const item = parcel.items.find(row => row.id === id);
  requireFact(item, 'UNKNOWN_DECLARATION', '裁决清单不属于本箱');
  const outcome = choice(input.outcome, '清单裁决', outcomes);
  const reason = text(input.reason, '查验依据');
  requireLineBasis(parcel, item);
  return {
    ...parcel,
    decisions: { ...parcel.decisions, [id]: evidence(parcel, actor, outcome, reason) }
  };
}

export function inspectParcel(parcel, input, actor) {
  requireOpen(parcel);
  object(input, '安检', ['method', 'outcome', 'reason']);
  const method = choice(input.method, '安检方式', ['xray', 'manual']);
  const outcome = choice(input.outcome, '安检结论', outcomes);
  const reason = text(input.reason, '安检依据');
  conflict(parcel.scan, 'SCAN_REQUIRED', '须先由仓内核对岗位提交实扫记录');
  const pending = openObservations(parcel);
  conflict(pending.length === 0, 'PENDING_OBSERVATIONS',
    '货箱仍有 ' + pending.length + ' 条待归属观察未认领或核销，整箱安检结论暂缓',
    { openObservations: pending.length });
  const mismatched = parcel.items
    .map(row => ({ id: row.id, expected: row.units, confirmed: confirmedUnits(parcel, row.id) }))
    .filter(line => line.confirmed !== line.expected);
  conflict(mismatched.length === 0, 'SCAN_REQUIRED', '存在确认件数与申报不符的清单', { lines: mismatched });
  const weight = weightEvaluation(parcel);
  conflict(weight.within, 'WEIGHT_TOLERANCE', '整箱实测总克重超出当前申报总重容差',
    { expected: weight.expected, measured: weight.measured, allowance: weight.allowance });
  if (outcome === 'pass' && declarationSummary(parcel).handling === 'controlled') {
    requireFact(method === 'manual', 'MANUAL_REQUIRED', '受限货须人工复查才能通过');
  }
  return { ...parcel, inspection: { ...evidence(parcel, actor, outcome, reason), method } };
}

export function readiness(parcel) {
  if (!parcel.scan) return { ready: false, waiting: 'scan', pendingLines: parcel.items.length };
  const pendingObservations = openObservations(parcel).length;
  if (pendingObservations > 0) {
    const pendingLines = parcel.items.filter(row => parcel.decisions[row.id]?.outcome !== 'pass').length;
    return { ready: false, waiting: 'pending-claims', pendingLines, pendingObservations };
  }
  const mismatched = parcel.items.filter(row => confirmedUnits(parcel, row.id) !== row.units);
  const weight = weightEvaluation(parcel);
  if (mismatched.length || !weight.within) {
    return { ready: false, waiting: 'discrepancy', pendingLines: parcel.items.length };
  }
  const pendingLines = parcel.items.filter(row => parcel.decisions[row.id]?.outcome !== 'pass').length;
  if (pendingLines) return { ready: false, waiting: 'customs', pendingLines };
  if (parcel.inspection?.outcome !== 'pass') return { ready: false, waiting: 'security', pendingLines };
  return { ready: true, waiting: 'ramp', pendingLines: 0 };
}

export function requireCleared(parcel) {
  const state = readiness(parcel);
  conflict(state.ready, 'NOT_CLEARED', '货箱的待归属观察、清单及安检均须处理通过', state);
}
