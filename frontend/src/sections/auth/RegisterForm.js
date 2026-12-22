import { useState, useRef } from "react";
import * as Yup from "yup";
import { useNavigate } from "react-router-dom";
// form
import { useForm } from "react-hook-form";
import { yupResolver } from "@hookform/resolvers/yup";
// @mui
import {
  Box,
  Stack,
  Alert,
  IconButton,
  InputAdornment,
  Typography,
  LinearProgress,
  ToggleButtonGroup,
  ToggleButton,
  FormControl,
  Select,
  MenuItem,
} from "@mui/material";
import { LoadingButton } from "@mui/lab";
// components
import FormProvider, { RHFTextField } from "../../components/hook-form";
import { Check, DeviceMobile, EnvelopeSimple, Eye, EyeSlash, X } from "phosphor-react";
import { useDispatch, useSelector } from "react-redux";
import { RegisterUser } from "../../redux/slices/auth";
import { showSnackbar } from "../../redux/slices/app";

const COUNTRY_CODES = [
  { code: "+91", label: "IN (+91)" },
  { code: "+1", label: "US/CA (+1)" },
  { code: "+44", label: "UK (+44)" },
  { code: "+971", label: "UAE (+971)" },
  { code: "+61", label: "AU (+61)" },
  { code: "+49", label: "DE (+49)" },
  { code: "+33", label: "FR (+33)" },
  { code: "+55", label: "BR (+55)" },
  { code: "+62", label: "ID (+62)" },
  { code: "+81", label: "JP (+81)" },
];

// ----------------------------------------------------------------------

export default function AuthRegisterForm() {
  const dispatch = useDispatch();
  const navigate = useNavigate();
  const { isLoading } = useSelector((state) => state.auth);
  const [showPassword, setShowPassword] = useState(false);
  const [signupChannel, setSignupChannel] = useState("email");
  const [countryCode, setCountryCode] = useState("+91");
  const isSubmittingRef = useRef(false);
  const lastTapRef = useRef(0);

  const RegisterSchema = Yup.object().shape({
    firstName: Yup.string().trim().required("First name is required"),
    lastName: Yup.string().trim().required("Last name is required"),
    email:
      signupChannel === "email"
        ? Yup.string()
            .trim()
            .required("Email address is required")
            .email("Email must be a valid email address")
        : Yup.string().notRequired(),
    phone:
      signupChannel === "phone"
        ? Yup.string()
            .trim()
            .required("Mobile number is required")
            .test("valid-phone", "Enter a valid mobile number (7–15 digits)", (val) => {
              const digits = String(val || "").replace(/\D/g, "");
              return digits.length >= 7 && digits.length <= 15;
            })
        : Yup.string().notRequired(),
    password: Yup.string()
      .required("Password is required")
      .min(8, "Password must be at least 8 characters long")
      .matches(/[a-zA-Z]/, "Password must include at least one letter (a-z, A-Z)")
      .matches(/[0-9]/, "Password must include at least one number (0-9)")
      .matches(
        /[^a-zA-Z0-9]/,
        "Password must be strong: include numbers, letters, and special characters (!@#$%...)"
      ),
  });

  const defaultValues = {
    firstName: "",
    lastName: "",
    email: "",
    phone: "",
    password: "",
  };

  const methods = useForm({
    mode: "onChange",
    resolver: yupResolver(RegisterSchema),
    defaultValues,
  });

  const {
    reset,
    setError,
    handleSubmit,
    watch,
    formState: { errors },
  } = methods;

  const passwordValue = watch("password") || "";

  // Password Strength Criteria
  const hasMinLength = passwordValue.length >= 8;
  const hasLetter = /[a-zA-Z]/.test(passwordValue);
  const hasNumber = /[0-9]/.test(passwordValue);
  const hasSpecial = /[^a-zA-Z0-9]/.test(passwordValue);

  const passedCount = [hasMinLength, hasLetter, hasNumber, hasSpecial].filter(Boolean).length;
  const strengthColor =
    passedCount <= 1 ? "#EF4444" : passedCount <= 3 ? "#F59E0B" : "#10B981";
  const strengthLabel =
    passedCount <= 1 ? "Weak" : passedCount <= 3 ? "Medium" : "Strong";

  const onSubmit = async (data) => {
    if (isSubmittingRef.current || isLoading) return;
    isSubmittingRef.current = true;

    try {
      // Dismiss keyboard immediately on submit
      if (document.activeElement && typeof document.activeElement.blur === "function") {
        document.activeElement.blur();
      }

      // submit data to backend with chosen OTP delivery channel
      const success = await dispatch(
        RegisterUser({
          ...data,
          signupChannel,
          countryCode,
        })
      );
      if (success) {
        navigate("/auth/verify", { replace: true });
      }
    } catch (error) {
      console.error(error);
      reset();
      setError("afterSubmit", {
        ...error,
        message: error.message,
      });
    } finally {
      isSubmittingRef.current = false;
    }
  };

  const onFormError = (formErrors) => {
    const firstMsg =
      formErrors.firstName?.message ||
      formErrors.lastName?.message ||
      formErrors.email?.message ||
      formErrors.phone?.message ||
      formErrors.password?.message ||
      "Please fill in all required fields correctly";
    dispatch(showSnackbar({ severity: "warning", message: firstMsg }));
  };

  const handleSingleTapSubmit = (e) => {
    const now = Date.now();
    // Prevent duplicate event firing (e.g. touchstart followed 300ms later by synthetic click)
    if (now - lastTapRef.current < 500) {
      if (e && typeof e.preventDefault === "function" && e.cancelable) {
        e.preventDefault();
      }
      return;
    }
    lastTapRef.current = now;

    // Prevent virtual keyboard dismiss from cancelling this touch/click
    if (e && typeof e.preventDefault === "function" && e.cancelable && e.type !== "click") {
      e.preventDefault();
    }

    handleSubmit(onSubmit, onFormError)();
  };

  return (
    <FormProvider methods={methods} onSubmit={handleSubmit(onSubmit, onFormError)}>
      <Stack spacing={2.5} mb={3.5}>
        {!!errors.afterSubmit && (
          <Alert severity="error">{errors.afterSubmit.message}</Alert>
        )}

        <Stack direction={{ xs: "column", sm: "row" }} spacing={2}>
          <RHFTextField
            name="firstName"
            label="First name"
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                handleSingleTapSubmit(e);
              }
            }}
          />
          <RHFTextField
            name="lastName"
            label="Last name"
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                handleSingleTapSubmit(e);
              }
            }}
          />
        </Stack>

        {/* Signup Method Choice: Email Address or Mobile Number */}
        <Box>
          <Typography
            variant="caption"
            color="text.secondary"
            fontWeight={600}
            display="block"
            mb={0.75}
          >
            Choose how to sign up & receive your verification OTP:
          </Typography>
          <ToggleButtonGroup
            fullWidth
            exclusive
            size="small"
            value={signupChannel}
            onChange={(_, next) => {
              if (!next) return;
              setSignupChannel(next);
              methods.clearErrors(["email", "phone"]);
            }}
            sx={{
              mb: 1.5,
              "& .MuiToggleButton-root": {
                textTransform: "none",
                fontWeight: 600,
                py: 0.9,
              },
            }}
          >
            <ToggleButton value="email">
              <EnvelopeSimple size={18} style={{ marginRight: 6 }} />
              Email Address
            </ToggleButton>
            <ToggleButton value="phone">
              <DeviceMobile size={18} style={{ marginRight: 6 }} />
              Mobile Number
            </ToggleButton>
          </ToggleButtonGroup>

          {signupChannel === "email" ? (
            <Stack spacing={0.5}>
              <RHFTextField
                name="email"
                label="Email address"
                placeholder="you@example.com"
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleSingleTapSubmit(e);
                  }
                }}
              />
              <Typography variant="caption" color="text.secondary">
                A 6-digit OTP will be sent to your email inbox.
              </Typography>
            </Stack>
          ) : (
            <Stack spacing={0.5}>
              <Stack direction="row" spacing={1.25} alignItems="flex-start">
                <FormControl sx={{ minWidth: 112 }}>
                  <Select
                    value={countryCode}
                    onChange={(e) => setCountryCode(e.target.value)}
                    sx={{ height: 56 }}
                  >
                    {COUNTRY_CODES.map((c) => (
                      <MenuItem key={c.code} value={c.code}>
                        {c.label}
                      </MenuItem>
                    ))}
                  </Select>
                </FormControl>
                <RHFTextField
                  name="phone"
                  label="Mobile number"
                  type="tel"
                  placeholder="9876543210"
                  inputProps={{ inputMode: "tel" }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      handleSingleTapSubmit(e);
                    }
                  }}
                />
              </Stack>
              <Typography variant="caption" color="text.secondary">
                A 6-digit OTP will be sent via SMS text message to your phone.
              </Typography>
            </Stack>
          )}
        </Box>

        <Box>
          <RHFTextField
            name="password"
            label="Password"
            type={showPassword ? "text" : "password"}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                handleSingleTapSubmit(e);
              }
            }}
            InputProps={{
              endAdornment: (
                <InputAdornment position="end">
                  <IconButton
                    onClick={() => setShowPassword(!showPassword)}
                    edge="end"
                  >
                    {showPassword ? <Eye /> : <EyeSlash />}
                  </IconButton>
                </InputAdornment>
              ),
            }}
          />

          {passwordValue.length > 0 && (
            <Box
              sx={{
                mt: 1.5,
                p: 1.5,
                borderRadius: 2,
                bgcolor: (theme) =>
                  theme.palette.mode === "light"
                    ? "rgba(0,0,0,0.03)"
                    : "rgba(255,255,255,0.05)",
                border: "1px solid",
                borderColor: (theme) =>
                  passedCount === 4
                    ? "success.main"
                    : theme.palette.mode === "light"
                    ? "rgba(0,0,0,0.08)"
                    : "rgba(255,255,255,0.12)",
              }}
            >
              <Stack
                direction="row"
                alignItems="center"
                justifyContent="space-between"
                mb={0.75}
              >
                <Typography variant="caption" sx={{ fontWeight: 700 }}>
                  Password Strength:{" "}
                  <span style={{ color: strengthColor }}>{strengthLabel}</span>
                </Typography>
                <Typography variant="caption" color="text.secondary">
                  {passedCount}/4 requirements met
                </Typography>
              </Stack>

              <LinearProgress
                variant="determinate"
                value={(passedCount / 4) * 100}
                sx={{
                  height: 6,
                  borderRadius: 3,
                  mb: 1.25,
                  bgcolor: (theme) =>
                    theme.palette.mode === "light"
                      ? "rgba(0,0,0,0.06)"
                      : "rgba(255,255,255,0.1)",
                  "& .MuiLinearProgress-bar": {
                    bgcolor: strengthColor,
                    borderRadius: 3,
                  },
                }}
              />

              <Stack spacing={0.5}>
                <Stack direction="row" alignItems="center" spacing={0.75}>
                  {hasMinLength ? (
                    <Check size={14} color="#10B981" weight="bold" />
                  ) : (
                    <X size={14} color="#EF4444" weight="bold" />
                  )}
                  <Typography
                    variant="caption"
                    color={hasMinLength ? "text.primary" : "text.secondary"}
                    sx={{ fontWeight: hasMinLength ? 600 : 400 }}
                  >
                    At least 8 characters
                  </Typography>
                </Stack>

                <Stack direction="row" alignItems="center" spacing={0.75}>
                  {hasNumber ? (
                    <Check size={14} color="#10B981" weight="bold" />
                  ) : (
                    <X size={14} color="#EF4444" weight="bold" />
                  )}
                  <Typography
                    variant="caption"
                    color={hasNumber ? "text.primary" : "text.secondary"}
                    sx={{ fontWeight: hasNumber ? 600 : 400 }}
                  >
                    At least one number (0-9)
                  </Typography>
                </Stack>

                <Stack direction="row" alignItems="center" spacing={0.75}>
                  {hasLetter ? (
                    <Check size={14} color="#10B981" weight="bold" />
                  ) : (
                    <X size={14} color="#EF4444" weight="bold" />
                  )}
                  <Typography
                    variant="caption"
                    color={hasLetter ? "text.primary" : "text.secondary"}
                    sx={{ fontWeight: hasLetter ? 600 : 400 }}
                  >
                    At least one letter (a-z, A-Z)
                  </Typography>
                </Stack>

                <Stack direction="row" alignItems="center" spacing={0.75}>
                  {hasSpecial ? (
                    <Check size={14} color="#10B981" weight="bold" />
                  ) : (
                    <X size={14} color="#EF4444" weight="bold" />
                  )}
                  <Typography
                    variant="caption"
                    color={hasSpecial ? "text.primary" : "text.secondary"}
                    sx={{ fontWeight: hasSpecial ? 600 : 400 }}
                  >
                    At least one special character (!@#$%^&*...)
                  </Typography>
                </Stack>
              </Stack>

              {passedCount < 4 ? (
                <Typography
                  variant="caption"
                  sx={{
                    display: "block",
                    mt: 1,
                    color: "warning.main",
                    fontWeight: 600,
                  }}
                >
                  Password must be strong: include numbers, letters, and special symbols.
                </Typography>
              ) : (
                <Typography
                  variant="caption"
                  sx={{
                    display: "block",
                    mt: 1,
                    color: "success.main",
                    fontWeight: 600,
                  }}
                >
                  Strong password! You're ready to create your account.
                </Typography>
              )}
            </Box>
          )}
        </Box>
      </Stack>

      <LoadingButton
        fullWidth
        color="inherit"
        size="large"
        type="submit"
        variant="contained"
        loading={isLoading}
        onMouseDown={(e) => {
          // Prevents focus-blur race condition on desktop
          e.preventDefault();
        }}
        onClick={handleSingleTapSubmit}
        sx={{
          bgcolor: "text.primary",
          color: (theme) =>
            theme.palette.mode === "light" ? "common.white" : "grey.800",
          "&:hover": {
            bgcolor: "text.primary",
            color: (theme) =>
              theme.palette.mode === "light" ? "common.white" : "grey.800",
          },
          "&.MuiLoadingButton-loading": {
            bgcolor: "text.primary",
            opacity: 0.85,
          },
          "& .MuiLoadingButton-loadingIndicator": {
            color: (theme) =>
              theme.palette.mode === "light" ? "common.white" : "grey.800",
          },
        }}
      >
        Create Account
      </LoadingButton>
    </FormProvider>
  );
}
