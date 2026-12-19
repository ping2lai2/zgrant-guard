// T2 (antigravity): ZIP-321 request from an approved decision and strict reconciliation.
import type { Decision, ReconcileResult, WalletMemoResult } from './types.ts';

export function paymentMemo(decision: Decision): string {
  throw new Error('not implemented: paymentMemo');
}

export function buildRequest(decision: Decision): string {
  throw new Error('not implemented: buildRequest');
}

export function reconcile(uri: string, decision: Decision): ReconcileResult {
  throw new Error('not implemented: reconcile');
}

export function checkWalletMemo(text: string, decision: Decision): WalletMemoResult {
  throw new Error('not implemented: checkWalletMemo');
}
