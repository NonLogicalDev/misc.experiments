// Linux FFmpeg reader. One demuxer feeds both lenses. Never probe by decoding
// the start of the movie: the MOV header has track IDs, extradata and timing.
#include <epoxy/egl.h>
#include <epoxy/gl.h>
#include <libavcodec/avcodec.h>
#include <libavformat/avformat.h>
#include <libavutil/display.h>
#include <libavutil/hwcontext_drm.h>
#include <libswscale/swscale.h>
#include <math.h>
#include <pthread.h>

// A device context can serve multiple codecs. Keep one reference for the
// process so browsing a folder doesn't reload the VA driver on each file.
static pthread_once_t va_once = PTHREAD_ONCE_INIT;
static AVBufferRef *va_device;
static int va_result;
static void init_va(void) {
    va_result = av_hwdevice_ctx_create(&va_device, AV_HWDEVICE_TYPE_VAAPI,
                                       getenv("INSTA360_VAAPI_DEVICE"), NULL, 0);
}

#define QUEUE 64
typedef struct {
    AVStream *stream;
    AVCodecContext *codec;
    AVPacket *pending[QUEUE];
    unsigned head, count;
    int draining;
} Track;

typedef struct {
    AVFormatContext *file;
    AVBufferRef *device;
    Track track[2];
    int count;
} Reader;

static void clear_packets(Track *t) {
    for (unsigned i = 0; i < QUEUE; ++i)
        av_packet_free(&t->pending[i]);
    t->head = t->count = t->draining = 0;
}

void iv_close(Reader *r) {
    if (!r)
        return;
    for (int i = 0; i < r->count; ++i) {
        clear_packets(&r->track[i]);
        avcodec_free_context(&r->track[i].codec);
    }
    av_buffer_unref(&r->device);
    avformat_close_input(&r->file);
    av_free(r);
}

static enum AVPixelFormat va_format(AVCodecContext *ctx, const enum AVPixelFormat *formats) {
    (void)ctx;
    for (; *formats != AV_PIX_FMT_NONE; ++formats)
        if (*formats == AV_PIX_FMT_VAAPI)
            return *formats;
    return AV_PIX_FMT_NONE; // Reopen without VA-API if the codec/profile is unsupported.
}

#define CHECK(expr)                                                                                \
    do {                                                                                           \
        int check_result = (expr);                                                                 \
        if (check_result < 0)                                                                      \
            return check_result;                                                                   \
    } while (0)

int iv_open(Reader **out, const char *path, int photo, int dual, int hardware, double *duration,
            int *rotation) {
    Reader *r = *out = av_mallocz(sizeof(*r));
    if (!r)
        return AVERROR(ENOMEM);
    const AVInputFormat *format = av_find_input_format(photo ? "jpeg_pipe" : "mov");
    if (!format)
        return AVERROR_DEMUXER_NOT_FOUND;
    AVDictionary *options = NULL;
    av_dict_set(&options, "protocol_whitelist", "file", 0);
    int ret = avformat_open_input(&r->file, path, format, &options);
    av_dict_free(&options);
    CHECK(ret);
    if (hardware) {
        pthread_once(&va_once, init_va);
        CHECK(va_result);
        r->device = av_buffer_ref(va_device);
        if (!r->device)
            return AVERROR(ENOMEM);
    }
    for (unsigned i = 0; i < r->file->nb_streams; ++i) {
        AVStream *s = r->file->streams[i];
        const AVCodecParameters *p = s->codecpar;
        if (p->codec_type != AVMEDIA_TYPE_VIDEO || (s->disposition & AV_DISPOSITION_ATTACHED_PIC) ||
            r->count >= 1 + dual) {
            s->discard = AVDISCARD_ALL;
            continue;
        }
        if (dual && p->codec_id != AV_CODEC_ID_HEVC)
            return AVERROR_INVALIDDATA;
        Track *t = &r->track[r->count++];
        t->stream = s;
        const AVCodec *codec = avcodec_find_decoder(p->codec_id);
        if (!codec)
            return AVERROR_DECODER_NOT_FOUND;
        AVCodecContext *ctx = t->codec = avcodec_alloc_context3(codec);
        if (!ctx)
            return AVERROR(ENOMEM);
        CHECK(avcodec_parameters_to_context(ctx, p));
        ctx->pkt_timebase = s->time_base;
        ctx->max_pixels = 16384LL * 8192;
        ctx->thread_count = hardware ? 1 : 4;
        if (hardware) {
            ctx->hw_device_ctx = av_buffer_ref(r->device);
            if (!ctx->hw_device_ctx)
                return AVERROR(ENOMEM);
            ctx->get_format = va_format;
            ctx->extra_hw_frames = photo ? 0 : 6;
        }
        CHECK(avcodec_open2(ctx, codec, NULL));
        if (photo) {
            // One still is one packet. Avoid the MJPEG stream parser scanning
            // and repeatedly growing a second copy of the 71 MP photograph.
            int64_t bytes = avio_size(r->file->pb);
            if (bytes > 0 && bytes <= 256 * 1024 * 1024) {
                AVPacket *pkt = t->pending[0] = av_packet_alloc();
                if (!pkt)
                    return AVERROR(ENOMEM);
                CHECK(av_new_packet(pkt, (int)bytes));
                if (avio_read(r->file->pb, pkt->data, (int)bytes) != bytes)
                    return AVERROR(EIO);
                t->count = 1;
            }
        }
        if (r->count == 1) {
            if (!photo && s->duration > 0)
                *duration = s->duration * av_q2d(s->time_base);
            else if (!photo && r->file->duration > 0)
                *duration = (double)r->file->duration / AV_TIME_BASE;
#if LIBAVCODEC_VERSION_MAJOR >= 61
            const AVPacketSideData *side = av_packet_side_data_get(
                p->coded_side_data, p->nb_coded_side_data, AV_PKT_DATA_DISPLAYMATRIX);
            if (side && side->size >= sizeof(int32_t) * 9) {
                double angle = av_display_rotation_get((const int32_t *)side->data);
                if (isfinite(angle))
                    *rotation = (int)lrint(-angle / 90.);
            }
#endif
        }
    }
    return r->count == 1 + dual ? 0 : AVERROR_STREAM_NOT_FOUND;
}

int iv_seek(Reader *r, double seconds) {
    AVStream *s = r->track[0].stream;
    int64_t origin = s->start_time == AV_NOPTS_VALUE ? 0 : s->start_time;
    CHECK(av_seek_frame(r->file, s->index, origin + (int64_t)(seconds / av_q2d(s->time_base)),
                        AVSEEK_FLAG_BACKWARD));
    for (int i = 0; i < r->count; ++i) {
        clear_packets(&r->track[i]);
        avcodec_flush_buffers(r->track[i].codec);
    }
    return 0;
}

static int feed(Reader *r, Track *t) {
    while (!t->count) {
        AVPacket *pkt = av_packet_alloc();
        if (!pkt)
            return AVERROR(ENOMEM);
        int rc = av_read_frame(r->file, pkt);
        if (rc < 0) {
            av_packet_free(&pkt);
            if (rc != AVERROR_EOF)
                return rc;
            t->draining = 1;
            return avcodec_send_packet(t->codec, NULL);
        }
        for (int i = 0; i < r->count; i++) {
            Track *other = &r->track[i];
            if (other->stream->index != pkt->stream_index)
                continue;
            if (other->count == QUEUE) {
                av_packet_free(&pkt);
                return AVERROR_INVALIDDATA;
            }
            other->pending[(other->head + other->count++) % QUEUE] = pkt;
            pkt = NULL;
            break;
        }
        av_packet_free(&pkt);
    }
    AVPacket **pkt = &t->pending[t->head];
    int rc = avcodec_send_packet(t->codec, *pkt);
    av_packet_free(pkt);
    t->head = (t->head + 1) % QUEUE;
    t->count--;
    return rc;
}

// A frame owns the surface until the display thread retires its GL fence.
typedef struct {
    AVFrame *src, *drm;
} Frame;

void iv_release(Frame *f) {
    if (!f)
        return;
    av_frame_free(&f->drm);
    av_frame_free(&f->src);
    av_free(f);
}

int iv_next(Reader *r, int index, Frame **out, double *pts, int *width, int *height) {
    Track *t = &r->track[index];
    Frame *f = *out = av_mallocz(sizeof(*f));
    if (!f || !(f->src = av_frame_alloc()))
        return AVERROR(ENOMEM);
    AVFrame *src = f->src;
    for (;;) {
        int rc = avcodec_receive_frame(t->codec, src);
        if (rc == AVERROR_EOF)
            return 0;
        if (rc != AVERROR(EAGAIN)) {
            CHECK(rc);
            break;
        }
        if (t->draining)
            return 0;
        CHECK(feed(r, t));
    }
    AVStream *s = t->stream;
    if (src->best_effort_timestamp != AV_NOPTS_VALUE) {
        int64_t origin = s->start_time == AV_NOPTS_VALUE ? 0 : s->start_time;
        *pts = ((double)src->best_effort_timestamp - origin) * av_q2d(s->time_base);
    }
    *width = src->width;
    *height = src->height;
    return 1;
}

// Mapping a VA frame for reading can wait for decode. Submit both tracks
// before this point, and skip the wait entirely for discarded seek frames.
void iv_map(Frame *f) {
    AVFrame *src = f->src;
    if (src->format == AV_PIX_FMT_VAAPI) {
        f->drm = av_frame_alloc();
        if (!f->drm)
            return;
        f->drm->format = AV_PIX_FMT_DRM_PRIME;
        if (av_hwframe_map(f->drm, src, AV_HWFRAME_MAP_READ | AV_HWFRAME_MAP_DIRECT) < 0)
            av_frame_free(&f->drm);
    }
}

void iv_error(int rc, char *message, size_t n) { av_strerror(rc, message, n); }

// Import the actual DRM layout, including tiled AMD modifiers. No conversion
// or CPU copy is required for separate R8/GR88 and R16/GR1616 layers.
static int import_planes(Frame *f, const GLuint *textures) {
    if (!f->drm || !epoxy_has_egl())
        return 0;
    EGLDisplay display = eglGetCurrentDisplay();
    if (display == EGL_NO_DISPLAY || !epoxy_has_gl_extension("GL_OES_EGL_image") ||
        !epoxy_has_egl_extension(display, "EGL_EXT_image_dma_buf_import"))
        return 0;
    const AVDRMFrameDescriptor *d = (const void *)f->drm->data[0];
    enum AVPixelFormat fmt = ((AVHWFramesContext *)f->src->hw_frames_ctx->data)->sw_format;
    if (d->nb_layers != 2 || (fmt != AV_PIX_FMT_NV12 && fmt != AV_PIX_FMT_P010LE))
        return 0;
    for (int i = 0; i < 2; i++) {
        const AVDRMLayerDescriptor *layer = &d->layers[i];
        const AVDRMPlaneDescriptor *plane = &layer->planes[0];
        if (layer->nb_planes != 1 || plane->object_index < 0 ||
            plane->object_index >= d->nb_objects)
            return 0;
        const AVDRMObjectDescriptor *object = &d->objects[plane->object_index];
        uint64_t modifier = object->format_modifier;
        EGLint attrs[] = {EGL_WIDTH,
                          (f->src->width + i) >> i,
                          EGL_HEIGHT,
                          (f->src->height + i) >> i,
                          EGL_LINUX_DRM_FOURCC_EXT,
                          layer->format,
                          EGL_DMA_BUF_PLANE0_FD_EXT,
                          object->fd,
                          EGL_DMA_BUF_PLANE0_OFFSET_EXT,
                          plane->offset,
                          EGL_DMA_BUF_PLANE0_PITCH_EXT,
                          plane->pitch,
                          EGL_DMA_BUF_PLANE0_MODIFIER_LO_EXT,
                          (EGLint)modifier,
                          EGL_DMA_BUF_PLANE0_MODIFIER_HI_EXT,
                          (EGLint)(modifier >> 32),
                          EGL_NONE};
        if (modifier == 0x00ffffffffffffffULL ||
            !epoxy_has_egl_extension(display, "EGL_EXT_image_dma_buf_import_modifiers"))
            attrs[12] = EGL_NONE;
        EGLImageKHR image =
            eglCreateImageKHR(display, EGL_NO_CONTEXT, EGL_LINUX_DMA_BUF_EXT, NULL, attrs);
        if (image == EGL_NO_IMAGE_KHR)
            return 0;
        glBindTexture(GL_TEXTURE_2D, textures[i]);
        glEGLImageTargetTexture2DOES(GL_TEXTURE_2D, image);
        eglDestroyImageKHR(display, image);
        if (glGetError() != GL_NO_ERROR)
            return 0;
    }
    return 1;
}

// Return the display path actually used: 1 software, 2 VA upload, 3 DMA-BUF.
// Keep the fallback for GLX, unsupported modifiers and non-4:2:0 JPEGs.
int iv_upload(Frame *f, const GLuint *textures, float *color) {
    AVFrame *src = f->src;
    enum AVPixelFormat fmt = src->format == AV_PIX_FMT_VAAPI
                                 ? ((AVHWFramesContext *)src->hw_frames_ctx->data)->sw_format
                                 : src->format;
    int full = src->color_range == AVCOL_RANGE_JPEG || fmt == AV_PIX_FMT_YUVJ420P;
    // color contains Y offset, Y scale, UV scale, UV offset, matrix, planar flag.
    int p010 = fmt == AV_PIX_FMT_P010LE;
    float range = p010 ? 65535.f / 256.f : 255.f;
    color[0] = full ? 0 : 16.f / range;
    color[1] = full ? (p010 ? 65535.f / 65472.f : 1) : range / 219;
    color[2] = full ? color[1] : range / 224;
    int sd = src->colorspace == AVCOL_SPC_BT470BG || src->colorspace == AVCOL_SPC_SMPTE170M ||
             (src->colorspace == AVCOL_SPC_UNSPECIFIED && (full || src->height < 720));
    color[3] = p010 ? 32768.f / 65535 : 128.f / 255;
    color[4] = sd ? 601 : src->colorspace == AVCOL_SPC_BT2020_NCL ? 2020 : 709;
    color[5] = 0;
    if (import_planes(f, textures))
        return 3;
    AVFrame *copy = NULL;
    int rc = AVERROR(ENOMEM);
    if (src->format == AV_PIX_FMT_VAAPI) {
        copy = av_frame_alloc();
        if (!copy)
            return rc;
        rc = av_hwframe_transfer_data(copy, src, 0);
        if (rc < 0)
            goto done;
        src = copy;
    }
    int w = src->width, h = src->height;
    // On GLX or a software decode, keep the planes in YUV. Uploading
    // 4:2:0 costs less bandwidth than RGBA and avoids a CPU color conversion.
    int planar = fmt == AV_PIX_FMT_YUV420P || fmt == AV_PIX_FMT_YUVJ420P;
    if ((planar || fmt == AV_PIX_FMT_NV12 || p010) && src->linesize[0] > 0 &&
        src->linesize[1] > 0 && (!planar || src->linesize[2] > 0)) {
        glPixelStorei(GL_UNPACK_ALIGNMENT, 1);
        for (int i = 0; i < (planar ? 3 : 2); ++i) {
            int pair = i && !planar;
            glBindTexture(GL_TEXTURE_2D, textures[i]);
            glPixelStorei(GL_UNPACK_ROW_LENGTH, src->linesize[i] / (pair ? 2 : 1) / (p010 ? 2 : 1));
            glTexImage2D(GL_TEXTURE_2D, 0,
                         p010 ? (pair ? GL_RG16 : GL_R16) : (pair ? GL_RG8 : GL_R8),
                         i ? (w + 1) / 2 : w, i ? (h + 1) / 2 : h, 0, pair ? GL_RG : GL_RED,
                         p010 ? GL_UNSIGNED_SHORT : GL_UNSIGNED_BYTE, src->data[i]);
        }
        glPixelStorei(GL_UNPACK_ROW_LENGTH, 0);
        glPixelStorei(GL_UNPACK_ALIGNMENT, 4);
        if (planar)
            color[5] = 1;
        rc = glGetError() == GL_NO_ERROR ? (copy ? 2 : 1) : AVERROR(EIO);
        goto done;
    }
    color[4] = 0;
    glBindTexture(GL_TEXTURE_2D, textures[0]);
    struct SwsContext *sws =
        sws_getContext(w, h, src->format, w, h, AV_PIX_FMT_RGBA, SWS_BILINEAR, NULL, NULL, NULL);
    uint8_t *dst[4] = {av_malloc_array((size_t)w * h, 4)};
    int stride[4] = {w * 4};
    rc = AVERROR(ENOMEM);
    if (sws && dst[0]) {
        int matrix = f->src->colorspace;
        if (matrix == AVCOL_SPC_UNSPECIFIED)
            matrix = h >= 720 && f->src->color_range != AVCOL_RANGE_JPEG ? SWS_CS_ITU709
                                                                         : SWS_CS_DEFAULT;
        const int *coeff = sws_getCoefficients(matrix);
        sws_setColorspaceDetails(sws, coeff, f->src->color_range == AVCOL_RANGE_JPEG, coeff, 1, 0,
                                 1 << 16, 1 << 16);
        rc = sws_scale(sws, (const uint8_t *const *)src->data, src->linesize, 0, h, dst, stride);
        if (rc == h) {
            glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA8, w, h, 0, GL_RGBA, GL_UNSIGNED_BYTE, dst[0]);
            rc = glGetError() == GL_NO_ERROR ? (copy ? 2 : 1) : AVERROR(EIO);
        } else if (rc >= 0)
            rc = AVERROR(EIO);
    }
    av_free(dst[0]);
    sws_freeContext(sws);
done:
    av_frame_free(&copy);
    return rc;
}
