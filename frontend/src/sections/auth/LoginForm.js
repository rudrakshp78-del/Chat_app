import { useState, useRef } from "react";
import * as Yup from "yup";
import { Link as RouterLink, useNavigate } from "react-router-dom";
// form
import { useForm } from "react-hook-form";
import { yupResolver } from "@hookform/resolvers/yup";
// @mui
import {
  Link,
  Stack,
  Alert,
  IconButton,
  InputAdornment,
  ToggleButtonGroup,
  ToggleButton,
  FormControl,
  Select,
  MenuItem,
} from "@mui/material";
import { LoadingButton } from "@mui/lab";
// components
import FormProvider, { RHFTextField } from "../../components/hook-form";
import { DeviceMobile, EnvelopeSimple, Eye, EyeSlash } from "phosphor-react";
import { LoginUser } from "../../redux/slices/auth";
import { useDispatch, useSelector } from "react-redux";

const LOGIN_COUNTRY_CODES = [
  { code: "+91", label: "IN (+91)" },
  { code: "+1", label: "US/CA (+1)" },
  { code: "+44", label: "UK (+44)" },
  { code: "+971", label: "UAE (+971)" },
  { code: "+61", label: "AU (+61)" },
  { code: "+49", label: "DE (+49)" },
  { code: "+33", label: "FR (+33)" },
  { code: "+55", label: "BR (+55)" },
  { code: "+62", label: "ID (+62)" },
];

// ----------------------------------------------------------------------

export default function AuthLoginForm() {
  const dispatch = useDispatch();
  const navigate = useNavigate();
  const [showPassword, setShowPassword] = useState(false);
  const [loginMode, setLoginMode] = useState("email");
  const [countryCode, setCountryCode] = useState("+91");
  const isSubmittingRef = useRef(false);

  const { isLoading } = useSelector((state) => state.auth);

  const LoginSchema = Yup.object().shape({
    email:
      loginMode === "email"
        ? Yup.string()
            .trim()
            .required("Email is required")
            .email("Email must be a valid email address")
        : Yup.string().notRequired(),
    phone:
      loginMode === "phone"
        ? Yup.string()
            .trim()
            .required("Mobile number is required")
            .test("valid-phone", "Enter a valid mobile number", (val) => {
              const digits = String(val || "").replace(/\D/g, "");
              return digits.length >= 7 && digits.length <= 15;
            })
        : Yup.string().notRequired(),
    password: Yup.string().required("Password is required"),
  });

  const defaultValues = {
    email: "",
    phone: "",
    password: "",
  };

  const methods = useForm({
    mode: "onChange",
    resolver: yupResolver(LoginSchema),
    defaultValues,
  });

  const {
    reset,
    setError,
    handleSubmit,
    formState: { errors },
  } = methods;

  const onSubmit = async (data) => {
    if (isSubmittingRef.current || isLoading) return;
    isSubmittingRef.current = true;

    try {
      // Dismiss keyboard on submit
      if (document.activeElement && typeof document.activeElement.blur === "function") {
        document.activeElement.blur();
      }

      const payload =
        loginMode === "phone"
          ? { phone: data.phone, countryCode, password: data.password }
          : { email: data.email, password: data.password };
      const success = await dispatch(LoginUser(payload));
      if (success) {
        navigate("/app", { replace: true });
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

  const handleSingleTapSubmit = (e) => {
    if (e && typeof e.preventDefault === "function" && e.cancelable && e.type !== "click") {
      e.preventDefault();
    }
    handleSubmit(onSubmit)();
  };

  return (
    <FormProvider methods={methods} onSubmit={handleSubmit(onSubmit)}>
      <Stack spacing={3}>
        {!!errors.afterSubmit && (
          <Alert severity="error">{errors.afterSubmit.message}</Alert>
        )}

        <ToggleButtonGroup
          fullWidth
          exclusive
          size="small"
          value={loginMode}
          onChange={(_, next) => {
            if (!next) return;
            setLoginMode(next);
            methods.clearErrors(["email", "phone"]);
          }}
          sx={{
            "& .MuiToggleButton-root": { textTransform: "none", fontWeight: 600 },
          }}
        >
          <ToggleButton value="email">
            <EnvelopeSimple size={18} style={{ marginRight: 6 }} />
            Email
          </ToggleButton>
          <ToggleButton value="phone">
            <DeviceMobile size={18} style={{ marginRight: 6 }} />
            Mobile
          </ToggleButton>
        </ToggleButtonGroup>

        {loginMode === "email" ? (
          <RHFTextField name="email" label="Email address" />
        ) : (
          <Stack direction="row" spacing={1.25} alignItems="flex-start">
            <FormControl sx={{ minWidth: 112 }}>
              <Select
                value={countryCode}
                onChange={(e) => setCountryCode(e.target.value)}
                sx={{ height: 56 }}
              >
                {LOGIN_COUNTRY_CODES.map((c) => (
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
            />
          </Stack>
        )}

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
      </Stack>

      <Stack alignItems="flex-end" sx={{ my: 2 }}>
        <Link
          component={RouterLink}
          to="/auth/reset-password"
          variant="body2"
          color="inherit"
          underline="always"
        >
          Forgot password?
        </Link>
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
        Login
      </LoadingButton>
    </FormProvider>
  );
}
