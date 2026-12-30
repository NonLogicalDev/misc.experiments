import type { ComponentType } from "react";
import type { ArtifactImplementation, ArtifactServer } from "../client/api";

export type ServiceDetailProps = {
  server: ArtifactServer;
  implementation: ArtifactImplementation;
};

const details = new Map<string, ComponentType<ServiceDetailProps>>();

/** Show plugin-specific details below an advertised RPC service in Artifacts. */
export function registerServiceDetail(service: string, component: ComponentType<ServiceDetailProps>) {
  if (details.has(service)) throw Error("Service detail already registered for " + service);
  details.set(service, component);
  return () => {
    if (details.get(service) === component) details.delete(service);
  };
}

export const serviceDetailFor = (service: string) => details.get(service);
