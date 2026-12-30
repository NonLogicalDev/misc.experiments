import type { Project } from "../model/types";
import type { ComponentType } from "react";
import type { ArtifactImplementation, ArtifactServer } from "../client/api";

export type ServiceDetailProps = {
  project: Project;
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

type ProjectAction = ComponentType<{ project: Project }>;
const projectActions = new Map<string, ProjectAction>();

/** Contribute an action for project artifacts independent of provider registrations. */
export function registerProjectArtifactAction(name: string, action: ProjectAction) {
  if (projectActions.has(name)) throw Error("Project artifact action already registered for " + name);
  projectActions.set(name, action);
  return () => {
    if (projectActions.get(name) === action) projectActions.delete(name);
  };
}
export const projectArtifactActions = () => Array.from(projectActions);
