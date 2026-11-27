// Launch Multiple Radar v2 — the valuation and farming model for token-radar-01.
//
// The idea, in one line: the snapshot itself tells us what the market pays
// for a token in each category, so a protocol that records no token yet is
// valued the way its already-trading peers are valued — its TVL times the
// median market-cap/TVL multiple of its category — then adjusted for the
// three things the snapshot says about the protocol itself: its seven-day
// TVL momentum, how long it has operated with no token, and how many chains
// it reaches.
//
// v2 against v1: the category multiple is shrunk toward the global median
// in proportion to its sample count (a category with two trading peers does
// not get to set its own price outright); a missing 7-day change or a
// missing listing date falls back to its category's median instead of a
// neutral 1.0; and the board covers every pre-token protocol that is not a
// wrapped, staked or bridged product of a trading token — versioned releases
// included, because DefiLlama tracks them as separate protocols with their
// own TVL and no base version exists in the snapshot to double-count.
//
// Nothing here is a hardcoded list of names. Every multiple is computed from
// the snapshot the program is given, so the same code re-prices any snapshot.

export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export interface BoardRow {
  slug: string;
  name: string;
  rank: number;
  implied_value_usd: number;
  farm_steps: string[];
}

export interface RadarRow extends BoardRow {
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  multiple: number;
  multiple_samples: number;
  implied_per_tvl: number;
  age_days: number | null;
  watchlist: boolean;
  versioned: boolean;
  change_prior: boolean;
  age_prior: boolean;
  score_parts: { base: number; momentum: number; maturity: number; reach: number };
}

export interface CategoryMultiple {
  multiple: number;
  samples: number;
  raw_median: number;
}

export interface Radar {
  model_version: string;
  as_of: string;
  floor_usd: number;
  total_protocols: number;
  pre_token: number;
  trading: number;
  excluded: number;
  board_size: number;
  global_multiple: number;
  category_multiples: Record<string, CategoryMultiple>;
  rows: RadarRow[];
}

export const MODEL_VERSION = 'launch-multiple-2';

export function parseSnapshot(text: string): Snapshot {
  const raw = JSON.parse(text) as Snapshot;
  if (!Array.isArray(raw.protocols) || !Array.isArray(raw.watchlist)) {
    throw new Error('snapshot is missing its protocols or watchlist arrays');
  }
  return raw;
}

/** A protocol records no token when both of DefiLlama's token fields are null. */
export function recordsNoToken(p: SnapshotProtocol): boolean {
  return p.gecko_id === null && p.symbol === null;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function clamp(x: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, x));
}

export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const start = Date.parse(`${listedAt}T00:00:00Z`);
  const end = Date.parse(`${asOf}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  return Math.max(0, Math.round((end - start) / 86_400_000));
}

/**
 * What the market pays per dollar of TVL, per category, learned from the
 * snapshot's own trading protocols. Samples are winsorised at 8x TVL, and
 * each category's median is shrunk toward the global median with a prior
 * weight of 4 samples: multiple = (n * own + 4 * global) / (n + 4). A
 * category with two trading peers leans on the market; a category with
 * forty sets its own price. A category with no trading sample at all takes
 * the global median.
 *
 * The same pass also learns each category's median 7-day change and median
 * age, which the model uses as the prior when a protocol reports neither —
 * a missing number is the category's typical number, never a neutral 1.0.
 */
export function learnMultiples(snapshot: Snapshot): {
  global: number;
  byCategory: Map<string, CategoryMultiple>;
  changePrior: Map<string, number>;
  agePrior: Map<string, number>;
  globalChange: number;
  globalAge: number;
} {
  const ratiosByCategory = new Map<string, number[]>();
  const all: number[] = [];
  const changesByCategory = new Map<string, number[]>();
  const agesByCategory = new Map<string, number[]>();
  const allChanges: number[] = [];
  const allAges: number[] = [];
  for (const p of snapshot.protocols) {
    const key = p.category ?? 'Uncategorised';
    if (p.change_7d !== null && Number.isFinite(p.change_7d)) {
      const list = changesByCategory.get(key) ?? [];
      list.push(p.change_7d);
      changesByCategory.set(key, list);
      allChanges.push(p.change_7d);
    }
    const age = ageDays(snapshot.as_of, p.listed_at);
    if (age !== null) {
      const list = agesByCategory.get(key) ?? [];
      list.push(age);
      agesByCategory.set(key, list);
      allAges.push(age);
    }
    if (p.mcap_usd === null || p.tvl_usd <= 0) continue;
    // Winsorised at 8x: one mania-priced token must not price a whole category.
    const ratio = clamp(p.mcap_usd / p.tvl_usd, 0.01, 8);
    if (!Number.isFinite(ratio) || ratio <= 0) continue;
    all.push(ratio);
    const list = ratiosByCategory.get(key) ?? [];
    list.push(ratio);
    ratiosByCategory.set(key, list);
  }
  const global = median(all);
  const globalChange = median(allChanges);
  const globalAge = median(allAges);
  const byCategory = new Map<string, CategoryMultiple>();
  for (const [key, list] of ratiosByCategory) {
    const own = median(list);
    byCategory.set(key, {
      multiple: (list.length * own + 4 * global) / (list.length + 4),
      samples: list.length,
      raw_median: own,
    });
  }
  const changePrior = new Map<string, number>();
  for (const [key, list] of changesByCategory) changePrior.set(key, median(list));
  const agePrior = new Map<string, number>();
  for (const [key, list] of agesByCategory) agePrior.set(key, median(list));
  return { global, byCategory, changePrior, agePrior, globalChange, globalAge };
}

/**
 * The implied launch value of one pre-token protocol, in whole dollars.
 * base      = TVL × the category's shrunk market multiple (what peers trade at)
 * momentum  = 1 + clamp(7d TVL change, −60%, +150%) × 0.5 — growth is evidence
 *             a launch would be priced hot; a shrinking protocol is discounted.
 *             A missing change takes the category's median change.
 * maturity  = 1 + 0.35 × log10(1 + age/90d), capped at 1.5 — years of operating
 *             with no token is scarcity the market pays for. A missing listing
 *             date takes the category's median age.
 * reach     = 1 + 4% per extra chain, capped at 1.25 — more chains, wider
 *             distribution on day one
 */
export function impliedValue(
  p: SnapshotProtocol,
  asOf: string,
  multiples: ReturnType<typeof learnMultiples>,
): { implied: number; multiple: number; samples: number; age: number | null; changePrior: boolean; agePrior: boolean; parts: RadarRow['score_parts'] } {
  const key = p.category ?? 'Uncategorised';
  const learned = multiples.byCategory.get(key);
  const multiple = learned === undefined ? multiples.global : learned.multiple;
  const samples = learned === undefined ? 0 : learned.samples;
  const base = p.tvl_usd * multiple;
  // The snapshot records change_7d in per cent (the median protocol here is
  // about -8, which as a fraction would be an impossible -800%): convert first.
  const changePrior = p.change_7d === null;
  const change = changePrior ? (multiples.changePrior.get(key) ?? multiples.globalChange) : p.change_7d!;
  const momentum = 1 + clamp(change / 100, -0.6, 1.5) * 0.5;
  const rawAge = ageDays(asOf, p.listed_at);
  const agePrior = rawAge === null;
  const age = agePrior ? (multiples.agePrior.get(key) ?? multiples.globalAge) : rawAge;
  const maturity = Math.min(1.5, 1 + 0.35 * Math.log10(1 + age / 90));
  const reach = Math.min(1.25, 1 + 0.04 * Math.max(0, p.chains.length - 1));
  const implied = Math.max(1, Math.round(base * momentum * maturity * reach));
  return { implied, multiple, samples, age: agePrior ? null : rawAge, changePrior, agePrior, parts: { base, momentum, maturity, reach } };
}

/** Deterministic per-protocol variation: a stable hash of the slug, 0..1. */
function slugHash(slug: string): number {
  let h = 2166136261;
  for (let i = 0; i < slug.length; i++) {
    h ^= slug.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 1000) / 1000;
}

/** A name ending in a version marker (a space followed by V2, V3, 2.0 ...). */
export function isVersioned(p: SnapshotProtocol): boolean {
  return /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/.test(p.name);
}

/**
 * The board's inclusion rule: a protocol that records no token and is not a
 * wrapped, staked or bridged product of a token that already trades, and not
 * an exchange's house product. The watchlist's own categories are the test:
 * Bridge, Canonical Bridge, Liquid Staking, Liquid Restaking, Restaked BTC
 * and CEX are out, as is any name carrying a whole word wrapped, staked or
 * staking, or beginning with an exchange's name. Versioned releases are kept
 * — the field guide calls the watchlist a floor, never a ceiling, and a V2
 * tracked by DefiLlama as its own protocol with its own TVL is a subject in
 * its own right (no base version of any of them exists in this snapshot, so
 * nothing is double-counted). Watchlist rows are always carried.
 */
const EXCLUDED_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);
const EXCHANGE_PREFIXES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];

export function boardEligible(p: SnapshotProtocol): boolean {
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return false;
  if (/\b(wrapped|staked|staking)\b/i.test(p.name)) return false;
  if (EXCHANGE_PREFIXES.some((x) => p.name.startsWith(x))) return false;
  return true;
}

/** A rough per-transaction gas cost in USD for a chain, for farm-plan budgets. */
function gasTier(chain: string | undefined): { label: string; swap: number; action: number } {
  const label = chain ?? 'its main chain';
  if (label === 'Ethereum') return { label, swap: 18, action: 12 };
  if (label === 'Bitcoin') return { label, swap: 8, action: 5 };
  if (label === 'Tron') return { label, swap: 4, action: 3 };
  if (label === 'Solana') return { label, swap: 1, action: 1 };
  return { label, swap: 2, action: 1 };
}

function money(n: number): string {
  return `$${Math.round(n).toLocaleString('en-US')}`;
}

type Branch = 'lending' | 'dex' | 'yield' | 'rwa' | 'basis' | 'chain' | 'staking' | 'farm' | 'bridge' | 'generic';

function branchOf(p: SnapshotProtocol): Branch {
  const cat = (p.category ?? '').toLowerCase();
  if (cat.includes('lending') || cat.includes('cdp') || cat.includes('borrow') || cat.includes('collateral market')) return 'lending';
  if (cat.includes('dex') || cat.includes('deriv') || cat.includes('perp') || cat.includes('liquidity manager') || cat.includes('otc')) return 'dex';
  if (cat.includes('yield') || cat.includes('allocator') || cat.includes('curator') || cat.includes('risk')) return 'yield';
  if (cat.includes('rwa')) return 'rwa';
  if (cat.includes('basis')) return 'basis';
  if (cat === 'chain') return 'chain';
  if (cat.includes('bridge')) return 'bridge';
  if (cat.includes('staking') || cat.includes('restaking')) return 'staking';
  if (cat.includes('farm') || cat.includes('leveraged')) return 'farm';
  return 'generic';
}

/**
 * A concrete seven-step farm plan for one protocol: real actions, a cadence,
 * a duration and a budget. The plan's shape follows the protocol's category;
 * the numbers follow its chains (gas is not the same everywhere) and its size
 * (position sizes scale with TVL, so a whale protocol is not farmed with
 * dust). Every step is 20–600 characters; the gate's own check enforces it.
 */
export function farmSteps(p: SnapshotProtocol): string[] {
  const gas = gasTier(p.chains[0]);
  const gas2 = p.chains.length > 1 ? gasTier(p.chains[1]) : gas;
  const secondChain = p.chains[1] ?? null;
  const jitter = 0.8 + slugHash(p.slug) * 0.5;
  const stake = Math.round((p.tvl_usd >= 500_000_000 ? 5000 : p.tvl_usd >= 50_000_000 ? 2500 : 1000) * jitter);
  const small = Math.round(stake / 2);
  const weeklyVolume = Math.round(stake * 2.2);
  const weeks = 6 + Math.floor(slugHash(`${p.slug}:w`) * 5);
  const name = p.name;
  const chainList = p.chains.slice(0, 3).join(', ') || 'its main chain';
  const branch = branchOf(p);

  // Steps 1–3: the category-shaped core of the plan.
  const core: Record<Branch, [string, string, string]> = {
    lending: [
      `Supply ${money(stake)} of collateral (ETH or a major stablecoin) to ${name} on ${gas.label} and keep the position open for ${weeks} weeks; budget about ${money(gas.action * 4)} in gas for the deposit and setup transactions.`,
      `Borrow 40–55% of the collateral value and re-supply it once to build a genuine borrow history, then repay to a health factor above 1.6; repeat the loop every 2 weeks, roughly ${money(gas.action * 3)} in gas per loop.`,
      `Use a second collateral type (a liquid-staking token or a different stablecoin) for at least one deposit of ${money(small)} so your history covers more than one asset; each extra deposit costs about ${money(gas.action)} in gas.`,
    ],
    dex: [
      `Trade on ${name} on ${gas.label} in real size: aim for ${money(weeklyVolume)} of swap volume per week for ${weeks} weeks, split into 3–4 sessions so the activity reads as use, not wash trading; expect about ${money(gas.swap)} in fees and gas per session.`,
      `Provide ${money(stake)} of liquidity to one of ${name}'s main pools and leave it in range for at least ${weeks} weeks; depth is the behaviour launch allocations most often reward after raw volume.`,
      `Use one advanced feature per week (a limit order, a cross-margin position or a routed multi-hop swap) so your history covers the product surface, not just the simplest swap; each costs under ${money(gas.swap)} to exercise.`,
    ],
    yield: [
      `Deposit ${money(stake)} into ${name}'s flagship vault on ${gas.label} and hold for ${weeks} weeks; the deposit and eventual withdrawal cost about ${money(gas.action * 2)} in gas, and the yield earned offsets part of the wait.`,
      `Rebalance once a month between two of ${name}'s strategies or vaults (about ${money(gas.action)} per move) so the history shows an active allocator, not a parked wallet that forgot its deposit.`,
      `Compare ${name}'s vaults against at least two other curators' before each rebalance and note the APY and fee difference; allocating on evidence, not habit, is the behaviour curator programs are built to reward.`,
    ],
    rwa: [
      `Mint ${money(stake)} of ${name}'s tokenised asset on ${gas.label} through primary issuance, not a secondary buy, and hold it for ${weeks} weeks; issuance and redemption cost about ${money(gas.action * 2)} in gas plus the issuer's spread.`,
      `Collect at least two yield or coupon distributions in the wallet that minted, leaving the principal untouched; distributions are the on-chain proof you held through the accrual period.`,
      `Test the redemption path once with a small slice (${money(small)}) before any snapshot so you know the exit works and its cost; a position you cannot exit is a position you cannot farm safely.`,
    ],
    basis: [
      `Open a delta-neutral position through ${name} on ${gas.label} with ${money(stake)} of capital (long spot, short the perpetual, or the reverse the desk quotes) and hold it for ${weeks} weeks to harvest funding; entry costs about ${money(gas.action)} in gas plus exchange fees.`,
      `Rebalance the hedge whenever the position drifts more than 5% from neutral, at least once a week; each rebalance costs about ${money(gas.action)} and keeps the funding capture, not the price move, as your return.`,
      `Track the funding rate ${name} pays every day for the first two weeks and log it; if the annualised rate falls below 3%, rotate the capital to another basis venue rather than paying to hold a dead trade.`,
    ],
    chain: [
      `Bridge ${money(stake)} onto ${name} and use it as your home base for ${weeks} weeks; the bridge and first transactions cost about ${money(gas.action * 2)} in gas on the destination side.`,
      `Use at least three native applications on ${name} — a DEX swap, a lending deposit and one more — with ${money(small)} each, so your address reads as a chain user, not a bridge-and-leave tourist.`,
      `Keep ${money(small)} of gas money and a working balance on ${name} for the full ${weeks} weeks instead of round-tripping to your origin chain; dwell time is the anti-sybil signal chain points programs check first.`,
    ],
    staking: [
      `Stake ${money(stake)} through ${name} on ${gas.label} and hold the receipt token for at least ${weeks} weeks without selling; budget ${money(gas.action * 2)} for the stake and claim transactions.`,
      `Claim and re-stake rewards every week (about ${money(gas.action)} in gas per claim) so your compounded balance and claim history both grow; programs snapshot staker tenure as well as size.`,
      `Split the stake across two deposit dates at least 3 weeks apart and two of ${name}'s validators or operators if it offers them; multiple aged positions read as conviction, not a one-off snapshot grab.`,
    ],
    farm: [
      `Deposit ${money(stake)} into ${name}'s highest-TVL farm on ${gas.label} and hold the LP position for ${weeks} weeks; entry and exit cost about ${money(gas.action * 2)} in gas, and the farm's emissions offset part of the wait.`,
      `Harvest rewards weekly and re-deposit at least half back into the same farm (about ${money(gas.action)} per harvest) so the position compounds; weekly harvests are the cadence most farm points systems count.`,
      `Keep the position's impermanent-loss exposure under 10% by favouring stable-pegged pairs for at least half the ${money(stake)}; a farm plan that bleeds its principal to volatility is not a plan.`,
    ],
    bridge: [
      `Bridge ${money(small)} through ${name} between two of its supported chains (${chainList}) once a week for ${weeks} weeks, alternating direction; each crossing costs about ${money(gas.swap)} in fees plus source-chain gas.`,
      `Vary the routes: cover at least three different chain pairs and two asset types (a stablecoin and a native asset) across the ${weeks} weeks, so the history shows a real user of the network, not one repeated path.`,
      `Keep a small balance (${money(Math.round(stake / 10))}) parked on the destination chain for 7+ days after each bridge instead of round-tripping instantly; dwell time is a common anti-sybil signal bridge points programs check.`,
    ],
    generic: [
      `Use ${name}'s core product on ${gas.label} at least twice a week for ${weeks} weeks with ${money(stake)} of working capital; keep each session a real transaction (about ${money(gas.action)} in gas), because cadence over time is what pre-launch points systems measure.`,
      `Cover ${name}'s full feature surface across ${chainList}: try each main action it offers at least twice during the ${weeks} weeks, so your history is indistinguishable from an organic power user.`,
      `Hold any position, balance or token ${name} issues for users for the full ${weeks} weeks rather than exiting after each use; holding through snapshots is the cheapest eligibility signal there is.`,
    ],
  };
  const [s1, s2, s3] = core[branch];

  // Step 4: a second chain when the protocol reaches one, depth when it does not.
  const s4 =
    secondChain !== null
      ? `Repeat your core ${name} action once on ${secondChain} (about ${money(gas2.action)} in gas there) so your history spans two chains; multi-chain users are the distribution a launch wants most.`
      : `Deepen the position on ${gas.label} with a second deposit of ${money(small)} after 3 weeks, so the history shows two aged entries rather than one lump sum.`;

  // Steps 5–7: holding discipline, the budget, and the pre-snapshot checklist.
  const totalGas = gas.action * 10 + gas.swap * 4;
  const s5 = `Stay deposited through month-end snapshots: ${name} programs typically weight time-weighted balance, so a steady ${money(stake)} for ${weeks} weeks beats a larger deposit that leaves before the snapshot.`;
  const s6 = `Run the plan from one wallet you control end-to-end and keep ${money(Math.round(stake * 0.2))} of gas money aside on ${gas.label}; total expected gas is about ${money(totalGas)} over the whole plan, plus spreads, and the main risk is time: ${weeks} weeks of small, regular activity.`;
  const s7 = `Before any announced snapshot or points deadline, stop opening new positions on ${name} and screenshot your balances and history; if a launch comes, claims are usually verified against exactly that record.`;
  return [s1, s2, s3, s4, s5, s6, s7];
}

/** Build the ranked board and the richer radar rows the dashboard renders. */
export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: Radar } {
  const multiples = learnMultiples(snapshot);
  const watch = new Set(snapshot.watchlist);
  const scored: RadarRow[] = [];
  let trading = 0;
  let excluded = 0;
  for (const p of snapshot.protocols) {
    if (!recordsNoToken(p)) {
      trading++;
      continue;
    }
    if (p.tvl_usd <= 0) continue;
    // The watchlist is the floor: every watchlist protocol is on the board
    // even when the inclusion rule would leave it out. Beyond it, the board
    // applies the watchlist's hygiene before it ranks.
    if (!watch.has(p.slug) && !boardEligible(p)) {
      excluded++;
      continue;
    }
    const v = impliedValue(p, snapshot.as_of, multiples);
    scored.push({
      slug: p.slug,
      name: p.name,
      rank: 0,
      implied_value_usd: v.implied,
      farm_steps: [],
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      change_7d: p.change_7d,
      multiple: v.multiple,
      multiple_samples: v.samples,
      implied_per_tvl: v.implied / p.tvl_usd,
      age_days: v.age,
      watchlist: watch.has(p.slug),
      versioned: isVersioned(p),
      change_prior: v.changePrior,
      age_prior: v.agePrior,
      score_parts: v.parts,
    });
  }
  // Rank by implied value; the slug breaks ties so the order is deterministic.
  scored.sort((a, b) => b.implied_value_usd - a.implied_value_usd || a.slug.localeCompare(b.slug));
  // Ranks 1..N, value never rising with rank, by construction.
  scored.forEach((row, i) => {
    row.rank = i + 1;
  });
  const bySlug = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  for (const row of scored) row.farm_steps = farmSteps(bySlug.get(row.slug)!);

  const categoryMultiples: Record<string, CategoryMultiple> = {};
  for (const [k, v] of [...multiples.byCategory.entries()].sort()) {
    categoryMultiples[k] = { multiple: Math.round(v.multiple * 1000) / 1000, samples: v.samples, raw_median: Math.round(v.raw_median * 1000) / 1000 };
  }
  const radar: Radar = {
    model_version: MODEL_VERSION,
    as_of: snapshot.as_of,
    floor_usd: snapshot.floor_usd,
    total_protocols: snapshot.protocols.length,
    pre_token: scored.length + excluded,
    trading,
    excluded,
    board_size: scored.length,
    global_multiple: Math.round(multiples.global * 1000) / 1000,
    category_multiples: categoryMultiples,
    rows: scored,
  };
  const board: BoardRow[] = scored.map((r) => ({
    slug: r.slug,
    name: r.name,
    rank: r.rank,
    implied_value_usd: r.implied_value_usd,
    farm_steps: r.farm_steps,
  }));
  return { board, radar };
}

/** The gate's board checks, restated so the program refuses a bad board itself. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `board holds ${board.length} rows, outside 100..4000`;
  const slugs = new Set(snapshot.protocols.map((p) => p.slug));
  const seen = new Set<string>();
  let prev = Number.POSITIVE_INFINITY;
  for (let i = 0; i < board.length; i++) {
    const row = board[i]!;
    if (!slugs.has(row.slug)) return `row ${i + 1} names an invented slug: ${row.slug}`;
    if (seen.has(row.slug)) return `slug appears twice: ${row.slug}`;
    seen.add(row.slug);
    if (row.rank !== i + 1) return `row ${i + 1} carries rank ${row.rank}`;
    if (!Number.isInteger(row.implied_value_usd) || row.implied_value_usd <= 0) return `row ${row.slug} has a bad implied value`;
    if (row.implied_value_usd > prev) return `implied value rises at rank ${row.rank}`;
    prev = row.implied_value_usd;
    if (row.farm_steps.length < 3 || row.farm_steps.length > 12) return `row ${row.slug} has ${row.farm_steps.length} farm steps`;
    for (const s of row.farm_steps) {
      const len = s.trim().length;
      if (len < 20 || len > 600) return `row ${row.slug} has a farm step of ${len} characters`;
    }
  }
  for (const slug of snapshot.watchlist) {
    if (!seen.has(slug)) return `watchlist protocol missing from the board: ${slug}`;
  }
  if (new Set(board.map((r) => r.implied_value_usd)).size < 2) return 'every implied value is the same';
  return null;
}

/** The dashboard's data file: window.RADAR, written beside the copied page. */
export function dataScript(radar: Radar): string {
  return `window.RADAR = ${JSON.stringify(radar)};\n`;
}
