import { isForwardDone, type IrisMessage } from "@usewhisk/cctp";
import type { WhiskErrorCategory } from "../../errors/errors.js";
import type { Step } from "../../types/step.js";
import type { SendListeners, SendResult } from "../types.js";
import type { BridgeRecoverySnapshot } from "./execute.js";

/**
 * Iris can report a message complete before the relayer has picked it up,
 * with no forward state yet, so a forwarded burn waits for the forward itself.
 */
export function isForwardSettled(message: IrisMessage): boolean {
  return isForwardDone(message) || message.forwardState === "FAILED";
}

export type SolanaForwardFailure = {
  kind: "failure";
  cause: Error;
  message: string;
  category: WhiskErrorCategory;
};

/**
 * Settles the mint step of a burn Circle forwards into Solana. A failed or
 * unfinished forward leaves the attested message in the snapshot, so a Solana
 * wallet can still mint it through recovery.
 */
export function awaitSolanaForward(
  message: IrisMessage,
  steps: Step[],
  snapshot: BridgeRecoverySnapshot,
  listeners: SendListeners | undefined,
): Extract<SendResult, { kind: "success" }> | SolanaForwardFailure {
  if (isForwardDone(message)) {
    snapshot.forwardTxHash = message.forwardTxHash ?? undefined;
    steps[3] = {
      name: "mint",
      state: "success",
      forwarded: true,
      ...(message.forwardTxHash ? { txHash: message.forwardTxHash } : {}),
    };
    listeners?.onStep?.(steps[3]);
    return {
      kind: "success",
      ...(message.forwardTxHash && { finalTxHash: message.forwardTxHash }),
      steps,
    };
  }
  if (message.forwardState === "FAILED") {
    return {
      kind: "failure",
      cause: new Error("Forwarder reported FAILED on the Solana mint."),
      message:
        "Circle could not mint on Solana. Connect a Solana wallet to finish the transfer from recovery.",
      category: "failed_offchain",
    };
  }
  return {
    kind: "failure",
    cause: new Error(
      `Forwarder did not finalize within the polling window (state=${
        message.forwardState ?? "unknown"
      }).`,
    ),
    message: "Forwarder did not finalize in time.",
    category: "polling_timeout",
  };
}
