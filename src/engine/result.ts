// src/engine/result.ts
import type { ApiErrorCode } from '../types.js';

export type FailureDetails = Record<string, unknown>;

export type Result<T = void> =
  | { ok: true; data?: T }
  | Failure;

/** 仅供失败分支使用的返回类型，可赋给任意 Result<T>。 */
export type Failure = {
  ok: false;
  code: ApiErrorCode;
  message: string;
  /** 机器可读的失败细节；无额外信息的失败可省略。 */
  details?: FailureDetails;
};
