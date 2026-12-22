import PropTypes from "prop-types";
import { useMemo, useEffect } from "react";
// @mui
import { CssBaseline } from "@mui/material";
import {
  createTheme,
  ThemeProvider as MUIThemeProvider,
  StyledEngineProvider,
} from "@mui/material/styles";
// hooks
import useSettings from "../hooks/useSettings.js";
//
import palette from "./palette";
import typography from "./typography";
import breakpoints from "./breakpoints";
import componentsOverride from "./overrides";
import shadows, { customShadows } from "./shadows";

// ----------------------------------------------------------------------

ThemeProvider.propTypes = {
  children: PropTypes.node,
};

export default function ThemeProvider({ children }) {
  const { themeMode, themeDirection } = useSettings();

  const isLight = themeMode === "light";

  useEffect(() => {
    const statusHex = isLight ? "#F8FAFF" : "#161C24";
    const navHex = isLight ? "#FFFFFF" : "#212B36";
    const bgHex = isLight ? "#FFFFFF" : "#161C24";

    if (typeof document !== "undefined") {
      document.documentElement.style.backgroundColor = bgHex;
      document.documentElement.style.color = isLight ? "#212B36" : "#FFFFFF";
      const metaThemeColor = document.querySelector('meta[name="theme-color"]');
      if (metaThemeColor) {
        metaThemeColor.setAttribute("content", statusHex);
      }
    }

    if (typeof window !== "undefined" && window.AndroidThemeBridge?.setSystemBars) {
      window.AndroidThemeBridge.setSystemBars(statusHex, navHex, isLight);
    }
  }, [isLight]);

  const themeOptions = useMemo(
    () => ({
      palette: isLight ? palette.light : palette.dark,
      typography,
      breakpoints,
      shape: { borderRadius: 8 },
      direction: themeDirection,
      shadows: isLight ? shadows.light : shadows.dark,
      customShadows: isLight ? customShadows.light : customShadows.dark,
    }),
    [isLight, themeDirection]
  );

  const theme = createTheme(themeOptions);

  theme.components = componentsOverride(theme);

  return (
    <StyledEngineProvider injectFirst>
      <MUIThemeProvider theme={theme}>
        <CssBaseline />
        {children}
      </MUIThemeProvider>
    </StyledEngineProvider>
  );
}
