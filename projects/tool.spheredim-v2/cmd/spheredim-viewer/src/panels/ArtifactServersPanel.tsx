import { useEffect, useMemo, useState } from "react";
import { RefreshCw, Server } from "lucide-react";
import { readArtifactRegistry, type ArtifactServer } from "../client/api";
import { resourcePrefix } from "../client/resources";
import { unavailableReason, type Project } from "../model/types";
import { projectArtifactActions, serviceActionFor, serviceDetailFor } from "./serviceDetails";
import "./artifact-servers.css";

function leaseTime(value: string) {
  const date = new Date(value);
  return <time dateTime={value} title={date.toLocaleString()}>{date.toLocaleTimeString()}</time>;
}

export function ArtifactServerList({ servers, project }: {
  servers: ArtifactServer[];
  project: Project;
}) {
  const counts = useMemo(() => {
    const result = new Map<string, number>();
    for (const artifact of project.artifacts ?? []) {
      if (unavailableReason(artifact)) continue;
      const ids = new Set<string>();
      for (const location of artifact.locations ?? []) {
        if (location.startsWith(resourcePrefix))
          ids.add(location.slice(resourcePrefix.length).split("/", 1)[0]);
      }
      for (const id of ids) result.set(id, (result.get(id) ?? 0) + 1);
    }
    return result;
  }, [project.artifacts]);

  const missing = [...counts.keys()].filter(id => !servers.some(server => server.id === id));
  return <>
    {projectArtifactActions().map(([name, Action]) => <Action key={name} project={project} />)}
    {missing.length > 0 && <p className="registry-warning">
      This project references unregistered servers: {missing.join(", ")}
    </p>}
    {!servers.length && <p>No artifact servers are registered.</p>}
    {servers.map(server => {
      const count = counts.get(server.id) ?? 0;
      return <section key={server.id} aria-label={server.id}>
        <header>
          <Server size={16} />
          <h3>{server.id}</h3>
          <code>{server.endpoint}</code>
          <span className="registry-count">{count.toLocaleString()} {count === 1 ? "artifact" : "artifacts"} in this project</span>
          {server.implementations?.map(impl => impl.services?.map(name => {
            const Action = serviceActionFor(name);
            return Action && <Action key={JSON.stringify([server.endpoint, impl.name, impl.prefix, name])}
              project={project} server={server} implementation={impl} />;
          }))}
        </header>
        {server.description && <p>{server.description}</p>}
        {server.implementations?.length ? <table aria-label={server.id + " routes"}>
          <thead><tr><th>Implementation</th><th>Resource prefix</th><th>GET / HEAD</th><th>RPC services</th></tr></thead>
          <tbody>{server.implementations.map(impl =>
            <tr key={impl.name}>
              <th scope="row">{impl.name}</th>
              <td><code>{resourcePrefix}{server.id}/{impl.prefix && impl.prefix + "/"}</code></td>
              <td>{impl.defaultReader ? "Default reader" : impl.operations?.length ?
                impl.operations.map(op => <code key={op}>/{op}</code>) : "RPC only"}</td>
              <td>{impl.services?.length ? impl.services.map(name => {
                const Detail = serviceDetailFor(name);
                return <div key={name}>
                  <code>{name}</code>
                  {Detail && <Detail key={(server.endpoint ?? "") + "/" + (impl.prefix ?? "")} project={project} server={server} implementation={impl} />}
                </div>;
              }) : "None"}</td>
            </tr>)}</tbody>
        </table> : <p>Configuration unavailable</p>}
        {server.renewedAt && server.expiresAt && <footer>
          <span>Renewed {leaseTime(server.renewedAt)}</span>
          <span>Expires {leaseTime(server.expiresAt)}</span>
        </footer>}
      </section>;
    })}
  </>;
}

export function ArtifactServersPanel({ project }: { project: Project }) {
  const [servers, setServers] = useState<ArtifactServer[]>();
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number;
    async function load() {
      try {
        const current = await readArtifactRegistry(AbortSignal.any([signal, AbortSignal.timeout(5000)]));
        if (signal.aborted) return;
        setServers(current);
        setError("");
      } catch (err) {
        if (signal.aborted) return;
        setError(String(err));
        setServers(undefined);
      }
      timer = window.setTimeout(load, 5000);
    }
    void load();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [refresh]);

  return <div className="artifact-servers">
    <div className="registry-bar">
      <h2>Artifact servers</h2>
      <span>All projects{servers && " · " + servers.length + " registered"}</span>
      <button onClick={() => setRefresh(n => n + 1)}><RefreshCw size={13} />Refresh</button>
    </div>
    {error ? <p role="alert">Could not load registrations. {error}</p>
      : servers ? <ArtifactServerList servers={servers} project={project} />
      : <p role="status">Loading registrations…</p>}
  </div>;
}
