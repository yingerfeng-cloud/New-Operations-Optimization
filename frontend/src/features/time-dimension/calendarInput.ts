export function calendarInputError(input: Record<string, unknown>, horizon?: number, minutes?: number) {
  if (input.delivery_date == null) {
    return input.interval_starts != null || input.timezone ? '带时间戳或时区的输入须提供业务日期。' : undefined;
  }
  const day = String(input.delivery_date);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(day)) || new Date(day).toISOString().slice(0, 10) !== day) return '业务日期格式无效。';
  let clock: Intl.DateTimeFormat;
  try {
    clock = new Intl.DateTimeFormat('sv-SE', { timeZone: String(input.timezone ?? 'Asia/Shanghai'), hourCycle: 'h23', year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', second:'2-digit' });
  } catch { return '请选择有效的 IANA 时区。'; }
  if (input.interval_starts === undefined) return;
  const stamps = input.interval_starts;
  if (!Array.isArray(stamps) || !horizon || stamps.length !== horizon || !minutes) return '时间戳数量或时长与模型时间轴不一致。';
  let first = 0;
  for (const [i, stamp] of stamps.entries()) {
    if (typeof stamp !== 'string' || !/(Z|[+-]\d{2}:\d{2})$/.test(stamp) || !Number.isFinite(Date.parse(stamp))) return '时间戳须带日期及 UTC 偏移。';
    const ms = Date.parse(stamp);
    if (i === 0) {
      first = ms;
      if (clock.format(ms) !== day + ' 00:00:00') return '第一个时段应为所选业务日期的当地零点。';
    }
    if (ms !== first + i * minutes * 60000) return `第 ${i+1} 点时间缺失、重复或错序。`;
  }
}
