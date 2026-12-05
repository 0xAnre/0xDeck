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
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  sanitizeRollingVwapDistanceSettings,
  type RollingVwapDistanceSettings,
} from '@/market/rollingVwapDistance'
import { RollingVwapTimeWindowFields } from '@/market/RollingVwapTimeWindowFields'
import {
  rollingVwapInstanceDisplayLabel,
  rollingVwapInstancePeriodLabel,
  type RollingVwapInstance,
} from '@/market/rollingVwapInstances'
import { ColorOpacityField } from '@/widgetSettings/ColorOpacityField'
import { LineChartStrokeSelectFields } from '@/widgetSettings/LineChartStrokeSelectFields'
import {
  CHART_SETTINGS_DIALOG_BODY_CLASS,
  CHART_SETTINGS_DIALOG_CONTENT_CLASS,
  CHART_SETTINGS_DIALOG_OVERLAY_CLASS,
} from '@/widgetSettings/chartSettingsDialogLayout'
import type { CandleInterval } from '@/market/types'

/** Select value that writes `sourceInstanceId: null` (documented Automatic). */
const AUTOMATIC_SOURCE_VALUE = '__automatic__'

/** Select value for the explicit standalone window (`standardWindowSource`). */
const STANDARD_WINDOW_SOURCE_VALUE = '__standard_window__'


type RollingVwapDistanceSettingsDialogProps = {
  open: boolean
  settings: RollingVwapDistanceSettings
  instances: readonly RollingVwapInstance[]
  interval: CandleInterval
  returnFocusId: string
  onOpenChange: (open: boolean) => void
  onSave: (settings: RollingVwapDistanceSettings) => void
}

function instanceOptionLabel(
  instance: RollingVwapInstance,
  interval: CandleInterval,
): string {
  const suffix = instance.enabled ? '' : ' (hidden)'
  return `${rollingVwapInstanceDisplayLabel(instance)} · ${rollingVwapInstancePeriodLabel(
    instance,
    interval,
  )}${suffix}`
}

function RollingVwapDistanceSettingsDialogBody({
  savedSettings,
  instances,
  interval,
  onCancel,
  onSave,
}: {
  savedSettings: RollingVwapDistanceSettings
  instances: readonly RollingVwapInstance[]
  interval: CandleInterval
  onCancel: () => void
  onSave: (settings: RollingVwapDistanceSettings) => void
}) {
  const [draft, setDraft] = useState<RollingVwapDistanceSettings>(() =>
    sanitizeRollingVwapDistanceSettings(savedSettings),
  )
  const selectedSourceId = draft.standardWindowSource ? null : draft.sourceInstanceId
  const selectedSourceValue = draft.standardWindowSource
    ? STANDARD_WINDOW_SOURCE_VALUE
    : (selectedSourceId ?? AUTOMATIC_SOURCE_VALUE)
  const selectedSourceMissing =
    !draft.standardWindowSource &&
    selectedSourceId !== null &&
    !instances.some((instance) => instance.id === selectedSourceId)

  const handleSave = () => {
    onSave(sanitizeRollingVwapDistanceSettings(draft))
    onCancel()
  }

  // RSI parity: sanitizing on blur/Enter rewrites the draft only, never
  // storage, so a partially typed or inverted pair is corrected visibly before
  // `Save` commits it.
  const sanitizeDraftThresholds = () => {
    setDraft((current) => {
      const sanitized = sanitizeRollingVwapDistanceSettings(current)
      return {
        ...current,
        upperThresholdPercent: sanitized.upperThresholdPercent,
        lowerThresholdPercent: sanitized.lowerThresholdPercent,
      }
    })
  }

  return (
    <>
      <div className={`${CHART_SETTINGS_DIALOG_BODY_CLASS} text-xs`}>
        <FieldGroup>
          <section className="space-y-2">
            <p className="font-medium text-foreground">Source</p>
            <Field>
              <FieldLabel htmlFor="rolling-vwap-distance-source">Rolling VWAP</FieldLabel>
              <Select
                value={selectedSourceValue}
                onValueChange={(value) => {
                  setDraft((current) => {
                    if (value === STANDARD_WINDOW_SOURCE_VALUE) {
                      return {
                        ...current,
                        sourceInstanceId: null,
                        standardWindowSource: true,
                      }
                    }
                    return {
                      ...current,
                      sourceInstanceId: value === AUTOMATIC_SOURCE_VALUE ? null : value,
                      standardWindowSource: false,
                    }
                  })
                }}
              >
                <SelectTrigger
                  id="rolling-vwap-distance-source"
                  className="w-full"
                  size="default"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value={AUTOMATIC_SOURCE_VALUE}>
                      Automatic (first instance, else standard window)
                    </SelectItem>
                    <SelectItem value={STANDARD_WINDOW_SOURCE_VALUE}>
                      Standard window (configured below)
                    </SelectItem>
                    {instances.map((instance) => (
                      <SelectItem key={instance.id} value={instance.id}>
                        {instanceOptionLabel(instance, interval)}
                      </SelectItem>
                    ))}
                    {selectedSourceMissing && selectedSourceId !== null ? (
                      <SelectItem value={selectedSourceId} disabled>
                        Selected source unavailable
                      </SelectItem>
                    ) : null}
                  </SelectGroup>
                </SelectContent>
              </Select>
              <FieldDescription>
                Automatic uses the first enabled Rolling VWAP instance, else the
                first instance, and with no instance falls back to the
                standalone window below — no overlay is added. Standard window
                always uses that standalone window, even while instances exist.
                A missing selected source is never replaced silently; the pane
                shows an unavailable state until you pick one.
              </FieldDescription>
            </Field>
          </section>

          <section className="space-y-2">
            <p className="font-medium text-foreground">Standalone window</p>
            <FieldDescription>
              The Rolling VWAP time window used by Automatic when no instance
              exists, and by the Standard window source. It is the same window
              an overlay instance would run — same controls, defaults,
              validation and Rolling VWAP calculation — and adds no overlay.
              With an instance source selected, the pane follows that
              instance's own settings instead.
            </FieldDescription>
            <RollingVwapTimeWindowFields
              idPrefix="rolling-vwap-distance"
              value={draft.standardWindowSettings}
              onChange={(window) =>
                setDraft((current) => ({
                  ...current,
                  standardWindowSettings: { ...current.standardWindowSettings, ...window },
                }))
              }
            />
          </section>

          <section className="space-y-2">
            <p className="font-medium text-foreground">Thresholds</p>
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="rolling-vwap-distance-upper-threshold">
                  Upper level (%)
                </FieldLabel>
                <Input
                  id="rolling-vwap-distance-upper-threshold"
                  type="number"
                  min={0}
                  step={0.1}
                  value={draft.upperThresholdPercent}
                  onChange={(event) =>
                    setDraft((current) => ({
                      ...current,
                      upperThresholdPercent: Number(event.target.value),
                    }))
                  }
                  onBlur={sanitizeDraftThresholds}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') sanitizeDraftThresholds()
                  }}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="rolling-vwap-distance-lower-threshold">
                  Lower level (%)
                </FieldLabel>
                <Input
                  id="rolling-vwap-distance-lower-threshold"
                  type="number"
                  min={0}
                  step={0.1}
                  value={draft.lowerThresholdPercent}
                  onChange={(event) =>
                    setDraft((current) => ({
                      ...current,
                      lowerThresholdPercent: Number(event.target.value),
                    }))
                  }
                  onBlur={sanitizeDraftThresholds}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') sanitizeDraftThresholds()
                  }}
                />
              </Field>
              <Field orientation="horizontal">
                <input
                  id="rolling-vwap-distance-threshold-glow"
                  type="checkbox"
                  checked={draft.thresholdGlow}
                  onChange={(event) =>
                    setDraft((current) => ({
                      ...current,
                      thresholdGlow: event.target.checked,
                    }))
                  }
                />
                <FieldLabel htmlFor="rolling-vwap-distance-threshold-glow">
                  Threshold Glow
                </FieldLabel>
              </Field>
            </FieldGroup>
            <FieldDescription>
              Two independent percentage levels, like the RSI range. Distances
              at or above the upper level are green, at or below the lower
              level are red, and the band strictly between them stays neutral.
              Each dashed line marks its own level and Threshold Glow shows the
              area between the trace and the level it exceeds. A negative or
              invalid level falls back to its default, and an upper level below
              the lower one resets the pair to the default 1% / 0.25%.
            </FieldDescription>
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
                setDraft((current) => ({ ...current, lineColor }))
              }
              onOpacityChange={(lineOpacity) =>
                setDraft((current) => ({ ...current, lineOpacity }))
              }
              onLineStyleChange={(lineStyle) =>
                setDraft((current) => ({ ...current, lineStyle }))
              }
            />
            <LineChartStrokeSelectFields
              widthId="rolling-vwap-distance-line-width"
              lineWidth={draft.lineWidth}
              onLineWidthChange={(lineWidth) =>
                setDraft((current) => ({ ...current, lineWidth }))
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
 * Draft-based Rolling VWAP distance settings: source, the upper/lower
 * percentage levels, the threshold glow and the distance line edit a local
 * draft; `Save` commits through the panel's update path (storage + chart), and
 * `Cancel`, `X`, `Esc` and outside click discard it without writing storage.
 */
export function RollingVwapDistanceSettingsDialog({
  open,
  settings,
  instances,
  interval,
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
          <DialogTitle>Rolling VWAP distance settings</DialogTitle>
          <DialogDescription>
            Absolute distance between each close and the selected Rolling VWAP
            centre, in its own pane, with an upper and a lower percentage level.
          </DialogDescription>
        </DialogHeader>
        {open ? (
          <RollingVwapDistanceSettingsDialogBody
            savedSettings={settings}
            instances={instances}
            interval={interval}
            onCancel={() => onOpenChange(false)}
            onSave={onSave}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
