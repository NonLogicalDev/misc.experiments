import type { ArchivePage, ArchiveRecord } from "./types";

export type LibraryView = "dashboard" | "archives" | "pages";
export type PresentationMode = "cards" | "table";
export type Route = { kind: "library" } | { kind: "replay"; id: string; url?: string; ts?: string };
export type IndexedPage = { archive: ArchiveRecord; page: ArchivePage };
export type FilterField =
  | "name"
  | "url"
  | "domain"
  | "path"
  | "tag"
  | "captured_at"
  | "created_at"
  | "page_count"
  | "size_mb";
export type FilterKind = "text" | "tag" | "date" | "number";
export type FilterRule = {
  id: string;
  field: FilterField;
  operator: string;
  value: string;
  value2: string;
};

export const ALL_TAGS = "all";
export const ALL_COLLECTIONS = "all";

export const filterFields: { value: FilterField; label: string; kind: FilterKind }[] = [
  { value: "name", label: "Name", kind: "text" },
  { value: "url", label: "URL", kind: "text" },
  { value: "domain", label: "Domain", kind: "text" },
  { value: "path", label: "Path", kind: "text" },
  { value: "tag", label: "Tag", kind: "tag" },
  { value: "captured_at", label: "Captured", kind: "date" },
  { value: "created_at", label: "Created", kind: "date" },
  { value: "page_count", label: "Pages", kind: "number" },
  { value: "size_mb", label: "Size MB", kind: "number" }
];

export const textOperators = [
  ["contains", "Contains"],
  ["not_contains", "Does not contain"],
  ["is", "Is"],
  ["is_not", "Is not"],
  ["starts_with", "Starts with"],
  ["ends_with", "Ends with"],
  ["regex", "Matches regex"],
  ["is_empty", "Is empty"],
  ["is_not_empty", "Is not empty"]
];

export const tagOperators = [
  ["has", "Has"],
  ["not_has", "Does not have"],
  ["is_empty", "Is empty"],
  ["is_not_empty", "Is not empty"]
];

export const dateOperators = [
  ["is", "Is"],
  ["before", "Is before"],
  ["after", "Is after"],
  ["on_or_before", "Is on or before"],
  ["on_or_after", "Is on or after"],
  ["between", "Is between"],
  ["today", "Today"],
  ["last_7_days", "Last 7 days"],
  ["last_30_days", "Last 30 days"],
  ["is_empty", "Is empty"],
  ["is_not_empty", "Is not empty"]
];

export const numberOperators = [
  ["eq", "Is"],
  ["gt", "Greater than"],
  ["gte", "At least"],
  ["lt", "Less than"],
  ["lte", "At most"],
  ["between", "Is between"]
];

export function filterKind(field: FilterField): FilterKind {
  return filterFields.find((item) => item.value === field)?.kind ?? "text";
}

export function operatorsForField(field: FilterField) {
  switch (filterKind(field)) {
    case "tag":
      return tagOperators;
    case "date":
      return dateOperators;
    case "number":
      return numberOperators;
    default:
      return textOperators;
  }
}

export function defaultOperatorForField(field: FilterField) {
  return operatorsForField(field)[0][0];
}

export function ruleNeedsValue(rule: FilterRule) {
  return !["is_empty", "is_not_empty", "today", "last_7_days", "last_30_days"].includes(rule.operator);
}

export function ruleNeedsSecondValue(rule: FilterRule) {
  return rule.operator === "between";
}

// An unfinished rule is an editor draft, not a constraint on the collection.
export function isFilterRuleActive(rule: FilterRule) {
  if (!ruleNeedsValue(rule)) return true;
  if (!rule.value.trim()) return false;
  return !ruleNeedsSecondValue(rule) || Boolean(rule.value2.trim());
}
