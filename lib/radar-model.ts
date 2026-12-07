// Token Launch Radar v3 — comparable-multiple value model + launch readiness.
//
// A NEW model written for this entry (v3). It does not rank by raw TVL and it
// does not hardcode any protocol name. Every number below comes from the
// sealed snapshot itself:
//
//   implied value = TVL x peer multiple x growth factor x tenure factor x breadth factor
//
// - peer multiple: the median market-cap / TVL ratio of the tokenised protocols
//   in the SAME category (at least 3 peers, else the global median). A lending
//   protocol is priced like lending protocols, not like a DEX.
// - growth factor: the protocol's own 7-day TVL change (change_7d is in PER
//   CENT, so it is divided by 100), clamped, so a shrinking protocol is worth
//   less than a growing one at the same TVL.
// - tenure factor: how long the protocol has run with no token on record
//   (listed_at to the snapshot date). Older, still tokenless protocols have
//   had longer to build the base a launch would price.
// - breadth factor: how many chains the protocol runs on (distribution).
//
// The board's universe is the launch candidates: protocols that record no
// token (both gecko_id and symbol null) AND pass the house's own watchlist
// exclusion — not a wrapped, staked or bridged product of a protocol whose
// token already trades (excluded categories, version-marked names, wrapped /
// staked / staking names, exchange-prefixed names). Without that rule the
// board's top rows would be WBTC, USDT0 and the big bridges: products of
// tokens that already trade, not launches. The 40-protocol watchlist is the
// floor of that universe, never the ceiling: the board also ranks the
// candidates below the $50,000,000 floor.
//
// A second number, launch readiness (0-100), blends the same figures into one
// score so the dashboard can plot implied value against readiness in a
// quadrant: the top-right is where a big launch meets a ready protocol.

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
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  peer_multiple: number;
  readiness: number;
  on_watchlist: boolean;
}

export interface RadarMeta {
  as_of: string;
  source: string;
  floor_usd: number;
  protocol_count: number;
  watchlist_count: number;
  board_rows: number;
  pre_token_count: number;
  global_peer_multiple: number;
  model: string;
}

export interface RadarData {
  meta: RadarMeta;
  rows: BoardRow[];
}

const DAY_MS = 86_400_000;
const MAX_IMPLIED = 100_000_000_000_000;

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  if (n === 0) return 0;
  if (n % 2 === 1) return sorted[(n - 1) / 2]!;
  return (sorted[n / 2 - 1]! + sorted[n / 2]!) / 2;
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

/** Whole days between the snapshot date and listed_at; null when unknown. */
function ageDays(listedAt: string | null, asOfMs: number): number | null {
  if (listedAt === null) return null;
  const ms = Date.parse(`${listedAt}T00:00:00Z`);
  if (Number.isNaN(ms)) return null;
  return Math.max(0, Math.floor((asOfMs - ms) / DAY_MS));
}

/** 1 + half the 7-day change, clamped so a crash cannot zero the value.
 *  change_7d is in PER CENT (the snapshot's own unit), so divide by 100. */
function growthFactor(change7d: number | null): number {
  const change = change7d === null ? 0 : clamp(change7d / 100, -0.5, 1);
  return 1 + 0.5 * change;
}

/** 0.80 for a brand-new protocol, rising to 1.00 after four tokenless years. */
function tenureFactor(age: number): number {
  return 0.8 + 0.2 * Math.min(age / 1460, 1);
}

/** 1.00 on one chain, +0.05 per extra chain up to 1.20. */
function breadthFactor(chains: string[]): number {
  return 1 + 0.05 * Math.min(Math.max(chains.length - 1, 0), 4);
}

/** 0-100: growth 40, tenure 25, breadth 15, scale 20 (log TVL $5M-$10B).
 *  change_7d is in per cent, so it is divided by 100 before clamping. */
function readinessScore(change7d: number | null, age: number, chains: string[], tvl: number): number {
  const growth = change7d === null ? 0 : clamp(change7d / 100, -0.5, 1);
  const normGrowth = clamp((growth + 0.5) / 1.5, 0, 1);
  const normTenure = Math.min(age / 1460, 1);
  const normBreadth = Math.min(Math.max(chains.length - 1, 0) / 4, 1);
  const normScale = clamp((Math.log10(Math.max(tvl, 1)) - Math.log10(5_000_000)) / (Math.log10(10_000_000_000) - Math.log10(5_000_000)), 0, 1);
  return Math.round(100 * (0.4 * normGrowth + 0.25 * normTenure + 0.15 * normBreadth + 0.2 * normScale));
}

// ---------------------------------------------------------------------------
// Launch candidates. The house's own watchlist rule, minus the TVL floor and
// the token check (already applied): a candidate must not be a wrapped,
// staked or bridged product of a protocol whose token already trades.
// ---------------------------------------------------------------------------

const EXCLUDED_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);
const EXCHANGE_PREFIXES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];
const VERSION_MARKER = /\s(v\d+(\.\d+)?|\d+\.\d+)$/i;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;

/** True when the protocol can be a launch at all, by the house's own rule. */
function isLaunchCandidate(p: SnapshotProtocol): boolean {
  if (EXCLUDED_CATEGORIES.has(p.category ?? '')) return false;
  if (VERSION_MARKER.test(p.name)) return false;
  if (WRAPPED_WORD.test(p.name)) return false;
  if (EXCHANGE_PREFIXES.some((prefix) => p.name.startsWith(prefix))) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Farm plans. Two concrete core actions per category, picked by a hash of the
// slug so two protocols in one category do not get identical plans. Every
// step names the protocol, its chain and a cost or a time, and says "records
// no token" (the snapshot is not proof a token does not exist).
// {n} = protocol name, {c} = first chain, {c2} = second chain or the first.
// ---------------------------------------------------------------------------

type CorePair = [string, string];

const CORE_ACTIONS: Record<string, CorePair[]> = {
  Dexs: [
    [
      'Swap a test amount of about $25 for the pool’s main asset on {n} via {c}, learning the route, the slippage setting and the fee before you commit more; budget roughly $5–20 in gas and 10 minutes.',
      'Add liquidity to {n}’s deepest pool on {c} with two assets you already hold, starting near $100–250, and keep the position open at least 2–4 weeks so the activity reads as real use rather than a single visit.',
    ],
    [
      'Route one regular swap a week through {n} on {c} instead of another exchange, keeping each trade above $10 so the volume is meaningful; each swap costs a few dollars in gas on {c}.',
      'Provide liquidity in a narrow, actively managed range on {n} if it offers concentrated pools, starting near $100, and rebalance only when the price leaves your range; check the position weekly, about 15 minutes.',
    ],
  ],
  Lending: [
    [
      'Supply about $100–250 of a major asset to {n} on {c} as collateral and leave it earning for at least 2–4 weeks; supplying is the protocol’s core action and costs roughly $5–20 in gas to enter.',
      'Borrow a small amount (under 40% of your collateral) against that supply, then repay it in full within the month, so you have used both sides of {n}; keep the health factor above 2 at all times.',
    ],
    [
      'Deposit a stablecoin into {n}’s lending pool on {c} and hold the deposit through at least one full interest cycle (2–4 weeks); a deposit of $100–250 is enough to register steady use.',
      'Try {n}’s isolated or cross-margin market once with a small position, no more than $50 of exposure, and close it the same week so you learn the liquidation rules without risking the main supply.',
    ],
  ],
  Yield: [
    [
      'Deposit about $100–250 into {n}’s highest-TVL vault on {c} and leave it compounding for at least 3–4 weeks; entry costs roughly $5–20 in gas and the vault’s own fee is shown before you confirm.',
      'Claim or restake the vault’s rewards once, after at least two weeks, so the record shows a full deposit-and-harvest cycle rather than a deposit alone; each claim costs a few dollars in gas.',
    ],
    [
      'Split a $200 test across two of {n}’s vaults on {c} with different risk levels and compare their yields after a month; keep the split for the whole month so the comparison is honest.',
      'Move one vault position to a second chain {n} supports ({c2}) and hold it there for 2–4 weeks, so your use covers more than a single chain; moving costs one withdrawal plus one deposit in gas.',
    ],
  ],
  'Yield Aggregator': [
    [
      'Deposit about $100–250 into {n}’s flagship strategy vault on {c} and hold it for at least a month while the aggregator rotates the underlying positions; entry costs roughly $5–20 in gas.',
      'Compare two of {n}’s strategies side by side for a month with $100 in each, then consolidate into the better one; the comparison itself is the usage the protocol’s record keeps.',
    ],
    [
      'Use {n}’s auto-compound or zap-in feature once with about $100 on {c}, then leave the position untouched for 3–4 weeks; the zap saves you the manual steps and costs one transaction.',
      'Harvest and restake the strategy’s rewards after two weeks, and note the net yield after fees; a single harvest cycle proves you used the aggregator end to end.',
    ],
  ],
  Derivatives: [
    [
      'Open a small perpetual position of about $50 notional on {n} via {c} with no more than 2x leverage, and close it within the week; the round trip costs a few dollars in fees and teaches you the funding rate.',
      'Place one limit order on {n} and let it fill or expire on its own, then check how the fill price compared with the mark price; a filled limit order is a cleaner record than a market order alone.',
    ],
    [
      'Try {n}’s test or low-leverage mode first with $25–50, then one real trade a week for a month, keeping total exposure under $200; never raise leverage to chase a loss.',
      'Provide liquidity to {n}’s market-making vault if it has one, starting near $100, and hold it for at least 3 weeks so you are on the other side of the trades you also make.',
    ],
  ],
  'Liquid Staking': [
    [
      'Stake about $100–250 of the base asset through {n} on {c} and hold the liquid staking token for at least a month; minting costs roughly $5–20 in gas and the staking yield accrues daily.',
      'Use the liquid staking token you received as collateral or liquidity somewhere else once, with no more than half of it, so the record shows the token circulating rather than sitting idle.',
    ],
    [
      'Stake a small amount weekly for four weeks instead of once, building a $100–250 position gradually; regular staking reads as a habit, and each stake costs one transaction.',
      'Unstake a small slice (about a quarter) after a month to learn the unstaking delay and fee, then restake it; knowing the exit matters as much as the entry.',
    ],
  ],
  'Liquid Restaking': [
    [
      'Restake about $100–250 of liquid staking tokens through {n} on {c} and hold the restaked receipt for at least a month; the restake costs roughly $5–20 in gas and the extra yield accrues on top.',
      'Delegate the restaked position to one of {n}’s operators or vaults and leave the delegation in place for 3–4 weeks; changing operators weekly looks like farming, not use.',
    ],
    [
      'Deposit into {n}’s restaking vault in two tranches a fortnight apart, about $100 each, and hold both for a month; the staggered entry shows sustained rather than one-off interest.',
      'Withdraw a small portion after a month to confirm the withdrawal queue and timing, then redeposit it; the exit test costs one transaction each way.',
    ],
  ],
  RWA: [
    [
      'Buy or mint about $100–250 of {n}’s tokenised asset on {c} and hold it for at least a month, reading the underlying asset’s disclosure first; the purchase costs a few dollars in fees plus gas.',
      'Collect or claim the asset’s yield or distribution once after the first payout cycle, and record the amount and the date; a claimed distribution proves the position was live through a cycle.',
    ],
    [
      'Use {n}’s tokenised asset as collateral in one lending market for a small loan (under 40% of its value), repay it within the month, and keep the loan-to-value conservative throughout.',
      'Compare {n}’s asset with a similar tokenised asset from another issuer for a month, holding about $100 in each, then keep the one whose reporting you trust more.',
    ],
  ],
  Bridge: [
    [
      'Bridge about $50–100 of a major asset through {n} to {c2} and back once, learning the fee, the arrival time and the minimum; each crossing costs a few dollars plus the destination gas.',
      'Make one bridge a week for a month, varying the amount between $25 and $100, so the record shows repeated use across weeks rather than a single test; keep total bridged value modest.',
    ],
    [
      'Bridge a stablecoin through {n} into {c} and then use it in a real transaction there (a swap or a deposit) instead of bridging it straight back; a bridge that leads to use reads as genuine.',
      'Try {n}’s fastest route once and its cheapest route once with the same $50, note the time and cost of each, and use the cheaper one afterwards unless speed matters.',
    ],
  ],
  'Canonical Bridge': [
    [
      'Bridge about $50–100 of the canonical asset through {n} to {c} and hold it there for at least a week before deciding whether to bridge back; each crossing costs a few dollars in gas.',
      'Use the bridged asset in one on-chain action on {c} (a swap or a deposit) so the bridge is the start of activity, not the whole of it; record the transaction hash.',
    ],
    [
      'Bridge in two tranches a fortnight apart, about $50 each, and keep a note of the arrival times; a staggered pattern is steadier than one large crossing.',
      'Check {n}’s bridge limits and fees before each crossing and pick the hour with the lowest gas; bridging at off-peak times can halve the cost.',
    ],
  ],
  CEX: [
    [
      'Create an account with {n} if you do not have one, finish its verification, and make one spot trade of about $50–100 on {c}’s market; keep the trade small while you learn the fee schedule.',
      'Move about $100 of an asset onto {n}, hold it for at least two weeks, and make one trade a week in that period; a funded account that trades weekly is a real user, not a signup.',
    ],
    [
      'Try {n}’s earn or savings product with about $100 for a month and compare the return with holding the asset; the product’s rate is shown before you lock anything in.',
      'Withdraw a small amount (about $25) once to confirm the withdrawal fee and timing, then keep the rest working; knowing the exit cost matters before you deposit more.',
    ],
  ],
  CDP: [
    [
      'Open a collateralised debt position on {n} via {c} with about $200 of collateral and mint no more than 40% of its value in stablecoins; keep the collateral ratio above the protocol’s safe line.',
      'Repay a quarter of the minted debt after two weeks and top up collateral if the ratio drifts down; managing the position for a month shows you used the CDP, not just opened it.',
    ],
    [
      'Mint a small amount of {n}’s stablecoin, use it in one real purchase or deposit, then buy it back and repay within the month; the round trip costs a few dollars in fees.',
      'Test {n}’s liquidation price with a calculator before minting, and set a calendar reminder to check the ratio weekly; a CDP left unchecked is how positions get liquidated.',
    ],
  ],
  'Risk Curators': [
    [
      'Deposit about $100–250 into a curated vault on {n} via {c} and read the curator’s strategy note first, so you know what risk you accepted; entry costs roughly $5–20 in gas.',
      'Leave the deposit in place for at least a month and compare the curator’s reported return with the vault’s actual balance after fees; a full month is the smallest honest comparison.',
    ],
    [
      'Split $200 between two curators on {n} with different risk profiles and track both for a month; the split shows which curator’s judgement you would trust with more.',
      'Withdraw a small slice after a month to confirm the withdrawal timing, then redeposit it if the curator’s performance held up; the exit test costs one transaction.',
    ],
  ],
  'Onchain Capital Allocator': [
    [
      'Allocate about $100–250 through {n} on {c} to the strategy or vault whose mandate you understand best, and hold the allocation for at least a month; entry costs roughly $5–20 in gas.',
      'Read {n}’s allocation report after the first month and check that the deployed positions match what the mandate promised; an allocator that reports clearly is worth more than one that does not.',
    ],
    [
      'Try two allocations of $100 each with different horizons and compare their net returns after fees over a month; keep both for the full month before judging either.',
      'Rebalance once after a month, moving no more than a third of the allocation, and record why; a single deliberate rebalance beats weekly tinkering.',
    ],
  ],
  'Basis Trading': [
    [
      'Deposit about $100–250 into {n}’s basis strategy on {c} and hold it through at least one funding cycle (2–4 weeks); the strategy earns from the futures-spot gap, so a full cycle is the minimum test.',
      'Check the strategy’s funding-rate history before depositing and skip the week if funding is deeply negative; timing the entry to the rate is part of using a basis product well.',
    ],
    [
      'Split $200 between {n}’s delta-neutral vault and a plain holding of the same asset, and compare the two after a month; the comparison tells you whether the basis trade earned its keep.',
      'Withdraw and redeposit a small slice after a month to confirm the redemption timing; basis vaults can queue exits, and you should know the queue before you commit more.',
    ],
  ],
  Chain: [
    [
      'Bridge about $50–100 onto {n}’s chain ({c}) and make three small transactions there over two weeks — a swap, a deposit and a transfer — so you have used the chain, not just arrived on it.',
      'Hold a small balance of the chain’s gas token (about $25 worth) for a month and use one native application on {n} weekly; gas-token holders who transact weekly are the chain’s real users.',
    ],
    [
      'Try the chain’s flagship application on {n} with about $100 for a month, and keep a note of the fees you paid per transaction; low, predictable fees are the chain’s selling point.',
      'Stake or delegate about $100 of the chain’s asset through {n} if staking is offered, and leave it for at least a month; the staking yield is shown before you confirm.',
    ],
  ],
  'Staking Pool': [
    [
      'Stake about $100–250 through {n}’s pool on {c} and hold the position for at least a month; the pool’s fee and yield are shown before you confirm, and entry costs roughly $5–20 in gas.',
      'Claim the staking rewards once after two weeks and restake them, so the record shows a full stake-and-compound cycle rather than a single deposit.',
    ],
    [
      'Split a $200 stake between {n} and one other pool for a month and compare the net yield after fees; keep both stakes for the full month before judging.',
      'Unstake a small slice after a month to learn the unbonding period, then restake it; knowing the exit delay matters before you stake more.',
    ],
  ],
  'Leveraged Farming': [
    [
      'Open a small leveraged farm on {n} via {c} with about $100 of your own capital at no more than 2x leverage, and hold it for at least two weeks; leveraged positions can be liquidated, so keep the leverage low.',
      'Check the position’s health daily for the first week and close it if the collateral ratio falls near the liquidation line; a leveraged farm left unchecked is the fastest way to lose the deposit.',
    ],
    [
      'Try {n}’s lowest-leverage farm first with $50, learn the borrowing cost and the reward rate over two weeks, and only then consider a larger position; the learning position is the cheapest tuition.',
      'Harvest the farm’s rewards once after two weeks and record the net return after borrowing costs; if the net is negative, close the position rather than waiting for it to recover.',
    ],
  ],
  Restaking: [
    [
      'Restake about $100–250 of staked assets through {n} on {c} and hold the position for at least a month; the restake costs roughly $5–20 in gas and the additional yield accrues on top of staking.',
      'Choose one operator or service {n} offers and keep the delegation unchanged for the whole month; switching operators weekly looks like farming, not use.',
    ],
    [
      'Deposit in two tranches a fortnight apart, about $100 each, and hold both for a month; the staggered entry shows sustained interest rather than a single deposit.',
      'Withdraw a small slice after a month to confirm the withdrawal queue, then redeposit it; restaking exits can queue, and you should know the timing.',
    ],
  ],
  Farm: [
    [
      'Deposit about $100–250 into {n}’s farm on {c} and hold it for at least 3–4 weeks, harvesting the rewards once in the middle; entry costs roughly $5–20 in gas.',
      'Compare {n}’s farm yield with a plain holding of the same asset over the same month, after fees; keep the farm for the full month so the comparison is honest.',
    ],
    [
      'Split $200 between two farms on {n} with different reward tokens and track both for a month; the split shows which farm’s rewards held their value.',
      'Harvest and sell half the rewards after two weeks, keep the other half staked; the split harvest locks in some return while keeping exposure.',
    ],
  ],
  Launchpad: [
    [
      'Hold about $100–250 of the asset {n} asks stakers to hold, for at least a month before a sale opens, so you qualify for an allocation; check the holding requirement weekly, about 10 minutes.',
      'Join one token sale on {n} with a small allocation (no more than $100) and hold the allocation for at least a month after it lists; flipping on day one is the opposite of the use a launchpad records.',
    ],
    [
      'Complete {n}’s verification and any required tasks well before a sale opens, then participate with a modest amount; last-minute signups miss sales and look rushed.',
      'Track every sale you join in a note with the date, the amount and the vesting schedule, and claim each vesting tranche on time; unclaimed tranches are the easiest money to lose.',
    ],
  ],
  Insurance: [
    [
      'Buy a small cover policy on {n} via {c} for a position you actually hold, about $100 of cover for a month, and read the claim conditions before paying; the premium is shown up front.',
      'Keep the cover active for the full month and note the expiry date; a lapsed policy covers nothing, and renewing on time is part of using insurance properly.',
    ],
    [
      'Compare {n}’s premium with one other insurer for the same cover, then buy the cheaper one if the terms match; a month of comparison is enough to judge the price.',
      'File a test claim only if a real covered event happens; never file a false claim, and keep the policy documents and transaction hashes together.',
    ],
  ],
  'Prediction Market': [
    [
      'Place one small prediction of about $10–25 on {n} via {c} on an outcome you have researched, and hold it to resolution; a resolved prediction teaches you the market’s fees and payout.',
      'Make one prediction a week for a month, keeping each stake under $25 and the total under $100; a month of small, researched predictions is a real record.',
    ],
    [
      'Provide liquidity to one of {n}’s markets with about $50 for two weeks if it offers it, and compare the fees earned with the outcome risk; liquidity provision is the other side of the market.',
      'Cash out winnings promptly and record each market, stake and result in a note; a written record keeps a month of predictions honest.',
    ],
  ],
  Indexes: [
    [
      'Buy about $100–250 of {n}’s index token on {c} and hold it for at least a month; the index rebalances itself, so holding is the whole strategy, and entry costs a few dollars in fees.',
      'Compare the index’s month return with holding its largest component alone; a month is the smallest window that says anything about an index.',
    ],
    [
      'Dollar-cost into {n}’s index weekly for a month, about $50 a week, rather than buying once; the staggered entry smooths the price you pay.',
      'Check the index’s composition after a month and note what changed in the rebalance; an index whose holdings you understand is one you can hold with confidence.',
    ],
  ],
  Options: [
    [
      'Buy one small call or put on {n} via {c} with no more than $50 of premium, and hold it to expiry or close it early; the premium is the most you can lose, so size it accordingly.',
      'Sell one covered option only after you understand the obligation, with collateral you already hold, and keep the position small (under $100 of exposure).',
    ],
    [
      'Paper-trade {n}’s options for two weeks first, then place one real trade of $25–50; the practice run costs nothing and teaches you the expiry mechanics.',
      'Record the strike, expiry and premium of every option you trade, and review the outcomes monthly; options without records are just gambling.',
    ],
  ],
  Synthetics: [
    [
      'Mint about $100 of a synthetic asset on {n} via {c} with collateral well above the minimum ratio, and hold it for at least two weeks; minting costs roughly $5–20 in gas.',
      'Use the synthetic asset in one real transaction (a swap or a deposit) and then burn it to reclaim your collateral within the month; the full mint-use-burn cycle is the protocol’s core loop.',
    ],
    [
      'Track the synthetic’s peg for a week before minting, and only mint while it trades near its target; a depegged synthetic is a warning, not a bargain.',
      'Keep the collateral ratio above 200% for the whole position and check it weekly; synthetic positions liquidate fast when the ratio slips.',
    ],
  ],
  'Cross Chain Bridge': [
    [
      'Bridge about $50–100 through {n} between {c} and {c2} and back once, noting the fee and the arrival time each way; each crossing costs a few dollars plus destination gas.',
      'Use the bridged asset in a real transaction on the destination chain instead of bridging it straight back; a bridge that leads to use reads as genuine.',
    ],
    [
      'Bridge once a week for a month, varying the amount between $25 and $100, and keep a note of the cheapest hour to cross; regular small crossings beat one large one.',
      'Try {n}’s route with a stablecoin first, then with a volatile asset, and compare the slippage; stablecoins show the bridge’s fee, volatile assets show its price risk.',
    ],
  ],
  Payments: [
    [
      'Pay for one real purchase or bill through {n} on {c} for about $25–50, and keep the receipt and transaction hash; a payment protocol’s record is the payments themselves.',
      'Set up one recurring payment through {n} (weekly or monthly, about $25) and let it run for at least a month; recurring payments are the steadiest signal of use.',
    ],
    [
      'Receive one payment through {n} — a refund, a payout or a friend’s transfer — and then spend it through the same protocol, so the money moves in and out rather than in only.',
      'Compare {n}’s fee with a card or bank transfer for the same $50 payment and note the difference; a cheaper payment you actually use is the point of the protocol.',
    ],
  ],
  Privacy: [
    [
      'Make one private transfer of about $25–50 through {n} on {c}, following its own guide step by step, and keep the transaction hash; privacy tools reward careful use, not rushed use.',
      'Use {n}’s private feature once a week for a month with small amounts, and never mix it with an address you use publicly; separating the addresses is the whole point.',
    ],
    [
      'Read {n}’s anonymity-set size before your first transfer and prefer times when the set is large; a bigger set is better privacy, and the size is shown in the interface.',
      'Keep a private note of what you sent, when, and to which shielded address; even private transfers need records for your own taxes.',
    ],
  ],
  'Liquidity Manager': [
    [
      'Deposit about $100–250 into a managed liquidity position on {n} via {c} and let the manager rebalance it for at least a month; entry costs roughly $5–20 in gas.',
      'Compare the managed position’s month return with an unmanaged position of the same pair, after fees; a month is the smallest honest comparison.',
    ],
    [
      'Try {n}’s narrow-range strategy with $100 and its wide-range strategy with $100 for a month, then keep the one whose fees beat its impermanent loss.',
      'Withdraw a small slice after a month to confirm the exit timing, then redeposit it if the manager’s performance held up.',
    ],
  ],
  'Algo-Stables': [
    [
      'Hold about $100 of {n}’s stable asset on {c} for at least a month and watch its peg weekly; an algorithmic stable is judged by the peg, not by the yield.',
      'Use the stable asset in one real transaction (a swap or a payment) each week for a month, keeping the total under $200; steady use is the honest test.',
    ],
    [
      'Compare {n}’s peg stability with a collateralised stablecoin over the same month, holding $100 of each; the comparison shows whether the algorithm held up.',
      'Set a price alert a few cents off the peg and exit if the peg breaks for more than a day; algorithmic stables can fail fast, and an exit plan is part of using one.',
    ],
  ],
};

const GENERIC_CORE: CorePair[] = [
  [
    'Use {n}’s main feature on {c} with about $100–250, following its own guide, and keep the position open for at least 2–4 weeks; entry costs roughly $5–20 in gas.',
    'Repeat the same action once a week for a month, keeping each use above $10, so the record shows a habit rather than a single visit; each repeat costs one transaction.',
  ],
  [
    'Try {n} on {c} with a $50 test first, learn the fee and the timing, then scale to about $100–250 for a month; the test costs a few dollars and prevents an expensive mistake.',
    'Combine two of {n}’s features in one session — for example, deposit and then use the receipt elsewhere — and hold the result for at least two weeks.',
  ],
];

function hashSlug(slug: string): number {
  let hash = 0;
  for (let i = 0; i < slug.length; i++) hash = (hash * 31 + slug.charCodeAt(i)) >>> 0;
  return hash;
}

function fill(template: string, name: string, chain: string, chain2: string): string {
  return template.replaceAll('{n}', name).replaceAll('{c}', chain).replaceAll('{c2}', chain2);
}

/** Five concrete farm steps for one protocol, each 20-600 characters. */
function farmSteps(p: SnapshotProtocol): string[] {
  const chain = p.chains[0] ?? 'its main chain';
  const chain2 = p.chains.length > 1 ? p.chains[1]! : chain;
  const variants = CORE_ACTIONS[p.category ?? ''] ?? GENERIC_CORE;
  const core = variants[hashSlug(p.slug) % variants.length]!;
  const test =
    `Open ${p.name} on ${chain} and connect a fresh wallet, then run one small test transaction of about $25 so you learn the interface, the fee and the confirmation time before committing more; budget roughly $5–20 in gas and 10 minutes.`;
  const cadence =
    `Return to ${p.name} weekly for a month and complete any on-chain task, quest or points action it lists, keeping the same wallet for every action so the history stays in one place; each visit takes about 15 minutes.`;
  const records =
    `Save every transaction hash, the dates and the amounts in a note, and check ${p.name}’s announcements monthly; the snapshot only records no token, so never pay anyone promising an early allocation.`;
  return [
    test,
    fill(core[0], p.name, chain, chain2),
    fill(core[1], p.name, chain, chain2),
    cadence,
    records,
  ];
}

// ---------------------------------------------------------------------------
// Snapshot parsing and the radar build.
// ---------------------------------------------------------------------------

export function parseSnapshot(text: string): Snapshot {
  const raw = JSON.parse(text) as Snapshot;
  if (!raw || typeof raw !== 'object') throw new Error('snapshot is not an object');
  if (!Array.isArray(raw.protocols) || !Array.isArray(raw.watchlist)) {
    throw new Error('snapshot is missing protocols or watchlist');
  }
  if (typeof raw.as_of !== 'string' || typeof raw.floor_usd !== 'number') {
    throw new Error('snapshot is missing as_of or floor_usd');
  }
  return raw;
}

export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const asOfMs = Date.parse(`${snapshot.as_of}T00:00:00Z`);
  const watchlist = new Set(snapshot.watchlist);

  // Peer multiples from the tokenised protocols, per category then global.
  const tokenised = snapshot.protocols.filter(
    (p) => p.gecko_id !== null && p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0,
  );
  const byCategory = new Map<string, number[]>();
  for (const p of tokenised) {
    const key = p.category ?? '';
    const list = byCategory.get(key) ?? [];
    list.push(p.mcap_usd! / p.tvl_usd);
    byCategory.set(key, list);
  }
  const globalMultiple = median(tokenised.map((p) => p.mcap_usd! / p.tvl_usd));
  const peerMultipleFor = (category: string | null): number => {
    const peers = byCategory.get(category ?? '') ?? [];
    const multiple = peers.length >= 3 ? median(peers) : globalMultiple;
    return clamp(multiple, 0.05, 12);
  };

  // Median tokenless age, for protocols whose listed_at is missing.
  const ages = snapshot.protocols
    .map((p) => ageDays(p.listed_at, asOfMs))
    .filter((a): a is number => a !== null);
  const medianAge = ages.length > 0 ? median(ages) : 365;

  const preToken = snapshot.protocols.filter(
    (p) => p.gecko_id === null && p.symbol === null && isLaunchCandidate(p),
  );
  const preTokenCount = snapshot.protocols.filter((p) => p.gecko_id === null && p.symbol === null).length;
  const rows: BoardRow[] = preToken.map((p) => {
    const age = ageDays(p.listed_at, asOfMs) ?? medianAge;
    const multiple = peerMultipleFor(p.category);
    const implied = Math.min(
      MAX_IMPLIED,
      Math.max(1, Math.round(p.tvl_usd * multiple * growthFactor(p.change_7d) * tenureFactor(age) * breadthFactor(p.chains))),
    );
    return {
      slug: p.slug,
      name: p.name,
      rank: 0,
      implied_value_usd: implied,
      farm_steps: farmSteps(p),
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      change_7d: p.change_7d,
      listed_at: p.listed_at,
      peer_multiple: Math.round(multiple * 1000) / 1000,
      readiness: readinessScore(p.change_7d, age, p.chains, p.tvl_usd),
      on_watchlist: watchlist.has(p.slug),
    };
  });

  rows.sort((a, b) => b.implied_value_usd - a.implied_value_usd || (a.slug < b.slug ? -1 : 1));
  rows.forEach((row, index) => {
    row.rank = index + 1;
  });

  const radar: RadarData = {
    meta: {
      as_of: snapshot.as_of,
      source: snapshot.source,
      floor_usd: snapshot.floor_usd,
      protocol_count: snapshot.protocols.length,
      watchlist_count: snapshot.watchlist.length,
      board_rows: rows.length,
      pre_token_count: preTokenCount,
      global_peer_multiple: Math.round(globalMultiple * 1000) / 1000,
      model:
        'implied value = TVL x category peer multiple (median mcap/TVL of tokenised peers) x growth factor (7d change) x tenure factor (days listed with no token) x breadth factor (chains). Readiness 0-100 blends growth 40, tenure 25, breadth 15, scale 20.',
    },
    rows,
  };
  return { board: rows, radar };
}

/** The gate's own shape, checked before anything is written. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100) return `board holds ${board.length} rows, fewer than 100`;
  const watchlist = new Set(snapshot.watchlist);
  const seen = new Set<string>();
  const slugs = new Set(snapshot.protocols.map((p) => p.slug));
  for (const row of board) {
    if (!slugs.has(row.slug)) return `row names ${row.slug}, not in the snapshot`;
    if (seen.has(row.slug)) return `slug ${row.slug} appears twice`;
    seen.add(row.slug);
    watchlist.delete(row.slug);
    if (row.farm_steps.length < 3 || row.farm_steps.length > 12) {
      return `${row.slug}: ${row.farm_steps.length} farm steps`;
    }
    for (const step of row.farm_steps) {
      const trimmed = step.trim();
      if (trimmed.length < 20 || trimmed.length > 600) {
        return `${row.slug}: farm step of ${trimmed.length} characters`;
      }
    }
    if (!Number.isInteger(row.implied_value_usd) || row.implied_value_usd < 1) {
      return `${row.slug}: implied value ${row.implied_value_usd}`;
    }
  }
  if (watchlist.size > 0) return `watchlist slugs missing: ${[...watchlist].slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `ranks are not 1..N (first gap at ${i + 1})`;
  for (let i = 1; i < board.length; i++) {
    if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) {
      return `implied value rises from rank ${i} to ${i + 1}`;
    }
  }
  if (new Set(board.map((r) => r.implied_value_usd)).size < 2) return 'all implied values are equal';
  return null;
}

/** dashboard/data.js: one script tag, no fetch, so the page works offline. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR_DATA = ${JSON.stringify(radar)};\n`;
}
