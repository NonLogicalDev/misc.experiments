import { copyText } from "../client/copy";
import { useEffect, useRef, useState } from "react";
import {
  readArtifactLocation,
  type ArtifactLocation as Location,
} from "../client/api";

export function formatArtifactLocation(location: Location): string {
  if ("resource" in location) return location.resource;
  return `${location.machine}:${location.path}`;
}

/** Resolve a host location when the server has one, with an offline fallback. */
export function ArtifactLocation({
  id,
  fallbackLocations = [],
}: {
  id: string;
  fallbackLocations?: string[];
}) {
  const [result, setResult] = useState<{
    id: string;
    location?: Location;
    unavailable?: boolean;
  }>({ id });
  const [manual, setManual] = useState(false);
  const [copied, setCopied] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const controller = new AbortController();
    setResult({ id });
    setManual(false);
    setCopied(false);
    readArtifactLocation(id, controller.signal)
      .then((location) => setResult({ id, location }))
      .catch(() => {
        if (!controller.signal.aborted) setResult({ id, unavailable: true });
      });
    return () => controller.abort();
  }, [id]);
  useEffect(() => {
    if (manual) {
      field.current?.focus();
      field.current?.select();
    }
  }, [manual]);
  const value =
    result.id === id && result.location
      ? formatArtifactLocation(result.location)
      : "";
  async function copy() {
    const ok = await copyText(value);
    setManual(!ok);
    setCopied(ok);
  }
  if (!value)
    return result.id === id && result.unavailable ? (
      <>
        {fallbackLocations.map((location) => (
          <code key={location}>{location}</code>
        ))}
      </>
    ) : null;
  return (
    <div className="artifact-location">
      <code title={value} tabIndex={0}>
        <span className="location-full">{value}</span>
        <span className="location-short">
          {result.location && "resource" in result.location
            ? result.location.resource.split("/")[0]
            : result.location?.machine}
          :…/{value.split("/").pop()}
        </span>
      </code>
      <button type="button" onClick={copy} aria-label="Copy artifact location">
        {copied ? "Copied" : "Copy"}
      </button>
      {manual && (
        <>
          <span>Copy the selected location:</span>
          <textarea
            ref={field}
            aria-label="Artifact location to copy"
            readOnly
            value={value}
            rows={2}
          />
        </>
      )}
    </div>
  );
}
