(.metrics | index("edge_mse")) as $i |
if ($i != null and (.runs | length) == 2 and .avg[0][$i] > 0 and (.avg[1][$i]|type) == "number") then
  {baseline:.runs[0],candidate:.runs[1],edge_error_change_pct: ((.avg[1][$i] / .avg[0][$i] - 1) * 10000 | round / 100)}
else error("expected paired edge scores") end
