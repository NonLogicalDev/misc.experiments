import type { RetentionTag } from "../model/types";
import "./retention.css";

export const retentionLabels: Record<RetentionTag, string> = {
  MAINLINE: "Mainline",
  INTERMEDIATE: "Intermediate",
  TEMP: "Temp",
  RETENTION_TAG_UNSPECIFIED: "Unclassified",
};

export function retentionLabel(tag?: RetentionTag) {
  return tag && tag !== "RETENTION_TAG_UNSPECIFIED" ? retentionLabels[tag] : undefined;
}

export function RetentionBadge({
  tag,
  scope,
}: {
  tag?: RetentionTag;
  scope: "Checkpoint" | "Artifact";
}) {
  const label = retentionLabel(tag);
  if (!label) return null;
  return (
    <span className="retention-badge" data-retention={tag} title={scope + " retention · " + label}>
      {label}
    </span>
  );
}
