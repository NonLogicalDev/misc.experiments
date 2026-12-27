import { useState } from "react";

// A project may link an independent viewer without making it a build dependency.
export function WebPanel({ config }: { config?: Record<string, unknown> }) {
  const [active, setActive] = useState("");
  const title = String(config?.title || "External viewer");
  const url = String(config?.url || "");
  if (
    !URL.canParse(url) ||
    !["http:", "https:"].includes(new URL(url).protocol)
  )
    return <div className="empty">No HTTP viewer address configured.</div>;
  if (active !== url)
    return (
      <div className="empty">
        <button className="subtle" onClick={() => setActive(url)}>
          Open {title} · {new URL(url).host}
        </button>
      </div>
    );
  return (
    <iframe
      title={title}
      src={url}
      referrerPolicy="no-referrer"
      style={{ border: 0, width: "100%", height: "100%", display: "block" }}
    />
  );
}
