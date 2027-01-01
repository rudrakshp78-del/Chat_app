const express = require("express");
const routes = require("./routes");
const morgan = require("morgan");
const rateLimit = require("express-rate-limit");
const helmet = require("helmet");
const cors = require("cors");

const app = express();

app.disable("x-powered-by");

// Trust single proxy hop (Render/Railway/Nginx) when running in production
if (process.env.NODE_ENV === "production" || process.env.TRUST_PROXY === "1") {
  app.set("trust proxy", 1);
}

// 1. Security HTTP Headers
app.use(
  helmet({
    crossOriginResourcePolicy: { policy: "cross-origin" },
    contentSecurityPolicy: false, // API-only JSON server
  })
);

// 2. Strict CORS configuration (no *.netlify.app wildcard!)
const baseAllowedOrigins = [
  "http://localhost:3000",
  "http://localhost:3001",
  "http://localhost:5000",
  "http://127.0.0.1:3000",
  "capacitor://localhost",
  "https://localhost",
  "http://localhost",
  "https://trackon.netlify.app",
];
if (process.env.FRONTEND_URL) {
  baseAllowedOrigins.push(process.env.FRONTEND_URL.trim().replace(/\/+$/, ""));
}
if (process.env.ALLOWED_ORIGINS) {
  process.env.ALLOWED_ORIGINS.split(",")
    .map((o) => o.trim().replace(/\/+$/, ""))
    .filter(Boolean)
    .forEach((o) => baseAllowedOrigins.push(o));
}
const allowedOriginsSet = new Set(baseAllowedOrigins);

app.use(
  cors({
    origin: (origin, callback) => {
      // Allow native mobile apps & server-to-server requests with no Origin header
      if (!origin) return callback(null, true);
      const clean = String(origin).replace(/\/+$/, "");
      if (allowedOriginsSet.has(clean)) {
        return callback(null, true);
      }
      if (process.env.NODE_ENV === "development") {
        return callback(null, true);
      }
      const corsErr = new Error("Not allowed by CORS policy");
      corsErr.statusCode = 403;
      return callback(corsErr);
    },
    methods: ["GET", "POST", "PATCH", "DELETE", "PUT"],
    credentials: true,
    exposedHeaders: ["x-new-token"],
  })
);

// 3. Body parsers with tighter limits on /auth (100kb) and safe media cap (12mb) elsewhere
app.use("/auth", express.json({ limit: "100kb" }));
app.use("/auth", express.urlencoded({ extended: true, limit: "100kb" }));
app.use(express.json({ limit: "12mb" }));
app.use(express.urlencoded({ extended: true, limit: "12mb" }));

// 4. Data sanitization against NoSQL injection & prototype pollution (Express 5 compatible)
const MAX_SANITIZE_DEPTH = 12;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function sanitizeObject(obj, depth = 0) {
  if (!obj || typeof obj !== "object" || depth > MAX_SANITIZE_DEPTH) return obj;
  if (Array.isArray(obj)) {
    for (let i = 0; i < obj.length; i += 1) {
      if (obj[i] && typeof obj[i] === "object") {
        sanitizeObject(obj[i], depth + 1);
      }
    }
    return obj;
  }
  for (const key of Object.keys(obj)) {
    if (key.startsWith("$") || key.includes(".") || FORBIDDEN_KEYS.has(key)) {
      delete obj[key];
    } else if (typeof obj[key] === "object" && obj[key] !== null) {
      sanitizeObject(obj[key], depth + 1);
    }
  }
  return obj;
}

app.use((req, res, next) => {
  if (req.body) sanitizeObject(req.body);
  if (req.params) sanitizeObject(req.params);
  // Express 5 defines req.query as a read-only getter returning a fresh object per access.
  // Sanitize a copy and shadow the getter on this request instance so handlers always read clean data.
  const rawQuery = req.query;
  if (rawQuery && typeof rawQuery === "object") {
    const cleanQuery = sanitizeObject(rawQuery);
    Object.defineProperty(req, "query", {
      value: cleanQuery,
      writable: true,
      enumerable: true,
      configurable: true,
    });
  }
  next();
});

// 5. Request logging in development
if (process.env.NODE_ENV === "development") {
  app.use(morgan("dev"));
}

// 6. Rate limiting (stricter on credential/OTP endpoints, separate from polling)
const apiLimiter = rateLimit({
  max: 1500,
  windowMs: 60 * 60 * 1000,
  skip: (req) => req.path === "/health",
  message: {
    status: "error",
    message: "Too many requests from this IP, please try again in an hour.",
  },
  standardHeaders: true,
  legacyHeaders: false,
});

const sensitiveActionLimiter = rateLimit({
  max: 12,
  windowMs: 15 * 60 * 1000,
  message: {
    status: "error",
    message: "Too many security attempts, please try again in 15 minutes.",
  },
  standardHeaders: true,
  legacyHeaders: false,
});

const aiLimiter = rateLimit({
  max: 60,
  windowMs: 15 * 60 * 1000,
  message: {
    status: "error",
    message: "Too many AI requests, please wait a few minutes and try again.",
  },
  standardHeaders: true,
  legacyHeaders: false,
});

const authStrictLimiter = rateLimit({
  max: 30,
  windowMs: 15 * 60 * 1000,
  message: {
    status: "error",
    message: "Too many authentication attempts, please try again in 15 minutes.",
  },
  standardHeaders: true,
  legacyHeaders: false,
});

const authPollingLimiter = rateLimit({
  max: 120,
  windowMs: 15 * 60 * 1000,
  standardHeaders: true,
  legacyHeaders: false,
});

app.use("/auth/device-pair/status", authPollingLimiter);
app.use("/auth", authStrictLimiter);
app.use("/features/security/2fa", sensitiveActionLimiter);
app.use("/features/account/delete", sensitiveActionLimiter);
app.use("/features/ai", aiLimiter);
app.use("/", apiLimiter);

// 7. Health endpoint & application routes
app.get("/health", (req, res) => {
  res.status(200).json({
    status: "ok",
    features: true,
    groupCalls: true,
    uptimeSec: Math.round(process.uptime()),
    timestamp: new Date().toISOString(),
  });
});

app.use(routes);

// 8. 404 handler (Express 5 compatible)
app.use((req, res) => {
  res.status(404).json({
    status: "error",
    message: `Cannot find ${req.originalUrl} on this server`,
  });
});

// 9. Global Error Handler (maps Mongoose errors cleanly, never leaks internals in production)
app.use((err, req, res, next) => {
  const isDev = process.env.NODE_ENV === "development";
  if (isDev) {
    console.error("Global Error Handler:", err);
  } else {
    console.error("Global Error:", err?.message || err);
  }

  let statusCode = err.statusCode || 500;
  let message = err.message || "Internal server error";

  if (err.name === "JsonWebTokenError") {
    statusCode = 401;
    message = "Invalid token. Please log in again.";
  } else if (err.name === "TokenExpiredError") {
    statusCode = 401;
    message = "jwt expired";
  } else if (err.name === "CastError") {
    statusCode = 400;
    message = "Invalid identifier format.";
  } else if (err.name === "ValidationError") {
    statusCode = 400;
    message = Object.values(err.errors || {})
      .map((e) => e.message)
      .join(", ") || "Validation failed.";
  } else if (err.code === 11000) {
    statusCode = 409;
    message = "Duplicate record already exists.";
  } else if (statusCode === 500 && !isDev) {
    message = "Internal server error";
  }

  res.status(statusCode).json({
    status: err.status || (statusCode < 500 ? "fail" : "error"),
    message,
    ...(isDev ? { stack: err.stack } : {}),
  });
});

module.exports = app;
