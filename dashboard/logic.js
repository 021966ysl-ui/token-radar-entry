// Fathom's value model and farm plans. main.ts and the page both import this file, so the
// ranked board and the dashboard cannot disagree. Node's standard library only; no clock, no randomness.
//
// Implied value is a market-cap estimate fitted on protocols that already record a token:
//
//   ln(value) = α + β ln(TVL) + κ_family + δ ln(age / age0) + γ g+
//
// α and β are Huber regression on the peers. κ_family is a shrunk median residual by category
// family. δ and γ are small stated terms: a free slope on age or on 7-day change did not survive
// a held-out test, so the radar keeps the direction the data suggested and damps the size.
// g+ is the positive part of 7-day TVL change. A down week adds nothing, because the unconstrained
// growth slope was negative and lost to TVL alone out of fold.

export const MODEL_VERSION = 'fathom-1';

const AGE_POWER = -0.08;
const GROWTH_WEIGHT = 0.8;
const GROWTH_CAP_PCT = 40;
const SHRINK = 8;
const AGE_FLOOR_DAYS = 30;
const DAY_MS = 86_400_000;
const VALUE_CAP = 100_000_000_000_000;

const FAMILIES = ['Basis', 'Bridge', 'Curators', 'Derivatives', 'Dexs', 'Lending', 'Other', 'RWA', 'Staking', 'Yield'];

const EXCLUDED_EARLY = new Set([
  'Bridge', 'Canonical Bridge', 'Cross Chain Bridge',
  'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX',
]);

const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/;

const GAS_USD = {
  Ethereum: 8,
  Base: 0.15,
  Arbitrum: 0.3,
  Optimism: 0.2,
  Polygon: 0.04,
  'Polygon zkEVM': 0.08,
  BSC: 0.08,
  Binance: 0.08,
  opBNB: 0.02,
  Solana: 0.01,
  Avalanche: 0.2,
  Bitcoin: 3.5,
  Tron: 0.8,
  TON: 0.08,
  Scroll: 0.12,
  Linea: 0.12,
  'zkSync Era': 0.12,
  Blast: 0.08,
  Mantle: 0.04,
  Gnosis: 0.02,
  Fantom: 0.04,
  Cronos: 0.06,
  'Hyperliquid L1': 0.03,
  Sui: 0.01,
  Aptos: 0.01,
  Near: 0.02,
  Starknet: 0.15,
  Manta: 0.08,
  Mode: 0.08,
  Fraxtal: 0.08,
  Metis: 0.08,
  Moonbeam: 0.05,
  Celo: 0.02,
  Aurora: 0.05,
  Kava: 0.05,
  Sei: 0.02,
  Injective: 0.03,
  Osmosis: 0.02,
  Berachain: 0.1,
  Sonic: 0.05,
  Unichain: 0.1,
  Ink: 0.08,
  Abstract: 0.08,
  Soneium: 0.08,
  Merlin: 0.1,
  Kaia: 0.05,
  Stellar: 0.01,
  Provenance: 0.05,
  Katana: 0.1,
};

/** A protocol records no token when market cap, CoinGecko id and symbol are all null. */
export function recordsNoToken(p) {
  return p.mcap_usd == null && p.gecko_id == null && p.symbol == null;
}

/** Category family used as the peer bucket. Unknown categories share Other. */
export function familyOf(category) {
  const c = category || '';
  if (c === 'Dexs' || c === 'Liquidity Manager') return 'Dexs';
  if (c === 'Lending' || c === 'CDP' || c === 'Collateral Management' || c === 'Collateral Markets' || c === 'Uncollateralized Lending') return 'Lending';
  if (c === 'Yield' || c === 'Yield Aggregator' || c === 'Farm' || c === 'Leveraged Farming') return 'Yield';
  if (c === 'Basis Trading') return 'Basis';
  if (c === 'RWA' || c === 'RWA Lending') return 'RWA';
  if (c === 'Derivatives' || c === 'Options' || c === 'Prediction Market' || c === 'Synthetics') return 'Derivatives';
  if (c === 'Liquid Staking' || c === 'Liquid Restaking' || c === 'Restaking' || c === 'Staking Pool' || c === 'Restaked BTC' || c === 'Decentralized BTC' || c === 'Anchor BTC') return 'Staking';
  if (c === 'Bridge' || c === 'Canonical Bridge' || c === 'Cross Chain Bridge') return 'Bridge';
  if (c === 'Risk Curators' || c === 'Onchain Capital Allocator') return 'Curators';
  return 'Other';
}

/** Whole days from listed_at to as_of. Null when either date is missing or unreadable. */
export function ageDays(asOf, listedAt) {
  if (typeof asOf !== 'string' || typeof listedAt !== 'string') return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

function median(values) {
  const xs = [...values].sort((a, b) => a - b);
  const mid = Math.floor(xs.length / 2);
  if (xs.length === 0) return 0;
  if (xs.length % 2 === 1) return xs[mid];
  return (xs[mid - 1] + xs[mid]) / 2;
}

function fnv1a(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function solve(matrix, vector) {
  const n = vector.length;
  const rows = matrix.map((row, i) => row.concat([vector[i]]));
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(rows[r][col]) > Math.abs(rows[pivot][col])) pivot = r;
    }
    if (Math.abs(rows[pivot][col]) < 1e-12) throw new Error('huber design is singular');
    if (pivot !== col) {
      const swap = rows[col];
      rows[col] = rows[pivot];
      rows[pivot] = swap;
    }
    const div = rows[col][col];
    for (let c = col; c <= n; c++) rows[col][c] /= div;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = rows[r][col];
      for (let c = col; c <= n; c++) rows[r][c] -= factor * rows[col][c];
    }
  }
  return rows.map((row) => row[n]);
}

/** Huber IRLS on a design with an intercept in column 0. Returns raw coefficients. */
function huberFit(design, y) {
  const n = y.length;
  const p = design[0].length;
  const mean = Array(p).fill(0);
  const scale = Array(p).fill(1);
  for (let j = 1; j < p; j++) {
    let sum = 0;
    for (let i = 0; i < n; i++) sum += design[i][j];
    mean[j] = sum / n;
    let varSum = 0;
    for (let i = 0; i < n; i++) {
      const d = design[i][j] - mean[j];
      varSum += d * d;
    }
    scale[j] = Math.sqrt(varSum / n) || 1;
  }
  const z = design.map((row) => row.map((value, j) => (j === 0 ? 1 : (value - mean[j]) / scale[j])));
  let weight = Array(n).fill(1);
  let beta = null;
  for (let iter = 0; iter < 40; iter++) {
    const a = Array.from({ length: p }, () => Array(p).fill(0));
    const b = Array(p).fill(0);
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < p; j++) {
        b[j] += weight[i] * z[i][j] * y[i];
        for (let k = 0; k < p; k++) a[j][k] += weight[i] * z[i][j] * z[i][k];
      }
    }
    for (let j = 0; j < p; j++) a[j][j] += 1e-8;
    const next = solve(a, b);
    const residual = y.map((yi, i) => yi - z[i].reduce((sum, zij, j) => sum + zij * next[j], 0));
    const center = median(residual);
    const mad = median(residual.map((value) => Math.abs(value - center)));
    const sigma = Math.max(mad * 1.4826, 1e-6);
    const cut = 1.345 * sigma;
    weight = residual.map((value) => (Math.abs(value) <= cut ? 1 : cut / Math.abs(value)));
    if (beta && next.every((value, j) => Math.abs(value - beta[j]) < 1e-10)) {
      beta = next;
      break;
    }
    beta = next;
  }
  const raw = Array(p).fill(0);
  raw[0] = beta[0];
  for (let j = 1; j < p; j++) {
    raw[j] = beta[j] / scale[j];
    raw[0] -= (beta[j] * mean[j]) / scale[j];
  }
  return raw;
}

function growthInput(change) {
  if (typeof change !== 'number' || !Number.isFinite(change)) return 0;
  return Math.max(0, Math.min(GROWTH_CAP_PCT, change)) / 100;
}

function peerAgeImpute(peers, asOf) {
  const ages = peers.map((p) => ageDays(asOf, p.listed_at)).filter((age) => age != null).sort((a, b) => a - b);
  if (ages.length === 0) return 365;
  return ages[Math.floor(ages.length / 2)];
}

function fitLine(peers) {
  const y = peers.map((p) => Math.log(p.mcap_usd));
  const design = peers.map((p) => [1, Math.log(p.tvl_usd)]);
  const [alpha, beta] = huberFit(design, y);
  return { alpha, beta };
}

function familyKappa(peers, alpha, beta) {
  const groups = new Map();
  for (const p of peers) {
    const family = familyOf(p.category);
    const residual = Math.log(p.mcap_usd) - (alpha + beta * Math.log(p.tvl_usd));
    if (!groups.has(family)) groups.set(family, []);
    groups.get(family).push(residual);
  }
  const kappa = {};
  const count = {};
  const rawMedian = {};
  for (const family of FAMILIES) {
    const residuals = groups.get(family) || [];
    const n = residuals.length;
    count[family] = n;
    rawMedian[family] = n === 0 ? 0 : median(residuals);
    kappa[family] = n >= 2 ? (n / (n + SHRINK)) * rawMedian[family] : 0;
  }
  return { kappa, count, rawMedian };
}

function modelFrom(peers, asOf) {
  const { alpha, beta } = fitLine(peers);
  const { kappa, count, rawMedian } = familyKappa(peers, alpha, beta);
  return {
    alpha,
    beta,
    kappa,
    count,
    rawMedian,
    ageImpute: peerAgeImpute(peers, asOf),
    asOf,
  };
}

/** The multiplicative breakdown and the rounded implied value. */
export function explain(protocol, fit) {
  const age = ageDays(fit.as_of, protocol.listed_at);
  const ageUsed = Math.max(AGE_FLOOR_DAYS, age == null ? fit.age_impute_days : age);
  const growth = growthInput(protocol.change_7d);
  const family = familyOf(protocol.category);
  const kappa = fit.family_kappa[family] || 0;
  const tvlLog = fit.alpha + fit.beta_tvl * Math.log(protocol.tvl_usd);
  const ageTerm = fit.age_power * Math.log(ageUsed / fit.age_impute_days);
  const growthTerm = fit.growth_weight * growth;
  const logValue = tvlLog + kappa + ageTerm + growthTerm;
  let implied = Math.round(Math.exp(logValue));
  if (!Number.isFinite(implied) || implied < 1) implied = 1;
  if (implied > VALUE_CAP) implied = VALUE_CAP;
  return {
    implied,
    family,
    kappa,
    family_multiple: Math.exp(kappa),
    age_days: age,
    age_used: ageUsed,
    age_factor: Math.exp(ageTerm),
    growth,
    growth_factor: Math.exp(growthTerm),
    base: Math.exp(tvlLog),
    log_value: logValue,
  };
}

function rSquared(predicted, actual) {
  const mean = actual.reduce((sum, value) => sum + value, 0) / actual.length;
  let ssRes = 0;
  let ssTot = 0;
  for (let i = 0; i < actual.length; i++) {
    ssRes += (actual[i] - predicted[i]) ** 2;
    ssTot += (actual[i] - mean) ** 2;
  }
  return ssTot === 0 ? 0 : 1 - ssRes / ssTot;
}

function mdape(predictedLog, peers) {
  const errors = peers.map((p, i) => Math.abs(Math.exp(predictedLog[i]) - p.mcap_usd) / p.mcap_usd).sort((a, b) => a - b);
  return errors[Math.floor(errors.length / 2)];
}

function predictFull(protocol, model) {
  const age = ageDays(model.asOf, protocol.listed_at);
  const ageUsed = Math.max(AGE_FLOOR_DAYS, age == null ? model.ageImpute : age);
  const growth = growthInput(protocol.change_7d);
  const kappa = model.kappa[familyOf(protocol.category)] || 0;
  return model.alpha + model.beta * Math.log(protocol.tvl_usd) + kappa + AGE_POWER * Math.log(ageUsed / model.ageImpute) + GROWTH_WEIGHT * growth;
}

function holdout(peers, asOf, buckets) {
  const actual = peers.map((p) => Math.log(p.mcap_usd));
  const predicted = Array(peers.length);
  const foldR2 = [];
  const ids = [...new Set(buckets)].sort((a, b) => a - b);
  for (const id of ids) {
    const train = [];
    const testIndex = [];
    peers.forEach((p, i) => (buckets[i] === id ? testIndex.push(i) : train.push(p)));
    const model = modelFrom(train, asOf);
    const pred = [];
    const act = [];
    for (const i of testIndex) {
      predicted[i] = predictFull(peers[i], model);
      pred.push(predicted[i]);
      act.push(actual[i]);
    }
    foldR2.push(rSquared(pred, act));
  }
  return { r2: rSquared(predicted, actual), mdape: mdape(predicted, peers), foldR2 };
}

function tvlOnlyHoldout(peers, buckets) {
  const actual = peers.map((p) => Math.log(p.mcap_usd));
  const predicted = Array(peers.length);
  const ids = [...new Set(buckets)].sort((a, b) => a - b);
  for (const id of ids) {
    const train = peers.filter((_, i) => buckets[i] !== id);
    const { alpha, beta } = fitLine(train);
    peers.forEach((p, i) => {
      if (buckets[i] === id) predicted[i] = alpha + beta * Math.log(p.tvl_usd);
    });
  }
  return rSquared(predicted, actual);
}

function flatRatioHoldout(peers, buckets) {
  const actual = peers.map((p) => Math.log(p.mcap_usd));
  const predicted = Array(peers.length);
  const ids = [...new Set(buckets)].sort((a, b) => a - b);
  for (const id of ids) {
    const train = peers.filter((_, i) => buckets[i] !== id);
    const ratio = median(train.map((p) => p.mcap_usd / p.tvl_usd));
    peers.forEach((p, i) => {
      if (buckets[i] === id) predicted[i] = Math.log(p.tvl_usd * ratio);
    });
  }
  return rSquared(predicted, actual);
}

function buildFit(peers, asOf) {
  const model = modelFrom(peers, asOf);
  const fullPred = peers.map((p) => predictFull(p, model));
  const actual = peers.map((p) => Math.log(p.mcap_usd));
  const folds = peers.map((p) => fnv1a(p.slug) % 5);
  const halves = peers.map((p) => fnv1a(p.slug) % 2);
  const five = holdout(peers, asOf, folds);
  const half = holdout(peers, asOf, halves);
  const families = FAMILIES.map((family) => ({
    family,
    n: model.count[family],
    kappa: model.kappa[family],
    multiple: Math.exp(model.kappa[family]),
    median_residual: model.rawMedian[family],
  }));
  return {
    version: MODEL_VERSION,
    as_of: asOf,
    alpha: model.alpha,
    beta_tvl: model.beta,
    age_power: AGE_POWER,
    growth_weight: GROWTH_WEIGHT,
    growth_cap_pct: GROWTH_CAP_PCT,
    shrink: SHRINK,
    age_floor_days: AGE_FLOOR_DAYS,
    age_impute_days: model.ageImpute,
    peer_count: peers.length,
    family_kappa: model.kappa,
    families,
    r2_in: rSquared(fullPred, actual),
    r2_oof: five.r2,
    mdape_oof: five.mdape,
    fold_r2: five.foldR2,
    r2_half: half.r2,
    mdape_half: half.mdape,
    r2_tvl_only_oof: tvlOnlyHoldout(peers, folds),
    r2_flat_oof: flatRatioHoldout(peers, folds),
  };
}

function passesEarlyRule(protocol) {
  if (!recordsNoToken(protocol)) return false;
  if (EXCLUDED_EARLY.has(protocol.category)) return false;
  if (VERSIONED.test(protocol.name)) return false;
  if (WRAPPED_WORD.test(protocol.name)) return false;
  if (EXCHANGE_PREFIX.test(protocol.name)) return false;
  return true;
}

function gasUsd(chain) {
  if (Object.prototype.hasOwnProperty.call(GAS_USD, chain)) return GAS_USD[chain];
  return 0.4;
}

function capitalUsd(tvl) {
  if (tvl >= 1_000_000_000) return 400;
  if (tvl >= 250_000_000) return 200;
  if (tvl >= 50_000_000) return 120;
  if (tvl >= 10_000_000) return 60;
  return 40;
}

function holdDays(age) {
  if (age == null) return 28;
  if (age < 90) return 49;
  if (age < 400) return 35;
  return 21;
}

function money(amount) {
  if (amount >= 100) return `$${Math.round(amount)}`;
  if (amount >= 1) {
    const rounded = Math.round(amount * 100) / 100;
    return `$${rounded.toFixed(2).replace(/\.00$/, '').replace(/(\.\d)0$/, '$1')}`;
  }
  return `$${amount.toFixed(2)}`;
}

/** Capital, gas, hold and chain the farm plan is priced on. */
export function planFacts(protocol, asOf) {
  const chains = Array.isArray(protocol.chains) ? protocol.chains : [];
  const chain = chains.length > 0 ? chains[0] : 'its main chain';
  const age = ageDays(asOf, protocol.listed_at);
  const family = familyOf(protocol.category);
  const gas = gasUsd(chain);
  const capital = capitalUsd(protocol.tvl_usd);
  const hold = holdDays(age);
  const weeks = Math.ceil(hold / 7);
  const openTx = family === 'Lending' ? 2 : 1;
  const txCount = openTx + weeks + 1;
  return {
    chain,
    chains,
    age,
    family,
    gas,
    capital,
    hold,
    weeks,
    openTx,
    txCount,
    asset: assetFor(chain, family),
    touch: capital >= 60 ? 10 : 5,
    reserve: Math.max(1, Math.round(gas * 6 * 100) / 100),
  };
}

function assetFor(chain, family) {
  if (chain === 'Bitcoin') return 'BTC worth the dollar amount';
  if (family === 'Staking' && (chain === 'Ethereum' || chain === 'Base' || chain === 'Arbitrum' || chain === 'Optimism')) return 'ETH';
  if (family === 'Staking' && chain === 'Solana') return 'SOL';
  if (family === 'Staking') return "the chain's staking asset";
  return 'USDC';
}

function alsoListed(chains, primary) {
  const rest = chains.filter((chain) => chain !== primary);
  if (rest.length === 0) return '';
  const shown = rest.slice(0, 3).join(', ');
  const tail = rest.length > 3 ? ', and others' : '';
  return ` It is also listed on ${shown}${tail}.`;
}

function openAction(name, facts) {
  const { family, chain, capital, asset, gas } = facts;
  const cap = money(capital);
  const fee = money(gas);
  if (family === 'Dexs') {
    return `Provide ${cap} of ${asset} to ${name}'s deepest pool on ${chain}, using a stable pair where the app offers one, and keep the liquidity position open. Cost: about ${fee} of gas; the ${cap} stays in the pool. Time: 20 minutes.`;
  }
  if (family === 'Lending') {
    return `Supply ${cap} of ${asset} to ${name} on ${chain}, then borrow about 15 percent of that value in a stable asset and leave both the supply and the borrow open. Cost: about ${money(gas * 2)} of gas for the two transactions; the ${cap} stays supplied. Time: 25 minutes.`;
  }
  if (family === 'Yield') {
    return `Deposit ${cap} of ${asset} into ${name}'s largest vault on ${chain} and do not move it between vaults during the hold. Cost: about ${fee} of gas; the ${cap} stays deposited. Time: 20 minutes.`;
  }
  if (family === 'Basis') {
    return `Deposit ${cap} of ${asset} into ${name}'s basis or funding vault on ${chain} and leave that position as the only one. Cost: about ${fee} of gas; the ${cap} stays in the vault. Time: 20 minutes.`;
  }
  if (family === 'RWA') {
    return `Subscribe ${cap} of ${asset} to ${name}'s on-chain treasury or bill product on ${chain} and keep the receipt token in the same wallet. Cost: about ${fee} of gas; the ${cap} stays subscribed. Time: 25 minutes.`;
  }
  if (family === 'Derivatives') {
    return `Deposit ${cap} of ${asset} as margin on ${name} on ${chain} and open one hedge smaller than 10 percent of that margin, then leave the rest of the margin untouched. Cost: about ${money(gas * 2)} of gas; the ${cap} stays as margin. Time: 25 minutes.`;
  }
  if (family === 'Staking') {
    return `Stake ${cap} of ${asset} through ${name} on ${chain} and keep the staking receipt in the same wallet. Cost: about ${fee} of gas; the ${cap} stays staked. Time: 20 minutes.`;
  }
  if (family === 'Bridge') {
    return `Bridge ${cap} of ${asset} through ${name} onto ${chain} and hold the bridged balance there rather than sending it straight back. Cost: about ${fee} of gas plus the protocol's own bridge fee if it shows one; the ${cap} stays on ${chain}. Time: 20 minutes.`;
  }
  if (family === 'Curators') {
    return `Deposit ${cap} of ${asset} into one ${name} vault on ${chain}, choosing the vault with the longest track record, and keep the share token. Cost: about ${fee} of gas; the ${cap} stays in the vault. Time: 20 minutes.`;
  }
  return `Deposit ${cap} of ${asset} into ${name}'s primary market on ${chain} and keep that position open. Cost: about ${fee} of gas; the ${cap} stays deposited. Time: 20 minutes.`;
}

function weeklyAction(name, facts) {
  const { family, touch, gas, weeks } = facts;
  const bit = money(touch);
  const fee = money(gas);
  let action = `add ${bit} more of the same asset`;
  if (family === 'Dexs') action = `claim fees or add ${bit} of liquidity to the same pool`;
  else if (family === 'Lending') action = `repay or borrow ${bit}, or claim accrued interest`;
  else if (family === 'Yield' || family === 'Curators' || family === 'Basis') action = `compound, or add ${bit} to the same vault`;
  else if (family === 'RWA') action = `confirm the receipt is still in the wallet, and claim if the app accrues on-chain`;
  else if (family === 'Derivatives') action = `keep the margin in place, or replace the small hedge if it has been closed`;
  else if (family === 'Staking') action = `claim or restake rewards, or add a ${bit} stake`;
  else if (family === 'Bridge') action = `make one further ${bit} transfer through ${name}, or the smallest contract call the app counts`;
  return `Once every 7 days on ${facts.chain}, ${action}. Repeat that for ${weeks} weeks. Cost: about ${fee} of gas each week. Time: 10 minutes a week.`;
}

function boundStep(text) {
  const trimmed = text.replace(/\s+/g, ' ').trim();
  if (trimmed.length > 600) return `${trimmed.slice(0, 596).trimEnd()}...`;
  if (trimmed.length < 20) throw new Error(`farm step is only ${trimmed.length} characters`);
  return trimmed;
}

/** Seven concrete steps: capital, gas on the named chain, a weekly action, and a hold. */
export function farmSteps(protocol, asOf) {
  const facts = planFacts(protocol, asOf);
  const name = protocol.name;
  const cap = money(facts.capital);
  const fee = money(facts.gas);
  const reserve = money(facts.reserve);
  const totalGas = money(facts.txCount * facts.gas);
  const minutes = 15 + (facts.family === 'Lending' || facts.family === 'Derivatives' || facts.family === 'RWA' ? 25 : 20) + 5 + 10 * facts.weeks + 10;
  const listed = alsoListed(facts.chains, facts.chain);
  const steps = [
    `Fund a fresh wallet on ${facts.chain} with ${cap} of ${facts.asset}. Keep a gas reserve of about ${reserve}; one transaction on ${facts.chain} costs about ${fee}.${listed} Every later step is priced on ${facts.chain}. Cost: ${cap} of capital plus the ${reserve} reserve. Time: 20 minutes, longer if the funds start on another chain.`,
    openAction(name, facts),
    `Write the wallet address, the transaction, the ${cap} amount and the date into a farm log you keep. Cost: nothing. Time: 5 minutes.`,
    weeklyAction(name, facts),
    `Leave the core ${cap} in place for at least ${facts.hold} days so the position is still open on more than one later read of ${name}. Cost: the ${cap} is locked and is not money you can spend. Time: ${facts.hold} days.`,
    `On day ${facts.hold}, open the rewards or points view inside the same ${name} app you funded and claim only there. Cost: nothing to look, and about ${fee} of gas if a claim transaction is required. Time: 10 minutes. Do not send funds to a claim page reached from an ad or a direct message.`,
    `Cost versus effort for ${name}: about ${totalGas} of gas across ${facts.txCount} transactions, ${cap} of capital, and about ${minutes} minutes of work spread over ${facts.hold} days. If the app still shows no points or token plan on day ${facts.hold}, withdraw on ${facts.chain}. Cost to exit: about ${fee} of gas. Time: 15 minutes.`,
  ];
  return steps.map(boundStep);
}

function bySlug(protocols) {
  return new Map(protocols.map((p) => [p.slug, p]));
}

function compareSlug(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/** Ranked board plus the dashboard payload, both from one fit. */
export function buildRadar(snapshot) {
  const peers = snapshot.protocols.filter((p) => typeof p.mcap_usd === 'number' && p.mcap_usd > 0 && p.category !== 'CEX' && p.tvl_usd > 0);
  peers.sort((a, b) => compareSlug(a.slug, b.slug));
  const fit = buildFit(peers, snapshot.as_of);
  const index = bySlug(snapshot.protocols);
  const watch = new Set(snapshot.watchlist);
  const chosen = new Map();
  for (const slug of snapshot.watchlist) {
    const protocol = index.get(slug);
    if (protocol) chosen.set(slug, protocol);
  }
  for (const protocol of snapshot.protocols) {
    if (chosen.has(protocol.slug)) continue;
    if (protocol.tvl_usd >= snapshot.floor_usd) continue;
    if (!passesEarlyRule(protocol)) continue;
    chosen.set(protocol.slug, protocol);
  }
  const scored = [...chosen.values()].map((protocol) => {
    const parts = explain(protocol, fit);
    return { protocol, parts };
  });
  scored.sort((a, b) => b.parts.implied - a.parts.implied || compareSlug(a.protocol.slug, b.protocol.slug));
  const board = scored.map((row, i) => ({
    rank: i + 1,
    slug: row.protocol.slug,
    name: row.protocol.name,
    category: row.protocol.category,
    chains: row.protocol.chains,
    tvl_usd: row.protocol.tvl_usd,
    change_7d: row.protocol.change_7d,
    mcap_usd: row.protocol.mcap_usd,
    listed_at: row.protocol.listed_at,
    gecko_id: row.protocol.gecko_id,
    symbol: row.protocol.symbol,
    token_status: 'records-no-token',
    on_watchlist: watch.has(row.protocol.slug),
    implied_value_usd: row.parts.implied,
    family: row.parts.family,
    farm_steps: farmSteps(row.protocol, snapshot.as_of),
  }));
  const live = peers
    .map((protocol) => ({
      slug: protocol.slug,
      name: protocol.name,
      category: protocol.category,
      chains: protocol.chains,
      tvl_usd: protocol.tvl_usd,
      mcap_usd: protocol.mcap_usd,
      change_7d: protocol.change_7d,
      listed_at: protocol.listed_at,
    }))
    .sort((a, b) => b.mcap_usd - a.mcap_usd || compareSlug(a.slug, b.slug));
  const early = board.filter((row) => !row.on_watchlist).length;
  const preToken = snapshot.protocols.filter(recordsNoToken).length;
  const cexPeers = snapshot.protocols.filter((p) => p.category === 'CEX' && typeof p.mcap_usd === 'number' && p.mcap_usd > 0).length;
  const radar = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL_VERSION,
    counts: {
      protocols: snapshot.protocols.length,
      pre_token: preToken,
      watchlist: snapshot.watchlist.length,
      board: board.length,
      early,
      live: live.length,
      peers: peers.length,
      cex_peers: cexPeers,
    },
    fit,
    rows: board.map((row) => ({
      rank: row.rank,
      slug: row.slug,
      name: row.name,
      category: row.category,
      chains: row.chains,
      tvl_usd: row.tvl_usd,
      change_7d: row.change_7d,
      listed_at: row.listed_at,
      implied_value_usd: row.implied_value_usd,
      on_watchlist: row.on_watchlist,
    })),
    live,
  };
  return { board, radar };
}

export function dataScript(radar) {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}

export class SnapshotError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SnapshotError';
  }
}

function numOrNull(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** The snapshot object, refused unless it has the fields the model scores. */
export function parseSnapshot(text) {
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not an object');
  if (typeof raw.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof raw.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof raw.floor_usd !== 'number' || !Number.isSafeInteger(raw.floor_usd) || raw.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(raw.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(raw.watchlist) || raw.watchlist.some((slug) => typeof slug !== 'string')) throw new SnapshotError('snapshot.json has no watchlist');
  const protocols = raw.protocols.map((value, i) => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new SnapshotError(`protocol ${i} is not an object`);
    if (typeof value.slug !== 'string' || typeof value.name !== 'string' || typeof value.tvl_usd !== 'number' || !Number.isFinite(value.tvl_usd)) {
      throw new SnapshotError(`protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: value.slug,
      name: value.name,
      category: typeof value.category === 'string' ? value.category : null,
      chains: Array.isArray(value.chains) ? value.chains.filter((chain) => typeof chain === 'string') : [],
      tvl_usd: value.tvl_usd,
      change_7d: numOrNull(value.change_7d),
      mcap_usd: numOrNull(value.mcap_usd),
      listed_at: typeof value.listed_at === 'string' ? value.listed_at : null,
      gecko_id: typeof value.gecko_id === 'string' ? value.gecko_id : null,
      symbol: typeof value.symbol === 'string' ? value.symbol : null,
    };
  });
  return { as_of: raw.as_of, source: raw.source, floor_usd: raw.floor_usd, protocols, watchlist: raw.watchlist };
}

/** Why the gate would refuse this board, or null when it would pass. */
export function boardIssue(board, snapshot) {
  if (board.length < 100 || board.length > 4000) return `board has ${board.length} rows`;
  const seen = new Set();
  const known = new Set(snapshot.protocols.map((p) => p.slug));
  for (const row of board) {
    if (!known.has(row.slug)) return `${row.slug} is not in the snapshot`;
    if (seen.has(row.slug)) return `${row.slug} is repeated`;
    seen.add(row.slug);
    if (typeof row.name !== 'string' || row.name.trim() === '') return `${row.slug} has no name`;
    if (!Number.isSafeInteger(row.implied_value_usd) || row.implied_value_usd <= 0 || row.implied_value_usd > VALUE_CAP) {
      return `${row.slug} has implied value ${row.implied_value_usd}`;
    }
    if (!Array.isArray(row.farm_steps) || row.farm_steps.length < 3 || row.farm_steps.length > 12) {
      return `${row.slug} has ${row.farm_steps ? row.farm_steps.length : 0} farm steps`;
    }
    for (const step of row.farm_steps) {
      if (typeof step !== 'string' || step.trim().length < 20 || step.trim().length > 600) {
        return `${row.slug} has a farm step of ${typeof step === 'string' ? step.trim().length : 0} characters`;
      }
    }
  }
  const missing = snapshot.watchlist.filter((slug) => !seen.has(slug));
  if (missing.length > 0) return `missing watchlist slugs: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((row) => row.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) {
    if (board[i].implied_value_usd > board[i - 1].implied_value_usd) return `row ${i + 1} outranks row ${i}`;
  }
  if (board.length >= 2 && board[0].implied_value_usd === board[board.length - 1].implied_value_usd) {
    return 'every row shares one implied value';
  }
  return null;
}
