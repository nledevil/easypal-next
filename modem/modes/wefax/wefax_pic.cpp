// Stands in for fldigi's fax reception window (src/wefax/wefax-pic.cxx and wefax_map.cxx, FLTK,
// not vendored): the received picture as a plain buffer the core reads (shim_io.h), with the parts
// of that window that shape the picture kept as fldigi 4.2.13 has them: where each pixel goes
// (update_rx_pic_bw: the horizontal alignment, then the slant), the slant ("Tilt") and its
// restretching of what is already received (wefax_map::stretch), the alignment ("Align") and its
// shift of the whole picture (wefax_map::shift_horizontal_center), and the automatic centring that
// looks for the picture's margin every few rows (estimate_rx_image_center). fldigi keeps three
// bytes a pixel (grey in each); this keeps one, and works in fldigi's byte positions where it
// rounds by them. The transmit window and the noise removal and binary options are left out.
//
// Licence: GPL-3.0-or-later, as fldigi (wefax-pic.cxx and wefax_map.cxx: Copyright (C) 2014
// David Freese W1HKJ, Remi Chateauneu).
#include "fldigi/wefax-pic.h"
#include "shim_io.h"

#include <cstdlib>
#include <cstring>
#include <vector>

struct LPM_VALUES all_lpm_values[4] = {
	{ 240, "240" },
	{ 120, "120" },
	{  90,  "90" },
	{  60,  "60" },
};
static const int nb_lpm_values = 4;
static const int lpm_default_idx = 1;   // 120

static const int bytes_per_pix = 3;     // fldigi's positions count three bytes a pixel
static const unsigned char background = 255;

namespace {
int width_ = 1809;                      // IOC 576
std::vector<uint8_t> buf_;              // width_ * rows, grows as rows come
int height_ = 0;                        // rows written to (the highest + 1)
int dirty_ = 0;
int epoch_ = 0;
std::vector<faxpic::Saved> saved_;
double rx_slant_ratio = 0.0;            // percent
int center_val_prev = 0;                // fldigi's wefax_rx_center counter's value
bool autocenter_ = true;

double slant_factor_default() { return 100.0 / (rx_slant_ratio + 100.0); }
double slant_factor_with_ratio(double ratio_percent) { return (ratio_percent + 100.0) / (rx_slant_ratio + 100.0); }

void markDirty(int row) { if (row < dirty_) dirty_ = row; }

void ensureRows(int rows)
{
	if ((int)(buf_.size() / width_) < rows) buf_.resize((size_t)rows * width_, background);
}

// wefax_map::shift_horizontal_center: the whole buffer moves, rows wrapping into the next.
void shift_horizontal_center(int shift)
{
	const int size = (int)buf_.size();
	if (shift < -size) shift = -size;
	if (shift > 0) {
		if (shift > size) shift = size;
		memmove(buf_.data() + shift, buf_.data(), size - shift);
		memset(buf_.data(), background, shift);
	} else if (shift < 0) {
		memmove(buf_.data(), buf_.data() - shift, size + shift);
		memset(buf_.data() + size + shift, background, -shift);
	}
	markDirty(0);
}

// wefax_map::stretch: the height changes by the ratio, each pixel taken from the nearest.
void stretch(double ratio)
{
	const int rows = (int)(buf_.size() / width_);
	const int newRows = (int)(rows * ratio + 0.5);
	std::vector<uint8_t> out((size_t)newRows * width_, background);
	const long long inSize = (long long)buf_.size() * bytes_per_pix;
	for (long long ixOut = 0; ixOut < (long long)out.size() * bytes_per_pix; ixOut += bytes_per_pix) {
		long long ixIn = (long long)(0.5 + (double)ixOut * ratio);
		switch (ixIn % bytes_per_pix) {
			case 1: --ixIn; break;
			case 2: ++ixIn; break;
			default: ;
		}
		if (ixIn >= inSize) {
			std::fill(out.begin() + ixOut / bytes_per_pix, out.end(), 128);   // fldigi's grey filler
			break;
		}
		out[ixOut / bytes_per_pix] = buf_[ixIn / bytes_per_pix];
	}
	buf_.swap(out);
	height_ = std::min((int)(height_ * ratio + 0.5), newRows);
	markDirty(0);
}

// The column of the picture's left margin, from the last numrows rows: the darkest band as wide
// as the start of a phasing line (180 bytes, 60 pixels), if it is dark enough.
int estimate_rx_image_center(int row_end, int numrows)
{
	if (row_end < numrows) return 0;
	const int AVG_WID = 180 / bytes_per_pix;
	const int w = width_;
	std::vector<int> avgs(w, 0), img_avg(w, 0);
	for (int col = 0; col < w; col++) {
		int avgval = 0;
		for (int row = row_end - numrows; row < row_end; ++row) avgval += buf_[(size_t)row * w + col];
		avgs[col] = avgval / numrows;
	}
	int min_idx = -1, min_val = 255;
	for (int col = 0; col < w; col++) {
		for (int n = 0; n < AVG_WID; n++) img_avg[col] += avgs[(col + n) % w];
		img_avg[col] /= AVG_WID;
		if (img_avg[col] < min_val) {
			min_val = img_avg[col];
			min_idx = col;
		}
	}
	if (min_idx > w / 2) min_idx -= w;
	min_idx += AVG_WID / 2;
	if (min_val > 40) return 0;
	return min_idx;
}

// wefax_cb_pic_rx_center
void center_changed(int center_new_val)
{
	int center_delta = center_new_val - center_val_prev;
	center_val_prev = center_new_val;
	shift_horizontal_center(center_delta);
}
}

// ---------------------------------------------------------------- what the core reads
namespace faxpic {
int width() { return width_; }
int height() { return height_; }
const uint8_t *data() { return buf_.data(); }
int dirtyFrom() { return std::min(dirty_, height_); }
void clearDirty() { dirty_ = height_; }
int epoch() { return epoch_; }
std::vector<Saved> &saved() { return saved_; }

Saved snapshot(const std::string &extra, const std::string &comments)
{
	Saved s;
	s.extra = extra;
	s.comments = comments;
	s.width = width_;
	s.height = height_;
	s.pixels.assign(buf_.begin(), buf_.begin() + (size_t)height_ * width_);
	return s;
}

double slant() { return rx_slant_ratio; }
void setSlant(double ratio_percent)   // wefax_cb_pic_ratio
{
	double current_ratio = slant_factor_with_ratio(ratio_percent);
	if (!buf_.empty()) stretch(current_ratio);
	rx_slant_ratio = ratio_percent;
	progdefaults.wefax_slant = rx_slant_ratio;
}
int center() { return center_val_prev; }
void setCenter(int value) { center_changed(value); }
bool autoCenter() { return autocenter_; }
void setAutoCenter(bool on) { autocenter_ = on; progdefaults.wefax_autocenter = on; }
void reset() { wefax_pic::abort_rx_viewer(); }
}

// ---------------------------------------------------------------- fldigi's wefax_pic
int wefax_pic::normalize_lpm(double the_lpm)
{
	for (int ix_lpm = 0; ix_lpm < nb_lpm_values; ++ix_lpm) {
		int curr_lpm = all_lpm_values[ix_lpm].m_value;
		if (std::fabs(the_lpm - curr_lpm) < 3.0) return curr_lpm;
	}
	return all_lpm_values[lpm_default_idx].m_value;
}

// pix_pos: fldigi's byte position (three a pixel). Returns the row number, from 1.
int wefax_pic::update_rx_pic_col(unsigned char data, int pix_pos)
{
	int idx = pix_pos / bytes_per_pix;
	int row_number = 1 + idx / width_;
	ensureRows(row_number);
	buf_[idx] = data;
	if (row_number > height_) height_ = row_number;
	markDirty(row_number - 1);
	return row_number;
}

void wefax_pic::update_rx_pic_bw(unsigned char data, int pix_pos)
{
	/// The image must be horizontally shifted.
	pix_pos += center_val_prev * bytes_per_pix;
	if (pix_pos < 0) pix_pos = 0;

	/// Maybe there is a slant.
	pix_pos = (double)pix_pos * slant_factor_default() + 0.5;

	/// Must be a multiple of the number of bytes per pixel.
	pix_pos = (pix_pos / bytes_per_pix) * bytes_per_pix;

	int row_number = update_rx_pic_col(data, pix_pos);

	/// Recenter every X-th row
	static int last_row = 0;
	if ((row_number != last_row) &&
		(row_number < progdefaults.wefax_align_stop) &&
		(row_number > progdefaults.wefax_auto_after) &&
		(row_number % progdefaults.wefax_align_rows == 0)) {
		last_row = row_number;
		int new_center = estimate_rx_image_center(row_number, progdefaults.wefax_align_rows);
		if (autocenter_) {
			if (abs(new_center) > 3) center_changed(center_val_prev - new_center);
		}
	}
}

void wefax_pic::abort_rx_viewer(void)
{
	buf_.clear();
	height_ = 0;
	dirty_ = 0;
	center_val_prev = 0;
	epoch_++;
}

void wefax_pic::resize_rx_viewer(int wid_img)
{
	abort_rx_viewer();
	width_ = wid_img;
}

void wefax_pic::save_image(const std::string &fil_name, const std::string &extra_comments)
{
	// fldigi's name is wefax_<local time>_<dial Hz>_<reason>.png; the page makes its own (UTC) from
	// the reason, the part after the last underscore.
	std::string extra = fil_name;
	size_t dot = extra.rfind('.');
	if (dot != std::string::npos) extra.erase(dot);
	size_t us = extra.rfind('_');
	if (us != std::string::npos) extra.erase(0, us + 1);
	std::string comments = extra_comments;
	comments += "Slant:" + std::to_string(rx_slant_ratio) + "\n";
	comments += std::string("Auto-Center:") + (autocenter_ ? "On" : "Off") + "\n";
	saved_.push_back(faxpic::snapshot(extra, comments));
}

// Window buttons and labels: none here (the page shows the state from the core).
void wefax_pic::skip_rx_apt(void) {}
void wefax_pic::skip_rx_phasing(bool) {}
void wefax_pic::set_rx_label(const std::string &) {}
void wefax_pic::setwefax_map_link(wefax *) {}
void wefax_pic::create_both(bool) {}
void wefax_pic::set_manual(bool) {}
void wefax_pic::update_auto_center(bool) {}
// Receive only: the transmit window.
void wefax_pic::set_tx_pic(unsigned char, int, int, bool) {}
void wefax_pic::restart_tx_viewer(void) {}
void wefax_pic::abort_tx_viewer(void) {}
void wefax_pic::send_image(const std::string &) {}
