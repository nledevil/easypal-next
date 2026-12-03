// JPEG 2000 (.jp2 / .j2k) to 8-bit RGBA with OpenJPEG. EasyPal sends pictures as JPEG 2000,
// which browsers cannot show; the web app turns the result into a PNG.
// Truncated files (missing segments) still decode, at lower quality, as JPEG 2000 allows.

#include "jp2_decode.h"

#include <openjpeg.h>

#include <algorithm>
#include <cstring>

namespace {

struct MemStream {
    const uint8_t* data;
    size_t size;
    size_t pos;
};

OPJ_SIZE_T readFn(void* buf, OPJ_SIZE_T n, void* user)
{
    auto* s = static_cast<MemStream*>(user);
    if (s->pos >= s->size) return static_cast<OPJ_SIZE_T>(-1);
    n = std::min<OPJ_SIZE_T>(n, s->size - s->pos);
    std::memcpy(buf, s->data + s->pos, n);
    s->pos += n;
    return n;
}

OPJ_OFF_T skipFn(OPJ_OFF_T n, void* user)
{
    auto* s = static_cast<MemStream*>(user);
    const OPJ_OFF_T room = static_cast<OPJ_OFF_T>(s->size - s->pos);
    n = std::clamp<OPJ_OFF_T>(n, -static_cast<OPJ_OFF_T>(s->pos), room);
    s->pos += n;
    return n;
}

OPJ_BOOL seekFn(OPJ_OFF_T n, void* user)
{
    auto* s = static_cast<MemStream*>(user);
    if (n < 0 || static_cast<size_t>(n) > s->size) return OPJ_FALSE;
    s->pos = static_cast<size_t>(n);
    return OPJ_TRUE;
}

void quiet(const char*, void*) {}

// Sample of component c at full-resolution pixel (x, y), scaled to 0..255.
int sample(const opj_image_comp_t& c, OPJ_UINT32 x0, OPJ_UINT32 y0, OPJ_UINT32 x, OPJ_UINT32 y)
{
    const OPJ_UINT32 cx = std::min(c.w - 1, (x0 + x) / c.dx - c.x0);
    const OPJ_UINT32 cy = std::min(c.h - 1, (y0 + y) / c.dy - c.y0);
    int v = c.data[static_cast<size_t>(cy) * c.w + cx];
    if (c.sgnd) v += 1 << (c.prec - 1);
    if (c.prec > 8) v >>= (c.prec - 8);
    else if (c.prec < 8) v <<= (8 - c.prec);
    return std::clamp(v, 0, 255);
}

uint8_t clamp8(double v) { return static_cast<uint8_t>(std::clamp(v + 0.5, 0.0, 255.0)); }

}  // namespace

bool decodeJp2(const uint8_t* data, size_t size, Jp2Image& out)
{
    if (size < 12) return false;
    static const uint8_t jp2Magic[] = {0, 0, 0, 0x0c, 'j', 'P', ' ', ' '};
    static const uint8_t j2kMagic[] = {0xff, 0x4f, 0xff, 0x51};
    OPJ_CODEC_FORMAT fmt;
    if (std::memcmp(data, jp2Magic, sizeof jp2Magic) == 0) fmt = OPJ_CODEC_JP2;
    else if (std::memcmp(data, j2kMagic, sizeof j2kMagic) == 0) fmt = OPJ_CODEC_J2K;
    else return false;

    MemStream ms{data, size, 0};
    opj_stream_t* stream = opj_stream_default_create(OPJ_TRUE);
    opj_stream_set_user_data(stream, &ms, nullptr);
    opj_stream_set_user_data_length(stream, size);
    opj_stream_set_read_function(stream, readFn);
    opj_stream_set_skip_function(stream, skipFn);
    opj_stream_set_seek_function(stream, seekFn);

    opj_codec_t* codec = opj_create_decompress(fmt);
    opj_set_info_handler(codec, quiet, nullptr);
    opj_set_warning_handler(codec, quiet, nullptr);
    opj_set_error_handler(codec, quiet, nullptr);
    opj_dparameters_t params;
    opj_set_default_decoder_parameters(&params);

    opj_image_t* img = nullptr;
    bool ok = opj_setup_decoder(codec, &params) &&
              opj_decoder_set_strict_mode(codec, OPJ_FALSE) &&  // decode what is there of a truncated file
              opj_read_header(stream, codec, &img) && opj_decode(codec, stream, img);
    if (ok) opj_end_decompress(codec, stream);  // a truncated stream fails here; the decoded image is still usable
    ok = ok && img && img->numcomps >= 1 && img->x1 > img->x0 && img->y1 > img->y0;

    if (ok) {
        const OPJ_UINT32 w = img->x1 - img->x0, h = img->y1 - img->y0;
        for (OPJ_UINT32 i = 0; i < img->numcomps; ++i)
            if (!img->comps[i].data || img->comps[i].w == 0 || img->comps[i].h == 0) ok = false;
        if (ok) {
            out.width = w;
            out.height = h;
            out.rgba.assign(static_cast<size_t>(w) * h * 4, 255);
            const bool colour = img->numcomps >= 3;
            const bool ycc = colour && img->color_space == OPJ_CLRSPC_SYCC;
            const bool alpha = img->numcomps == 2 || img->numcomps >= 4;
            for (OPJ_UINT32 y = 0; y < h; ++y) {
                for (OPJ_UINT32 x = 0; x < w; ++x) {
                    uint8_t* p = &out.rgba[(static_cast<size_t>(y) * w + x) * 4];
                    const int a = sample(img->comps[0], img->x0, img->y0, x, y);
                    if (!colour) {
                        p[0] = p[1] = p[2] = static_cast<uint8_t>(a);
                    } else {
                        const int b = sample(img->comps[1], img->x0, img->y0, x, y);
                        const int c = sample(img->comps[2], img->x0, img->y0, x, y);
                        if (ycc) {
                            p[0] = clamp8(a + 1.402 * (c - 128));
                            p[1] = clamp8(a - 0.344136 * (b - 128) - 0.714136 * (c - 128));
                            p[2] = clamp8(a + 1.772 * (b - 128));
                        } else {
                            p[0] = static_cast<uint8_t>(a);
                            p[1] = static_cast<uint8_t>(b);
                            p[2] = static_cast<uint8_t>(c);
                        }
                    }
                    if (alpha)
                        p[3] = static_cast<uint8_t>(sample(img->comps[colour ? 3 : 1], img->x0, img->y0, x, y));
                }
            }
        }
    }

    if (img) opj_image_destroy(img);
    opj_destroy_codec(codec);
    opj_stream_destroy(stream);
    return ok;
}
