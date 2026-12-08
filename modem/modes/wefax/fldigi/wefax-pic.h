// Stands in for fldigi's wefax-pic.h: the fax reception window (wefax-pic.cxx and wefax_map.cxx,
// FLTK, not vendored) is replaced by a plain picture buffer in ../wefax_pic.cpp, which the core
// reads (../shim_io.h). The class keeps fldigi's name and the static methods wefax.cxx calls,
// with the same meanings; the transmit side is inert (receive only).
#pragma once

#include <string>

#include "../fldigi_shim.h"

class wefax;

class wefax_pic
{
public:
	static void set_tx_pic(unsigned char data, int col, int row, bool is_color);
	static int  normalize_lpm(double the_lpm_value);
	static int  update_rx_pic_col(unsigned char data, int pos);
	static void update_rx_pic_bw(unsigned char data, int pos);
	static void restart_tx_viewer(void);
	static void abort_rx_viewer(void);
	static void abort_tx_viewer(void);
	static void resize_rx_viewer(int width_img);
	static void set_rx_label(const std::string &win_label);
	static void skip_rx_apt(void);
	static void skip_rx_phasing(bool auto_center);
	static void setwefax_map_link(wefax *me);
	static void save_image(const std::string &fil_name, const std::string &extra_comments);
	static void send_image(const std::string &fil_name);
	static void set_manual(bool manual_mode);
	static void update_auto_center(bool is_auto_center);
	static void create_both(bool called_from_fl_digi);
};

struct LPM_VALUES {
	int          m_value;
	const char * m_label;
};

extern struct LPM_VALUES all_lpm_values[];
