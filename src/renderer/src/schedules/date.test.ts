import { describe, expect, it } from 'vitest';
import { formatCalendarDay } from './date';

describe('formatCalendarDay', () => {
  it.each([
    ['2026-10-09', '9'],
    ['2026-10-10', '10'],
  ])('formats %s as calendar day %s', (value, expected) => {
    expect(formatCalendarDay(value)).toBe(expected);
  });
});
