import { num, pct } from '../lib/format';

export function Donut({ segments, centerLabel, centerValue, size = 148 }: {
  segments: { label: string; value: number; color: string }[];
  centerLabel?: string; centerValue?: string; size?: number;
}) {
  const total = segments.reduce((a, b) => a + b.value, 0) || 1;
  const r = size / 2 - 12;
  const c = 2 * Math.PI * r;
  let offset = 0;
  return (
    <div className="flex flex-wrap items-center gap-5">
      <div className="relative" style={{ width: size, height: size }}>
        <svg width={size} height={size} className="-rotate-90">
          <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="#EEF2F0" strokeWidth="14" />
          {segments.map((s, i) => {
            const len = (s.value / total) * c;
            const el = (
              <circle key={i} cx={size / 2} cy={size / 2} r={r} fill="none" stroke={s.color} strokeWidth="14"
                strokeDasharray={`${len} ${c - len}`} strokeDashoffset={-offset} strokeLinecap="butt" />
            );
            offset += len;
            return el;
          })}
        </svg>
        <div className="absolute inset-0 grid place-items-center text-center">
          <div>
            <div className="text-2xl font-extrabold tabular-nums">{centerValue}</div>
            {centerLabel && <div className="text-[10px] text-ink/45">{centerLabel}</div>}
          </div>
        </div>
      </div>
      <ul className="space-y-1.5 text-xs">
        {segments.map((s) => (
          <li key={s.label} className="flex items-center gap-2">
            <span className="h-2.5 w-2.5 rounded-full" style={{ background: s.color }} />
            <span className="text-ink/60">{s.label}</span>
            <span className="font-bold tabular-nums">{num(s.value)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function Bars({ data, unit = '%' }: { data: { label: string; value: number }[]; unit?: string }) {
  if (!data.length) return <p className="py-8 text-center text-xs text-ink/40">لا توجد بيانات كافية بعد.</p>;
  // النسب المئوية تُرسم على مقياس ثابت 0-100 حتى لا تبدو 75% كشريط ممتلئ
  const max = unit === '%' ? 100 : Math.max(...data.map((d) => d.value), 1);
  return (
    <ul className="space-y-3">
      {data.map((d) => (
        <li key={d.label}>
          <div className="mb-1 flex items-center justify-between text-xs">
            <span className="font-bold text-ink/70">{d.label}</span>
            <span className="tabular-nums text-ink/50">{unit === '%' ? pct(d.value) : num(d.value)}</span>
          </div>
          <div className="h-2.5 w-full overflow-hidden rounded-full bg-brand-50">
            <div className="h-full rounded-full bg-gradient-to-l from-brand-500 to-brand-600" style={{ width: `${Math.min(100, (d.value / max) * 100)}%` }} />
          </div>
        </li>
      ))}
    </ul>
  );
}
