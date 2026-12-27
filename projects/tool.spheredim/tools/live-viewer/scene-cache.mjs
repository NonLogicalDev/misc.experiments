const equalVector = (a, b) =>
  Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((value, i) => value === b[i]);
const equalMatrix = (a, b) =>
  Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((row, i) => equalVector(row, b[i]));
export function reuseSceneData(previous,next) {
  if(next.sceneId!==previous.sceneId) return next;
  // Status polls deserialize fresh arrays even when scene transforms are unchanged.
  // Retaining their identities avoids rebuilding scene alignment and matrices.
  next = { ...next };
  if (equalVector(previous.up, next.up)) next.up = previous.up;
  if (equalMatrix(previous.worldFromTrain, next.worldFromTrain)) next.worldFromTrain = previous.worldFromTrain;
  if(next.geometryVersion && next.geometryVersion===previous.geometryVersion) {
    return {...next, rawTrajectory:previous.rawTrajectory, trajectory:previous.trajectory,
      cameraPoses:previous.cameraPoses, points:previous.points, densePoints:previous.densePoints};
  }
  if(next.poseVersion&&next.poseVersion===previous.poseVersion) { next.rawTrajectory=previous.rawTrajectory; next.cameraPoses=previous.cameraPoses; }
  if(next.trajectoryVersion&&next.trajectoryVersion===previous.trajectoryVersion) next.trajectory=previous.trajectory;
  if(next.pointsVersion&&next.pointsVersion===previous.pointsVersion) next.points=previous.points;
  if(next.denseVersion&&next.denseVersion===previous.denseVersion) next.densePoints=previous.densePoints;
  return next;
}

export function reconcileSceneChoice(choice,snapshot) {
  if(!choice||snapshot?.configError||!Array.isArray(snapshot?.scenes)) return choice;
  return snapshot.scenes.some(s=>s.id===choice) ? choice : (snapshot.sceneId ?? '');
}
