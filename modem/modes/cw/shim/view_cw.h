// Stand-in for fldigi's view_cw.h: the multi-channel CW viewer, which the page doesn't have.
#pragma once
class view_cw {
public:
	void restart() {}
	void rx_process(const double *, int) {}
};
