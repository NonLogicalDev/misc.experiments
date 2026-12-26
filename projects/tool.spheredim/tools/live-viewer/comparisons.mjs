// Only complete groups enter the viewer; null is an intentionally missing value.
export function validComparisons(value) {
  if (!Array.isArray(value)) return [];
  return value.filter(group => group && typeof group.label==='string' && typeof group.note==='string' &&
    Array.isArray(group.metrics) && group.metrics.length>0 && group.metrics.every(m => m && typeof m.label==='string' && typeof m.higherBetter==='boolean') &&
    Array.isArray(group.rows) && group.rows.length>0 && group.rows.every(row => row && typeof row.label==='string' &&
      (row.status===undefined || typeof row.status==='string') && Array.isArray(row.values) && row.values.length===group.metrics.length &&
      row.values.every(v => v===null || (typeof v==='number' && Number.isFinite(v)))));
}
export function percentChange(value, baseline) {
  return Number.isFinite(value) && Number.isFinite(baseline) && baseline!==0 ? (value-baseline)/Math.abs(baseline)*100 : null;
}
export function signedPercent(value) {
  return Number.isFinite(value) ? `${value>0?'+':value<0?'−':''}${Math.abs(value).toFixed(2)}%` : '—';
}
export function comparisonRows(group,index) {
  const baseline=group.rows[0]?.values[index];
  const rows=group.rows.map((row,i)=>({label:row.label,status:row.status,value:row.values[index],baseline:i===0,
    relative:percentChange(row.values[index],baseline),previous:i?percentChange(row.values[index],group.rows[i-1].values[index]):null}));
  const max=Math.max(0,...rows.map(r=>Math.abs(r.relative??0)));
  return rows.map(r=>({...r,width:max?Math.abs(r.relative??0)/max*50:0}));
}
