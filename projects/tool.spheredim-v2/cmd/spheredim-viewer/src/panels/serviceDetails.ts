import type { ComponentType } from "react";
import type { ArtifactImplementation, ArtifactServer } from "../client/api";

export type ServiceDetailProps = {
  server: ArtifactServer;
  implementation: ArtifactImplementation;
};

type Detail = ComponentType<ServiceDetailProps>;
const details = new Map<string, { component: Detail; action?: Detail }>();

/** Show plugin-specific service details and an optional action in the provider header. */
export function registerServiceDetail(service: string, component: Detail, action?: Detail) {
  if (details.has(service)) throw Error("Service detail already registered for " + service);
  const entry = { component, action };
  details.set(service, entry);
  return () => {
    if (details.get(service) === entry) details.delete(service);
  };
}

export const serviceDetailFor = (service: string) => details.get(service)?.component;
export const serviceActionFor = (service: string) => details.get(service)?.action;
