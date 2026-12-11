// 大促夜班样本：47 个合成货箱，其中 BOX-001/002/003 携带多条待归属观察。
// 时间固定，便于 /split/ 与 /single/ 两次独立浏览器会话得到逐字一致的冻结依据。

export const NIGHT_CLOCK = '2026-12-11T04:00:00.000Z';

export function nightItems() {
  return [
    { id: 'LIST-1', label: '夜班彩妆盒·条码完好', units: 2, grams: 600, regime: 'rebate', handling: 'general' },
    { id: 'LIST-2', label: '夜班合并袋·磨离子标签7781', units: 1, grams: 900, regime: 'standard', handling: 'general' },
    { id: 'LIST-3', label: '夜班配件袋·磨离子标签7782', units: 1, grams: 700, regime: 'rebate', handling: 'general' }
  ];
}

export function nightData(seal) {
  return { seal, items: nightItems().map(item => ({ ...item })) };
}

// BOX-001：两把扫码枪围着同一箱；LIST-1 条码完好已对清并先审通过；
// OBS-N01-A 与 OBS-N01-B 是 GUN-A/GUN-B 先后扫到同一磨损子标签（同一袋），
// OBS-N01-C 是另一袋的磨损子标签。处置：A 认领到 LIST-2，C 认领到 LIST-3，B 核销重复。
export const HERO = Object.freeze({
  id: 'BOX-001',
  seal: 'SEAL-001',
  grams: 2800,
  matched: [
    { id: 'LIST-1', units: 2 },
    { id: 'LIST-2', units: 0 },
    { id: 'LIST-3', units: 0 }
  ],
  observations: [
    { id: 'OBS-N01-A', device: 'GUN-A', label: 'SUB-LBL-7781', units: 1 },
    { id: 'OBS-N01-B', device: 'GUN-B', label: 'SUB-LBL-7781', units: 1 },
    { id: 'OBS-N01-C', device: 'GUN-A', label: 'SUB-LBL-7782', units: 1 }
  ],
  earlyDecision: { id: 'LIST-1', reason: '条码完好清单两件已当场对清，实测总重2800g在容差内，先出通过' },
  claims: [
    { observation: 'OBS-N01-A', declaration: 'LIST-2', reason: '磨损子标签SUB-LBL-7781经实物核对对应合并袋一件' },
    { observation: 'OBS-N01-C', declaration: 'LIST-3', reason: '磨损子标签SUB-LBL-7782经实物核对对应配件袋一件' }
  ],
  writeoffs: [
    { observation: 'OBS-N01-B', reason: 'GUN-B与GUN-A先后扫到同一袋SUB-LBL-7781，核实为重复采集' }
  ],
  laterDecisions: [
    { id: 'LIST-2', reason: '认领OBS-N01-A后确认合并袋一件，与申报吻合' },
    { id: 'LIST-3', reason: '认领OBS-N01-C后确认配件袋一件，与申报吻合' }
  ],
  inspection: { method: 'xray', reason: '夜班通道判图通过，实测2800g处于申报总重容差内' },
  flight: 'ZX-610',
  receipt: 'RCPT-NIGHT-01'
});

// BOX-002：三份清单件数全部已匹配并已逐份通过，但仍留两条未处置观察，
// 用于证明“账面全通过也必须拦安检/预留”，队列独立显示待归属核销。
const HOLD_BOX = {
  id: 'BOX-002',
  seal: 'SEAL-002',
  observations: [
    { id: 'OBS-N02-A', device: 'GUN-A', label: 'SUB-LBL-9001', units: 1 },
    { id: 'OBS-N02-B', device: 'GUN-B', label: 'SUB-LBL-9002', units: 1 }
  ]
};

// BOX-003：部分匹配 + 两条待归属观察（其中一条为两件装），保持未处置。
const OPEN_BOX = {
  id: 'BOX-003',
  seal: 'SEAL-003',
  observations: [
    { id: 'OBS-N03-A', device: 'GUN-A', label: 'SUB-LBL-7783', units: 1 },
    { id: 'OBS-N03-B', device: 'GUN-B', label: 'SUB-LBL-7784', units: 2 }
  ]
};

export function seedNight(ledger, count = 47) {
  if (ledger.epoch()) return { skipped: true };
  for (let index = 1; index <= count; index += 1) {
    const suffix = String(index).padStart(3, '0');
    ledger.execute({
      request: 'NIGHT-REG-' + suffix,
      parcel: 'BOX-' + suffix,
      version: 0,
      role: 'warehouse',
      action: 'register',
      data: nightData('SEAL-' + suffix)
    });
  }

  ledger.execute({
    request: 'NIGHT-SCAN-001', parcel: HERO.id, version: 1, role: 'warehouse', action: 'scan',
    data: { seal: HERO.seal, grams: HERO.grams, counts: HERO.matched, observations: HERO.observations }
  });

  ledger.execute({
    request: 'NIGHT-SCAN-002', parcel: HOLD_BOX.id, version: 1, role: 'warehouse', action: 'scan',
    data: {
      seal: HOLD_BOX.seal, grams: 2800,
      counts: [{ id: 'LIST-1', units: 2 }, { id: 'LIST-2', units: 1 }, { id: 'LIST-3', units: 1 }],
      observations: HOLD_BOX.observations
    }
  });
  ['LIST-1', 'LIST-2', 'LIST-3'].forEach((id, index) => {
    ledger.execute({
      request: 'NIGHT-DEC-002-' + id, parcel: HOLD_BOX.id, version: 2 + index,
      role: 'customs', action: 'decide',
      data: { id, outcome: 'pass', reason: '47箱夜班样本：件数与申报吻合，先行通过' }
    });
  });

  ledger.execute({
    request: 'NIGHT-SCAN-003', parcel: OPEN_BOX.id, version: 1, role: 'warehouse', action: 'scan',
    data: {
      seal: OPEN_BOX.seal, grams: 2800,
      counts: [{ id: 'LIST-1', units: 2 }, { id: 'LIST-2', units: 0 }, { id: 'LIST-3', units: 0 }],
      observations: OPEN_BOX.observations
    }
  });

  return { hero: HERO.id, pendingBoxes: [HERO.id, HOLD_BOX.id, OPEN_BOX.id] };
}
