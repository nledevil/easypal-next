#pragma once

#include <cstddef>
#include <cstdint>
#include <vector>

struct Jp2Image {
    unsigned width = 0;
    unsigned height = 0;
    std::vector<uint8_t> rgba;  // width * height * 4
};

// Decodes JPEG 2000 (.jp2 or raw .j2k codestream) to RGBA. Returns false if it cannot.
bool decodeJp2(const uint8_t* data, size_t size, Jp2Image& out);
