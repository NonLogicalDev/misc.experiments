import { parseTimestamp } from "./format";

export type ChronologyGroup<T> = {
  key: string;
  label: string;
  items: T[];
};

type DatedItem<T> = {
  item: T;
  date: Date | null;
  timestamp: number;
};

export function groupChronologically<T>(
  items: T[],
  getDate: (item: T) => string | null | undefined,
  now = new Date()
): ChronologyGroup<T>[] {
  const today = startOfDay(now);
  const weekStart = startOfWeek(today);
  const monthStart = new Date(today.getFullYear(), today.getMonth(), 1);
  const todayKey = dateKey(today);
  const groups: ChronologyGroup<T>[] = [];
  const groupIndex = new Map<string, ChronologyGroup<T>>();

  const datedItems: DatedItem<T>[] = items
    .map((item) => {
      const date = parseTimestamp(getDate(item));
      return {
        item,
        date,
        timestamp: date?.getTime() ?? Number.NEGATIVE_INFINITY
      };
    })
    .sort((left, right) => right.timestamp - left.timestamp);

  for (const entry of datedItems) {
    const descriptor = describeDateGroup(entry.date, todayKey, weekStart, monthStart);
    let group = groupIndex.get(descriptor.key);
    if (!group) {
      group = { ...descriptor, items: [] };
      groupIndex.set(descriptor.key, group);
      groups.push(group);
    }
    group.items.push(entry.item);
  }

  return groups;
}

function describeDateGroup(date: Date | null, todayKey: string, weekStart: Date, monthStart: Date) {
  if (!date) {
    return { key: "no-date", label: "No Date" };
  }
  if (dateKey(date) === todayKey) {
    return { key: "today", label: "Today" };
  }
  if (date >= weekStart) {
    return { key: "this-week", label: "This Week" };
  }
  if (date >= monthStart) {
    return { key: "this-month", label: "This Month" };
  }
  return {
    key: `month-${date.getFullYear()}-${date.getMonth()}`,
    label: new Intl.DateTimeFormat(undefined, {
      month: "long",
      year: "numeric"
    }).format(date)
  };
}

function startOfDay(date: Date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function startOfWeek(today: Date) {
  const date = new Date(today);
  date.setDate(date.getDate() - date.getDay());
  return date;
}

function dateKey(date: Date) {
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}
