/**
 * كل التواريخ المدرسية بتوقيت القاهرة، لا UTC.
 * الاعتماد على UTC يجعل حصة الساعة ١ صباحًا تُسجَّل على اليوم السابق.
 */
export const SCHOOL_TIMEZONE = 'Africa/Cairo';

const fmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: SCHOOL_TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit'
});

/** تاريخ اليوم بصيغة YYYY-MM-DD بتوقيت القاهرة. */
export function todayInCairo(at: Date = new Date()): string {
  return fmt.format(at);
}
