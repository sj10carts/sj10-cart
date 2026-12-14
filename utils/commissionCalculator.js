const DEFAULT_SLABS = [
  { max: 100, fee: 10 },
  { max: 500, fee: 15 },
  { max: 1000, fee: 25 },
  { max: 2000, fee: 35 },
  { max: 3000, fee: 40 },
  { max: 5000, fee: 60 },
  { max: 7000, fee: 80 },
  { max: 10000, fee: 100 },
  { max: 20000, fee: 150 },
  { max: 30000, fee: 200 },
  { max: 50000, fee: 250 },
  { max: 100000, fee: 300 },
  { max: 200000, fee: 400 },
  { max: 500000, fee: 700 },
  { max: 900000, fee: 1000 },
  { max: null, fee: 1500 }
];

function getSlabs() {
  if (process.env.COMMISSION_SLABS) {
    try {
      const parsed = JSON.parse(process.env.COMMISSION_SLABS);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    } catch (e) {}
  }
  return DEFAULT_SLABS;
}

function getFeeConfig() {
  const mode = String(process.env.COMMISSION_MODE || 'off').trim().toLowerCase();
  const multiplier = Number(process.env.COMMISSION_MULTIPLIER !== undefined ? process.env.COMMISSION_MULTIPLIER : 1);
  const percent = Number(process.env.COMMISSION_PERCENT !== undefined ? process.env.COMMISSION_PERCENT : 0);
  const maxCap = Number(process.env.COMMISSION_MAX_CAP !== undefined ? process.env.COMMISSION_MAX_CAP : 0);
  return {
    mode: mode,
    multiplier: isNaN(multiplier) ? 1 : multiplier,
    percent: isNaN(percent) ? 0 : percent,
    maxCap: isNaN(maxCap) ? 0 : maxCap,
    slabs: getSlabs()
  };
}

const calculateCommission = (price) => {
  const p = parseFloat(price) || 0;
  if (p <= 0) return 0;

  const cfg = getFeeConfig();
  if (cfg.mode === 'off' || cfg.mode === '0' || cfg.mode === 'false' || cfg.mode === 'none') {
    return 0;
  }

  let fee = 0;
  if (cfg.mode === 'percent') {
    fee = Math.round((p * cfg.percent) / 100);
  } else {
    const slabs = cfg.slabs;
    for (let i = 0; i < slabs.length; i++) {
      const s = slabs[i];
      if (s.max === null || s.max === undefined || p <= Number(s.max)) {
        fee = Number(s.fee || 0);
        break;
      }
    }
    fee = Math.round(fee * cfg.multiplier);
  }

  if (cfg.maxCap > 0 && fee > cfg.maxCap) {
    fee = cfg.maxCap;
  }
  return Math.max(0, fee);
};

module.exports = { calculateCommission, getFeeConfig };
