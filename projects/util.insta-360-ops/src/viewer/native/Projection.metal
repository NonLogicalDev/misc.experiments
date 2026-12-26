// Compiled after the shared Quick Look lens model and panorama sampler.
// src/core/src/stitch.rs uses the same camera-space seam and mode numbers.
constant uint seamNodes = 512;
constant float seamWidth = 0.027;

float3 rearRay(float3 d, constant float *c) {
    return float3(c[20] * d.y - c[21] * d.x, c[20] * d.x + c[21] * d.y, -d.z);
}

float3 readLens(float3 d, bool back, bool maskInvalid, constant float *c, float matrix,
                texture2d<float> image, texture2d<float> chroma) {
    float2 uv = back ? lensUV(c + 10, rearRay(d, c)) : lensUV(c, d);
    if (maskInvalid && (any(uv < 0.0) || any(uv > 1.0))) return float3(0.0);
    if (matrix > 0) return lensRGB(uv, image, chroma, matrix);
    // INSP stores both lenses in a single texture, with the front on the right.
    float edge = 0.5 / float(image.get_height());
    uv = clamp(uv, edge, 1.0 - edge);
    uv.x = ((back ? 0.0 : 1.0) + uv.x) * 0.5;
    constexpr sampler linearSampler(coord::normalized, address::clamp_to_edge, filter::linear);
    return image.sample(linearSampler, uv).rgb;
}

float3 seamRay(float2 direction, float z) {
    return float3(direction * sqrt(1.0 - z * z), z);
}

float2 gridOffset(uint i, float stepSize) {
    return (float2(i % 5, i / 5) - 2.0) * stepSize;
}

float brightness(float3 rgb) {
    return dot(saturate(rgb), float3(0.299, 0.587, 0.114));
}

// Each group estimates motion at one point on the seam. Its 25 threads share
// the front patch, then each tests one candidate location on the rear lens.
kernel void estimateFlow(uint node [[threadgroup_position_in_grid]],
                         uint lane [[thread_index_in_threadgroup]],
                         constant float *a [[buffer(0)]], constant float *c [[buffer(1)]],
                         texture2d<float> first [[texture(0)]], texture2d<float> firstUV [[texture(1)]],
                         texture2d<float> second [[texture(2)]], texture2d<float> secondUV [[texture(3)]],
                         device float2 *flow [[buffer(3)]]) {
    threadgroup float patch[25];
    threadgroup float costs[25];
    threadgroup float2 best;
    threadgroup bool flatPatch;
    float original = 0.0, minimum = 0.0;
    float phi = float(node) * (2.0 * M_PI_F / float(seamNodes));
    float2 point = gridOffset(lane, 0.006);
    float angle = phi + point.x;
    float3 ray = seamRay(float2(cos(angle), sin(angle)), point.y);
    patch[lane] = brightness(readLens(ray, false, false, c, a[10], first, firstUV));
    threadgroup_barrier(mem_flags::mem_threadgroup);
    if (lane == 0) {
        best = float2(0.0);
        float mean = 0.0, variance = 0.0;
        for (uint i = 0; i < 25; ++i) mean += patch[i];
        mean /= 25.0;
        for (uint i = 0; i < 25; ++i) {
            float diff = patch[i] - mean;
            variance += diff * diff;
        }
        flatPatch = variance < 25.0 * 1e-8;
    }
    threadgroup_barrier(mem_flags::mem_threadgroup);
    if (flatPatch) {
        if (lane == 0) flow[node] = float2(0.0);
        return;
    }

    for (uint pass = 0; pass < 2; ++pass) {
        float spacing = pass == 0 ? 0.008 : 0.002;
        float2 center = best;
        float2 offset = center + gridOffset(lane, spacing);
        float sum = 0.0, squares = 0.0;
        float start = phi + offset.x - 0.012;
        float2 axis = float2(cos(start), sin(start));
        for (uint x = 0; x < 5; ++x) {
            for (uint y = 0; y < 5; ++y) {
                float3 sampleRay = seamRay(axis, offset.y + (float(y) - 2.0) * 0.006);
                float diff = patch[y * 5 + x]
                    - brightness(readLens(sampleRay, true, false, c, a[10], second, secondUV));
                sum += diff;
                squares += diff * diff;
            }
            // Advance one column without evaluating trig for each patch sample.
            axis = axis * cos(0.006) + float2(-axis.y, axis.x) * sin(0.006);
        }
        float mean = sum / 25.0;
        costs[lane] = max(0.0, squares / 25.0 - mean * mean) + 0.1 * dot(offset, offset);
        threadgroup_barrier(mem_flags::mem_threadgroup);
        if (lane == 0) {
            if (pass == 0) original = minimum = costs[12];
            for (uint i = 0; i < 25; ++i) {
                if (costs[i] < minimum) {
                    minimum = costs[i];
                    best = center + gridOffset(i, spacing);
                }
            }
        }
        threadgroup_barrier(mem_flags::mem_threadgroup);
    }
    if (lane == 0) flow[node] = best * saturate(2.0 * (original - minimum) / max(original, 0.0001));
}

float2 seamFlow(float phi, device const float2 *flow) {
    float t = fract(phi / (2.0 * M_PI_F)) * float(seamNodes);
    uint i = uint(t);
    float2 prev = flow[(i + seamNodes - 1) % seamNodes];
    float2 here = flow[i % seamNodes];
    float2 next = flow[(i + 1) % seamNodes];
    float2 after = flow[(i + 2) % seamNodes];
    return 0.25 * mix(prev + 2.0 * here + next, here + 2.0 * next + after, fract(t));
}

float3 warpedRay(float phi, float z) {
    return seamRay(float2(cos(phi), sin(phi)), z);
}

float3 stitched(float3 d, constant float *c, float matrix, uint mode, device const float2 *flow,
                texture2d<float> first, texture2d<float> firstUV,
                texture2d<float> second, texture2d<float> secondUV) {
    if (mode >= 3 && abs(d.z) < seamWidth) return float3(0.0);
    if (mode >= 2 || abs(d.z) >= seamWidth) {
        float3 rgb;
        if (d.z < 0) rgb = readLens(d, false, mode >= 3, c, matrix, first, firstUV);
        else rgb = readLens(d, true, mode >= 3, c, matrix, second, secondUV);
        return mode == 4 ? rgb * smoothstep(seamWidth, 0.041, abs(d.z)) : rgb;
    }
    float weight = 0.5 + 0.5 * d.z / seamWidth;
    float3 front = d, back = d;
    if (mode == 1) {
        float phi = atan2(d.y, d.x);
        float2 shift = seamFlow(phi, flow);
        front = warpedRay(phi - weight * shift.x, d.z - weight * shift.y);
        back = warpedRay(phi + (1.0 - weight) * shift.x, d.z + (1.0 - weight) * shift.y);
    }
    return mix(readLens(front, false, false, c, matrix, first, firstUV),
               readLens(back, true, false, c, matrix, second, secondUV), weight);
}

// GPUI's macOS surface shader accepts two full-range NV12 planes and decodes BT.601.
float3 pixelRGB(uint2 px, constant float *a, constant float *calibration, device const float2 *flow,
                texture2d<float> first, texture2d<float> firstUV,
                texture2d<float> second, texture2d<float> secondUV) {
    // Raw keeps the native INSP JPEG arrangement or the two INSV video
    // tracks, first on the left. Ignore all camera and view transforms.
    float2 uv = (float2(px) + 0.5) / float2(a[11], a[12]);
    if (a[14] == 0 || a[9] == 0) uv = float2(a[15], a[16]) + uv * a[17];
    if (a[14] == 0) {
        if (a[10] <= 0) {
            constexpr sampler linearSampler(coord::normalized, address::clamp_to_edge, filter::linear);
            return first.sample(linearSampler, uv).rgb;
        }
        uv.x *= 2.0;
        if (uv.x < 1.0) return lensRGB(uv, first, firstUV, a[10]);
        return lensRGB(uv - float2(1, 0), second, secondUV, a[10]);
    }
    float3 right(a[0], a[1], a[2]), up(a[3], a[4], a[5]), forward(a[6], a[7], a[8]);
    float2 p = (uv * 2.0 - 1.0) * float2(1, -1);
    if (outsideBall(p, a)) return float3(0.0);
    float3 d;
    if (a[9] == 0) {
        float lon = p.x * M_PI_F, lat = p.y * M_PI_F * 0.5;
        d = (right * sin(lon) + forward * cos(lon)) * cos(lat) + up * sin(lat);
    } else {
        d = lensDirection(p, a);
    }
    if (a[10] == 0) return equirectangular(d, first).rgb;
    return stitched(d, calibration, a[10], uint(a[20]), flow, first, firstUV, second, secondUV);
}

// Match src/color.rs after sampling, before capture or NV12 conversion.
// A zero exposure gain is the neutral bypass, including out-of-gamut video.
float3 adjustRGB(float3 rgb, constant float *c) {
    if (c[0] == 0.0) return rgb;
    float3 balance = float3(1.0 + 0.20 * c[6] + 0.09 * c[7],
                            1.0 - 0.12 * c[7],
                            1.0 - 0.20 * c[6] + 0.09 * c[7]);
    rgb = saturate(rgb) * (c[0] * balance);
    float luma = dot(rgb, float3(0.299, 0.587, 0.114));
    float y = min(luma, 1.0), dark = 1.0 - y;
    float lift = 1.0 + c[3] * 0.9 * dark * dark * dark * dark;
    float tone = (1.0 + c[1] * 0.95 * (2.0 * y - 1.0) * dark)
               * (1.0 + c[2] * 0.35 * y * y) * lift * lift;
    float muted = 1.0 - saturate(max(max(rgb.r, rgb.g), rgb.b) - min(min(rgb.r, rgb.g), rgb.b));
    float chroma = (1.0 + c[5]) * (1.0 + c[4] * muted * muted);
    return saturate((luma + (rgb - luma) * chroma) * tone);
}

// Export from the original texture, before the display's chroma subsampling.
kernel void capture(uint2 px [[thread_position_in_grid]],
                    constant float *a [[buffer(0)]], constant float *calibration [[buffer(1)]],
                    device const float2 *flow [[buffer(3)]],
                    texture2d<float> first [[texture(0)]], texture2d<float> firstUV [[texture(1)]],
                    texture2d<float> second [[texture(2)]], texture2d<float> secondUV [[texture(3)]],
                    device packed_uchar3 *out [[buffer(2)]]) {
    float3 rgb = adjustRGB(pixelRGB(px, a, calibration, flow, first, firstUV, second, secondUV), a + 21);
    out[px.y * uint(a[11]) + px.x] = packed_uchar3(saturate(rgb) * 255.0 + 0.5);
}

// One thread writes the four luma values and the average chroma of a 2×2 pixel block.
// Sampling the decoder's original planes avoids a pair of full-frame RGB conversions.
kernel void project(uint2 block [[thread_position_in_grid]],
                    constant float *a [[buffer(0)]], constant float *calibration [[buffer(1)]],
                    device const float2 *flow [[buffer(3)]],
                    texture2d<float> first [[texture(0)]], texture2d<float> firstUV [[texture(1)]],
                    texture2d<float> second [[texture(2)]], texture2d<float> secondUV [[texture(3)]],
                    texture2d<float, access::write> luma [[texture(4)]],
                    texture2d<float, access::write> chroma [[texture(5)]]) {
    float2 uv = 0;
    for (uint i = 0; i < 4; ++i) {
        uint2 px = 2 * block + uint2(i & 1, i >> 1);
        float3 rgb = adjustRGB(pixelRGB(px, a, calibration, flow, first, firstUV, second, secondUV), a + 21);
        float y = dot(rgb, float3(0.299, 0.587, 0.114));
        luma.write(float4(y), px);
        uv += (rgb.br - y) * float2(0.564334, 0.713267);
    }
    chroma.write(float4(0.5 + 0.25 * uv, 0, 1), block);
}
