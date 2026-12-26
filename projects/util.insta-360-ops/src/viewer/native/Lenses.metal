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

// Input is measured in the projection's scaled plane, right and up.
float3 presetRay(int preset, float2 p) {
    if (preset == 0) return float3(p, 1);
    if (preset == 2) {
        // Conformal double-angle projection, between stereographic and cylindrical.
        float r = dot(p,p) * 0.0625;
        return float3(p.x*(1-r), p.y*(1+r), (1-r)*(1-r) - 0.25*p.x*p.x);
    }
    if (preset == 3) return float3(sin(p.x), sinh(p.y), cos(p.x));
    if (preset == 5) {
        float r = length(p);
        if (r >= M_PI_F) return float3(0, 0, -1);
        return float3(p * (r > 0 ? sin(r) / r : 1.0), cos(r));
    }
    // Stereographic Dewarp and Tiny Planet.
    return float3(p, 1.0 - dot(p, p) * 0.25);
}

float3 lensDirection(float2 p, constant float *a) {
    float3 right(a[0], a[1], a[2]), up(a[3], a[4], a[5]), forward(a[6], a[7], a[8]);
    float diameter = viewDiameter(a);
    p *= float2(a[11], a[12]) * (0.5 / diameter);
    int index = int(a[13]);
    float t = smoothstep(0.0, 1.0, fract(a[13]));
    float3 ray = presetRay(index, p * a[18]);
    if (t > 0) {
        // Spherical interpolation before a single image sample.
        float3 first = normalize(ray);
        float3 second = normalize(presetRay(index + 1, p * a[19]));
        float cosine = dot(first, second);
        if (cosine > 0.99995) {
            ray = mix(first, second, t);
        } else {
            float angle = acos(max(cosine, -1.0));
            ray = first * sin((1.0 - t) * angle) + second * sin(t * angle);
        }
    }
    return normalize(right * ray.x + up * ray.y + forward * ray.z);
}
