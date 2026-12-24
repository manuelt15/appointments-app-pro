import { describe, expect, it } from 'vitest'
import { CoverageQuerySchema, MAX_COVERAGE_WINDOW_DAYS, buildCoverageFilter } from './availability'

const interval = {
  start_time: '2026-09-12T09:00:00+02:00',
  end_time: '2026-09-12T10:00:00+02:00',
}

const employeeId = '507f1f77bcf86cd799439012'

describe('coverage query', () => {
  it('accepts ISO timestamps with an offset', () => {
    expect(CoverageQuerySchema.safeParse(interval).success).toBe(true)
  })

  it('does not require an employee: the whole roster is a valid question', () => {
    expect(CoverageQuerySchema.safeParse(interval).success).toBe(true)
    expect(CoverageQuerySchema.safeParse({ ...interval, employee_id: employeeId }).success).toBe(true)
  })

  it('rejects reversed intervals', () => {
    expect(CoverageQuerySchema.safeParse({
      start_time: interval.end_time,
      end_time: interval.start_time,
    }).success).toBe(false)
  })

  it(`accepts a window of exactly ${MAX_COVERAGE_WINDOW_DAYS} days`, () => {
    const start = new Date('2026-09-01T00:00:00.000Z')
    const end = new Date(start.getTime() + MAX_COVERAGE_WINDOW_DAYS * 24 * 60 * 60 * 1000)

    expect(CoverageQuerySchema.safeParse({
      start_time: start.toISOString(),
      end_time: end.toISOString(),
    }).success).toBe(true)
  })

  it('rejects a window longer than the cap instead of loading the whole history', () => {
    const start = new Date('2026-01-01T00:00:00.000Z')
    const end = new Date('2026-09-01T00:00:00.000Z')

    const result = CoverageQuerySchema.safeParse({
      start_time: start.toISOString(),
      end_time: end.toISOString(),
    })

    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.issues[0].message).toContain(String(MAX_COVERAGE_WINDOW_DAYS))
    }
  })

  it('builds a business-scoped overlap lookup', () => {
    const query = CoverageQuerySchema.parse(interval)

    expect(buildCoverageFilter(query, 'business-1')).toEqual({
      businessId: 'business-1',
      startTime: { $lt: new Date(interval.end_time) },
      endTime: { $gt: new Date(interval.start_time) },
    })
  })

  it('narrows to a single employee when asked', () => {
    const query = CoverageQuerySchema.parse({ ...interval, employee_id: employeeId })

    expect(buildCoverageFilter(query, 'business-1')).toMatchObject({ employeeId })
  })

  it.each([
    ['lowercase', '65a1b2c3d4e5f6071829abcd'],
    ['uppercase', '65A1B2C3D4E5F6071829ABCD'],
    ['mixed case', '65a1B2c3D4e5F6071829AbCd'],
  ])('finds the stored row when the employee id arrives in %s', (_case, sent) => {
    // Las filas se guardan en minúsculas y Mongo compara cadenas de forma estricta.
    const rows = [{ businessId: 'business-1', employeeId: '65a1b2c3d4e5f6071829abcd' }]

    const filter = buildCoverageFilter(CoverageQuerySchema.parse({ ...interval, employee_id: sent }), 'business-1')

    expect(rows.filter((row) => row.businessId === filter.businessId && row.employeeId === filter.employeeId))
      .toEqual(rows)
  })

  it('keeps rejecting a malformed employee id', () => {
    expect(CoverageQuerySchema.safeParse({ ...interval, employee_id: 'not-an-id' }).success).toBe(false)
  })
})
