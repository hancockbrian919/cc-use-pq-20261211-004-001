import { code, integer, text, object, conflict, requireFact, requireOpen } from './terms.js';

export const MAX_OBSERVATIONS = 24;

// 待归属观察：两把扫码枪采到、暂时无法映射到申报清单的散签记录。
// 每条记录带设备号、原始标签码与本次采到的件数；处置前 status 恒为 open。
export function canonicalObservations(value) {
  if (value === undefined || value === null) return [];
  requireFact(Array.isArray(value) && value.length <= MAX_OBSERVATIONS,
    'INVALID_OBSERVATIONS', '待归属观察需要明细数组，每箱最多 ' + MAX_OBSERVATIONS + ' 条');
  const rows = value.map(entry => {
    object(entry, '待归属观察', ['id', 'device', 'label', 'units']);
    return {
      id: code(entry.id, '待归属观察号'),
      device: code(entry.device, '扫码设备号'),
      label: code(entry.label, '原始标签码'),
      units: integer(entry.units, '待归属件数', 1, 9999)
    };
  });
  requireFact(new Set(rows.map(row => row.id)).size === rows.length,
    'DUPLICATE_OBSERVATION', '同一次实扫中的待归属观察号必须唯一');
  return rows.map(row => ({ ...row, status: 'open' }));
}

export function observationList(parcel) {
  return parcel.scan?.observations ?? [];
}

export function openObservations(parcel) {
  return observationList(parcel).filter(observation => observation.status === 'open');
}

// 某份清单当前的确认件数 = 实扫中已匹配到该清单的件数 + 已认领到该清单的观察件数。
// 未处置（open）或已核销（writeoff）的观察绝不充抵任何清单。
export function confirmedUnits(parcel, declarationId) {
  const matched = parcel.scan?.counts?.find(row => row.id === declarationId)?.units ?? 0;
  const attributed = observationList(parcel)
    .filter(observation => observation.status === 'claimed' && observation.target === declarationId)
    .reduce((sum, observation) => sum + observation.units, 0);
  return matched + attributed;
}

export function declaredGrams(parcel) {
  return parcel.items.reduce((sum, row) => sum + row.units * row.grams, 0);
}

export function weightAllowance(parcel) {
  return Math.max(50, Math.floor(declaredGrams(parcel) / 20));
}

export function weightEvaluation(parcel) {
  const expected = declaredGrams(parcel);
  const allowance = weightAllowance(parcel);
  const measured = parcel.scan?.grams ?? 0;
  return {
    expected,
    allowance,
    measured,
    within: Boolean(parcel.scan) && Math.abs(measured - expected) <= allowance
  };
}

export function lineBasis(parcel, item) {
  const confirmed = confirmedUnits(parcel, item.id);
  return { id: item.id, expected: item.units, confirmed, match: confirmed === item.units };
}

// 详情接口与工位共用的当前核对依据（已包含认领结果）。
export function scanBasis(parcel) {
  const lines = parcel.items.map(item => lineBasis(parcel, item));
  const weight = weightEvaluation(parcel);
  return {
    hasScan: Boolean(parcel.scan),
    openCount: openObservations(parcel).length,
    lines,
    linesMatch: lines.every(line => line.match),
    weight
  };
}

// 按当前确认件数重算差异；认领/核销后用于刷新 scan.discrepancies，
// 原始实扫输入仍完整保存在 journal 的 event_facts 中可回溯。
export function currentDiscrepancies(parcel) {
  const discrepancies = parcel.items.flatMap(item => {
    const measured = confirmedUnits(parcel, item.id);
    return measured === item.units ? [] : [{ id: item.id, expected: item.units, measured }];
  });
  const weight = weightEvaluation(parcel);
  if (!weight.within) {
    discrepancies.push({ field: 'grams', expected: weight.expected, measured: weight.measured, allowance: weight.allowance });
  }
  return discrepancies;
}

// 认领只在目标清单的确认件数被改变时使该清单旧结论失效；
// 其他清单的确认件数、封签与整箱重量容差未被推翻，结论原样保留。
function retainValidDecisions(parcel, scan) {
  const candidate = { ...parcel, scan };
  const decisions = {};
  for (const [id, decision] of Object.entries(parcel.decisions ?? {})) {
    const item = parcel.items.find(row => row.id === id);
    if (item && confirmedUnits(candidate, id) === item.units && weightEvaluation(candidate).within) {
      decisions[id] = decision;
    }
  }
  return decisions;
}

function resolveOpen(parcel, observationId) {
  const observation = observationList(parcel).find(row => row.id === observationId);
  requireFact(observation, 'OBSERVATION_NOT_FOUND', '待归属观察不存在', { observation: observationId });
  conflict(observation.status === 'open', 'OBSERVATION_RESOLVED',
    '该待归属观察已' + (observation.status === 'claimed' ? '认领' : '核销')
      + '，同一条观察最多认领或核销一次',
    { observation: observationId, status: observation.status });
  return observation;
}

function applyResolution(parcel, observationId, patch) {
  const observations = observationList(parcel).map(row =>
    row.id === observationId ? { ...row, ...patch } : row);
  const scan = { ...parcel.scan, observations };
  const next = { ...parcel, scan };
  scan.discrepancies = currentDiscrepancies(next);
  return { ...next, decisions: retainValidDecisions(parcel, scan) };
}

export function claimObservation(parcel, input, actor, stamp) {
  requireOpen(parcel);
  object(input, '认领待归属观察', ['observation', 'declaration', 'reason']);
  const observationId = code(input.observation, '待归属观察号');
  const declarationId = code(input.declaration, '认领清单号');
  const reason = text(input.reason, '认领依据');
  resolveOpen(parcel, observationId);
  requireFact(parcel.items.some(item => item.id === declarationId),
    'UNKNOWN_DECLARATION', '认领目标清单不属于本箱', { declaration: declarationId });
  return applyResolution(parcel, observationId, {
    status: 'claimed',
    target: declarationId,
    reason,
    actor,
    at: stamp
  });
}

export function writeOffObservation(parcel, input, actor, stamp) {
  requireOpen(parcel);
  object(input, '核销重复采集', ['observation', 'reason']);
  const observationId = code(input.observation, '待归属观察号');
  const reason = text(input.reason, '核销依据');
  resolveOpen(parcel, observationId);
  return applyResolution(parcel, observationId, {
    status: 'writeoff',
    reason,
    actor,
    at: stamp
  });
}
