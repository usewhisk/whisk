import {
  getChain,
  isValidStarknetFelt,
  isValidStellarStrkey,
} from "@usewhisk/cctp";
import { PublicKey } from "@solana/web3.js";
import { isAddress as viemIsAddress } from "viem";
import type { Quote } from "../types/quote.js";
import type { QuoteParams } from "./types.js";
import type { WhiskConfig } from "../types/config.js";
import { decideRoute } from "../routing/decide.js";
import { connectedEcosystems, planRoute } from "../routing/plan.js";
import { fitFastAllowance } from "../routing/allowance.js";
import { InvalidAddressError } from "../errors/errors.js";
import { buildCustomFeeEntries, sumFees } from "../fees/calculate.js";
import { formatUsdcAmount, parseUsdcAmount } from "./amount.js";
import { DEFAULT_FEE_BEARER } from "../types/fee.js";
import { DEFAULT_TOKEN } from "../types/token.js";
import {
  buildBridgeQuote,
  type BuildBridgeQuoteResult,
} from "./bridge/quote.js";
import { stampQuote } from "./quoteStamp.js";
import type { Chain } from "../types/chain.js";
import {
  starknetAddressProblem,
  starknetDeployProblem,
} from "./bridge/starknetRecipient.js";

const SEND_DURATION_MS = 15_000;

export type BuildQuoteOptions = {
  config: WhiskConfig;
  /**
   * For quotes that only work out fees, and for a re-quote of a recipient
   * the payer already confirmed.
   */
  skipRecipientChecks?: boolean;
};

export function rpcUrlsFor(
  config: WhiskConfig,
  chain: Chain,
): readonly string[] | undefined {
  const urls = config.rpcUrls?.[chain];
  if (urls === undefined) return undefined;
  return typeof urls === "string" ? [urls] : urls;
}

/** For a bridge, also returns the fee inputs the executor burns with. */
export async function buildQuote(
  params: QuoteParams,
  options: BuildQuoteOptions,
): Promise<{ quote: Quote; bridge?: BuildBridgeQuoteResult }> {
  const route = decideRoute(params.sourceChain, params.destinationChain);
  const token = params.token ?? DEFAULT_TOKEN;

  if (!options.skipRecipientChecks) await checkRecipient(params, options);

  if (route.kind === "send") {
    const customFeeEntries = buildCustomFeeEntries(
      options.config.feePolicy,
      token,
    );
    const fees = sumFees(customFeeEntries, token);
    const amount = parseUsdcAmount(params.amount);
    const customFee = customFeeEntries.length
      ? parseUsdcAmount(fees.total)
      : 0n;
    const quote: Quote = {
      ...stampQuote(),
      feeMode: "maxFee",
      route,
      recipient: params.recipient,
      amountIn: customFeeEntries.length
        ? formatUsdcAmount(amount + customFee)
        : params.amount,
      amountOut: params.amount,
      amountBurned: params.amount,
      token,
      fees,
      subunits: {
        requested: amount,
        amountIn: amount + customFee,
        burnAmount: 0n,
        burnFee: 0n,
        forwarderFee: 0n,
        maxFee: 0n,
        amountOut: amount,
        customFee,
      },
      estimatedDurationMs: SEND_DURATION_MS,
    };
    return { quote };
  }

  const plan = await fitFastAllowance(
    planRoute({
      source: params.sourceChain,
      destination: params.destinationChain,
      connected: connectedEcosystems(params.adapter, params.destinationAdapter),
      useForwarder: options.config.useForwarder ?? true,
    }),
    parseUsdcAmount(params.amount),
    options.config.fetch,
  );

  const rpcUrls = rpcUrlsFor(options.config, params.sourceChain);
  const result = await buildBridgeQuote({
    network: plan.network,
    source: plan.source,
    destination: plan.destination,
    sourceChain: params.sourceChain,
    destinationChain: params.destinationChain,
    recipient: params.recipient,
    amount: params.amount,
    feeBearer: options.config.feeBearer ?? DEFAULT_FEE_BEARER,
    useForwarder: plan.mint.kind === "forwarder",
    plan,
    ...(options.config.forwarderFeeLevel && {
      forwarderLevel: options.config.forwarderFeeLevel,
    }),
    ...(rpcUrls && { rpcUrls }),
    ...(options.config.feePolicy && { customFee: options.config.feePolicy }),
    ...(options.config.fetch && { fetch: options.config.fetch }),
    token,
  });

  return { quote: result.quote, bridge: result };
}

// Checked at quote time so a bad address is refused before anything is
// signed.
async function checkRecipient(
  params: QuoteParams,
  options: BuildQuoteOptions,
): Promise<void> {
  const destination = getChain(params.destinationChain);
  if (destination.ecosystem === "solana") {
    try {
      new PublicKey(params.recipient.address);
    } catch {
      throw new InvalidAddressError(params.recipient.address);
    }
  } else if (destination.ecosystem === "stellar") {
    if (!isValidStellarStrkey(params.recipient.address)) {
      throw new InvalidAddressError(params.recipient.address);
    }
  } else if (destination.ecosystem === "starknet") {
    if (!isValidStarknetFelt(params.recipient.address)) {
      throw new InvalidAddressError(params.recipient.address);
    }
    const shape = starknetAddressProblem(params.recipient.address);
    if (shape) throw shape;
    const destinationRpcUrls = rpcUrlsFor(
      options.config,
      params.destinationChain,
    );
    const deploy = await starknetDeployProblem(
      destination,
      params.recipient.address,
      {
        connected: [params.adapter, params.destinationAdapter].flatMap((a) =>
          a?.kind === "starknet" ? [a.address] : [],
        ),
        allowUndeployed: params.allowUndeployedRecipient ?? false,
        ...(destinationRpcUrls && { rpcUrls: destinationRpcUrls }),
        ...(options.config.fetch && { fetch: options.config.fetch }),
      },
    );
    if (deploy) throw deploy;
  } else {
    const address = params.recipient.address;
    if (!viemIsAddress(address)) throw new InvalidAddressError(address);
    // Both are valid addresses, yet USDC burned to them is never minted.
    if (BigInt(address) === 0n) {
      throw new InvalidAddressError(
        address,
        undefined,
        "The zero address cannot receive USDC.",
      );
    }
    if (address.toLowerCase() === destination.usdc.toLowerCase()) {
      throw new InvalidAddressError(
        address,
        undefined,
        `This is the USDC contract on ${destination.label}, not a wallet. USDC sent here is lost.`,
      );
    }
  }
}
