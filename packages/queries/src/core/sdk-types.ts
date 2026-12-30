/**
 * Result types of the SDK-facing catalogue.
 *
 * These are the **adapter contract**: every adapter (graphql over public-api,
 * the legacy graphql documents over api-v3, and later `rest`) must return
 * exactly these shapes for a given entry, which is what makes cross-adapter
 * parity testable field for field.
 *
 * The shapes are deliberately the wire shapes the SDK entities already
 * consume, so moving the queries out of `packages/sdk` cannot change a single
 * entity's public output. Where api-v3 delivered a value through a nested
 * relation (`asset { … }`) the field stays in the contract and the public-api
 * adapter reconstructs it with a client-side join.
 *
 * Conventions: big on-chain numerics are strings, timestamps are ISO-8601
 * strings, `poolId` is a uint64 decimal string, `tokenId`/`scId` is the
 * bytes16 hex share-class id, `centrifugeId` is a decimal string.
 */

export type Hex = `0x${string}`;

/** One supported network, as `Centrifuge.blockchains()` consumes it. */
export interface BlockchainRow {
  explorer: string | null;
  chainId: string;
  centrifugeId: string;
  icon: string | null;
  name: string;
  network: string;
}

/** Where a pool stands in a protocol-version migration window. */
export type PoolMigrationStatus = "live" | "migrating";

/**
 * A pool row. The SDK builds `Pool` entities from `id`, and resolves the
 * address and ABI set a write is built against from `protocolVersion`.
 * Both version fields are `null` on a transport that does not project them
 * (api-v3), and the SDK refuses to build against such a pool.
 */
export interface PoolRow {
  id: string;
  protocolVersion: string | null;
  migrationStatus: PoolMigrationStatus | null;
}

/**
 * One pool with its share classes, as `poolSummaries` reads every pool at
 * once. Amounts are raw integer strings, as the indexer stores them.
 */
export interface PoolSummaryRow {
  id: string;
  /** The hub chain. */
  centrifugeId: string;
  /** The precision of the pool's share tokens and pool-denominated amounts. */
  decimals: number | null;
  /** The currency's asset id; a national currency is its ISO 4217 number. */
  currency: string | null;
  currencyAsset: {
    name: string | null;
    symbol: string | null;
    decimals: number | null;
  } | null;
  tokens: PoolSummaryTokenRow[];
}

/** One share class of a {@link PoolSummaryRow}. */
export interface PoolSummaryTokenRow {
  id: string;
  name: string | null;
  symbol: string | null;
  decimals: number | null;
  tokenPrice: string | null;
  tokenPriceComputedAt: string | null;
  /** One per network the share token is deployed on. */
  instances: { centrifugeId: string; totalIssuance: string | null }[];
  /** The share class's outstanding orders; null unless `orderTotals` was asked. */
  orders: PoolSummaryOrders | null;
}

/** The rows `ShareClass.pendingAmounts()` reads, for one share class. */
export interface PoolSummaryOrders {
  vaults: { assetId: string; centrifugeId: string; status: string | null }[];
  epochOutstandingInvests: {
    assetId: string;
    pendingAssetsAmount: string | null;
    assetDecimals: number | null;
  }[];
  epochOutstandingRedeems: {
    assetId: string;
    pendingSharesAmount: string | null;
  }[];
  epochInvestOrders: {
    assetId: string;
    approvedAt: string | null;
    issuedAt: string | null;
    approvedAssetsAmount: string | null;
    assetDecimals: number | null;
  }[];
  epochRedeemOrders: {
    assetId: string;
    approvedAt: string | null;
    revokedAt: string | null;
    approvedSharesAmount: string | null;
  }[];
  pendingInvestOrders: { assetId: string; queuedAssetsAmount: string | null }[];
  pendingRedeemOrders: { assetId: string; queuedSharesAmount: string | null }[];
  /**
   * One per escrow holding an asset; a pool migrated to v3.3 can have a legacy
   * and a current escrow for one asset. `hasHolding` says whether the hub
   * holds a holding for the asset.
   */
  holdingEscrows: {
    assetId: string;
    assetPrice: string | null;
    escrowProtocolVersion: string | null;
    hasHolding: boolean;
    assetDecimals: number | null;
  }[];
}

/** One deployed address set, keyed by chain and protocol version. */
export interface DeploymentRow {
  centrifugeId: string;
  chainId: string;
  protocolVersion: string | null;
}

/** Asset display metadata, as reached through `assetRegistrations.asset`. */
export interface AssetDetails {
  centrifugeId: string;
  address: Hex;
  name: string;
  symbol: string;
  decimals: number;
  assetTokenId: string | null;
}

/** One asset registration with its (joined) asset. */
export interface AssetRegistrationRow {
  assetId: string;
  asset: AssetDetails | null;
}

/** One share-token instance on a network. */
export interface TokenInstanceRow {
  totalIssuance: string;
  tokenPrice: string;
  address: Hex;
  centrifugeId: string;
}

/** Asset display fields joined onto order rows. */
export interface OrderAsset {
  id?: string;
  decimals: number;
  symbol: string;
  name: string;
  centrifugeId: string;
}

/** Share-token display fields joined onto order rows. */
export interface OrderToken {
  decimals: number;
}

/** One closed (issued) epoch of invest orders. */
export interface EpochInvestOrderRow {
  assetId: string;
  index: number;
  issuedAt: string | null;
  issuedAtTxHash: string | null;
  approvedAt: string | null;
  approvedAtTxHash: string | null;
  issuedSharesAmount: string | null;
  approvedAssetsAmount: string | null;
  issuedWithNavPoolPerShare: string | null;
  issuedWithNavAssetPerShare: string | null;
  asset: OrderAsset | null;
  token: OrderToken | null;
}

/** One investor's invest order within a closed epoch. */
export interface InvestOrderRow {
  account: Hex;
  index: number;
  assetId: string;
  approvedAssetsAmount: string | null;
  approvedAt: string | null;
  approvedAtTxHash: string | null;
  issuedSharesAmount: string | null;
  issuedAt: string | null;
  issuedAtTxHash: string | null;
  issuedWithNavAssetPerShare: string | null;
  issuedWithNavPoolPerShare: string | null;
  claimedAt: string | null;
  claimedAtBlock: number | null;
  createdAtTxHash: string | null;
  asset: OrderAsset | null;
  token: OrderToken | null;
}

/** One closed (revoked) epoch of redeem orders. */
export interface EpochRedeemOrderRow {
  assetId: string;
  index: number;
  revokedAt: string | null;
  approvedAt: string | null;
  approvedSharesAmount: string | null;
  revokedSharesAmount: string | null;
  revokedAssetsAmount: string | null;
  revokedWithNavPoolPerShare: string | null;
  revokedWithNavAssetPerShare: string | null;
  asset: OrderAsset | null;
  token: OrderToken | null;
}

/** One investor's redeem order within a closed epoch. */
export interface RedeemOrderRow {
  account: Hex;
  index: number;
  assetId: string;
  approvedSharesAmount: string | null;
  approvedAt: string | null;
  revokedAssetsAmount: string | null;
  revokedAt: string | null;
  revokedWithNavAssetPerShare: string | null;
  revokedWithNavPoolPerShare: string | null;
  claimedAt: string | null;
  claimedAtBlock: number | null;
  asset: OrderAsset | null;
  token: OrderToken | null;
}

/** Asset metadata as reached through `holdingEscrows.asset`. */
export interface HoldingEscrowAsset {
  decimals: number;
  assetTokenId: string;
  address: Hex;
  name: string;
  symbol: string;
  blockchain: { id: string; centrifugeId: string };
}

/** One holding escrow of a share class. */
export interface HoldingEscrowRow {
  centrifugeId: string;
  holding: { createdAt: string | null };
  assetId: string;
  escrowAddress: Hex;
  assetAmount: string;
  assetPrice: string;
  asset: HoldingEscrowAsset;
}

/** Outstanding (not yet approved) invest amounts per asset. */
export interface EpochOutstandingInvestRow {
  assetId: string;
  poolId: string;
  tokenId: string;
  pendingAssetsAmount: string;
  createdAtTxHash?: string | null;
  updatedAtTxHash?: string | null;
  asset: { decimals: number; centrifugeId: string };
}

/** Per-investor queued/pending invest amounts. */
export interface PendingInvestOrderRow {
  account: Hex;
  assetId: string;
  tokenId: string;
  queuedAssetsAmount: string;
  pendingAssetsAmount: string;
}

/** Open (not yet issued) invest orders. */
export interface OpenInvestOrderRow {
  account: Hex;
  assetId: string;
  tokenId: string;
  index: number;
  approvedAt: string | null;
  approvedAtTxHash?: string | null;
  approvedAssetsAmount: string;
  issuedAt: string | null;
  issuedSharesAmount: string;
  claimedAt: string | null;
  claimedSharesAmount: string;
  createdAtTxHash?: string | null;
  asset: { decimals: number; centrifugeId: string };
}

/** Epoch-level invest order state used by the orders view. */
export interface EpochInvestOrderStateRow {
  poolId: string;
  tokenId: string;
  assetId: string;
  index: number;
  approvedAt: string | null;
  approvedAtTxHash?: string | null;
  approvedAssetsAmount: string;
  issuedAt: string | null;
  issuedAtTxHash?: string | null;
  issuedSharesAmount: string;
  token: OrderToken;
  asset: { decimals: number; centrifugeId: string };
}

/** The four collections backing `ShareClass._investOrders()`. */
export interface InvestOrderState {
  epochOutstandingInvests: EpochOutstandingInvestRow[];
  epochInvestOrders: EpochInvestOrderStateRow[];
  pendingInvestOrders: PendingInvestOrderRow[];
  investOrders: OpenInvestOrderRow[];
}

/** Outstanding (not yet approved) redeem amounts per asset. */
export interface EpochOutstandingRedeemRow {
  assetId: string;
  poolId: string;
  tokenId: string;
  pendingSharesAmount: string;
  createdAtTxHash?: string | null;
  updatedAtTxHash?: string | null;
  asset: { decimals: number; centrifugeId: string };
  token: { decimals: number; centrifugeId: string };
}

/** Per-investor queued/pending redeem amounts. */
export interface PendingRedeemOrderRow {
  account: Hex;
  assetId: string;
  tokenId: string;
  queuedSharesAmount: string;
  pendingSharesAmount: string;
  createdAtTxHash?: string | null;
  updatedAtTxHash?: string | null;
}

/** Open (not yet revoked) redeem orders. */
export interface OpenRedeemOrderRow {
  account: Hex;
  assetId: string;
  tokenId: string;
  index: number;
  approvedAt: string | null;
  approvedSharesAmount: string;
  revokedAt: string | null;
  revokedSharesAmount: string;
  revokedAssetsAmount: string;
  claimedAt: string | null;
  claimedAssetsAmount: string;
  asset: { decimals: number; centrifugeId: string };
  token: OrderToken;
}

/** Epoch-level redeem order state used by the orders view. */
export interface EpochRedeemOrderStateRow {
  poolId: string;
  tokenId: string;
  assetId: string;
  index: number;
  approvedAt: string | null;
  approvedAtTxHash?: string | null;
  approvedSharesAmount: string;
  revokedAt: string | null;
  revokedAtTxHash?: string | null;
  revokedSharesAmount: string;
  revokedAssetsAmount: string;
  createdAtTxHash?: string | null;
  token: OrderToken;
  asset: { decimals: number; centrifugeId: string };
}

/** The four collections backing `ShareClass._redeemOrders()`. */
export interface RedeemOrderState {
  epochOutstandingRedeems: EpochOutstandingRedeemRow[];
  epochRedeemOrders: EpochRedeemOrderStateRow[];
  pendingRedeemOrders: PendingRedeemOrderRow[];
  redeemOrders: OpenRedeemOrderRow[];
}

/** One vault of a share class, as `ShareClass._allVaults()` consumes it. */
export interface VaultRow {
  address: Hex;
  poolId: string;
  assetAddress: Hex;
  status: string;
  asset: { id: string };
  centrifugeId: string;
}

/** One whitelist entry of a share class. */
export interface WhitelistedInvestorRow {
  accountAddress: Hex;
  centrifugeId: string;
  createdAt: string;
  isFrozen: boolean;
  validUntil: string;
  /**
   * Whether the membership is live: a whitelist row exists AND its
   * {@link validUntil} is in the future.
   *
   * Carried on the row rather than derived by the caller, and that is the
   * point of the field. A caller cannot derive it safely from
   * {@link validUntil} alone: api-v3 spells that value as SECONDS since epoch
   * and public-api as a timestamp string, so
   * `parseInt(validUntil, 10) > Date.now()` compares seconds against
   * milliseconds on one target and yields the YEAR (`parseInt("2027-…")`) on
   * the other — permanently false either way, which empties the client's
   * Whitelisted tab.
   *
   * In backend mode this is the boolean the endpoint evaluates in Postgres
   * against `now()`, the same expression its `?status=whitelisted` filter
   * uses, so the flag and the page can never disagree. On the graphql adapters
   * it is derived from `validUntil` by {@link isWhitelistedAt}, which parses
   * both spellings and throws on a third.
   */
  isWhitelisted: boolean;
}

/** Cursor page info, mirrored from the api-v3 page shape. */
export interface PageInfo {
  hasNextPage: boolean;
  hasPreviousPage: boolean;
  startCursor: string | null;
  endCursor: string | null;
}

/**
 * A page of whitelist entries.
 *
 * Deliberately carries no `pageInfo` and no piggy-backed global `assets`
 * lookup, because no backend endpoint can serve either honestly:
 *
 * - an `assets` sub-tree here would be the WHOLE `assets` table (capped, and
 *   `null`-joining past the cap), read only so `whitelistedHolders()` could
 *   find the decimals of the asset an investor has an outstanding subscription
 *   in. The investors endpoint serves investors, not assets, so a REST route
 *   could only answer `[]` — and `[]` falls through to a hardcoded `?? 18`,
 *   i.e. a USDC amount rendered at 18 decimals. The entity takes those
 *   decimals from the order rows it already reads, where the asset is joined
 *   per order.
 * - `pageInfo` is CURSOR-shaped and every consumer pages by `limit`/`offset`;
 *   the endpoint answers `{ items, total }` and has no cursors to serve. The
 *   entity synthesises the envelope from the page bounds it passed in, so both
 *   adapters agree instead of one inventing cursors the other cannot produce.
 */
export interface WhitelistedInvestorsPage {
  items: WhitelistedInvestorRow[];
  totalCount: number;
}

/** One investor's position in a share token on one network. */
export interface TokenInstancePositionRow {
  accountAddress: Hex;
  balance: string;
  centrifugeId: string;
  createdAt: string;
  isFrozen: boolean;
  tokenId: string;
  updatedAt: string;
}

/**
 * An off-ramp receiver address with its (joined) asset id. `isEnabled` is the
 * receiver's state on the spoke: `false` once a disable lands there, and also
 * while an enabling sent from the hub has not landed yet.
 */
export interface OffRampAddressRow {
  assetAddress: Hex;
  receiverAddress: Hex;
  isEnabled: boolean;
  asset: { id: string } | null;
}

/** An off-ramp relayer. */
export interface OffRampRelayerRow {
  address: Hex;
  isEnabled: boolean;
}

/** An on-ramp asset with its (joined) asset id. */
export interface OnRampAssetRow {
  assetAddress: Hex;
  asset: { id: string } | null;
}

/** The two collections `Investor.portfolio()` pairs to find positions. */
export interface InvestorPortfolioSources {
  vaults: { assetAddress: Hex; centrifugeId: string }[];
  tokenInstances: { address: Hex; centrifugeId: string }[];
}

/** One investor transaction with its joined display metadata. */
export interface InvestorTransactionRow {
  account: Hex;
  createdAt: string;
  type: string;
  txHash: Hex;
  currencyAmount: string;
  currencyAsset: {
    decimals: number;
    symbol: string;
    id: string;
    address: string;
  } | null;
  token: { name: string; symbol: string; decimals: string } | null;
  tokenAmount: string | null;
  tokenPrice: string | null;
  centrifugeId: string;
  poolId: string;
}

/** A page of investor transactions. */
export interface InvestorTransactionsPage {
  items: InvestorTransactionRow[];
  totalCount: number;
}

/** The labels of `chain_v1.investor_transaction_type`. */
export type InvestorTransactionType =
  | "DEPOSIT_REQUEST_UPDATED"
  | "REDEEM_REQUEST_UPDATED"
  | "DEPOSIT_REQUEST_CANCELLED"
  | "REDEEM_REQUEST_CANCELLED"
  | "DEPOSIT_REQUEST_EXECUTED"
  | "REDEEM_REQUEST_EXECUTED"
  | "DEPOSIT_CLAIMABLE"
  | "REDEEM_CLAIMABLE"
  | "DEPOSIT_CLAIMED"
  | "REDEEM_CLAIMED"
  | "SYNC_DEPOSIT"
  | "SYNC_REDEEM"
  | "TRANSFER_IN"
  | "TRANSFER_OUT"
  | "TRANSFER_MINT"
  | "TRANSFER_BURN";

/**
 * One row of a share class's token transactions, across every holder.
 *
 * A transfer between two investors is two rows, `TRANSFER_OUT` on the sender
 * and `TRANSFER_IN` on the receiver, with the same `txHash` and `logIndex`. On
 * a same-chain transfer each row names only its own holder (`fromAccount` on
 * the first, `toAccount` on the second); a cross-chain transfer sets both on
 * both rows. Only investor legs are written: a mint or a burn is one row whose
 * `holderKind` says whether the holder is an investor or a protocol contract
 * (an escrow), and a claim from the escrow has no escrow row.
 */
export interface TokenTransactionRow {
  type: InvestorTransactionType;
  account: Hex;
  fromAccount: Hex | null;
  toAccount: Hex | null;
  fromCentrifugeId: string | null;
  toCentrifugeId: string | null;
  holderKind: "INVESTOR" | "PROTOCOL";
  centrifugeId: string;
  epochIndex: number | null;
  tokenAmount: string | null;
  tokenPrice: string | null;
  currencyAmount: string | null;
  currencyAsset: {
    decimals: number;
    symbol: string;
    id: string;
    address: string;
  } | null;
  token: { name: string; symbol: string; decimals: string } | null;
  txHash: Hex;
  logIndex: number;
  createdAt: string;
}

/** A page of a share class's token transactions. */
export interface TokenTransactionsPage {
  items: TokenTransactionRow[];
  totalCount: number;
}

/** One pool adapter with its (joined) adapter name. */
export interface PoolAdapterRow {
  adapterAddress: Hex;
  isEnabled: boolean | null;
  crosschainInProgress: string | null;
  adapter: { name: string } | null;
}

/** One on-chain pool manager row. */
export interface PoolManagerRow {
  isHubManager: boolean;
  isBalancesheetManager: boolean;
  crosschainInProgress: string | null;
  address: Hex;
  centrifugeId: string;
  poolId: string;
}

/** A deployed merkle proof manager. */
export interface MerkleProofManagerRow {
  address: Hex;
}

/** A deployed on/off-ramp manager. */
export interface OnOffRampManagerRow {
  address: Hex;
  createdAtBlock: number;
}

/**
 * The Basin enums are the SAME values the backend catalogue carries, so they
 * are re-exported from `./types` rather than restated. A second spelling
 * could drift from the projection's, and both catalogues describe one set of
 * `chain_v1` columns.
 */
export type {
  BasinDebtChangeType,
  BasinRedeemRequestState,
  BasinSwapDirection,
} from "./types";
import type {
  BasinDebtChangeType,
  BasinRedeemRequestState,
  BasinSwapDirection,
  CrosschainMessageStatus,
  CrosschainPayloadStatus,
} from "./types";

/**
 * One Basin's debt position, keyed `(chainId, basinAddress, tokenId)`.
 *
 * `ssrSeeded` is part of the shape rather than an internal flag: while it is
 * false, `ratePerSecondRay` holds a placeholder and interest is NOT accruing,
 * so a consumer that rendered the rate as fact would show a number the
 * projection does not stand behind. Surfacing it is what lets a caller tell
 * "the rate is 0" from "we do not know the rate yet".
 */
export interface BasinDebtRow {
  chainId: number;
  basinAddress: string;
  tokenId: string;
  poolId: string;
  debt: string;
  ssrPerSecondRay: string;
  ratePerSecondRay: string;
  ssrSeeded: boolean;
  spreadBps: number;
  pendingCreditTokenAmount: string;
  creditTokenBalance: string;
  lastUpdatedAt: string;
  lastUpdatedAtBlock: number;
}

/**
 * One row of a Basin's debt-change ledger, keyed `(chainId, txHash, logIndex)`.
 *
 * `principalDelta` is signed: positive draws down, negative repays.
 * `debtAfter` is the running balance after this row — see
 * {@link BasinDebtChangeType} for why the ledger is returned unfiltered.
 */
export interface BasinDebtChangeRow {
  type: BasinDebtChangeType;
  interestAccrued: string;
  principalDelta: string;
  debtAfter: string;
  ratePerSecondRay: string;
  txHash: string;
  timestamp: string;
}

/** One Basin's fee configuration and collected totals. */
export interface BasinFeeRow {
  chainId: number;
  basinAddress: string;
  tokenId: string;
  poolId: string;
  purchaseFeeBps: string;
  redemptionFeeBps: string;
  minFeeBps: string;
  maxFeeBps: string;
  feesCollectedCredit: string;
  feesCollectedCollateral: string;
  feesCollectedSwap: string;
  lastUpdatedAt: string;
  lastUpdatedAtBlock: number;
}

/**
 * One Basin OTC swap.
 *
 * `OTHER`-direction swaps are INCLUDED, for the same reason the debt-change
 * ledger is unfiltered: the projection recorded them, and which directions a
 * screen shows is a display choice.
 */
export interface BasinSwapRow {
  direction: BasinSwapDirection;
  assetIn: string;
  assetOut: string;
  amountIn: string;
  amountOut: string;
  fee: string | null;
  feeBps: string | null;
  sender: string;
  receiver: string;
  txHash: string;
  timestamp: string;
}

/**
 * One Basin redeem request, keyed `(basinAddress, requestId)`, with its
 * linked hub redeem order joined.
 */
export interface BasinRedeemRequestRow {
  basinAddress: string;
  requestId: string;
  centrifugeId: string;
  poolId: string;
  tokenId: string;
  assetId: string;
  redeemer: string;
  state: BasinRedeemRequestState;
  creditTokenAmount: string;
  collateralTokenAmountQuoted: string;
  collateralTokenReturned: string | null;
  initiatedAt: string;
  initiatedAtBlock: number;
  initiatedAtTxHash: string;
  spokeRedeemRequestedAt: string | null;
  completedAt: string | null;
  completedAtTxHash: string | null;
  linkedRedeemOrderIndex: number | null;
  /**
   * True when the projection recorded a `redeemOrderLinkAmbiguous`
   * reconciliation warning for this request's BASIN: more than one open
   * request could be the linked one, and the projection refused to pick.
   *
   * When true, {@link redeemOrder} is null even though
   * {@link linkedRedeemOrderIndex} may be set — a plausible-looking order is
   * worse than none, because the close-modal gate it feeds would enable a
   * button against the wrong order. The flag travels with the row so a caller
   * can say "we cannot tell" rather than silently showing nothing.
   */
  redeemOrderLinkAmbiguous: boolean;
  redeemOrder: BasinLinkedRedeemOrderRow | null;
}

/**
 * The hub redeem order a Basin redeem request is linked to, joined through
 * `basin_redeem_request.linked_redeem_order_index`.
 *
 * Null on a request whose order does not exist yet, and null when the link is
 * AMBIGUOUS — see {@link BasinRedeemRequestRow.redeemOrderLinkAmbiguous}.
 */
export interface BasinLinkedRedeemOrderRow {
  index: number;
  approvedAt: string | null;
  revokedAt: string | null;
  /** Null until the hub claim lands. The close gate turns on this field. */
  claimedAt: string | null;
  revokedSharesAmount: string | null;
  revokedAssetsAmount: string | null;
  /**
   * Revoked price per share in POOL currency — distinct from
   * {@link revokedWithNavAssetPerShare}, the same revocation priced in the
   * asset. Both are carried; they are not interchangeable.
   */
  revokedWithNavPoolPerShare: string | null;
  revokedWithNavAssetPerShare: string | null;
}

/** One spoke of a pool migration, as `pool_migration_spoke` projects it. */
export interface PoolMigrationSpokeRow {
  centrifugeId: string;
  phase: string;
  /** uint32 as a decimal string; `"0"` until the first freeze. */
  freezeGeneration: string;
}

/** The hub row of a pool migration with its spokes; null when the pool never armed. */
export interface PoolMigrationRow {
  migrationId: string;
  poolId: string;
  targetVersion: string;
  hubPhase: string;
  operator: Hex;
  startedAt: string;
  spokes: PoolMigrationSpokeRow[];
}

/** One hub `StepRelayed` of a pool migration, in hub log order. */
export interface PoolMigrationStepRow {
  chainId: string;
  transactionHash: Hex;
  logIndex: number;
  migrationId: string;
  poolId: string;
  centrifugeId: string;
  step: number;
  payloadHash: Hex;
  gatewayMessageHash: Hex;
  hasGatewayPrepareMessage: boolean;
  isSameChainStep: boolean;
  createdAt: string;
  createdAtBlock: number;
}

/**
 * One `chain_v1.pool_authorization_event` row: a policy or authorization log of
 * HubRegistry, Hub or SpokeRegistry. `eventKind` is the enum label as served
 * (`HUB_REGISTRY_SET_POLICY`, `HUB_REGISTRY_AUTHORIZATION_SCHEDULED`, ...); a
 * column the event does not carry is null.
 *
 * `centrifugeId` is the emitting chain. `createdAtBlock` and
 * `createdAtLogIndex` order one chain's rows (block, then log index); rows of
 * different chains have no common order. The primary key is
 * `(centrifugeId, createdAtTxHash, createdAtLogIndex)`.
 */
export interface PoolAuthorizationEventRow {
  centrifugeId: string;
  poolId: string;
  eventKind: string;
  sourceAddress: Hex;
  targetCentrifugeId: string | null;
  /**
   * The installed policy (lower-case address, the zero address clears it) on a
   * `SetPolicy` row; the bytes32 word as emitted on `HUB_SET_SPOKE_POLICY`.
   * Null on a log that carries none, which is unknown.
   */
  policy: string | null;
  caller: Hex | null;
  authId: Hex | null;
  calldata: Hex | null;
  /** uint48 unix seconds as a decimal string, as emitted (not the block time). */
  validAfter: string | null;
  createdAt: string;
  createdAtBlock: number;
  createdAtTxHash: Hex;
  createdAtLogIndex: number;
}

/**
 * Who sent the transaction of one `chain_v1.pool_authorization_event` row, by
 * its primary key: the lower-case `from` (through a Safe, the owner who
 * executed it) and `to` (the Safe, for a call a Safe executed). Null when the
 * indexer projected the row before it stored them, which is unknown. A
 * sentinel vetoes through its Supervisor, which the log names as `caller`, so
 * these name the sentinel.
 */
export interface PoolAuthorizationSenderRow {
  centrifugeId: string;
  eventKind: string;
  caller: Hex | null;
  authId: Hex | null;
  txSender: Hex | null;
  txTo: Hex | null;
  createdAt: string;
  createdAtTxHash: Hex;
  createdAtLogIndex: number;
}

/** The labels of `chain_v1.pool_role_kind`, as public-api spells them. */
export type PoolRoleKind =
  | "BRIDGER"
  | "GATEWAY_MANAGER"
  | "ADAPTER_MANAGER"
  | "ACCOUNTING_TOKEN_MINTER"
  | "NAV_MANAGER"
  | "FEEDER"
  | "ADAPTER_FAILOVER_STEWARD"
  | "HOOK_MANAGER"
  | "SHARE_TOKEN_WARD"
  | "HUB_REQUEST_MANAGER"
  | "REQUEST_MANAGER"
  | "SENTINEL";

/**
 * The latest state of one pool role on the contract that grants it. `tokenId`
 * is the share class of a hook manager or share token ward, null for a role
 * over the whole pool. `holder` is an address, or the 32 bytes a v3.3 NAV
 * manager, feeder or hub-sent request manager names. `holderCentrifugeId` is
 * the other chain the role concerns, when the grant names one: where a NAV
 * manager or feeder sends from, the spoke a hub-sent request manager sits on,
 * or the chain whose requests a hub request manager handles. A request manager
 * is one holder per slot: a new one disables the previous holder's row.
 * `currentHook` is the hook the share token of `tokenId` points at on
 * `centrifugeId` now, null when the row has no token or the indexer holds no
 * hook for it. `sourceIsHubManager`, on a sentinel row only, says whether its
 * Supervisor (`sourceAddress`) is a hub manager of the pool now: anyone can
 * deploy a Supervisor for a pool, so a sentinel counts only while it is.
 */
export interface PoolRoleRow {
  centrifugeId: string;
  role: PoolRoleKind;
  sourceAddress: Hex;
  tokenId: string | null;
  holder: string;
  holderCentrifugeId: string | null;
  isEnabled: boolean;
  currentHook: Hex | null;
  sourceIsHubManager: boolean | null;
  updatedAt: string;
}

/**
 * One `chain_v1.hub_policy` row: the policy a HubRegistry `SetPolicy` installed
 * and the parameters the indexer read from the policy contract. It has the
 * same primary key `(centrifugeId, createdAtTxHash, createdAtLogIndex)` as the
 * `HUB_REGISTRY_SET_POLICY` event row of that log.
 *
 * A null parameter was not published: it is unknown, never 0 or false. The
 * numerics are decimal strings (`delay`, `expiry` and `escalation` in seconds;
 * the three guards as the policy contract stores them).
 */
export interface HubPolicyRow {
  centrifugeId: string;
  poolId: string;
  policy: string | null;
  delay: string | null;
  expiry: string | null;
  escalation: string | null;
  maxAbsolutePriceDelta: string | null;
  thresholdPerSecond: string | null;
  maxBrmPriceDeviation: string | null;
  isRestrictionUpdateInstant: boolean | null;
  onchainAccounting: boolean | null;
  createdAt: string;
  createdAtBlock: number;
  createdAtTxHash: Hex;
  createdAtLogIndex: number;
}

/**
 * One `chain_v1.onchain_pm_execution` row of kind `Script`: a strategist's
 * script run on a pool's OnchainPM, keyed
 * `(centrifugeId, createdAtTxHash, logIndex)`. A `Callback` row is a run inside
 * the script of the same transaction and is never one of these.
 */
export interface OnchainPmExecutionRow {
  centrifugeId: string;
  strategistAddress: Hex;
  /** The hash of the script the OnchainPM committed to; its commands are calldata and not indexed. */
  scriptHash: Hex;
  /** The block time, ISO-8601 with a UTC offset. */
  createdAt: string;
  createdAtTxHash: Hex;
  logIndex: number;
}

/** One `crosschain_message` row by message id, the inner message of a payload. */
export interface CrosschainMessageRow {
  id: Hex;
  index: number;
  poolId: string | null;
  fromCentrifugeId: string;
  toCentrifugeId: string;
  messageType: string;
  status: CrosschainMessageStatus;
  /** The status of the batch the message travels in; null while the message is not linked to one. */
  payloadStatus: CrosschainPayloadStatus | null;
  failReason: string | null;
  executedAt: string | null;
  executedAtTxHash: Hex | null;
  failedAt: string | null;
  clearedAt: string | null;
}

/** One hub manager call to a remote `ShareManager`, with the status of the message it travels in. */
export interface ShareManagerCallRow {
  messageId: Hex;
  messageIndex: number;
  poolId: string;
  centrifugeId: string;
  targetAddress: Hex;
  kind: "Issue" | "Revoke";
  scId: Hex;
  account: Hex;
  shares: string;
  createdAt: string;
  createdAtTxHash: Hex;
  status: CrosschainMessageStatus;
}

/**
 * The price fields of one hub `token_snapshot` row of a share class, with the
 * trigger that wrote it. Only a row whose `trigger` is
 * `shareClassManager:UpdatePricePoolPerShare` is a price commit.
 */
export interface HubTokenSnapshotPriceRow {
  /**
   * When the snapshot was written, ISO-8601 with a UTC offset: the block time
   * of a price commit, the day boundary of a daily row.
   */
  timestamp: string;
  /** What wrote the row, for example `shareClassManager:UpdatePricePoolPerShare`. */
  trigger: string;
  /** The block time of the transaction that triggered the snapshot, ISO-8601 with a UTC offset. */
  triggerBlockTimestamp: string | null;
  /** The D18 price as a decimal string. */
  tokenPrice: string | null;
  /** When the price was computed, ISO-8601 with a UTC offset. */
  tokenPriceComputedAt: string | null;
}

/**
 * One daily `holding_escrow_snapshot` row of a holding escrow: the escrow's
 * asset amount at a UTC day boundary. The indexer writes one for each escrow
 * whose amount is not zero at that boundary, so a day the escrow was empty
 * has no row.
 */
export interface HoldingEscrowDailySnapshotRow {
  /** The day boundary, ISO-8601 with a UTC offset. */
  timestamp: string;
  /** The asset amount in the asset's own decimals, as a decimal string. */
  assetAmount: string | null;
}

/**
 * The daily snapshots of one holding escrow, with the decimals of its asset
 * from the escrow's `asset` row, the row `holdingEscrows` takes them from.
 */
export interface HoldingEscrowDailySnapshots {
  /** The asset's decimals; null when the indexer has no row for the asset. */
  assetDecimals: number | null;
  /** The newest snapshots, newest first. */
  snapshots: HoldingEscrowDailySnapshotRow[];
}
