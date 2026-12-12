/** Keep false and zero, and repeat array fields such as feature tags. */
export function buildQuery(params: object) {
  const search = new URLSearchParams();
  for (const [key, field] of Object.entries(params)) {
    for (const value of Array.isArray(field) ? field : [field]) {
      if (value != null && value !== '') search.append(key, String(value));
    }
  }
  return search.size ? `?${search}` : '';
}

function localDateBound(day: string | undefined, end: boolean) {
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return day;
  // Use two local midnights because a day can have 23 or 25 hours.
  const midnight = new Date(`${day}T${end ? '24' : '00'}:00:00`);
  if (!Number.isFinite(midnight.getTime())) return day;
  if (!end) return midnight.toISOString();
  // PostgreSQL stores microseconds. Include the last fraction of the day.
  return new Date(midnight.getTime() - 1).toISOString().replace('.999Z', '.999999Z');
}

export function buildActivityQuery(params: { from?: string; to?: string }) {
  return buildQuery({
    ...params,
    from: localDateBound(params.from, false),
    to: localDateBound(params.to, true),
  });
}
