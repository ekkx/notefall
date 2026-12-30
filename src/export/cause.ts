import type { ExportCause } from '../usage/events'
import { EncoderFailed, MuxerEmptyOutput, StepFailed, UserError } from './errors'

/** By the exception's name. An encoder's error usually comes as `EncoderFailed`, but its flush can reject with the raw one first. */
const BY_NAME: Record<string, ExportCause> = {
  EncodingError: 'encoder',
  OperationError: 'encoder',
  NotSupportedError: 'not_supported',
  QuotaExceededError: 'disk_full',
  NotAllowedError: 'file_write',
  NotFoundError: 'file_write',
  NoModificationAllowedError: 'file_write',
  // an allocation that failed
  RangeError: 'memory',
}

/** Why an export failed, as a fixed code for the usage event. The error itself goes to the console only. */
export function exportCause(error: unknown): ExportCause {
  if (error instanceof UserError) return error.reason
  if (error instanceof EncoderFailed) return 'encoder'
  if (error instanceof MuxerEmptyOutput) return 'empty_file'
  if (error instanceof StepFailed) {
    const own = exportCause(error.error)
    return own === 'other' ? error.step : own
  }
  return BY_NAME[(error as Error | null)?.name ?? ''] ?? 'other'
}
