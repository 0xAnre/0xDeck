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
  const selectedSourceId = draft.sourceInstanceId
  const selectedSourceMissing =
    selectedSourceId !== null &&
    !instances.some((instance) => instance.id === selectedSourceId)

  const handleSave = () => {
    onSave(sanitizeRollingVwapDistanceSettings(draft))
    onCancel()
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
                value={selectedSourceId ?? AUTOMATIC_SOURCE_VALUE}
                onValueChange={(value) => {
                  setDraft((current) => ({
                    ...current,
                    sourceInstanceId:
                      value === AUTOMATIC_SOURCE_VALUE ? null : value,
                  }))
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
                first instance, and with no instance falls back to the standard
                Rolling VWAP window — no overlay is added. A missing selected
                source is never replaced silently; the pane shows an unavailable
                state until you pick one.
              </FieldDescription>
            </Field>
          </section>

          <section className="space-y-2">
            <p className="font-medium text-foreground">Threshold</p>
            <Field>
              <FieldLabel htmlFor="rolling-vwap-distance-threshold">
                Percent
              </FieldLabel>
              <Input
                id="rolling-vwap-distance-threshold"
                type="number"
                min={0}
                step={0.1}
                value={draft.thresholdPercent}
                onChange={(event) =>
                  setDraft((current) => ({
                    ...current,
                    thresholdPercent: Number(event.target.value),
                  }))
                }
              />
              <FieldDescription>
                Bars strictly above the threshold are green, strictly below are
                red and an exact match is neutral. The dashed reference line
                marks the threshold. Negative or invalid values fall back to 0%.
              </FieldDescription>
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
 * Draft-based Rolling VWAP distance settings: source, threshold and distance
 * line edit a local draft; `Save` commits through the panel's update path
 * (storage + chart), and `Cancel`, `X`, `Esc` and outside click discard it
 * without writing storage.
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
            centre, in its own pane.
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
