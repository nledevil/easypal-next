// Stands in for FLTK's FL/Fl_Shared_Image.H and Fl::awake(), which thor.h and thor.cxx use for
// THOR's pictures and avatar (no file is ever loaded here: the pictures sent come from the core,
// and no avatar is sent).
#pragma once

class Fl_Group;

class Fl_Shared_Image {
public:
	static Fl_Shared_Image *get(const char *, int = 0, int = 0) { return nullptr; }
	const char *const *data() const { return nullptr; }
	int d() const { return 0; }
};

struct Fl {
	static void awake() {}
};
