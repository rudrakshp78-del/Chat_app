import React from "react";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { useTheme } from "@mui/material/styles";
import SettingsProvider from "./SettingsContext";
import ThemeProvider from "../theme";
import useSettings from "../hooks/useSettings";

function ThemeProbe() {
  const theme = useTheme();
  const { themeMode, onToggleMode, onChangeMode } = useSettings();

  return (
    <div>
      <span data-testid="settings-mode">{themeMode}</span>
      <span data-testid="palette-mode">{theme.palette.mode}</span>
      <button type="button" onClick={onToggleMode}>
        toggle
      </button>
      <button
        type="button"
        onClick={() => onChangeMode({ target: { value: "light" } })}
      >
        set-light
      </button>
      <button
        type="button"
        onClick={() => onChangeMode({ target: { value: "dark" } })}
      >
        set-dark
      </button>
    </div>
  );
}

function renderWithTheme() {
  return render(
    <SettingsProvider>
      <ThemeProvider>
        <ThemeProbe />
      </ThemeProvider>
    </SettingsProvider>
  );
}

describe("Initial theme mode and user preference persistence", () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.head.innerHTML = '<meta name="theme-color" content="#161C24" />';
    window.AndroidThemeBridge = {
      setSystemBars: jest.fn(),
    };
  });

  afterEach(() => {
    cleanup();
    delete window.AndroidThemeBridge;
  });

  test("starts in dark mode by default when no preference is saved", () => {
    renderWithTheme();

    expect(screen.getByTestId("settings-mode").textContent).toBe("dark");
    expect(screen.getByTestId("palette-mode").textContent).toBe("dark");
    expect(
      document.querySelector('meta[name="theme-color"]').getAttribute("content")
    ).toBe("#161C24");
    expect(window.AndroidThemeBridge.setSystemBars).toHaveBeenLastCalledWith(
      "#161C24",
      "#212B36",
      false
    );
  });

  test("allows user to switch to light mode and persists across restarts", () => {
    const { unmount } = renderWithTheme();

    fireEvent.click(screen.getByText("toggle"));

    expect(screen.getByTestId("settings-mode").textContent).toBe("light");
    expect(screen.getByTestId("palette-mode").textContent).toBe("light");
    expect(JSON.parse(window.localStorage.getItem("settings")).themeMode).toBe(
      "light"
    );
    expect(
      document.querySelector('meta[name="theme-color"]').getAttribute("content")
    ).toBe("#F8FAFF");
    expect(window.AndroidThemeBridge.setSystemBars).toHaveBeenLastCalledWith(
      "#F8FAFF",
      "#FFFFFF",
      true
    );

    unmount();
    renderWithTheme();

    expect(screen.getByTestId("settings-mode").textContent).toBe("light");
    expect(screen.getByTestId("palette-mode").textContent).toBe("light");

    fireEvent.click(screen.getByText("set-dark"));
    expect(screen.getByTestId("settings-mode").textContent).toBe("dark");
    expect(screen.getByTestId("palette-mode").textContent).toBe("dark");
    expect(JSON.parse(window.localStorage.getItem("settings")).themeMode).toBe(
      "dark"
    );
  });
});
