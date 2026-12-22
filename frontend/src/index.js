import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter } from 'react-router-dom';
import { HelmetProvider } from "react-helmet-async";
import App from "./App";
import reportWebVitals from "./reportWebVitals";

import { Provider as ReduxProvider } from "react-redux";

// contexts
import SettingsProvider from "./contexts/SettingsContext";
import { store } from "./redux/store";
import { BASE_URL } from "./config";
import { initServiceWorker } from "./utils/notification";

// Register notification service worker
initServiceWorker();

// Sync logged in user with Android native background service on startup
if (typeof window !== "undefined") {
  const syncNativeUser = () => {
    try {
      const uid = window.localStorage.getItem("user_id");
      const tok =
        window.localStorage.getItem("token") ||
        window.localStorage.getItem("accessToken") ||
        "";
      if (uid && window.AndroidNotificationBridge?.setLoggedInUser) {
        window.AndroidNotificationBridge.setLoggedInUser(uid, tok, BASE_URL);
      }
    } catch (e) {}
  };
  syncNativeUser();
  setTimeout(syncNativeUser, 1000);
  setTimeout(syncNativeUser, 3000);
}

const root = ReactDOM.createRoot(document.getElementById("root"));

root.render(
  <React.StrictMode>
    <HelmetProvider>
      <ReduxProvider store={store}>
        <SettingsProvider>
          <BrowserRouter>
            <App />
          </BrowserRouter>
        </SettingsProvider>
      </ReduxProvider>
    </HelmetProvider>
  </React.StrictMode>,
);

// If you want to start measuring performance in your app, pass a function
// to log results (for example: reportWebVitals(console.log))
// or send to an analytics endpoint. Learn more: https://bit.ly/CRA-vitals
reportWebVitals();

