// Match Segment::ray and Warp::ray in lens.rs. a[13] is a continuous slider
// position. a[18:20] are the adjacent image plane widths from Lens::scales.
float viewDiameter(constant float *a) {
    return mix(max(a[11], a[12]), min(a[11], a[12]), smoothstep(4.0, 5.0, a[13]));
}

bool outsideBall(float2 p, constant float *a) {
    if (a[13] <= 4 || a[9] == 0) return false;
    float2 q = p * float2(a[11], a[12]) * smoothstep(4.0, 5.0, a[13]) / viewDiameter(a);
    return dot(q, q) > 1.0;
}

// presetRay lives in the shared Apple viewport shader.
float3 lensDirection(float2 p, constant float *a) {
    float3 right(a[0], a[1], a[2]), up(a[3], a[4], a[5]), forward(a[6], a[7], a[8]);
    float diameter = viewDiameter(a);
    p *= float2(a[11], a[12]) * (0.5 / diameter);
    float3 ray = projectionRay(p, a[13], float2(a[18], a[19]));
    return normalize(right * ray.x + up * ray.y + forward * ray.z);
}
