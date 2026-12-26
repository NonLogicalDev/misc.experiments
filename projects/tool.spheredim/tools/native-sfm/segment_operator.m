// Read a sequence of little-endian length-prefixed JPEGs from stdin.
// Return width, height (uint32 little endian) and tightly packed mask bytes.
#import <Foundation/Foundation.h>
#import <Vision/Vision.h>
#import <CoreVideo/CoreVideo.h>
#include <stdio.h>

static int segment(NSData *image, VNGeneratePersonSegmentationRequest *request) {
    VNImageRequestHandler *handler =
        [[VNImageRequestHandler alloc] initWithData:image options:@{}];
    NSError *error = nil;
    if (![handler performRequests:@[request] error:&error] || !request.results.count) {
        NSLog(@"Person segmentation failed: %@", error);
        return 1;
    }
    VNPixelBufferObservation *result = request.results.firstObject;
    CVPixelBufferRef buffer = result.pixelBuffer;
    if (CVPixelBufferGetPixelFormatType(buffer) != kCVPixelFormatType_OneComponent8 ||
        CVPixelBufferLockBaseAddress(buffer, kCVPixelBufferLock_ReadOnly) != kCVReturnSuccess)
        return 2;
    uint32_t size[2] = {(uint32_t)CVPixelBufferGetWidth(buffer),
                        (uint32_t)CVPixelBufferGetHeight(buffer)};
    size_t stride = CVPixelBufferGetBytesPerRow(buffer);
    const uint8_t *pixels = CVPixelBufferGetBaseAddress(buffer);
    bool ok = fwrite(size, sizeof(uint32_t), 2, stdout) == 2;
    for (size_t row = 0; ok && row < size[1]; ++row)
        ok = fwrite(pixels + row * stride, 1, size[0], stdout) == size[0];
    CVPixelBufferUnlockBaseAddress(buffer, kCVPixelBufferLock_ReadOnly);
    return ok && fflush(stdout) == 0 ? 0 : 3;
}

int main(void) {
    @autoreleasepool {
        VNGeneratePersonSegmentationRequest *request = [VNGeneratePersonSegmentationRequest new];
        request.qualityLevel = VNGeneratePersonSegmentationRequestQualityLevelAccurate;
        request.outputPixelFormat = kCVPixelFormatType_OneComponent8;
        while (true) @autoreleasepool {
            uint32_t length;
            size_t read = fread(&length, 1, sizeof(length), stdin);
            if (read == 0 && feof(stdin)) return 0;
            if (read != sizeof(length) || length == 0 || length > 8000000) return 4;
            NSMutableData *data = [NSMutableData dataWithLength:length];
            if (fread(data.mutableBytes, 1, length, stdin) != length) return 5;
            int status = segment(data, request);
            if (status != 0) return status;
        }
    }
}
