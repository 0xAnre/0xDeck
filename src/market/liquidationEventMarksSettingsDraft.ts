/**
 * Draft / diff logic for `LiquidationEventMarksSettingsDialog`.
 *
 * Same draft + Save contract as the other chart settings dialogs: the dialog
 * edits a local copy, `Save` commits only the changed fields through the
 * existing settings callback, and `Cancel` / `X` / `Esc` / outside click
 * discard the draft without touching storage. Pure functions only.
 *
 * An empty number input is a draft `NaN`, which sanitizes back to the stored
 * value instead of the app default, so clearing a field and pressing `Save`
 * cannot silently reset a deliberate threshold.
 */
import {
  DEFAULT_LIQUIDATION_EVENT_MARKS_SETTINGS,
  LIQUIDATION_EVENT_MARKS_MAX_THRESHOLD_USD,
  LIQUIDATION_EVENT_MARKS_MIN_THRESHOLD_USD,
  type LiquidationEventMarksSettings,
} from './liquidationEventMarksSettings.ts'

export type LiquidationEventMarksSettingsDraft = {
  minNotionalUsd: number
  showLong: boolean
  showShort: boolean
  labelThresholdUsd: number
}

export type LiquidationEventMarksSettingsDraftPatch = Partial<LiquidationEventMarksSettingsDraft>

export function liquidationEventMarksSettingsDraftFrom(
  settings: LiquidationEventMarksSettings,
): LiquidationEventMarksSettingsDraft {
  return {
    minNotionalUsd: settings.minNotionalUsd,
    showLong: settings.showLong,
    showShort: settings.showShort,
    labelThresholdUsd: settings.labelThresholdUsd,
  }
}

function clampThreshold(value: number, minimumUsd: number): number {
  return Math.min(
    LIQUIDATION_EVENT_MARKS_MAX_THRESHOLD_USD,
    Math.max(minimumUsd, Math.round(value)),
  )
}

/** Draft values that survive `Save`: numbers clamp, an empty field keeps the stored value. */
export function sanitizeLiquidationEventMarksSettingsDraft(
  initial: LiquidationEventMarksSettingsDraft,
  draft: LiquidationEventMarksSettingsDraft,
): LiquidationEventMarksSettingsDraft {
  return {
    minNotionalUsd: Number.isFinite(draft.minNotionalUsd)
      ? clampThreshold(draft.minNotionalUsd, LIQUIDATION_EVENT_MARKS_MIN_THRESHOLD_USD)
      : initial.minNotionalUsd,
    showLong: typeof draft.showLong === 'boolean' ? draft.showLong : initial.showLong,
    showShort: typeof draft.showShort === 'boolean' ? draft.showShort : initial.showShort,
    labelThresholdUsd: Number.isFinite(draft.labelThresholdUsd)
      ? clampThreshold(
          draft.labelThresholdUsd,
          // Labels may be turned on for every drawn mark.
          0,
        )
      : initial.labelThresholdUsd,
  }
}

export function liquidationEventMarksSettingsDraftPatch(
  initial: LiquidationEventMarksSettingsDraft,
  draft: LiquidationEventMarksSettingsDraft,
): LiquidationEventMarksSettingsDraftPatch {
  const patch: LiquidationEventMarksSettingsDraftPatch = {}
  if (draft.minNotionalUsd !== initial.minNotionalUsd) {
    patch.minNotionalUsd = draft.minNotionalUsd
  }
  if (draft.showLong !== initial.showLong) patch.showLong = draft.showLong
  if (draft.showShort !== initial.showShort) patch.showShort = draft.showShort
  if (draft.labelThresholdUsd !== initial.labelThresholdUsd) {
    patch.labelThresholdUsd = draft.labelThresholdUsd
  }
  return patch
}

export function isLiquidationEventMarksSettingsDraftPatchEmpty(
  patch: LiquidationEventMarksSettingsDraftPatch,
): boolean {
  return Object.keys(patch).length === 0
}

/** Fresh default draft, exported for callers that need one without settings. */
export function createDefaultLiquidationEventMarksSettingsDraft(): LiquidationEventMarksSettingsDraft {
  return liquidationEventMarksSettingsDraftFrom(DEFAULT_LIQUIDATION_EVENT_MARKS_SETTINGS)
}
