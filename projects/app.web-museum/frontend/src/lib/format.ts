import type { ArchivePage } from "./types";

export function formatBytes(bytes: number) {
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value.toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}

export function parseTimestamp(value: string | null | undefined) {
  if (!value) {
    return null;
  }
  const trimmed = value.trim();
  if (/^\d{14}/.test(trimmed)) {
    const year = Number(trimmed.slice(0, 4));
    const month = Number(trimmed.slice(4, 6)) - 1;
    const day = Number(trimmed.slice(6, 8));
    const hour = Number(trimmed.slice(8, 10));
    const minute = Number(trimmed.slice(10, 12));
    const second = Number(trimmed.slice(12, 14));
    const date = new Date(Date.UTC(year, month, day, hour, minute, second));
    return Number.isNaN(date.getTime()) ? null : date;
  }
  const date = new Date(trimmed);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function formatDate(value: string | null | undefined) {
  if (!value) {
    return "No timestamp";
  }
  const date = parseTimestamp(value);
  if (!date) {
    return value;
  }
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric"
  }).format(date);
}

export function replayTimestamp(value: string | null) {
  if (!value) {
    return undefined;
  }
  const trimmed = value.trim();
  if (/^\d{14}/.test(trimmed)) {
    return trimmed.slice(0, 14);
  }
  const date = parseTimestamp(trimmed);
  if (!date) {
    return undefined;
  }
  const pad = (part: number) => part.toString().padStart(2, "0");
  return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}`;
}

export function hostname(value: string | null) {
  if (!value) {
    return "Local file";
  }
  try {
    return new URL(value).hostname;
  } catch {
    return value;
  }
}

export function urlHostname(value: string | null | undefined) {
  if (!value) {
    return "";
  }
  try {
    return new URL(value).hostname;
  } catch {
    return "";
  }
}

export function urlPath(value: string | null | undefined) {
  if (!value) {
    return "";
  }
  try {
    const url = new URL(value);
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return "";
  }
}

export function pageLabel(page: ArchivePage) {
  return page.title?.trim() || titleFromUrl(page.url) || "Untitled page";
}

export function titleFromUrl(value: string) {
  try {
    const url = new URL(value);
    const segment = url.pathname.split("/").filter(Boolean).pop();
    return segment ? segment.replace(/[-_]/g, " ") : url.hostname;
  } catch {
    return value;
  }
}
