const day = new Intl.DateTimeFormat('en-US', {month:'short', day:'numeric', year:'numeric'});
const fullDay = new Intl.DateTimeFormat('en-US', {weekday:'short', month:'short', day:'numeric', year:'numeric'});
export const timestamp = new Intl.DateTimeFormat('en-US', {
  weekday:'short', month:'short', day:'numeric', year:'numeric', hour:'numeric', minute:'2-digit'
});

// Construct local midnights rather than subtracting 24 hours across DST changes.
function offset(date: Date, days: number) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

export function period(created: number, now = new Date()) {
  const today = offset(now,0);
  const monday = offset(now,-((now.getDay() + 6) % 7));
  if (created >= +today && created < +offset(now,1)) {
    return {name:'Today', range:fullDay.format(today), start:+today};
  }
  if (created >= +monday && created < +today) {
    return {name:'This week', range:day.formatRange(monday,offset(today,-1)), start:+monday};
  }
  const date = new Date(created);
  const year = date.getFullYear();
  const month = date.getMonth();
  const first = new Date(year,month,1);
  const last = new Date(year,month+1,0);
  const end = first < monday && last >= monday ? offset(monday,-1) : last;
  const name = first.toLocaleString('en-US',{month:'long',year:year === now.getFullYear() ? undefined : 'numeric'});
  return {name, range:day.formatRange(first,end), start:+first};
}

export function byPeriod<T extends {created: number; position?: number}>(groups: Iterable<T>, now = new Date(), order: 'manual' | 'recent' = 'manual') {
  const sections = new Map<string, ReturnType<typeof period> & {groups: T[]}>();
  for (const group of groups) {
    const bucket = period(group.created, now);
    if (!sections.has(bucket.name)) sections.set(bucket.name,{...bucket,groups:[]});
    sections.get(bucket.name)!.groups.push(group);
  }
  for (const section of sections.values()) {
    section.groups.sort((a,b) => order === 'recent' ? b.created-a.created :
      (b.position ?? b.created) - (a.position ?? a.created));
  }
  return [...sections.values()].sort((a,b) => b.start-a.start);
}

// Compare calendar days in the user's time zone, including both endpoints.
export function inRange(created: number, from: string, to: string) {
  if (!from && !to) return true;
  const date = new Date(created);
  const day = date.getFullYear() * 10000 + (date.getMonth()+1) * 100 + date.getDate();
  return (!from || day >= Number(from.replaceAll('-',''))) && (!to || day <= Number(to.replaceAll('-','')));
}
