// Preserve producer measurements; malformed samples do not become zeroes.
export function lossPoints(loss) {
  return (Array.isArray(loss?.samples) ? loss.samples : [])
    .filter((p) => Number.isFinite(p?.step) && Number.isFinite(p?.value))
    .map((p) => ({step:p.step, value:p.value, smoothed:Number.isFinite(p.smoothed) ? p.smoothed : null}))
    .sort((a,b) => a.step-b.step);
}
export function chartChoice(preferred, hasLoss, hasSplats) {
  if (preferred === 'loss' && hasLoss) return 'loss';
  if (preferred === 'splats' && hasSplats) return 'splats';
  return hasSplats ? 'splats' : hasLoss ? 'loss' : null;
}
export function formatLoss(value) {
  return Number.isFinite(value) ? new Intl.NumberFormat(undefined,{maximumSignificantDigits:5}).format(value) : null;
}
export function lossDelta(value) {
  if (!Number.isFinite(value)) return null;
  return `${value > 0 ? '+' : value < 0 ? '−' : ''}${formatLoss(Math.abs(value))} / 1,000 steps`;
}
