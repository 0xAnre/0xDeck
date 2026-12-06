import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import type { RollingVwapFixedTimePeriod } from '@/market/rollingVwap'
import type { RollingVwapSettings } from '@/market/rollingVwapSettings'

/**
 * The persisted Rolling VWAP time window: Auto or a fixed days/hours/minutes
 * period plus the minimum-bars floor.
 *
 * Shared verbatim by the Rolling VWAP overlay dialog and the Rolling VWAP
 * distance pane (which owns its own window), so both edit the same fields with
 * the same controls, bounds and defaults. Validation stays in
 * `sanitizeRollingVwapSettings` / `sanitizeRollingVwapFixedTimePeriod`; this
 * component only edits the draft.
 */
export type RollingVwapTimeWindowValues = Pick<
  RollingVwapSettings,
  'fixedTimePeriod' | 'minBars'
>

type RollingVwapTimeWindowFieldsProps = {
  value: RollingVwapTimeWindowValues
  onChange: (value: RollingVwapTimeWindowValues) => void
  /**
   * Field-id prefix. Two dialogs can be mounted over one panel, so the ids must
   * stay unique (`rolling-vwap` for the overlay, `rolling-vwap-distance` for the
   * distance pane).
   */
  idPrefix?: string
}

/** `Use a fixed time period` + Days/Hours/Minutes + `Minimum window size` Bars. */
export function RollingVwapTimeWindowFields({
  value,
  onChange,
  idPrefix = 'rolling-vwap',
}: RollingVwapTimeWindowFieldsProps) {
  const fixedDisabled = !value.fixedTimePeriod.useFixedTimePeriod
  const setPeriod = (patch: Partial<RollingVwapFixedTimePeriod>) =>
    onChange({
      ...value,
      fixedTimePeriod: { ...value.fixedTimePeriod, ...patch },
    })

  return (
    <>
      <section className="space-y-2">
        <p className="font-medium text-foreground">Time period</p>
        <Field orientation="horizontal">
          <input
            id={`${idPrefix}-fixed-time-period`}
            type="checkbox"
            checked={value.fixedTimePeriod.useFixedTimePeriod}
            onChange={(event) =>
              setPeriod({ useFixedTimePeriod: event.target.checked })
            }
          />
          <FieldLabel htmlFor={`${idPrefix}-fixed-time-period`}>
            Use a fixed time period
          </FieldLabel>
        </Field>
        <div className="grid grid-cols-3 gap-2">
          <Field>
            <FieldLabel htmlFor={`${idPrefix}-fixed-days`}>Days</FieldLabel>
            <Input
              id={`${idPrefix}-fixed-days`}
              type="number"
              min={0}
              disabled={fixedDisabled}
              value={value.fixedTimePeriod.days}
              onChange={(event) => setPeriod({ days: Number(event.target.value) })}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={`${idPrefix}-fixed-hours`}>Hours</FieldLabel>
            <Input
              id={`${idPrefix}-fixed-hours`}
              type="number"
              min={0}
              max={23}
              disabled={fixedDisabled}
              value={value.fixedTimePeriod.hours}
              onChange={(event) => setPeriod({ hours: Number(event.target.value) })}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={`${idPrefix}-fixed-minutes`}>Minutes</FieldLabel>
            <Input
              id={`${idPrefix}-fixed-minutes`}
              type="number"
              min={0}
              max={59}
              disabled={fixedDisabled}
              value={value.fixedTimePeriod.minutes}
              onChange={(event) => setPeriod({ minutes: Number(event.target.value) })}
            />
          </Field>
        </div>
      </section>

      <section className="space-y-2">
        <p className="font-medium text-foreground">Minimum window size</p>
        <Field>
          <FieldLabel htmlFor={`${idPrefix}-min-bars`}>Bars</FieldLabel>
          <Input
            id={`${idPrefix}-min-bars`}
            type="number"
            min={1}
            value={value.minBars}
            onChange={(event) => onChange({ ...value, minBars: Number(event.target.value) })}
          />
        </Field>
      </section>
    </>
  )
}
