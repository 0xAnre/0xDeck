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
  LIQUIDATION_EVENT_MARKS_PAGE_BUDGET_SUMMARY,
} from '@/market/liquidationEventMarksData'
import {
  LIQUIDATION_EVENT_MARKS_SOURCE_LABEL,
  LIQUIDATION_EVENT_MARKS_SOURCE_NOTE,
} from '@/market/liquidationEventMarksLabel'
import {
  liquidationEventMarksSettingsDraftFrom,
  liquidationEventMarksSettingsDraftPatch,
  sanitizeLiquidationEventMarksSettingsDraft,
  type LiquidationEventMarksSettingsDraft,
  type LiquidationEventMarksSettingsDraftPatch,
} from '@/market/liquidationEventMarksSettingsDraft'
import {
  LIQUIDATION_EVENT_MARKS_MAX_THRESHOLD_USD,
  LIQUIDATION_EVENT_MARKS_MIN_THRESHOLD_USD,
  LIQUIDATION_EVENT_MARKS_THRESHOLD_STEP_USD,
  type LiquidationEventMarksSettings,
} from '@/market/liquidationEventMarksSettings'
import {
  CHART_SETTINGS_DIALOG_BODY_CLASS,
  CHART_SETTINGS_DIALOG_CONTENT_CLASS,
  CHART_SETTINGS_DIALOG_OVERLAY_CLASS,
} from '@/widgetSettings/chartSettingsDialogLayout'

const NOTIONAL_INPUT_CLASS =
  'h-8 w-full rounded-md border border-input bg-input/20 px-2 text-sm tabular-nums'

type LiquidationEventMarksSettingsDialogProps = {
  open: boolean
  settings: LiquidationEventMarksSettings
  returnFocusId: string
  onOpenChange: (open: boolean) => void
  onSettingsChange: (settings: LiquidationEventMarksSettings) => void
}

function notionalInputValue(value: number): string {
  return Number.isFinite(value) ? String(value) : ''
}

/**
 * Draft-based settings for the Liquidation Event Marks overlay.
 *
 * The dialog exposes exactly the three settings the object owns — minimum
 * notional, the two side toggles and the label threshold — and states the data
 * source (Issue #301): the marks are Binance USD-M executions on either candle
 * exchange, labelled `Binance liquidations` in the body and drawn at their raw
 * Binance prices. It deliberately has **no colour, opacity or width control**:
 * the side pair is fixed semantic data (long red, short green) and
 * length/thickness/opacity encode the event's notional. That omission is
 * documented in `docs/CHART-OBJECT-STANDARD.md#liquidation-event-marks-292-must`
 * and stated in the dialog body so it never reads as a missing control. No
 * setting is exchange-specific: the same persisted record applies on both
 * candle exchanges.
 */
function LiquidationEventMarksSettingsDialogBody({
  settings,
  onCancel,
  onSubmit,
}: {
  settings: LiquidationEventMarksSettings
  onCancel: () => void
  onSubmit: (patch: LiquidationEventMarksSettingsDraftPatch) => void
}) {
  const [initial] = useState<LiquidationEventMarksSettingsDraft>(() =>
    liquidationEventMarksSettingsDraftFrom(settings),
  )
  const [draft, setDraft] = useState<LiquidationEventMarksSettingsDraft>(initial)

  return (
    <>
      <div className={CHART_SETTINGS_DIALOG_BODY_CLASS}>
        <FieldGroup>
          <Field>
            <FieldLabel>Source</FieldLabel>
            <FieldDescription>
              <span data-testid="liquidation-event-marks-source">
                {LIQUIDATION_EVENT_MARKS_SOURCE_LABEL}
              </span>
            </FieldDescription>
            <FieldDescription>{LIQUIDATION_EVENT_MARKS_SOURCE_NOTE}</FieldDescription>
          </Field>

          <Field>
            <FieldLabel htmlFor="liquidation-event-marks-min-notional">
              Minimum notional (USD)
            </FieldLabel>
            <Input
              id="liquidation-event-marks-min-notional"
              type="number"
              inputMode="decimal"
              min={LIQUIDATION_EVENT_MARKS_MIN_THRESHOLD_USD}
              max={LIQUIDATION_EVENT_MARKS_MAX_THRESHOLD_USD}
              step={LIQUIDATION_EVENT_MARKS_THRESHOLD_STEP_USD}
              className={NOTIONAL_INPUT_CLASS}
              value={notionalInputValue(draft.minNotionalUsd)}
              onChange={(event) => {
                const next = event.target.value
                setDraft((current) => ({
                  ...current,
                  minNotionalUsd: next.trim() === '' ? Number.NaN : Number(next),
                }))
              }}
            />
            <FieldDescription>
              Events below this value are not drawn at all. This value is also the
              anchor of the length/thickness/opacity scale, so changing it rescales
              every mark. Raising it hides loaded marks and requests nothing; lowering
              it again brings them back. Minimum ${LIQUIDATION_EVENT_MARKS_MIN_THRESHOLD_USD.toLocaleString('en-US')}.
            </FieldDescription>
          </Field>

          <Field>
            <FieldLabel>Sides</FieldLabel>
            <div className="flex flex-col gap-2">
              <Field orientation="horizontal" className="w-auto">
                <input
                  id="liquidation-event-marks-show-long"
                  type="checkbox"
                  checked={draft.showLong}
                  className="size-3.5 shrink-0 accent-primary"
                  onChange={(event) => {
                    const checked = event.target.checked
                    setDraft((current) => ({ ...current, showLong: checked }))
                  }}
                />
                <FieldLabel htmlFor="liquidation-event-marks-show-long">
                  Long liquidations (red)
                </FieldLabel>
              </Field>
              <Field orientation="horizontal" className="w-auto">
                <input
                  id="liquidation-event-marks-show-short"
                  type="checkbox"
                  checked={draft.showShort}
                  className="size-3.5 shrink-0 accent-primary"
                  onChange={(event) => {
                    const checked = event.target.checked
                    setDraft((current) => ({ ...current, showShort: checked }))
                  }}
                />
                <FieldLabel htmlFor="liquidation-event-marks-show-short">
                  Short liquidations (green)
                </FieldLabel>
              </Field>
            </div>
            <FieldDescription>
              Two independent toggles. Unchecking a side hides its marks without
              changing the data or the other side.
            </FieldDescription>
          </Field>

          <Field>
            <FieldLabel htmlFor="liquidation-event-marks-label-threshold">
              Label threshold (USD)
            </FieldLabel>
            <Input
              id="liquidation-event-marks-label-threshold"
              type="number"
              inputMode="decimal"
              min={0}
              max={LIQUIDATION_EVENT_MARKS_MAX_THRESHOLD_USD}
              step={LIQUIDATION_EVENT_MARKS_THRESHOLD_STEP_USD}
              className={NOTIONAL_INPUT_CLASS}
              value={notionalInputValue(draft.labelThresholdUsd)}
              onChange={(event) => {
                const next = event.target.value
                setDraft((current) => ({
                  ...current,
                  labelThresholdUsd: next.trim() === '' ? Number.NaN : Number(next),
                }))
              }}
            />
            <FieldDescription>
              Only marks at or above this notional keep a permanent value label.
              It is a fixed threshold, never “the largest few in view”, so labels do
              not change while panning. Hover explains every mark. Set 0 to label
              every drawn mark.
            </FieldDescription>
          </Field>

          <FieldDescription>
            Side colours are fixed semantic data: long liquidations red
            (#EF4444), short liquidations green (#22C55E), from the shared pair.
            Length, thickness and opacity encode the notional on a fixed log scale
            anchored at the minimum notional, so this object has no colour,
            opacity or width setting.
          </FieldDescription>

          <FieldDescription>{LIQUIDATION_EVENT_MARKS_PAGE_BUDGET_SUMMARY}</FieldDescription>
        </FieldGroup>
      </div>
      <DialogFooter className="shrink-0">
        <Button type="button" variant="outline" size="sm" onClick={onCancel}>
          Cancel
        </Button>
        <Button
          type="button"
          size="sm"
          data-testid="liquidation-event-marks-save"
          onClick={() =>
            onSubmit(
              liquidationEventMarksSettingsDraftPatch(
                initial,
                sanitizeLiquidationEventMarksSettingsDraft(initial, draft),
              ),
            )
          }
        >
          Save
        </Button>
      </DialogFooter>
    </>
  )
}

export function LiquidationEventMarksSettingsDialog({
  open,
  settings,
  returnFocusId,
  onOpenChange,
  onSettingsChange,
}: LiquidationEventMarksSettingsDialogProps) {
  const handleSave = (patch: LiquidationEventMarksSettingsDraftPatch) => {
    if (Object.keys(patch).length > 0) {
      onSettingsChange({ ...settings, ...patch })
    }
    onOpenChange(false)
  }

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
          <DialogTitle>Liquidation Event Marks settings</DialogTitle>
          <DialogDescription>
            Real Binance USD-M BTCUSDT liquidation executions: one horizontal mark
            per event, at its raw execution price inside the candle that contains
            it. The events are Binance data on either candle exchange.
          </DialogDescription>
        </DialogHeader>
        {open ? (
          <LiquidationEventMarksSettingsDialogBody
            settings={settings}
            onCancel={() => onOpenChange(false)}
            onSubmit={handleSave}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
