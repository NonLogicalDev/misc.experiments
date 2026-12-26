// Returned handle owns the calibrated rig and fused inertial measurements.
void * _Nullable x5_open(const char * _Nonnull path, float * _Nonnull calibration23);
void x5_close(void * _Nonnull handle);
void x5_rotation(void * _Nonnull handle, double seconds, float * _Nonnull matrix9);
// Replaces a candidate INSV filename with its same-length sibling name.
// Returns 1 if the input was 00, 2 if it was 10, or 0 if the pattern did not match.
int x5_peer(char * _Nonnull path);
void * _Nullable x5_open_video(const char * _Nonnull path, int split, float * _Nonnull calibration23);
