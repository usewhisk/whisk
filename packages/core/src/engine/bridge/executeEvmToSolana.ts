/**
 * EVM to Solana bridge. Forwarded, Circle creates the recipient's USDC
 * account if needed and mints. Otherwise the Solana wallet signs
 * `receive_message` once Iris attests, and the account must already exist.
 */
import { attestationPolling } from "./polling.js";
import { awaitSolanaForward, isForwardSettled } from "./solanaForward.js";
import { solanaRecipientProblem } from "./solanaRecipient.js";
import { evmBurnCalls, type UpfrontFee } from "./upfront.js";
import {
  buildSolanaForwarderHookData,
  buildSolanaReceiveIntent,
  parseTokenMessengerFeeRecipient,
  pollMessages,
  deriveTokenMessenger,
  toBytes32,
  type BurnFeeTier,
  type EvmChain,
  type Network,
  type IrisMessage,
  type SolanaChain,
  type SolanaInstruction,
} from "@usewhisk/cctp";
import { PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { ConfigError, toWhiskError, WhiskError } from "../../errors/errors.js";
import { settleFee, submitWithFee, type FeeCharge } from "../customFee.js";
import type { Step, StepName } from "../../types/step.js";
import type {
  EvmAdapter,
  EvmCall,
  SendFailure,
  SendListeners,
  SendResult,
  SolanaAdapter,
} from "../types.js";
import type { BridgeRecoverySnapshot } from "./execute.js";

export type ExecuteEvmToSolanaInput = {
  network: Network;
  source: EvmChain;
  destination: SolanaChain;
  /** The recipient's wallet; the burn names its USDC account. */
  recipientAddress: string;
  burnAmount: bigint;
  maxFee: bigint;
  burnFee: bigint;
  forwarderFee: bigint;
  tier: BurnFeeTier;
  /** Circle mints and creates the recipient's USDC account. */
  useForwarder?: boolean;
  /** The merchant fee, sent with the burn or once it has landed. */
  customFee?: FeeCharge;
  sourceAdapter: EvmAdapter;
  /** Set when the fees are paid upfront from Circle's signed quote. */
  upfront?: UpfrontFee;
  /** Signs `receive_message` on Solana. Not needed when forwarded. */
  destinationAdapter?: SolanaAdapter;
  pollIntervalMs?: number;
  pollTimeoutMs?: number;
  fetch?: typeof fetch;
};

const ALL_STEPS: StepName[] = ["approve", "burn", "fetchAttestation", "mint"];

export async function executeEvmToSolana(
  input: ExecuteEvmToSolanaInput,
  listeners?: SendListeners,
): Promise<SendResult> {
  const forwarded = input.useForwarder === true;
  if (!forwarded && !input.destinationAdapter) {
    throw new ConfigError(
      "executeEvmToSolana: destinationAdapter is required for EVM → Solana bridges.",
    );
  }
  if (input.destinationAdapter && input.destinationAdapter.kind !== "solana") {
    throw new ConfigError(
      "executeEvmToSolana: destinationAdapter must be a SolanaAdapter.",
    );
  }

  const steps: Step[] = ALL_STEPS.map((name) => ({ name, state: "pending" }));
  const snapshot: BridgeRecoverySnapshot = {
    kind: "bridge",
    network: input.network,
    sourceDomain: input.source.cctpDomain,
    destinationDomain: input.destination.cctpDomain,
    burnAmount: input.burnAmount.toString(),
    maxFee: input.maxFee.toString(),
    recipientAddress: input.recipientAddress,
  };

  // Solana's receive_message requires the mintRecipient to be the USDC
  // token account, not the wallet (`InvalidMintRecipient`, Anchor 6009),
  // since SPL balances live on token accounts.
  const destUsdcMint = new PublicKey(input.destination.usdc);
  let recipientWallet: PublicKey;
  try {
    recipientWallet = new PublicKey(input.recipientAddress);
  } catch (cause) {
    return fail(
      steps,
      "approve",
      cause,
      "Invalid Solana recipient pubkey.",
      snapshot,
    );
  }
  const recipientUsdcAta = getAssociatedTokenAddressSync(
    destUsdcMint,
    recipientWallet,
  );

  let burnCalls: EvmCall[];
  try {
    burnCalls = evmBurnCalls(
      {
        source: input.source,
        destination: input.destination,
        amount: input.burnAmount,
        mintRecipient: recipientUsdcAta.toBase58(),
        fee: { tier: input.tier, maxFee: input.maxFee },
        withForwarder: false,
        ...(forwarded && {
          customHookData: buildSolanaForwarderHookData(
            recipientWallet.toBytes(),
          ),
        }),
      },
      input.upfront,
      input.sourceAdapter.address,
    );
  } catch (cause) {
    return fail(
      steps,
      "approve",
      cause,
      "Failed to build burn intent.",
      snapshot,
    );
  }

  if (input.destinationAdapter) {
    const problem = await solanaRecipientProblem(
      input.destination,
      input.destinationAdapter,
      recipientUsdcAta,
    );
    if (problem) {
      return fail(steps, "approve", problem, problem.message, snapshot);
    }
  }

  try {
    const live = await input.sourceAdapter.getChainId();
    if (live !== input.source.evmChainId) {
      await input.sourceAdapter.switchChain(input.source.evmChainId);
    }
  } catch (cause) {
    return fail(
      steps,
      "approve",
      cause,
      "Failed to switch to source chain.",
      snapshot,
    );
  }

  const hasApprove = burnCalls.length === 2;
  let approveHash: `0x${string}` | undefined;
  let burnHash: `0x${string}`;
  try {
    const hashes = await submitWithFee(
      input.sourceAdapter,
      input.source.evmChainId,
      burnCalls,
      input.customFee,
      (hash) => listeners?.onBurnSubmitted?.(hash),
    );
    if (hashes.length === 0) {
      return fail(
        steps,
        hasApprove ? "approve" : "burn",
        new Error("Source adapter returned no transaction hash."),
        "Source adapter returned no transaction hash.",
        snapshot,
      );
    }
    // One hash per call, or one for a whole batch. The burn is last.
    burnHash = hashes[hashes.length - 1] as `0x${string}`;
    if (hasApprove) approveHash = hashes[0] as `0x${string}`;
  } catch (cause) {
    return fail(
      steps,
      hasApprove ? "approve" : "burn",
      cause,
      "Failed to submit burn.",
      snapshot,
    );
  }

  // Saved before any receipt wait, which can outlive the tab.
  listeners?.onBurnSubmitted?.(burnHash);

  if (hasApprove && approveHash) {
    if (approveHash === burnHash) {
      steps[0] = { name: "approve", state: "success", txHash: approveHash };
    } else {
      steps[0] = { name: "approve", state: "pending", txHash: approveHash };
      listeners?.onStep?.(steps[0]);
      try {
        const receipt = await input.sourceAdapter.waitForReceipt(approveHash);
        if (receipt.status === "reverted") {
          return fail(
            steps,
            "approve",
            new Error(`Approve reverted on-chain (${approveHash}).`),
            "Approve reverted on-chain.",
            { ...snapshot, burnTxHash: approveHash },
            "reverted_onchain",
          );
        }
        steps[0] = { name: "approve", state: "success", txHash: approveHash };
      } catch (cause) {
        return fail(
          steps,
          "approve",
          cause,
          "Failed waiting for approve receipt.",
          snapshot,
        );
      }
    }
    listeners?.onStep?.(steps[0]);
  } else {
    steps[0] = { name: "approve", state: "noop" };
    listeners?.onStep?.(steps[0]);
  }

  snapshot.burnTxHash = burnHash;
  steps[1] = { name: "burn", state: "pending", txHash: burnHash };
  listeners?.onStep?.(steps[1]);
  try {
    const receipt = await input.sourceAdapter.waitForReceipt(burnHash);
    if (receipt.status === "reverted") {
      return fail(
        steps,
        "burn",
        new Error(`Burn reverted on-chain (${burnHash}).`),
        "Burn reverted on-chain.",
        snapshot,
        "reverted_onchain",
      );
    }
  } catch (cause) {
    return fail(
      steps,
      "burn",
      cause,
      "Failed waiting for burn receipt.",
      snapshot,
    );
  }
  steps[1] = { name: "burn", state: "success", txHash: burnHash };
  listeners?.onStep?.(steps[1]);
  await settleFee(input.sourceAdapter, input.customFee);

  steps[2] = { name: "fetchAttestation", state: "pending" };
  listeners?.onStep?.(steps[2]);
  let message: IrisMessage | null;
  try {
    message = await pollMessages(
      {
        sourceDomain: input.source.cctpDomain,
        transactionHash: burnHash,
      },
      {
        network: input.network,
        ...(input.fetch && { fetch: input.fetch }),
        ...attestationPolling(input),
        ...(forwarded && { isDone: isForwardSettled }),
      },
    );
  } catch (cause) {
    return fail(
      steps,
      "fetchAttestation",
      cause,
      "Failed to fetch attestation.",
      snapshot,
    );
  }
  if (!message) {
    return fail(
      steps,
      "fetchAttestation",
      new Error("Timed out waiting for the attestation."),
      "Timed out waiting for the attestation.",
      snapshot,
      "polling_timeout",
    );
  }
  if (
    message.status !== "complete" ||
    !message.message ||
    !message.attestation
  ) {
    return fail(
      steps,
      "fetchAttestation",
      new Error(
        `Attestation incomplete after polling window (status=${message.status}).`,
      ),
      "Attestation did not finalize in time.",
      snapshot,
      "polling_timeout",
    );
  }
  snapshot.message = message.message;
  snapshot.attestation = message.attestation;
  steps[2] = { name: "fetchAttestation", state: "success" };
  listeners?.onStep?.(steps[2]);

  const destAdapter = input.destinationAdapter;
  if (forwarded || !destAdapter) {
    const outcome = awaitSolanaForward(message, steps, snapshot, listeners);
    return outcome.kind === "success"
      ? outcome
      : fail(
          steps,
          "mint",
          outcome.cause,
          outcome.message,
          snapshot,
          outcome.category,
        );
  }

  try {
    const cluster = await destAdapter.getCluster();
    if (cluster !== input.destination.cluster) {
      return fail(
        steps,
        "mint",
        new Error(
          `Destination wallet is on ${cluster}; expected ${input.destination.cluster}.`,
        ),
        "Wrong Solana cluster on the destination wallet.",
        snapshot,
      );
    }
  } catch (cause) {
    return fail(
      steps,
      "mint",
      cause,
      "Failed to read Solana cluster.",
      snapshot,
    );
  }

  // `receive_message` needs the TokenMessenger's fee_recipient as a
  // remaining account.
  const tmmProgram = new PublicKey(input.destination.tokenMessengerMinter);
  const tokenMessengerPda = deriveTokenMessenger(tmmProgram);
  let feeRecipient: PublicKey;
  try {
    const info = await destAdapter.getAccountInfo(tokenMessengerPda.toBase58());
    if (!info) {
      return fail(
        steps,
        "mint",
        new Error(
          `TokenMessenger PDA not found on cluster (${tokenMessengerPda.toBase58()}).`,
        ),
        "Solana TokenMessenger state missing.",
        snapshot,
      );
    }
    feeRecipient = parseTokenMessengerFeeRecipient(info.data);
  } catch (cause) {
    return fail(
      steps,
      "mint",
      cause,
      "Failed to read TokenMessenger state.",
      snapshot,
    );
  }

  const feeRecipientUsdcAta = getAssociatedTokenAddressSync(
    destUsdcMint,
    feeRecipient,
  );

  // receive_message already fills the 1232-byte legacy transaction, leaving
  // no room to create the account in the same transaction.
  try {
    const ataInfo = await destAdapter.getAccountInfo(
      recipientUsdcAta.toBase58(),
    );
    if (!ataInfo) {
      return fail(
        steps,
        "mint",
        new Error(
          `Recipient USDC ATA ${recipientUsdcAta.toBase58()} does not exist. Pre-create it before bridging from EVM.`,
        ),
        "Recipient USDC ATA missing on destination.",
        snapshot,
      );
    }
  } catch (cause) {
    return fail(
      steps,
      "mint",
      cause,
      "Failed to verify recipient ATA exists.",
      snapshot,
    );
  }

  let sourceTokenBytes32: Uint8Array;
  try {
    const hex = toBytes32(input.source.usdc).slice(2);
    sourceTokenBytes32 = new Uint8Array(32);
    for (let i = 0; i < 32; i++) {
      sourceTokenBytes32[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    }
  } catch (cause) {
    return fail(
      steps,
      "mint",
      cause,
      "Failed to encode source token as bytes32.",
      snapshot,
    );
  }

  const messageBytes = hexToBytes(message.message);
  const attestationBytes = hexToBytes(message.attestation);

  const payer = new PublicKey(destAdapter.address);

  let receiveInstruction: SolanaInstruction;
  try {
    const intent = buildSolanaReceiveIntent({
      destination: input.destination,
      message: messageBytes,
      attestation: attestationBytes,
      sourceDomain: input.source.cctpDomain,
      sourceTokenBytes32,
      feeRecipientUsdcAta,
      recipientUsdcAta,
      payer,
    });
    receiveInstruction = intent.instruction;
  } catch (cause) {
    return fail(
      steps,
      "mint",
      cause,
      "Failed to build receive instruction.",
      snapshot,
    );
  }

  let mintSignature: string;
  try {
    const result = await destAdapter.sendTransaction([receiveInstruction]);
    mintSignature = result.signature;
  } catch (cause) {
    return fail(
      steps,
      "mint",
      cause,
      "Failed to submit Solana mint.",
      snapshot,
    );
  }

  steps[3] = {
    name: "mint",
    state: "pending",
    txHash: mintSignature,
    forwarded: false,
  };
  listeners?.onStep?.(steps[3]);

  try {
    const receipt = await destAdapter.confirmTransaction(mintSignature);
    if (receipt.status === "reverted") {
      return fail(
        steps,
        "mint",
        new Error(`Mint reverted on Solana (${mintSignature}).`),
        "Mint reverted on Solana.",
        snapshot,
        "reverted_onchain",
      );
    }
  } catch (cause) {
    return fail(
      steps,
      "mint",
      cause,
      "Failed waiting for Solana mint confirmation.",
      snapshot,
    );
  }

  steps[3] = {
    name: "mint",
    state: "success",
    txHash: mintSignature,
    forwarded: false,
  };
  listeners?.onStep?.(steps[3]);

  return {
    kind: "success",
    finalTxHash: mintSignature,
    steps,
  };
}

function hexToBytes(hex: `0x${string}` | string): Uint8Array {
  const stripped = hex.startsWith("0x") ? hex.slice(2) : hex;
  const out = new Uint8Array(stripped.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(stripped.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function fail(
  steps: Step[],
  stepName: StepName,
  cause: unknown,
  fallbackMessage: string,
  snapshot: BridgeRecoverySnapshot,
  category?: Parameters<typeof toWhiskError>[2],
): SendFailure {
  const error: WhiskError = toWhiskError(cause, fallbackMessage, category);
  const idx = steps.findIndex((s) => s.name === stepName);
  if (idx !== -1) {
    const prev = steps[idx];
    if (prev) {
      const next: Step = {
        ...prev,
        state: "error",
        errorMessage: error.message,
      };
      if (error.category) next.errorCategory = error.category;
      steps[idx] = next;
    }
  }
  return {
    kind: "failure",
    error,
    steps,
    raw: snapshot,
  };
}
