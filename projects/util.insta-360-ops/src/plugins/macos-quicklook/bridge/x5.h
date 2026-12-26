// Returned handle owns the calibrated rig and fused inertial measurements.
void * _Nullable x5_open(const char * _Nonnull path, float * _Nonnull calibration23);
void x5_close(void * _Nonnull handle);
void x5_rotation(void * _Nonnull handle, double seconds, float * _Nonnull matrix9);
