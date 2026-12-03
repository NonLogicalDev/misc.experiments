import { pageLabel, parseTimestamp, urlHostname, urlPath } from "./format";
import { ALL_COLLECTIONS, ALL_TAGS, filterKind, isFilterRuleActive, type FilterField, type FilterRule, type IndexedPage } from "./model";
import type { ArchiveRecord, CollectionRecord, TagRecord } from "./types";

export type FilterContext = {
  search: string;
  selectedTagId: string;
  selectedCollectionId: string;
  tags: TagRecord[];
  collections: CollectionRecord[];
  filterRules: FilterRule[];
  indexedPages: IndexedPage[];
};

export function archiveMatchesCurrentFilters(archive: ArchiveRecord, context: FilterContext) {
  if (!archiveVisible(archive, context.selectedTagId, context.selectedCollectionId)) {
    return false;
  }
  if (archiveMatchesSearchAndRules(archive, context)) {
    return true;
  }
  return matchingPagesForArchive(archive, context).length > 0;
}

export function pageEntryMatchesCurrentFilters(entry: IndexedPage, context: FilterContext) {
  return archiveVisible(entry.archive, context.selectedTagId, context.selectedCollectionId) && pageMatchesSearchAndRules(entry, context);
}

export function matchingPagesForArchive(archive: ArchiveRecord, context: FilterContext) {
  if (!hasPageSearchContext(context.search, context.filterRules)) {
    return [];
  }
  return context.indexedPages
    .filter((entry) => entry.archive.id === archive.id && pageMatchesSearchAndRules(entry, context))
    .slice(0, 5);
}

export function activeFilterLabel(search: string, selectedTagId: string, tags: TagRecord[], filterRules: FilterRule[], selectedCollectionId: string, collections: CollectionRecord[]) {
  const parts = [];
  if (search.trim()) {
    parts.push("search");
  }
  if (selectedTagId !== ALL_TAGS) {
    const tag = tags.find((item) => item.id === selectedTagId);
    if (tag) {
      parts.push(`#${tag.name}`);
    }
  }
  if (selectedCollectionId !== ALL_COLLECTIONS) {
    const collection = collections.find((item) => item.id === selectedCollectionId);
    if (collection) parts.push(collection.name);
  }
  const activeRules = filterRules.filter(isFilterRuleActive);
  if (activeRules.length > 0) {
    parts.push(`${activeRules.length} ${activeRules.length === 1 ? "rule" : "rules"}`);
  }
  return parts.length > 0 ? parts.join(" - ") : "";
}

function archiveVisible(archive: ArchiveRecord, selectedTagId: string, selectedCollectionId: string) {
  return (selectedTagId === ALL_TAGS || archive.tags.some((tag) => tag.id === selectedTagId)) &&
    (selectedCollectionId === ALL_COLLECTIONS || (archive.collections ?? []).some((collection) => collection.id === selectedCollectionId));
}

function archiveMatchesSearchAndRules(archive: ArchiveRecord, context: FilterContext) {
  return (
    archiveMatchesSearch(archive, context.search) &&
    context.filterRules.filter(isFilterRuleActive).every((rule) => archiveMatchesRule(archive, rule, context.tags))
  );
}

function pageMatchesSearchAndRules(entry: IndexedPage, context: FilterContext) {
  return (
    pageMatchesSearch(entry, context.search) &&
    context.filterRules.filter(isFilterRuleActive).every((rule) => pageMatchesRule(entry, rule, context.tags))
  );
}

function hasPageSearchContext(search: string, filterRules: FilterRule[]) {
  return (
    search.trim().length > 0 ||
    filterRules.some((rule) => isFilterRuleActive(rule) && ["name", "url", "domain", "path", "captured_at"].includes(rule.field))
  );
}

function archiveMatchesSearch(archive: ArchiveRecord, term: string) {
  const normalized = term.trim().toLowerCase();
  if (!normalized) {
    return true;
  }

  return [
    archive.title,
    archive.original_url,
    archive.source_filename,
    archive.summary,
    ...(archive.collections ?? []).map((collection) => collection.name),
    ...archive.tags.map((tag) => tag.name)
  ]
    .filter(Boolean)
    .some((value) => value?.toLowerCase().includes(normalized));
}

function pageMatchesSearch(entry: IndexedPage, term: string) {
  const normalized = term.trim().toLowerCase();
  if (!normalized) {
    return true;
  }

  return [
    pageLabel(entry.page),
    entry.page.url,
    entry.page.page_type,
    entry.archive.title,
    entry.archive.original_url,
    entry.archive.source_filename,
    entry.archive.summary,
    ...(entry.archive.collections ?? []).map((collection) => collection.name),
    ...entry.archive.tags.map((tag) => tag.name)
  ]
    .filter(Boolean)
    .some((value) => value?.toLowerCase().includes(normalized));
}

function archiveMatchesRule(archive: ArchiveRecord, rule: FilterRule, tags: TagRecord[]) {
  switch (filterKind(rule.field)) {
    case "tag":
      return tagRuleMatches(archive.tags.map((tag) => tag.name), rule, tags);
    case "date":
      return dateRuleMatches(archiveDateValue(archive, rule.field), rule);
    case "number":
      return numberRuleMatches(archiveNumberValue(archive, rule.field), rule);
    default:
      return textRuleMatches(archiveTextValues(archive, rule.field), rule);
  }
}

function pageMatchesRule(entry: IndexedPage, rule: FilterRule, tags: TagRecord[]) {
  switch (filterKind(rule.field)) {
    case "tag":
      return tagRuleMatches(entry.archive.tags.map((tag) => tag.name), rule, tags);
    case "date":
      return dateRuleMatches(pageDateValue(entry, rule.field), rule);
    case "number":
      return numberRuleMatches(archiveNumberValue(entry.archive, rule.field), rule);
    default:
      return textRuleMatches(pageTextValues(entry, rule.field), rule);
  }
}

function archiveTextValues(archive: ArchiveRecord, field: FilterField) {
  if (field === "name") {
    return [archive.title];
  }
  if (field === "url") {
    return [archive.original_url, archive.source_filename];
  }
  if (field === "domain") {
    return [urlHostname(archive.original_url)];
  }
  if (field === "path") {
    return [urlPath(archive.original_url)];
  }
  return [];
}

function pageTextValues(entry: IndexedPage, field: FilterField) {
  if (field === "name") {
    return [pageLabel(entry.page), entry.archive.title];
  }
  if (field === "url") {
    return [entry.page.url, entry.archive.original_url, entry.archive.source_filename];
  }
  if (field === "domain") {
    return [urlHostname(entry.page.url), urlHostname(entry.archive.original_url)];
  }
  if (field === "path") {
    return [urlPath(entry.page.url), urlPath(entry.archive.original_url)];
  }
  return [];
}

function archiveDateValue(archive: ArchiveRecord, field: FilterField) {
  return field === "created_at" ? archive.created_at : archive.captured_at;
}

function pageDateValue(entry: IndexedPage, field: FilterField) {
  return field === "created_at"
    ? entry.archive.created_at
    : (entry.page.captured_at ?? entry.archive.captured_at ?? entry.archive.created_at);
}

function archiveNumberValue(archive: ArchiveRecord, field: FilterField) {
  return field === "size_mb" ? archive.size_bytes / 1024 / 1024 : archive.page_count;
}

function textRuleMatches(values: (string | null | undefined)[], rule: FilterRule) {
  const cleanValues = values.filter((value): value is string => Boolean(value?.trim()));
  const needle = rule.value.trim();
  if (rule.operator === "is_empty") {
    return cleanValues.length === 0;
  }
  if (rule.operator === "is_not_empty") {
    return cleanValues.length > 0;
  }
  if (!needle) {
    return true;
  }
  const normalizedNeedle = needle.toLowerCase();
  if (rule.operator === "not_contains") {
    return cleanValues.every((value) => !value.toLowerCase().includes(normalizedNeedle));
  }
  if (rule.operator === "is_not") {
    return cleanValues.every((value) => value.toLowerCase() !== normalizedNeedle);
  }
  return cleanValues.some((value) => {
    const normalizedValue = value.toLowerCase();
    switch (rule.operator) {
      case "is":
        return normalizedValue === normalizedNeedle;
      case "starts_with":
        return normalizedValue.startsWith(normalizedNeedle);
      case "ends_with":
        return normalizedValue.endsWith(normalizedNeedle);
      case "regex":
        return regexMatches(value, needle);
      default:
        return normalizedValue.includes(normalizedNeedle);
    }
  });
}

function tagRuleMatches(tagNames: string[], rule: FilterRule, tags: TagRecord[]) {
  if (rule.operator === "is_empty") {
    return tagNames.length === 0;
  }
  if (rule.operator === "is_not_empty") {
    return tagNames.length > 0;
  }
  const selected = tags.find((tag) => tag.id === rule.value)?.name ?? rule.value;
  if (!selected) {
    return true;
  }
  const hasTag = tagNames.some((name) => name.toLowerCase() === selected.toLowerCase());
  return rule.operator === "not_has" ? !hasTag : hasTag;
}

function dateRuleMatches(value: string | null | undefined, rule: FilterRule) {
  const date = parseDate(value);
  if (rule.operator === "is_empty") {
    return !date;
  }
  if (rule.operator === "is_not_empty") {
    return Boolean(date);
  }
  if (!date) {
    return false;
  }
  const key = dateKey(date);
  const first = rule.value;
  const second = rule.value2;
  switch (rule.operator) {
    case "before":
      return Boolean(first) && key < first;
    case "after":
      return Boolean(first) && key > first;
    case "on_or_before":
      return Boolean(first) && key <= first;
    case "on_or_after":
      return Boolean(first) && key >= first;
    case "between":
      return Boolean(first && second) && key >= first && key <= second;
    case "today":
      return key === dateKey(new Date());
    case "last_7_days":
      return date >= daysAgo(7);
    case "last_30_days":
      return date >= daysAgo(30);
    default:
      return Boolean(first) && key === first;
  }
}

function numberRuleMatches(value: number, rule: FilterRule) {
  const first = Number(rule.value);
  const second = Number(rule.value2);
  if (rule.operator !== "between" && !Number.isFinite(first)) {
    return true;
  }
  switch (rule.operator) {
    case "gt":
      return value > first;
    case "gte":
      return value >= first;
    case "lt":
      return value < first;
    case "lte":
      return value <= first;
    case "between":
      return Number.isFinite(first) && Number.isFinite(second) && value >= first && value <= second;
    default:
      return value === first;
  }
}

function regexMatches(value: string, pattern: string) {
  try {
    return new RegExp(pattern, "i").test(value);
  } catch {
    return false;
  }
}

function parseDate(value: string | null | undefined) {
  return parseTimestamp(value);
}

function dateKey(date: Date) {
  return date.toISOString().slice(0, 10);
}

function daysAgo(days: number) {
  const date = new Date();
  date.setHours(0, 0, 0, 0);
  date.setDate(date.getDate() - days);
  return date;
}
