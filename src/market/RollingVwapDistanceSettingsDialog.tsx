import { useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import {
  sanitizeRollingVwapDistanceSettings,
  type RollingVwapDistanceSettings,
} from '@/market/rollingVwapDistance'
import { RollingVwapTimeWindowFields } from '@/market/RollingVwapTimeWindowFields'
import { ColorOpacityField } from '@/widgetSettings/ColorOpacityField'
import { LineChartStrokeSelectFields } from '@/widgetSettings/LineChartStrokeSelectFields'
import {
  CHART_SETTINGS_DIALOG_BODY_CLASS,
  CHART_SETTINGS_DIALOG_CONTENT_CLASS,
  CHART_SETTINGS_DIALOG_OVERLAY_CLASS,
} from '@/widgetSettings/chartSettingsDialogLayout'

/** Transient validation message for a repaired (non-anchored) level pair. */
const LEVEL_PAIR_RESET_MESSAGE = 'Levels must include 0%: reset to +1% / -1%.'

type RollingVwapDistanceSettingsDialogProps = {
  open: boolean
  settings: RollingVwapDistanceSettings
  returnFocusId: string
  onOpenChange: (open: boolean) => void
  onSave: (settings: RollingVwapDistanceSettings) => void
}

function RollingVwapDistanceSettingsDialogBody({
  savedSettings,
  onCancel,
  onSave,
}: {
  savedSettings: RollingVwapDistanceSettings
  onCancel: () => void
  onSave: (settings: RollingVwapDistanceSettings) => void
}) {
  const [draft, setDraft] = useState<RollingVwapDistanceSettings>(() =>
    sanitizeRollingVwapDistanceSettings(savedSettings),
  )
  /**
   * Transient invalid-pair notice: set only when `sanitizeDraftLevels` actually
   * repaired the pair, cleared by the next edit. It is a validation message, so
   * it is never rendered as standing prose.
   */
  const [levelPairReset, setLevelPairReset] = useState(false)

  const handleSave = () => {
    onSave(sanitizeRollingVwapDistanceSettings(draft))
    onCancel()
  }

  /** Every draft edit clears the previous invalid-pair notice. */
  const updateDraft = (
    update: (current: RollingVwapDistanceSettings) => RollingVwapDistanceSettings,
  ) => {
    setLevelPairReset(false)
    setDraft(update)
  }

  // RSI parity: sanitizing on blur/Enter rewrites the draft only, never
  // storage, so a partially typed or inverted pair is corrected visibly before
  // `Save` commits it. The notice appears only when the reset really fired.
  const sanitizeDraftLevels = () => {
    const sanitized = sanitizeRollingVwapDistanceSettings(draft)
    const repaired =
      sanitized.upperLevelPercent !== draft.upperLevelPercent ||
      sanitized.lowerLevelPercent !== draft.lowerLevelPercent
    if (!repaired) return
    setLevelPairReset(true)
    setDraft((current) => ({
      ...current,
      upperLevelPercent: sanitized.upperLevelPercent,
      lowerLevelPercent: sanitized.lowerLevelPercent,
    }))
  }

  return (
    <>
      <div className={`${CHART_SETTINGS_DIALOG_BODY_CLASS} text-xs`}>
        <FieldGroup>
          {/* The pane always computes its own Rolling VWAP, so its window is the
              only period control: the shared overlay fields, no source block. */}
          <RollingVwapTimeWindowFields
            idPrefix="rolling-vwap-distance"
            value={draft.windowSettings}
            onChange={(window) =>
              updateDraft((current) => ({
                ...current,
                windowSettings: { ...current.windowSettings, ...window },
              }))
            }
          />

          <section className="space-y-2">
            <p className="font-medium text-foreground">Levels</p>
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="rolling-vwap-distance-upper-level">
                  Upper level (%)
                </FieldLabel>
                <Input
                  id="rolling-vwap-distance-upper-level"
                  type="number"
                  min={0}
                  step={0.1}
                  value={draft.upperLevelPercent}
                  onChange={(event) =>
                    updateDraft((current) => ({
                      ...current,
                      upperLevelPercent: Number(event.target.value),
                    }))
                  }
                  onBlur={sanitizeDraftLevels}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') sanitizeDraftLevels()
                  }}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="rolling-vwap-distance-lower-level">
                  Lower level (%)
                </FieldLabel>
                <Input
                  id="rolling-vwap-distance-lower-level"
                  type="number"
                  max={0}
                  step={0.1}
                  value={draft.lowerLevelPercent}
                  onChange={(event) =>
                    updateDraft((current) => ({
                      ...current,
                      lowerLevelPercent: Number(event.target.value),
                    }))
                  }
                  onBlur={sanitizeDraftLevels}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') sanitizeDraftLevels()
                  }}
                />
              </Field>
            </FieldGroup>
            {levelPairReset ? (
              <FieldError>{LEVEL_PAIR_RESET_MESSAGE}</FieldError>
            ) : null}
          </section>

          <section>
            <Field orientation="horizontal">
              <input
                id="rolling-vwap-distance-threshold-glow"
                type="checkbox"
                checked={draft.thresholdGlow}
                onChange={(event) =>
                  updateDraft((current) => ({
                    ...current,
                    thresholdGlow: event.target.checked,
                  }))
                }
              />
              <FieldLabel htmlFor="rolling-vwap-distance-threshold-glow">
                Threshold Glow
              </FieldLabel>
            </Field>
          </section>

          <section className="space-y-2">
            <p className="font-medium text-foreground">Distance line</p>
            <ColorOpacityField
              id="rolling-vwap-distance-line-color"
              label="Color"
              color={draft.lineColor}
              opacityPercent={draft.lineOpacity}
              lineStyle={draft.lineStyle}
              onColorChange={(lineColor) =>
                updateDraft((current) => ({ ...current, lineColor }))
              }
              onOpacityChange={(lineOpacity) =>
                updateDraft((current) => ({ ...current, lineOpacity }))
              }
              onLineStyleChange={(lineStyle) =>
                updateDraft((current) => ({ ...current, lineStyle }))
              }
            />
            <LineChartStrokeSelectFields
              widthId="rolling-vwap-distance-line-width"
              lineWidth={draft.lineWidth}
              onLineWidthChange={(lineWidth) =>
                updateDraft((current) => ({ ...current, lineWidth }))
              }
            />
          </section>
        </FieldGroup>
      </div>
      <DialogFooter className="shrink-0">
        <Button type="button" variant="outline" size="sm" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="button" size="sm" onClick={handleSave}>
          Save
        </Button>
      </DialogFooter>
    </>
  )
}

/**
 * Draft-based Rolling VWAP distance settings: the pane's own Rolling VWAP time
 * window and minimum-bars floor, the upper/lower percentage levels, the
 * threshold glow and the distance line edit a local draft; `Save` commits
 * through the panel's update path (storage + chart), and `Cancel`, `X`, `Esc`
 * and outside click discard it without writing storage.
 *
 * There is no source control: the pane always computes its own Rolling VWAP, so
 * the window above is its whole period configuration.
 */
export function RollingVwapDistanceSettingsDialog({
  open,
  settings,
  returnFocusId,
  onOpenChange,
  onSave,
}: RollingVwapDistanceSettingsDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className={CHART_SETTINGS_DIALOG_CONTENT_CLASS}
        overlayClassName={CHART_SETTINGS_DIALOG_OVERLAY_CLASS}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          document.getElementById(returnFocusId)?.focus()
        }}
      >
        <DialogHeader className="shrink-0">
          <DialogTitle>Rolling VWAP distance</DialogTitle>
          {/* Radix needs an accessible description; keeping it screen-reader
              only leaves the dialog free of standing prose. */}
          <DialogDescription className="sr-only">
            Signed distance from the pane&apos;s own Rolling VWAP centre.
          </DialogDescription>
        </DialogHeader>
        {open ? (
          <RollingVwapDistanceSettingsDialogBody
            savedSettings={settings}
            onCancel={() => onOpenChange(false)}
            onSave={onSave}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
