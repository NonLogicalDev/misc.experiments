import type { ClusterResult } from './types';

// A string fixes a sound to a group; null leaves it unassigned until reset.
export type GroupOverrides = Record<string, string | null>;

export function applyGroupOverrides(result: ClusterResult | null, groups: string[][], overrides: GroupOverrides, sampleIds: string[]): ClusterResult | null {
  if (!result) return null;
  const validGroups = new Set(groups.map(group => group[0]));
  const examples = new Set(groups.flat());
  const available = new Set(sampleIds);
  const assignments = new Map(result.assignments.map(item => [item.sampleId, item]));
  const unassigned = new Map(result.unassigned.map(item => [item.sampleId, item]));
  for (const [sampleId, groupId] of Object.entries(overrides)) {
    if (!available.has(sampleId) || examples.has(sampleId) || (groupId !== null && !validGroups.has(groupId))) continue;
    assignments.delete(sampleId);
    unassigned.delete(sampleId);
    if (groupId === null) unassigned.set(sampleId, { sampleId, reason: 'manually unassigned' });
    else assignments.set(sampleId, { sampleId, centerId: groupId, similarity: 0 });
  }
  return { ...result, assignments: [...assignments.values()], unassigned: [...unassigned.values()] };
}

export function remapGroupOverrides(overrides: GroupOverrides, previousId: string, nextId?: string): GroupOverrides {
  return Object.fromEntries(Object.entries(overrides).flatMap(([sound, group]) => group === previousId ? (nextId ? [[sound, nextId]] : []) : [[sound, group]]));
}
