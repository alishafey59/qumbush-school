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

const timeFmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: SCHOOL_TIMEZONE, hour: '2-digit', minute: '2-digit', hour12: false
});
const dayFmt = new Intl.DateTimeFormat('en-US', { timeZone: SCHOOL_TIMEZONE, weekday: 'short' });
const WEEKDAY: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** الوقت الآن بتوقيت القاهرة: التاريخ ورقم اليوم (٠ = الأحد) والساعة HH:MM. */
export function nowInCairo(at: Date = new Date()): { date: string; time: string; dayOfWeek: number } {
  return {
    date: todayInCairo(at),
    time: timeFmt.format(at),
    dayOfWeek: WEEKDAY[dayFmt.format(at)] ?? 0
  };
}
