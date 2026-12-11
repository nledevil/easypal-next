#pragma once

#include <cstddef>
#include <cstdint>
#include <vector>

struct Jp2Image {
    unsigned width = 0;
    unsigned height = 0;
    std::vector<uint8_t> rgba;  // width * height * 4
};

// Largest picture decodeJp2 accepts: 8 megapixels (32 MB of RGBA), at most 8192 on a side.
// EasyPal pictures are far smaller; a received file can claim any size.
inline constexpr uint64_t kJp2MaxSide = 8192;
inline constexpr uint64_t kJp2MaxPixels = 8ull * 1024 * 1024;
static_assert(kJp2MaxPixels * 4 <= SIZE_MAX, "RGBA size must fit size_t");

// Decodes JPEG 2000 (.jp2 or raw .j2k codestream) to RGBA. Returns false if it cannot, or if the
// picture is larger than kJp2MaxPixels.
bool decodeJp2(const uint8_t* data, size_t size, Jp2Image& out);

// Encodes RGBA (alpha ignored) as a .jp2 file of at most maxBytes (lossy, 9/7 wavelet).
// Returns an empty vector on failure.
std::vector<uint8_t> encodeJp2(const uint8_t* rgba, unsigned width, unsigned height, size_t maxBytes);
