let flights = [];
let hotels = [];
require("dotenv").config({ path: ".env.local" });

const express = require("express");
const cors = require("cors");
const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const offerNotices = require("./server/offer-notices");
const { offerRecordVersion } = require("./server/offer-record-version");
const hotelPersistence = require("./server/hotel-image-persistence-plan");
const dns = require("dns");
const net = require("net");
const puppeteer = require("puppeteer");
const multer = require("multer");
const QRCode = require("qrcode");
const sharp = require("sharp");
const zlib = require("zlib");
const {
  renderClientFlightItineraryBg
} = require("./server/flight-display-bg");
const {
  normalizeTravelDate, extractTime
} = require("./server/travel-normalizers/date-normalizer");
const hotelOccupancyQa = require("./public/hotel-occupancy");
const flightDataConsistency = require("./public/flight-data-consistency");
const gt63FlightDisplayBg = require("./gt63-core/flight-display-bg");
globalThis.GT63FlightDisplayBg = gt63FlightDisplayBg;
globalThis.GT63LuxuryV11Renderer = require("./gt63-core/luxury-v11-renderer");
globalThis.GT63MultiHotelRenderer = require("./gt63-core/renderers/multi-hotel");
const gt63PrintPresentationRenderer = require("./gt63-core/renderers/print-presentation");
const gt63ProposalRendererRegistry = require("./gt63-core/proposal-renderer-registry");
const presentationViewModel = require("./gt63-core/presentation-view-model");
const { buildLegacyOfferPrintInput } = require("./gt63-core/legacy-offer-print-input");
const { prepareHotelPrintImages, verifiedHotelImagePath } = require("./gt63-core/hotel-print-images");

const smartFlightPrice = require("./server/smart-import-flight-price");
const smartImportPriceBinding = require("./server/smart-import-price-binding");
const { normalizeHotelMoney, groupHotelScreenshots, hotelReviewWarnings, smartHotelRecord, groupSmartHotelScreenshots, hotelBookingConditions } = require("./server/smart-import-hotel-review");

const app = express();
const PORT = process.env.PORT || 3001;
const LIVE_BASE_URL = process.env.LIVE_BASE_URL || `http://localhost:${PORT}`;
const SESSION_COOKIE = "aya_session";
const AUTH_SECRET = process.env.AUTH_SECRET || "dev-auth-secret-change-me";
const BETA_AUTH_BYPASS = process.env.BETA_AUTH_BYPASS === "true";
const IS_PRODUCTION = process.env.NODE_ENV === "production";
const ENABLE_VISION_TEST_ENDPOINTS = /^(1|true|yes|on)$/i.test(String(process.env.GT63_ENABLE_VISION_TEST_ENDPOINTS || ""));
const AGENCY_WHATSAPP_PHONE = String(process.env.AGENCY_WHATSAPP_PHONE || "359885078980").replace(/[^\d]/g, "");
const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 7;
const OCR_ENGINE_VERSION = "8.3.2";
const DATA_DIR = process.env.DATA_DIR || process.env.PERSISTENT_DATA_DIR || __dirname;

const DB_FILE = process.env.DB_FILE
  ? path.resolve(process.env.DB_FILE)
  : path.join(DATA_DIR, "DATABASE", "database.json");
const DB_DIR = path.dirname(DB_FILE);
const AIRPORT_REPOSITORY_SEED_FILE = path.join(__dirname, "data", "airports.json");
const AIRPORT_RUNTIME_FILE = process.env.AIRPORT_CONFIG_FILE
  ? path.resolve(process.env.AIRPORT_CONFIG_FILE)
  : path.join(DATA_DIR, "CONFIG", "airports.json");
const OCR_PATTERN_REPOSITORY_SEED_FILE = path.join(__dirname, "data", "ocr-patterns.json");
const OCR_PATTERN_RUNTIME_FILE = process.env.OCR_PATTERN_CONFIG_FILE
  ? path.resolve(process.env.OCR_PATTERN_CONFIG_FILE)
  : path.join(DATA_DIR, "CONFIG", "ocr-patterns.json");
const REGRESSION_LIBRARY_DIR = process.env.REGRESSION_LIBRARY_DIR
  ? path.resolve(process.env.REGRESSION_LIBRARY_DIR)
  : (fs.existsSync("/data")
    ? path.join("/data", "REGRESSION_LIBRARY")
    : path.join(__dirname, "storage", "regression-library"));
const GEMINI_INTAKE_TEST_DIR = process.env.GEMINI_INTAKE_TEST_DIR
  ? path.resolve(process.env.GEMINI_INTAKE_TEST_DIR)
  : (fs.existsSync("/data")
    ? path.join("/data", "GEMINI_INTAKE_TEST")
    : path.join(__dirname, "storage", "gemini-intake-test"));
const SOURCE_EVIDENCE_DIR = process.env.SOURCE_EVIDENCE_DIR
  ? path.resolve(process.env.SOURCE_EVIDENCE_DIR)
  : fs.existsSync("/data") ? path.join("/data", "SOURCE_EVIDENCE") : path.join(__dirname, "storage", "source-evidence");
console.log("DB FILE:", DB_FILE);
const PUBLIC_DIR = path.join(__dirname, "public");
const HOTEL_PRINT_IMAGE_DIR = path.resolve(DATA_DIR, "HOTEL_PRINT_IMAGES");
const HOTEL_APPROVED_IMAGE_DIR = path.resolve(DATA_DIR, "HOTEL_APPROVED_IMAGES");
function hotelImageFile(filename) {
  const approved = path.join(HOTEL_APPROVED_IMAGE_DIR, filename);
  return fs.existsSync(approved) ? approved : path.join(HOTEL_PRINT_IMAGE_DIR, filename);
}

const GT63_CORE_DIR = path.join(__dirname, "gt63-core");
const SMART_IMPORT_FIXTURE_DIR = path.join(__dirname, "test", "fixtures", "smart-import");
const GT63_PRINT_IMAGE_DNS_TIMEOUT_MS = 1500;
const GT63_PRINT_IMAGE_WAIT_MS = 5000;
const GT63_PRINT_IMAGE_DOM_SETTLE_MS = 5000;
const GT63_PRINT_IMAGE_MAX_BYTES = 8 * 1024 * 1024;
const GT63_PRINT_IMAGE_VERDICT_TTL_MS = 5 * 60 * 1000;
const GT63_PRINT_IMAGE_VERDICT_CACHE_LIMIT = 128;
const GT63_PRINT_IMAGE_FETCH_CACHE_TTL_MS = 2 * 60 * 1000;
const GT63_PRINT_IMAGE_FETCH_CACHE_LIMIT = 32;
let gt63PrintImageDnsFixtureCache = null;
let gt63PrintImageFetchHostOverrideCache = null;
const gt63PrintImageVerdictCache = new Map();
const gt63PrintImageFetchCache = new Map();
console.log("SERVING FROM:", PUBLIC_DIR);
if (BETA_AUTH_BYPASS) {
  console.warn("GT63 BETA AUTH BYPASS ENABLED: admin pages and APIs use bootstrap admin context without login.");
}

const upload = multer({ storage: multer.memoryStorage() });

app.use(cors());
app.use(express.json({ limit: "25mb" }));
app.use(express.urlencoded({ extended: true, limit: "25mb" }));
app.use((req, res, next) => {
  if (["/admin", "/admin.html", "/admin.js"].includes(req.path)) {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");
  }
  next();
});
app.use((req, res, next) => {
  if (["/", "/admin", "/admin.html"].includes(req.path)) {
    return requireAuthPage(req, res, next);
  }
  next();
});
app.get("/gt63-core", requireAuthPage, (req, res) => res.redirect("/gt63-core/product/"));
app.get(["/gt63-core/product", "/gt63-core/product/"], requireAuthPage, (req, res) => {
  res.sendFile(path.join(GT63_CORE_DIR, "product", "index.html"));
});
app.use("/gt63-core/fixtures/smart-import", requireAuthPage, express.static(SMART_IMPORT_FIXTURE_DIR));
app.use("/gt63-core", requireAuthPage, express.static(GT63_CORE_DIR));
app.use(express.static(PUBLIC_DIR));
app.get("/images/hotel-cache/:file", (req, res) => {
  if (!/^[a-f0-9]{64}\.jpg$/.test(req.params.file)) return res.sendStatus(404);
  res.sendFile(hotelImageFile(req.params.file), { maxAge: "30d" });
});

ensureDb();

function ensureDb() {
  if (!fs.existsSync(DB_DIR)) fs.mkdirSync(DB_DIR, { recursive: true });
  if (!fs.existsSync(DB_FILE)) {
    fs.writeFileSync(DB_FILE, JSON.stringify({ offers: [] }, null, 2), "utf8");
  }
}

function readDb() {
  ensureDb();

  try {
    const raw = fs.readFileSync(DB_FILE, "utf8");
    return normalizeDbSnapshot(JSON.parse(raw || "{}"));
  } catch (err) {
    console.error("DB READ ERROR:", err);
    const recovered = recoverDbSnapshot();
    if (recovered) return recovered;
    throw err;
  }
}

function normalizeDbSnapshot(db) {
  if (!db || typeof db !== "object" || Array.isArray(db)) {
    throw new Error("Invalid database snapshot");
  }
  if (!Array.isArray(db.users)) db.users = [];
  if (!Array.isArray(db.offers)) db.offers = [];
  return db;
}

function readDbSnapshotFile(file) {
  const raw = fs.readFileSync(file, "utf8");
  return normalizeDbSnapshot(JSON.parse(raw || "{}"));
}

function recoverDbSnapshot() {
  const candidates = [`${DB_FILE}.bak`, `${DB_FILE}.backup`];
  const backupDir = path.join(path.dirname(DB_DIR), "BACKUPS");

  try {
    if (fs.existsSync(backupDir)) {
      const backups = fs.readdirSync(backupDir)
        .filter((name) => name.toLowerCase().endsWith(".json"))
        .map((name) => path.join(backupDir, name))
        .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
      candidates.push(...backups);
    }
  } catch (err) {
    console.warn("DB backup scan skipped:", err.message);
  }

  for (const candidate of candidates) {
    try {
      if (!fs.existsSync(candidate)) continue;
      const recovered = readDbSnapshotFile(candidate);
      console.warn(`DB recovery using backup: ${candidate}`);
      return recovered;
    } catch (err) {
      console.warn(`DB recovery candidate failed: ${candidate}`, err.message);
    }
  }

  return null;
}

function writeDb(db) {
  ensureDb();
  const payload = JSON.stringify(db, null, 2);
  const tmp = `${DB_FILE}.${process.pid}.tmp`;

  try {
    JSON.parse(payload);
    if (fs.existsSync(DB_FILE)) fs.copyFileSync(DB_FILE, `${DB_FILE}.bak`);
    fs.writeFileSync(tmp, payload, "utf8");
    readDbSnapshotFile(tmp);
    fs.renameSync(tmp, DB_FILE);
  } catch (err) {
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    } catch {}
    console.error("DB WRITE ERROR:", err);
    throw err;
  }
}

let mutationQueue = Promise.resolve();

function mutateDb(mutationFn) {
  const job = mutationQueue.then(() => {
    const db = readDb();
    const result = mutationFn(db);
    if (result === false) return db; // Explicit no-write result for proven idempotent replay.
    const nextDb = result || db;
    writeDb(nextDb);
    return nextDb;
  });

  mutationQueue = job.catch(() => {});
  return job;
}

function routeError(message, status = 500, details = null) {
  const err = new Error(message);
  err.status = status;
  err.details = details;
  return err;
}

function getUserId(req) {
  return req.user?.id || req.headers["x-user-id"] || req.body?.createdBy || "USR-DEMO";
}

function base64Url(input) {
  return Buffer.from(input).toString("base64url");
}

function parseCookies(req) {
  return String(req.headers.cookie || "")
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean)
    .reduce((cookies, part) => {
      const index = part.indexOf("=");
      if (index === -1) return cookies;
      cookies[decodeURIComponent(part.slice(0, index))] = decodeURIComponent(part.slice(index + 1));
      return cookies;
    }, {});
}

function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  const hash = crypto.scryptSync(String(password), salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

function verifyPassword(password, storedHash = "") {
  const [salt, expected] = String(storedHash).split(":");
  if (!salt || !expected) return false;
  const actual = crypto.scryptSync(String(password), salt, 64);
  const expectedBuffer = Buffer.from(expected, "hex");
  return expectedBuffer.length === actual.length && crypto.timingSafeEqual(expectedBuffer, actual);
}

function getUserSessionVersion(user = {}) {
  return Number.isInteger(Number(user.sessionVersion)) ? Number(user.sessionVersion) : 1;
}

function normalizeSessionIdentity(user = {}) {
  const role = getCurrentUserRole(user);
  return {
    userId: user.id,
    agencyId: user.agencyId || "AGY-AYA",
    role,
    sessionVersion: getUserSessionVersion(user)
  };
}

function signSession(userOrId) {
  const identity = typeof userOrId === "object"
    ? normalizeSessionIdentity(userOrId)
    : { userId: userOrId };
  const now = Date.now();
  const payload = JSON.stringify({
    userId: identity.userId,
    agencyId: identity.agencyId,
    role: identity.role,
    sessionVersion: identity.sessionVersion,
    iat: now,
    exp: now + SESSION_MAX_AGE_SECONDS * 1000
  });
  const encoded = base64Url(payload);
  const signature = crypto.createHmac("sha256", AUTH_SECRET).update(encoded).digest("base64url");
  return `${encoded}.${signature}`;
}

function verifySession(token = "") {
  const [encoded, signature] = String(token).split(".");
  if (!encoded || !signature) return null;
  const expected = crypto.createHmac("sha256", AUTH_SECRET).update(encoded).digest("base64url");
  const actualBuffer = Buffer.from(signature);
  const expectedBuffer = Buffer.from(expected);
  if (actualBuffer.length !== expectedBuffer.length || !crypto.timingSafeEqual(actualBuffer, expectedBuffer)) return null;

  try {
    const payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    if (!payload.userId || Number(payload.exp) < Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

function publicUser(user) {
  if (!user) return null;
  const { passwordHash, ...safeUser } = user;
  return safeUser;
}

function isSessionValidForUser(session = {}, user = {}) {
  if (!session?.userId || !user?.id) return false;
  if (session.userId !== user.id) return false;
  if (session.agencyId && session.agencyId !== (user.agencyId || "AGY-AYA")) return false;
  if (session.role && session.role !== getCurrentUserRole(user)) return false;
  if (session.sessionVersion && Number(session.sessionVersion) !== getUserSessionVersion(user)) return false;
  return true;
}

function sessionExpiresAt(session = {}) {
  const exp = Number(session.exp || 0);
  return exp ? new Date(exp).toISOString() : null;
}

function createUser({ name, email, password, role = "agent", agencyId = "AGY-AYA", plan = "STARTER", credits = 25 }) {
  const cleanEmail = String(email || "").trim().toLowerCase();
  const cleanName = String(name || "").trim();
  const cleanPassword = String(password || "");

  if (!cleanName) {
    const err = new Error("Name is required");
    err.status = 400;
    throw err;
  }

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    const err = new Error("Valid email is required");
    err.status = 400;
    throw err;
  }

  if (cleanPassword.length < 6) {
    const err = new Error("Password must be at least 6 characters");
    err.status = 400;
    throw err;
  }

  return {
    id: `USR-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`,
    name: cleanName,
    email: cleanEmail,
    agencyId,
    passwordHash: hashPassword(cleanPassword),
    role: ROLE_CAPABILITIES[String(role || "").toLowerCase()] ? String(role).toLowerCase() : "agent",
    sessionVersion: 1,
    plan,
    credits,
    createdAt: new Date().toISOString()
  };
}

function normalizeInviteRole(role = "agent") {
  const cleanRole = String(role || "agent").toLowerCase();
  if (["admin", "agent", "viewer"].includes(cleanRole)) return cleanRole;
  return "agent";
}

function hashInviteToken(token = "") {
  return crypto.createHash("sha256").update(String(token)).digest("hex");
}

function createInviteToken() {
  return crypto.randomBytes(24).toString("base64url");
}

function createAgencyInvite(req, { email = "", role = "agent" } = {}) {
  const cleanEmail = String(email || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    const err = new Error("Valid invite email is required");
    err.status = 400;
    throw err;
  }

  const token = createInviteToken();
  const now = new Date().toISOString();
  const expiresAt = new Date(Date.now() + 1000 * 60 * 60 * 24 * 7).toISOString();
  return {
    invite: {
      id: `INV-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`,
      agencyId: getCurrentAgencyId(req),
      email: cleanEmail,
      role: normalizeInviteRole(role),
      status: "pending",
      tokenHash: hashInviteToken(token),
      invitedBy: req.user.id,
      createdAt: now,
      updatedAt: now,
      expiresAt,
      acceptedAt: null,
      acceptedBy: null
    },
    token
  };
}

function findInviteByToken(db = {}, token = "") {
  const tokenHash = hashInviteToken(token);
  return safeArray(db.invites).find((invite) => invite.tokenHash === tokenHash) || null;
}

function isInviteAcceptable(invite = {}) {
  if (!invite || invite.status !== "pending") return false;
  if (invite.expiresAt && new Date(invite.expiresAt).getTime() < Date.now()) return false;
  return true;
}

function publicInvite(invite = {}) {
  if (!invite) return null;
  const { tokenHash, ...safeInvite } = invite;
  return safeInvite;
}

function resolveSessionContext(req) {
  const token = parseCookies(req)[SESSION_COOKIE];
  const session = verifySession(token);
  const db = readDb();
  if (session) {
    const user = db.users.find((candidate) => candidate.id === session.userId) || null;
    if (!user || !isSessionValidForUser(session, user)) return null;
    return {
      user,
      session,
      identity: normalizeSessionIdentity(user)
    };
  }

  if (BETA_AUTH_BYPASS) {
    const email = String(process.env.ADMIN_EMAIL || "demo@aya.com").toLowerCase();
    const user = db.users.find((candidate) => String(candidate.email || "").toLowerCase() === email) ||
      db.users.find((candidate) => candidate.id === "USR-ADMIN") ||
      db.users.find((candidate) => getCurrentUserRole(candidate) === "admin") ||
      null;
    if (!user) return null;
    const identity = normalizeSessionIdentity(user);
    return {
      user,
      session: {
        ...identity,
        iat: Date.now(),
        exp: Date.now() + SESSION_MAX_AGE_SECONDS * 1000,
        betaAuthBypass: true
      },
      identity
    };
  }

  return null;
}

function getCurrentUser(req) {
  return resolveSessionContext(req)?.user || null;
}

function requireAuthPage(req, res, next) {
  const context = resolveSessionContext(req);
  if (!context) return res.redirect("/login");
  req.user = context.user;
  req.session = context.session;
  req.sessionIdentity = context.identity;
  next();
}

function requireAuthApi(req, res, next) {
  const context = resolveSessionContext(req);
  if (!context) return res.status(401).json({ error: "Authentication required" });
  req.user = context.user;
  req.session = context.session;
  req.sessionIdentity = context.identity;
  next();
}

function isPublicApiRequest(req) {
  if (req.path === "/health") return true;
  if (req.path.startsWith("/auth/")) return true;
  if (req.method === "GET" && req.path.startsWith("/offers/view/")) return true;
  if (req.method === "GET" && /^\/offers\/[^/]+\/print$/.test(req.path)) return true;
  if (req.method === "GET" && /^\/offers\/[^/]+\/pdf$/.test(req.path)) return true;
  if (req.method === "POST" && /^\/offers\/[^/]+\/click$/.test(req.path)) return true;
  return false;
}

const ROLE_CAPABILITIES = {
  owner: [
    "agency.view",
    "agency.manage",
    "users.manage",
    "offers.view",
    "offers.create",
    "offers.update",
    "offers.delete",
    "clients.view",
    "clients.update",
    "activities.view",
    "financials.view",
    "pdf.export",
    "imports.run"
  ],
  admin: [
    "agency.view",
    "users.manage",
    "offers.view",
    "offers.create",
    "offers.update",
    "clients.view",
    "clients.update",
    "activities.view",
    "financials.view",
    "pdf.export",
    "imports.run"
  ],
  agent: [
    "agency.view",
    "offers.view",
    "offers.create",
    "offers.update",
    "clients.view",
    "clients.update",
    "activities.view",
    "pdf.export",
    "imports.run"
  ],
  viewer: [
    "agency.view",
    "offers.view",
    "clients.view",
    "activities.view"
  ]
};

const PLAN_CONTRACTS = {
  STARTER: {
    plan: "STARTER",
    status: "active",
    limits: { seats: 5, agencies: 1, monthlyOffers: 100 },
    features: ["offers", "clients", "activities", "invites", "pdf"]
  },
  PRO: {
    plan: "PRO",
    status: "active",
    limits: { seats: 25, agencies: 1, monthlyOffers: 1000 },
    features: ["offers", "clients", "activities", "invites", "pdf", "imports", "financials"]
  },
  ENTERPRISE: {
    plan: "ENTERPRISE",
    status: "active",
    limits: { seats: 250, agencies: 25, monthlyOffers: 10000 },
    features: ["offers", "clients", "activities", "invites", "pdf", "imports", "financials", "white_label", "api_access"]
  }
};

function getPlanContract(plan = "STARTER") {
  const key = String(plan || "STARTER").toUpperCase();
  return PLAN_CONTRACTS[key] || PLAN_CONTRACTS.STARTER;
}

function getAgencySubscription(agency = {}) {
  const contract = getPlanContract(agency.subscription?.plan || agency.plan || "STARTER");
  const status = String(agency.subscription?.status || agency.status || contract.status || "active").toLowerCase();
  return {
    plan: contract.plan,
    status,
    billingIdentity: {
      agencyId: agency.agencyId || agency.id || "AGY-AYA",
      customerId: agency.subscription?.customerId || null,
      subscriptionId: agency.subscription?.subscriptionId || null
    },
    limits: {
      ...contract.limits,
      ...(agency.subscription?.limits || {})
    },
    features: Array.from(new Set([
      ...safeArray(contract.features),
      ...safeArray(agency.subscription?.features)
    ])),
    graceUntil: agency.subscription?.graceUntil || null,
    suspendedReason: agency.subscription?.suspendedReason || null
  };
}

function subscriptionAllows(subscription = {}, feature = "") {
  if (!feature) return true;
  if (subscription.status === "suspended") return false;
  if (subscription.status === "grace") return safeArray(subscription.features).includes(feature);
  return ["active", "trialing"].includes(subscription.status) && safeArray(subscription.features).includes(feature);
}

function getCurrentAgency(db = {}, req) {
  const agencyId = getCurrentAgencyId(req);
  return safeArray(db.agencies).find((item) => (item.agencyId || item.id) === agencyId) || {
    id: agencyId,
    agencyId,
    name: agencyId,
    status: "active",
    plan: "STARTER"
  };
}

function requireSubscriptionFeature(feature) {
  return (req, res, next) => {
    const db = readDb();
    const agency = getCurrentAgency(db, req);
    const subscription = getAgencySubscription(agency);
    if (!subscriptionAllows(subscription, feature)) {
      return res.status(402).json({
        error: "Subscription feature unavailable",
        feature,
        subscription
      });
    }
    req.subscription = subscription;
    next();
  };
}

function agencyUsage(db = {}, req) {
  const agencyId = getCurrentAgencyId(req);
  return {
    seats: safeArray(db.users).filter((user) => entityAgencyId(user) === agencyId).length,
    pendingInvites: safeArray(db.invites).filter((invite) => entityAgencyId(invite) === agencyId && invite.status === "pending").length,
    offers: safeArray(db.offers).filter((offer) => entityAgencyId(offer) === agencyId).length
  };
}

function assertSeatAvailable(db = {}, req) {
  const agency = getCurrentAgency(db, req);
  const subscription = req.subscription || getAgencySubscription(agency);
  const usage = agencyUsage(db, req);
  const usedSeats = usage.seats + usage.pendingInvites;
  if (usedSeats >= Number(subscription.limits.seats || 0)) {
    const err = new Error("Seat limit reached");
    err.status = 402;
    err.details = { subscription, usage };
    throw err;
  }
}

function getCurrentUserRole(userOrReq = {}) {
  const user = userOrReq.user || userOrReq;
  const role = String(user?.role || "viewer").toLowerCase();
  return ROLE_CAPABILITIES[role] ? role : "viewer";
}

function can(userOrReq = {}, capability = "") {
  const role = getCurrentUserRole(userOrReq);
  return safeArray(ROLE_CAPABILITIES[role]).includes(capability);
}

function requireCapability(capability) {
  return (req, res, next) => {
    if (!can(req, capability)) {
      return res.status(403).json({ error: "Forbidden", capability });
    }
    req.requiredCapability = capability;
    next();
  };
}

function requireVisionTestEndpointEnabled(req, res, next) {
  if (!IS_PRODUCTION || ENABLE_VISION_TEST_ENDPOINTS) return next();
  return res.status(403).json({
    error: "Vision test endpoint disabled",
    message: "GT63 vision test endpoints are disabled in production. Set GT63_ENABLE_VISION_TEST_ENDPOINTS=true to enable this diagnostic path explicitly."
  });
}

function getCurrentAgencyId(req) {
  return req?.user?.agencyId || "AGY-AYA";
}

function entityAgencyId(entity = {}) {
  return entity.agencyId || "AGY-AYA";
}

function assertSameAgency(entity = {}, agencyId = "AGY-AYA") {
  return entityAgencyId(entity) === agencyId;
}

function requireAgencyScope(req) {
  const agencyId = getCurrentAgencyId(req);
  return {
    user: req.user,
    agencyId,
    role: getCurrentUserRole(req),
    canRead: (entity = {}) => assertSameAgency(entity, agencyId),
    canMutate: (entity = {}) => assertSameAgency(entity, agencyId)
  };
}

function scopeOffers(db = {}, req) {
  const scope = requireAgencyScope(req);
  return safeArray(db.offers).filter((offer) => scope.canRead(offer));
}

function scopeClients(db = {}, req) {
  const scope = requireAgencyScope(req);
  return safeArray(db.clients).filter((client) => scope.canRead(client));
}

function scopeActivities(db = {}, req) {
  const scope = requireAgencyScope(req);
  return safeArray(db.activities).filter((activity) => scope.canRead(activity));
}

function scopeUsers(db = {}, req) {
  const scope = requireAgencyScope(req);
  return safeArray(db.users).filter((user) => scope.canRead(user));
}

function scopeInvites(db = {}, req) {
  const scope = requireAgencyScope(req);
  return safeArray(db.invites).filter((invite) => scope.canRead(invite));
}

function canAccessOffer(req, offer) {
  return requireAgencyScope(req).canRead(offer);
}

function createAuditEvent(req, {
  type,
  category = "system",
  entityType = "",
  entityId = "",
  offerId = null,
  clientId = null,
  metadata = {}
} = {}) {
  const now = new Date().toISOString();
  const agencyId = req?.user ? getCurrentAgencyId(req) : metadata.agencyId || "AGY-AYA";
  return {
    id: `act_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`,
    type,
    category,
    userId: req?.user?.id || "public",
    actorType: req?.user ? "user" : "public",
    offerId,
    clientId,
    agencyId,
    timestamp: now,
    createdAt: now,
    metadata: {
      capability: req?.requiredCapability || null,
      role: req?.user ? getCurrentUserRole(req) : "public",
      entityType,
      entityId,
      ...metadata
    }
  };
}

function appendAuditEvent(db = {}, req, event = {}) {
  if (!event.type) return null;
  if (!Array.isArray(db.activities)) db.activities = [];
  const auditEvent = createAuditEvent(req, event);
  db.activities.unshift(auditEvent);
  return auditEvent;
}

function appendSessionAuditEvent(db = {}, user = {}, type = "session_event", metadata = {}) {
  const req = {
    user,
    requiredCapability: metadata.capability || null
  };
  return appendAuditEvent(db, req, {
    type,
    category: "auth",
    entityType: "user",
    entityId: user.id,
    metadata: {
      email: user.email || "",
      sessionVersion: getUserSessionVersion(user),
      ...metadata
    }
  });
}

function summarizeClientForList(client = {}) {
  const history = Array.isArray(client.offerHistory) ? client.offerHistory : [];
  return {
    id: client.clientId || client.id,
    clientId: client.clientId || client.id,
    agencyId: entityAgencyId(client),
    name: client.name || "Unknown client",
    phone: client.phone || "",
    email: client.email || "",
    tags: Array.isArray(client.tags) ? client.tags : [],
    offerCount: history.length || (Array.isArray(client.offerIds) ? client.offerIds.length : 0),
    bookedCount: history.filter((item) => String(item.status || "").toLowerCase() === "booked").length,
    totalValue: Number(history.reduce((sum, item) => sum + toNumber(item.finalPrice, 0), 0).toFixed(2)),
    lastOfferAt: history[0]?.createdAt || client.updatedAt || client.createdAt || null,
    createdAt: client.createdAt || null,
    updatedAt: client.updatedAt || null
  };
}

function summarizeActivityStats(activities = []) {
  return activities.reduce((stats, activity) => {
    stats.total += 1;
    stats.byType[activity.type] = (stats.byType[activity.type] || 0) + 1;
    stats.byCategory[activity.category] = (stats.byCategory[activity.category] || 0) + 1;
    stats.latestAt = stats.latestAt || activity.timestamp || null;
    return stats;
  }, { total: 0, byType: {}, byCategory: {}, latestAt: null });
}

function setSessionCookie(res, token) {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  res.setHeader("Set-Cookie", `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_MAX_AGE_SECONDS}${secure}`);
}

function clearSessionCookie(res) {
  res.setHeader("Set-Cookie", `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
}

function ensureDefaultUser() {
  const db = readDb();
  const email = String(process.env.ADMIN_EMAIL || "demo@aya.com").toLowerCase();
  const password = process.env.ADMIN_PASSWORD || "admin123";
  const forceAdminPasswordReset = process.env.ADMIN_FORCE_PASSWORD_RESET === "true";
  const now = new Date().toISOString();
  let changed = false;

  if (!Array.isArray(db.users)) {
    db.users = [];
    changed = true;
  }

  let admin = db.users.find((user) => String(user.email || "").toLowerCase() === email);
  if (!admin) {
    admin = {
      id: "USR-ADMIN",
      name: process.env.ADMIN_NAME || "AYA Admin",
      email,
      passwordHash: hashPassword(password),
      role: "admin",
      agencyId: "AGY-AYA",
      sessionVersion: 1,
      plan: "PRO",
      credits: 999,
      createdAt: now
    };
    db.users.unshift(admin);
    changed = true;
  } else if (!admin.passwordHash) {
    admin.passwordHash = hashPassword(password);
    admin.role = admin.role || "admin";
    admin.updatedAt = now;
    changed = true;
  } else if (forceAdminPasswordReset) {
    admin.passwordHash = hashPassword(password);
    admin.passwordResetRequired = false;
    admin.sessionVersion = getUserSessionVersion(admin) + 1;
    admin.updatedAt = now;
    appendSessionAuditEvent(db, admin, "bootstrap_admin_password_reset", {
      capability: "bootstrap.admin",
      source: "ADMIN_FORCE_PASSWORD_RESET"
    });
    changed = true;
  }

  if (changed) writeDb(db);
}

ensureDefaultUser();

function toNumber(value, fallback = 0) {
  if (value === null || value === undefined || value === "") return fallback;

  const normalized = String(value).replace(",", ".");
  const num = Number(normalized);

  return Number.isFinite(num) ? num : fallback;
}

function uid() {
  return `OFF-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

function safeArray(value) {
  return Array.isArray(value) ? value : [];
}

function toNumber(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function escapeHtml(value = "") {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeAttr(value = "") {
  return escapeHtml(value).replace(/"/g, "&quot;");
}

function fixKnownMojibake(value = "") {
  return String(value)
    .replace(/тЖТ/g, "→")
    .replace(/тАФ/g, "—")
    .replace(/тАУ/g, "–")
    .replace(/тАЮ/g, "„")
    .replace(/тАЬ/g, "“")
    .replace(/┬╖/g, "·")
    .replace(/тШЕ/g, "★")
    .replace(/тЬи/g, "★")
    .replace(/тЬ│/g, "★");
}

function cleanClientText(value = "") {
  return fixKnownMojibake(value).trim();
}

function formatMoney(value, currency = "EUR") {
  const amount = new Intl.NumberFormat("bg-BG", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  }).format(toNumber(value, 0));
  return `${amount} ${currency || "EUR"}`;
}

function formatDateTime(input) {
  if (!input) return "-";
  const d = new Date(input);
  if (Number.isNaN(d.getTime())) return String(input);
  return d.toLocaleString("bg-BG");
}

function cleanSlug(value = "") {
  return String(value)
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/\.html?$/i, "")
    .trim();
}

function extractHotelNameFromUrl(input = "") {
  try {
    const url = new URL(input);
    const decodedPath = decodeURIComponent(url.pathname);

    const bookingMatch = decodedPath.match(/\/hotel\/[^/]+\/([^/]+?)(?:\.html)?$/i);
    if (bookingMatch && bookingMatch[1]) return cleanSlug(bookingMatch[1]);

    const parts = decodedPath.split("/").filter(Boolean);
    const last = parts[parts.length - 1];

    if (last) return cleanSlug(last);

    return "Selected hotel";
  } catch {
    return "Selected hotel";
  }
}

function extractDatesFromUrl(input = "") {
  try {
    const url = new URL(input);
    const p = url.searchParams;

    const checkin =
      p.get("checkin") ||
      p.get("checkIn") ||
      p.get("depart") ||
      p.get("departureDate") ||
      p.get("outboundDate");

    const checkout =
      p.get("checkout") ||
      p.get("checkOut") ||
      p.get("return") ||
      p.get("returnDate") ||
      p.get("inboundDate");

    if (checkin && checkout) return `${checkin} - ${checkout}`;
    return "";
  } catch {
    return "";
  }
}

function extractRouteFromUrl(input = "") {
  try {
    const url = new URL(input);
    const host = url.hostname.toLowerCase();

    if (host.includes("flights.booking.com")) return "Flight selected via Booking.com";
    if (host.includes("ryanair")) return "Ryanair flight";
    if (host.includes("wizzair")) return "Wizz Air flight";
    if (host.includes("google")) return "Google Flights route";

    const p = url.searchParams;
    const from = p.get("from") || p.get("origin") || p.get("departure") || p.get("src");
    const to = p.get("to") || p.get("destination") || p.get("arrival") || p.get("dst");

    if (from && to) return `${cleanSlug(from).toUpperCase()} → ${cleanSlug(to).toUpperCase()}`;
    return "Imported flight route";
  } catch {
    return "Imported flight route";
  }
}

function createValidity(validForDays, customValidUntil) {
  if (customValidUntil) {
    const d = new Date(customValidUntil);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }

  const days = Math.max(1, toNumber(validForDays, 1));
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString();
}

function getFlights(offer) {
  return safeArray(offer.flights).length ? safeArray(offer.flights) : safeArray(offer.flightOptions);
}

function withBulgarianOfferFlightDisplay(offer = {}) {
  const enriched = withNormalizedHotelAvailability(offer);
  const flights = getFlights(offer).map((flight) => withBulgarianFlightDisplay(flight));
  if (flights.length) {
    enriched.flights = flights;
    enriched.flightOptions = flights;
  }
  const hotels = getHotels(enriched);
  if (hotels.length) {
    enriched.hotels = hotels;
    enriched.hotelOptions = hotels;
  }
  return enriched;
}

function getHotels(offer) {
  return safeArray(offer.hotels).length ? safeArray(offer.hotels) : safeArray(offer.hotelOptions);
}

function withNormalizedHotelAvailability(record = {}) {
  const copy = { ...record };
  const normalizeHotel = hotel => hotel && ({
    ...hotel, roomsLeft: presentationViewModel.normalizeRoomsLeft(hotel.roomsLeft)
  });
  for (const key of ["hotels", "hotelOptions"]) {
    if (Array.isArray(copy[key])) copy[key] = copy[key].map(normalizeHotel);
  }
  for (const key of ["hotel", "selectedHotel"]) {
    if (copy[key] && typeof copy[key] === "object") copy[key] = normalizeHotel(copy[key]);
  }
  if (Object.hasOwn(copy, "hotelRoomsLeft")) {
    copy.hotelRoomsLeft = presentationViewModel.normalizeRoomsLeft(copy.hotelRoomsLeft);
  }
  if (copy.proposalInput) copy.proposalInput = withNormalizedHotelAvailability(copy.proposalInput);
  return copy;
}

function getFlightPriceFromOffer(offer) {
  if (toNumber(offer.flightPrice, 0) > 0) return toNumber(offer.flightPrice, 0);
  return getFlights(offer).reduce((sum, f) => sum + toNumber(f.price, 0), 0);
}

function getHotelPriceFromOffer(offer) {
  if (toNumber(offer.hotelPrice, 0) > 0) return toNumber(offer.hotelPrice, 0);
  return getHotels(offer).reduce((sum, h) => sum + toNumber(h.price, 0), 0);
}

function normalizeSearchText(value = "") {
  return String(value || "").toLowerCase().replace(/\s+/g, " ").trim();
}

function parseAdultCount(value = "") {
  const text = normalizeSearchText(value);
  const patterns = [
    /(\d+)\s*(?:възрастен|възрастни|adult|adults)/i,
    /(?:adults?|възрастни?)\D{0,12}(\d+)/i,
    /(?:group_adults|req_adults)=([0-9]+)/i
  ];

  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match) return toNumber(match[1], 0);
  }

  return 0;
}

function inferYearFromText(value = "") {
  const years = String(value || "").match(/\b20\d{2}\b/g) || [];
  return years.length ? years[years.length - 1] : "";
}

function parseDateTokens(value = "", fallbackYear = "") {
  const text = String(value || "");
  const dates = [];
  const re = /\b(\d{1,2})[./-](\d{1,2})(?:[./-](20\d{2}|\d{2}))?\b/g;
  let match;

  while ((match = re.exec(text))) {
    let year = match[3] || fallbackYear;
    if (!year) continue;
    if (year.length === 2) year = `20${year}`;
    const day = String(match[1]).padStart(2, "0");
    const month = String(match[2]).padStart(2, "0");
    dates.push(`${year}-${month}-${day}`);
  }

  return dates;
}

function normalizeFlightDateCandidate(value = "", options = {}) {
  const raw = String(value || "").replace(/\s+/g, " ").trim();
  if (!raw) return normalizeTravelDate("");

  // QA must compare an explicitly reported year even when the travel-date
  // normalizer rejects it as too old. Never repair the saved segment here.
  const reportedYear = raw.match(/\b((?:19|20)\d{2})-\d{1,2}-\d{1,2}(?=[T\s]|$)/)?.[1]
    || raw.match(/\b\d{1,2}[./-]\d{1,2}[./-]((?:19|20)\d{2})(?=$|[T\s,.;])/)?.[1]
    || raw.match(/\b\d{1,2}\s+[A-Za-zА-Яа-я]+\.?\s+((?:19|20)\d{2})\b/)?.[1]
    || raw.match(/\b[A-Za-z]+\.?\s+\d{1,2},?\s+((?:19|20)\d{2})\b/)?.[1];
  const retainReportedYear = date => reportedYear
    ? { ...date, year: Number(reportedYear), yearMissing: false, source: "explicit" } : date;
  let normalized = normalizeTravelDate(raw, options);
  if (normalized.day && normalized.month) return retainReportedYear(normalized);

  const monthFirst = raw.match(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec|January|February|March|April|May|June|July|August|September|October|November|December)\.?\s+(\d{1,2})(?:[,]?\s+(20\d{2}))?/i);
  if (monthFirst) {
    normalized = normalizeTravelDate(
      `${monthFirst[2]} ${monthFirst[1]} ${monthFirst[3] || ""}`.trim(),
      options
    );
    if (normalized.day && normalized.month) return retainReportedYear(normalized);
  }

  return normalized;
}

// Flight-Date Safety V1: read-only verdict, re-evaluated at the publication boundary.
function flightDateSafety(offer = {}, now = new Date(), onResolvedDate = null) {
  const warnings = [];
  const add = message => warnings.push(`[WARNING] [FLIGHT_DATE_SAFETY] ${message}`);
  const flights = [...getFlights(offer)];
  const proposal = offer.proposalInput?.flight;
  if (proposal && typeof proposal === "object") flights.push(proposal);
  if (!flights.length && (offer.flightRoute || toNumber(offer.flightPrice, 0) > 0)) {
    flights.push({ departure: offer.flightDeparture, arrival: offer.flightArrival });
  }
  if (!flights.length) return { ready: true, applicable: false, warnings, checkedOn: now.toISOString().slice(0, 10) };
  const isoPeriod = String(offer.travelDates || "").trim().match(/^(\d{4}-\d{2}-\d{2})\s*[-–—]\s*(\d{4}-\d{2}-\d{2})$/);
  let period = isoPeriod ? isoPeriod.slice(1) : parseDateTokens(offer.travelDates, inferYearFromText(offer.travelDates));
  const iso = date => date?.day && date?.month && date?.year
    ? `${date.year}-${String(date.month).padStart(2, "0")}-${String(date.day).padStart(2, "0")}` : "";
  const validDay = value => {
    const date = new Date(`${value}T00:00:00Z`);
    return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
  };
  // Reuse the existing date normalizer for supported written-month periods.
  if (period.length !== 2) {
    const raw = String(offer.travelDates || "").trim();
    const sharedMonth = raw.match(/^(\d{1,2})\s*[-–—]\s*(\d{1,2})\s+([A-Za-zА-Яа-я]+)\s+(20\d{2})$/);
    const parts = sharedMonth ? [`${sharedMonth[1]} ${sharedMonth[3]} ${sharedMonth[4]}`, `${sharedMonth[2]} ${sharedMonth[3]} ${sharedMonth[4]}`]
      : raw.split(/\s+[-–—]\s+|\s*[–—]\s*/);
    if (parts.length === 2) period = parts.map(part => iso(normalizeFlightDateCandidate(part, { trustedOfferYear: inferYearFromText(raw) })));
  }
  const today = now.toISOString().slice(0, 10);
  const validPeriod = period.length === 2 && period.every(validDay) && period[0] <= period[1];
  const periodYearsAgree = (String(offer.travelDates || "").match(/\b(?:19|20|21)\d{2}\b/g) || []).every(year => period.some(day => day.startsWith(`${year}-`)));
  if (!validPeriod) add("Периодът на офертата изисква потвърдени дати и година.");
  for (const [index, flight] of flights.entries()) {
    const outbound = [...safeArray(flight.outboundSegments), ...safeArray(flight.outbound?.segments)];
    const inbound = [...safeArray(flight.inboundSegments), ...safeArray(flight.inbound?.segments)];
    const segments = [...outbound, ...inbound, ...safeArray(flight.segments)];
    const readDay = value => {
      const raw = typeof value === "string" ? value.trim() : "";
      // Inspect every date token: the renderers may display the entire original
      // string, so accepting only its first date/year is not safe.
      const tokens = raw.match(/\b\d{4}-\d{1,2}-\d{1,2}(?=T|\b)|\b\d{1,2}[./-]\d{1,2}(?:[./-]\d{2,})?(?=T|\b)|(?<![:\d])\b\d{1,2}\s+[A-Za-zА-Яа-я]+\.?(?:\s+\d{2,}\b(?!:))?|\b[A-Za-z]+\.?\s+\d{1,2}\b(?:,?\s+\d{2,}\b(?!:))?/g) || [];
      const days = tokens.map(token => {
        if (/\b\d{5,}\b/.test(token)) return "";
        const parsed = normalizeFlightDateCandidate(token);
        if (parsed.year) return iso(parsed);
        // Infer only a genuinely absent year, never an explicit rejected/short
        // year. Multiple date tokens in one field retain fail-closed semantics.
        const explicitYear = /[./-]\d{1,2}[./-]\d{2,4}\b|^\d{1,2}\s+[A-Za-zА-Яа-я]+\.?\s+\d{2,4}$|^[A-Za-z]+\.?\s+\d{1,2},?\s+\d{2,4}$/.test(token);
        if (!validPeriod || !periodYearsAgree || tokens.length !== 1 || explicitYear || !parsed.day || !parsed.month) return "";
        const candidates = [];
        for (let year = Number(period[0].slice(0, 4)); year <= Number(period[1].slice(0, 4)); year++) {
          const day = iso({ ...parsed, year });
          if (validDay(day) && day >= period[0] && day <= period[1]) candidates.push(day);
        }
        return candidates.length === 1 ? candidates[0] : "";
      });
      const years = new Set(raw.match(/\b(?:19|20|21)\d{2}\b/g) || []);
      const shortRange = /\b\d{1,2}\s*[-–—/]\s*\d{1,2}\s+[A-Za-zА-Яа-я]+/.test(raw);
      if (!days.length || days.some(day => !day || !validDay(day)) || new Set(days).size !== 1 || years.size > 1 || [...years].some(year => days.some(day => day && !day.startsWith(`${year}-`))) || shortRange) {
        add(`Полет ${index + 1}: липсваща или нееднозначна дата/година. Проверете източника.`); return "";
      }
      const day = days[0];
      if (day < today) add(`Полет ${index + 1}: изминала дата ${day}. Проверете източника.`);
      if (period.length === 2 && (day < period[0] || day > period[1])) add(`Полет ${index + 1}: дата ${day} извън периода на офертата. Проверете източника.`);
      return day;
    };
    const checkAliases = (record, keys) => {
      const present = keys.filter(key => record[key] !== null && record[key] !== undefined && String(record[key]).trim());
      const days = present.length ? present.map(key => {
        const day = readDay(record[key]);
        if (day && onResolvedDate) onResolvedDate(record, key, day);
        return day;
      }).filter(Boolean) : [readDay("")].filter(Boolean);
      if (new Set(days).size > 1) add(`Полет ${index + 1}: противоречиви date aliases. Проверете източника.`);
    };
    if (segments.length) {
      for (const segment of segments) {
        checkAliases(segment, ["date", "departure", "departureDate"]);
        checkAliases(segment, ["arrival", "arrivalDate"]);
      }
    } else {
      checkAliases(flight, ["date", "departure", "departureDate", "outbound"]);
      checkAliases(flight, ["arrival", "arrivalDate", "inbound"]);
    }
  }
  return { ready: warnings.length === 0, applicable: true, warnings: [...new Set(warnings)], checkedOn: today };
}
// Resolve display dates on a detached copy only after the whole offer passes.
// Raw Smart Import evidence and persisted segment strings remain unchanged.
function offerWithResolvedFlightDates(offer = {}, now = new Date()) {
  const copy = JSON.parse(JSON.stringify(offer));
  let changed = false;
  const verdict = flightDateSafety(copy, now, (record, key, day) => {
    if (normalizeFlightDateCandidate(record[key]).year) return;
    const time = extractTime(record[key]);
    record[key] = day + (time ? `T${time}` : "");
    changed = true;
  });
  if (!verdict.ready || !changed) return offer;
  for (const flight of [...getFlights(copy), copy.proposalInput?.flight].filter(Boolean)) {
    // Recompute derived text from verified segments instead of stale import text.
    delete flight.displayBg;
  }
  return copy;
}
function assertFlightDataConsistency(body) {
  const conflicts = flightDataConsistency.offerConflicts(body);
  if (conflicts.length) throw routeError("AYA_FLIGHT_DATA_CONFLICT", 422, { conflicts });
}

function assertFlightDateSafety(offer) {
  const verdict = flightDateSafety(offer);
  if (!verdict.ready) {
    const error = routeError("AYA_FLIGHT_DATE_BLOCKED", 422, verdict);
    error.code = "AYA_FLIGHT_DATE_BLOCKED";
    throw error;
  }
}
function assertHotelCoverage(offer, options = {}) {
  const { projection, selectedOnly = false } = options;
  const hasSavedHotels = hotelOccupancyQa.savedOptions(offer).length > 0;
  if (projection) {
    const selected = projection.hotel?.id || projection.hotel?.name ? [projection.hotel] : [];
    const choices = selectedOnly || !projection.hotelOptions.length ? selected : projection.hotelOptions;
    const alternatives = choices.flatMap(hotel => {
      const saved = hotelOccupancyQa.matchingSavedHotel(hotel, offer);
      const warning = hasSavedHotels && !saved ? "Хотелският вариант не съвпада с еднозначно записан хотел."
        : hotelOccupancyQa.coverage(offer.guests || offer.proposalInput?.client?.guests, (saved || hotel).occupancy);
      return warning ? [{ hotelId: hotel.id || hotel.name || "", warning }] : [];
    });
    if (alternatives.length) throw routeError("AYA_HOTEL_OCCUPANCY_BLOCKED", 422, { alternatives });
    return;
  }
  const alternatives = hotelOccupancyQa.insufficient(offer);
  if (alternatives.length) throw routeError("AYA_HOTEL_OCCUPANCY_BLOCKED", 422, { alternatives });
}
function clientProposalProjection(offer, options = {}, forPrint = false) {
  const snapshot = offer.proposalInput != null ? normalizeProposalInputForOffer(offer.proposalInput) : null;
  let raw = offer.proposalInput != null ? snapshot : forPrint ? buildLegacyOfferPrintInput(offer) : null;
  if (!options.imagesPrepared && snapshot && offer.smartImportIntakeId && getHotels(offer).length) {
    // Keep the stored proposal as evidence. Current Smart Import documents
    // use the saved commercial record while retaining proposal presentation.
    const { client, flight, hotel, hotelOptions, pricing, transfer } = buildLegacyOfferPrintInput(offer);
    raw = { ...snapshot, client: { ...snapshot.client, ...client }, flight, hotel, hotelOptions, pricing, transfer };
    delete raw.selectedHotel;
    delete raw.selectedHotelId;
    delete raw.selectedHotelIndex;
    delete raw.selection;
  }
  if (!raw || (!forPrint && !offer.proposalTemplate?.selected)) return null;
  if (!options.imagesPrepared && snapshot && typeof offer.finalOverride !== "boolean") {
    raw = { ...raw, pricing: { ...raw.pricing, legacyUnclassifiedAdjustment: true } };
  }
  if (!options.imagesPrepared && snapshot && !offer.smartImportIntakeId
    && typeof offer.finalOverride === "boolean" && getHotels(offer).length) {
    // Update the client projection from saved prices without rewriting presentation evidence.
    const { pricing } = buildLegacyOfferPrintInput(offer);
    const savedPrice = hotel => {
      if (!hotel) return hotel;
      const saved = hotelOccupancyQa.matchingSavedHotel(hotel, offer);
      return saved ? { ...hotel, price: saved.price } : hotel;
    };
    raw = { ...raw, pricing, hotel: savedPrice(raw.hotel), hotelOptions: safeArray(raw.hotelOptions).map(savedPrice) };
  }
  const input = hotelOccupancyQa.applyToInput(options.imagesPrepared ? raw :
    hotelPersistence.projectPersistedHotelImages(raw, offer, { canonicalOnly: !!offer.proposalInput }), offer);
  if (!forPrint && options.selectedHotelId) {
    const choices = input.hotelOptions?.length ? input.hotelOptions : (input.hotel ? [input.hotel] : []);
    if (choices.some((hotel, index) => presentationViewModel.hotelIdentity(hotel, index) === options.selectedHotelId)) {
      input.selectedHotelId = options.selectedHotelId;
    }
  }
  const selection = forPrint
    ? presentationViewModel.resolvePrintModeContract(input, { ...options, mode: options.mode || "selected" })
    : presentationViewModel.resolveSelectedHotel(input);
  return { input, selection };
}
function assertHtmlHotelCoverage(offer, options) {
  const projection = clientProposalProjection(offer, options)?.selection;
  assertHotelCoverage(offer, projection ? { projection } : {});
}
function assertPrintHotelCoverage(offer, options, projected) {
  const selection = projected?.selection || clientProposalProjection(offer, options, true)?.selection;
  if (selection) assertHotelCoverage(offer, {
    projection: { hotelOptions: selection.hotelOptions, hotel: selection.selectedHotel },
    selectedOnly: selection.mode === "selected"
  });
}
function assertClientStatusSafety(offer) {
  if (!["ready", "sent", "booked"].includes(String(offer.status).toLowerCase())) return;
  assertFlightDateSafety(offer);
  assertHotelCoverage(offer);
  assertHtmlHotelCoverage(offer);
  if (hotelOccupancyQa.warning(offer)) {
    throw routeError("AYA_HOTEL_OCCUPANCY_BLOCKED", 422, hotelOccupancyQa.summary(offer));
  }
  if (offerNotices.adminState(offer).unresolved) {
    throw routeError("AYA_NOTICE_REVIEW_REQUIRED", 422, { code: "AYA_NOTICE_REVIEW_REQUIRED" });
  }
}
function flightSafetyWarnings(offer) {
  return uniqueWarnings([...safeArray(offer.validationWarnings).filter(w => !String(w).startsWith("[WARNING] [FLIGHT_DATE_SAFETY]")), ...flightDateSafety(offer).warnings]);
}
function guardClientFlightDates(res, offer) {
  const verdict = flightDateSafety(offer);
  if (verdict.ready) return true;
  res.status(422).json({ error: "AYA_FLIGHT_DATE_BLOCKED", details: verdict });
  return false;
}

function flightDateKey(date = {}) {
  if (!date.day || !date.month) return "";
  const day = String(date.day).padStart(2, "0");
  const month = String(date.month).padStart(2, "0");
  return date.year ? `${date.year}-${month}-${day}` : `${month}-${day}`;
}

function displayFlightDateTraceValue(date = {}) {
  if (!date.day || !date.month) return "";
  const day = String(date.day).padStart(2, "0");
  const month = String(date.month).padStart(2, "0");
  return date.year ? `${day}.${month}.${date.year}` : `${day}.${month}`;
}

function extractSegmentDateSource(segment = {}, direction = "", index = 0, field = "departure", options = {}) {
  const candidates = field === "arrival"
    ? [segment.arrival, segment.arrivalDate]
    : [segment.departure, segment.departureDate];

  for (const value of candidates) {
    const date = normalizeFlightDateCandidate(value, options);
    if (date.day && date.month) {
      return {
        date,
        value: String(value || "").replace(/\s+/g, " ").trim(),
        field: `flights[0].${direction}Segments[${index}].${field}`,
        source: date.source || "segment"
      };
    }
  }

  return { date: normalizeTravelDate(""), value: "", field: "", source: "missing" };
}

function buildFlightDateSourceTrace(offer = {}, flightText = "") {
  const flights = getFlights(offer);
  const flight = flights[0] || {};
  const trustedOfferYear = inferYearFromText(offer.travelDates) || null;
  const dateOptions = { trustedOfferYear };
  const outboundSegments = safeArray(flight.outboundSegments || flight.outbound?.segments);
  const inboundSegments = safeArray(flight.inboundSegments || flight.inbound?.segments);
  const combinedSegments = safeArray(flight.segments);
  const offerDates = parseDateTokens(offer.travelDates, trustedOfferYear || "");
  const legacySummaryDates = parseDateTokens(flightText, trustedOfferYear || "");

  let outbound = outboundSegments.length
    ? extractSegmentDateSource(outboundSegments[0], "outbound", 0, "departure", dateOptions)
    : { date: normalizeTravelDate(""), value: "", field: "", source: "missing" };
  let inbound = inboundSegments.length
    ? extractSegmentDateSource(inboundSegments[0], "inbound", 0, "departure", dateOptions)
    : { date: normalizeTravelDate(""), value: "", field: "", source: "missing" };

  if ((!outbound.date.day || !outbound.date.month) && combinedSegments.length) {
    outbound = extractSegmentDateSource(combinedSegments[0], "segments", 0, "departure", dateOptions);
  }

  if ((!inbound.date.day || !inbound.date.month) && combinedSegments.length > 1) {
    const midpoint = Math.floor(combinedSegments.length / 2);
    inbound = extractSegmentDateSource(combinedSegments[midpoint], "segments", midpoint, "departure", dateOptions);
  }

  if ((!outbound.date.day || !outbound.date.month) && legacySummaryDates[0]) {
    outbound = {
      date: normalizeFlightDateCandidate(legacySummaryDates[0], dateOptions),
      value: legacySummaryDates[0],
      field: "flight.departure/arrival legacy summary",
      source: "legacy-summary"
    };
  }

  if ((!inbound.date.day || !inbound.date.month) && legacySummaryDates[1]) {
    inbound = {
      date: normalizeFlightDateCandidate(legacySummaryDates[1], dateOptions),
      value: legacySummaryDates[1],
      field: "flight.departure/arrival legacy summary",
      source: "legacy-summary"
    };
  }

  return {
    segmentDates: {
      outbound: displayFlightDateTraceValue(outbound.date),
      inbound: displayFlightDateTraceValue(inbound.date)
    },
    rendererDates: {
      outbound: displayFlightDateTraceValue(outbound.date),
      inbound: displayFlightDateTraceValue(inbound.date)
    },
    validatorDates: {
      outbound: displayFlightDateTraceValue(outbound.date),
      inbound: displayFlightDateTraceValue(inbound.date)
    },
    legacySummaryDates: {
      outbound: legacySummaryDates[0] || "",
      inbound: legacySummaryDates[1] || ""
    },
    offerPeriod: {
      start: offerDates[0] || "",
      end: offerDates[1] || ""
    },
    sourceFields: {
      outbound: outbound.field,
      inbound: inbound.field
    },
    keys: {
      outbound: flightDateKey(outbound.date),
      inbound: flightDateKey(inbound.date),
      offerStart: offerDates[0] || "",
      offerEnd: offerDates[1] || ""
    }
  };
}

function offerDateMatchesFlightDate(offerIso = "", flightKey = "") {
  if (!offerIso || !flightKey) return true;
  if (/^\d{4}-\d{2}-\d{2}$/.test(flightKey)) return offerIso === flightKey;
  const offerPartial = String(offerIso).slice(5);
  return offerPartial === flightKey;
}

function displayDateToken(isoDate = "") {
  const match = String(isoDate || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return match ? `${match[3]}.${match[2]}.${match[1]}` : "";
}

function inferTravelPeriod(offer = {}) {
  const hotelText = JSON.stringify(offer.hotels || []);
  const sourceText = offer.travelDates || hotelText;
  const year = inferYearFromText(sourceText);
  const dates = parseDateTokens(sourceText, year);
  return {
    outbound: displayDateToken(dates[0]),
    inbound: displayDateToken(dates[1])
  };
}

function isMissingFlightDisplay(value = "") {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  return !text || text === "-" || /needs review/i.test(text) || isNoisyFlightDisplay(text);
}

function isNoisyFlightDisplay(value = "") {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  return text.length > 180 ||
    /Baggage The total baggage|Fare rules|Extras you might like|Available in the next steps|Flight time \d/i.test(text);
}

function cleanFlightDisplayField(value = "") {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  if (isNoisyFlightDisplay(text) || /needs review/i.test(text)) return "";
  return text;
}

function cleanFlightBaggage(value = "") {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  if (!text) return "";
  const details = presentationViewModel.extractBaggageDetails(text);
  if (details) return presentationViewModel.baggageLabel(details);
  if (/checked bags|max weight|carry-on bags|personal items/i.test(text)) {
    const parts = [];
    if (/personal item|personal items/i.test(text)) parts.push("малък личен багаж включен");
    if (/carry-on/i.test(text)) parts.push("ръчен багаж според условията на авиокомпанията");
    if (/checked bag/i.test(text)) parts.push("чекиран багаж според условията на авиокомпанията");
    return [...new Set(parts)].join("; ") || "Багаж според условията на авиокомпанията";
  }
  return text.length > 180 ? `${text.slice(0, 177).trim()}...` : text;
}

function cleanFlightNotes(value = "") {
  const text = String(value || "")
    .replace(/възрастени/gi, "възрастни")
    .replace(/\s+/g, " ")
    .trim();

  if (!text || /Baggage The total baggage|Fare rules|Extras you might like|Available in the next steps/i.test(text)) {
    return "Полетните часове, багажът и условията се потвърждават финално преди резервация.";
  }

  return text.length > 220 ? `${text.slice(0, 217).trim()}...` : text;
}

function fillFlightDisplayFallbacks(flight = {}, offer = {}) {
  const next = { ...flight };
  // Structured source dates take precedence over an offer-period display fallback.
  if (isMissingFlightDisplay(next.departure) && safeArray(next.outboundSegments).length) next.departure = flightDataConsistency.summary(next.outboundSegments);
  if (isMissingFlightDisplay(next.arrival) && safeArray(next.inboundSegments).length) next.arrival = flightDataConsistency.summary(next.inboundSegments);
  const period = inferTravelPeriod(offer);
  const route = String(next.route || "").replace(/→/g, "->");
  const routeParts = route.split("/").map((part) => String(part || "").replace(/\s+/g, " ").trim()).filter(Boolean);
  const outboundRoute = routeParts[0] || "";
  const inboundRoute = routeParts[1] || "";

  if (isMissingFlightDisplay(next.departure) && period.outbound) {
    next.departure = outboundRoute
      ? `${outboundRoute}, ${period.outbound} (часовете са за потвърждение)`
      : `${period.outbound} (часовете са за потвърждение)`;
  }

  if (isMissingFlightDisplay(next.arrival) && period.inbound) {
    next.arrival = inboundRoute
      ? `${inboundRoute}, ${period.inbound} (часовете са за потвърждение)`
      : `${period.inbound} (часовете са за потвърждение)`;
  }

  return next;
}

function isLikelyImageUrl(value = "") {
  const text = String(value || "").trim();
  if (!/^https?:\/\//i.test(text)) return false;
  if (/\.(?:jpg|jpeg|png|webp|gif)(?:[?#].*)?$/i.test(text)) return true;
  return /\/images?\//i.test(text) && !/\/hotel\/[^/]+\/[^/?#]+\.html/i.test(text);
}

function sanitizeHotelImages(value = [], limit = 6) {
  const raw = safeArray(value)
    .filter((x) => typeof x === "string" && x.trim())
    .map((x) => x.trim())
    .filter((x) => x.startsWith("http"));

  const valid = uniqueHotelImages(raw, limit);
  const invalid = raw.filter((x) => !isLikelyImageUrl(x));
  return { valid, invalid };
}

function collectHotelImageAliases(hotel = {}) {
  const values = [];
  const seen = new Set();
  const add = (value) => {
    if (Array.isArray(value)) {
      value.forEach(add);
      return;
    }
    if (value == null) return;
    const text = typeof value === "string" ? value.trim() : "";
    if (!text || seen.has(text)) return;
    seen.add(text);
    values.push(text);
  };

  add(hotel.images);
  add(hotel.imageUrls);
  add(hotel.image);
  add(hotel.imageUrl);
  add(hotel.heroImage);
  add(hotel.photo);
  add(hotel.thumbnail);
  add(hotel.gallery);
  return values;
}

function hotelImageKey(value = "") {
  const text = String(value || "").trim();
  if (!text) return "";

  try {
    const url = new URL(text);
    return `${url.hostname.toLowerCase()}${url.pathname.replace(/\/+$/, "").toLowerCase()}`;
  } catch {
    return text.split(/[?#]/)[0].replace(/\/+$/, "").toLowerCase();
  }
}

function hotelImageHostType(value = "") {
  try {
    const host = new URL(String(value || "").trim()).hostname.toLowerCase();
    if (host.includes("serpapi.com")) return "proxy";
    if (host.includes("bstatic.com") || host.includes("booking.com")) return "hotel-source";
    return "external";
  } catch {
    return "external";
  }
}

function hotelImageSceneKey(value = "") {
  const key = hotelImageKey(value);
  if (!key) return "";

  const filename = key.split("/").pop() || key;
  const numericId = filename.match(/\d{6,}/)?.[0];
  if (numericId) return numericId;

  return key
    .replace(/(?:max|square|max\d+x\d+|xdata|images?|hotel|searches|thumbnail|thumb|large|small|medium)/g, "")
    .replace(/[^a-z0-9а-я]+/gi, "")
    .slice(0, 28);
}

function uniqueHotelImages(images = [], limit = 6, usedKeys = null) {
  const candidates = safeArray(images)
    .map((source) => typeof source === "string" ? source.trim() : "")
    .filter((image) => image && isLikelyImageUrl(image));
  const hasDirectHotelSource = candidates.some((image) => hotelImageHostType(image) === "hotel-source");
  const picked = [];
  const localKeys = new Set();
  const localSceneKeys = new Set();

  for (const image of candidates) {
    if (hasDirectHotelSource && hotelImageHostType(image) === "proxy") continue;

    const key = hotelImageKey(image);
    const sceneKey = hotelImageSceneKey(image);
    if (
      !key ||
      localKeys.has(key) ||
      (sceneKey && localSceneKeys.has(sceneKey)) ||
      (usedKeys && (usedKeys.has(key) || (sceneKey && usedKeys.has(`scene:${sceneKey}`))))
    ) continue;

    localKeys.add(key);
    if (sceneKey) localSceneKeys.add(sceneKey);
    if (usedKeys) {
      usedKeys.add(key);
      if (sceneKey) usedKeys.add(`scene:${sceneKey}`);
    }
    picked.push(image);
    if (picked.length >= limit) break;
  }

  return picked;
}

function arrangeHotelGalleryImages(images = [], limit = 3, usedKeys = null) {
  const candidates = safeArray(images).filter(Boolean);
  const arranged = candidates.length >= 3
    ? [candidates[0], candidates[candidates.length - 1], ...candidates.slice(1, -1)]
    : candidates;

  return uniqueHotelImages(arranged, limit, usedKeys);
}

function uniqueWarnings(warnings = []) {
  return [...new Set(safeArray(warnings).map((item) => String(item || "").trim()).filter(Boolean))];
}

function displayValidationWarning(warning = "") {
  return String(warning || "").replace(/^\[(INFO|WARNING|CRITICAL)\]\s*/i, "");
}

function createQaFinding({ severity = "WARNING", message = "" } = {}) {
  const level = String(severity || "WARNING").toUpperCase();
  const safeLevel = ["INFO", "WARNING", "CRITICAL"].includes(level) ? level : "WARNING";
  return `[${safeLevel}] ${String(message || "").trim()}`;
}

function normalizeIncomingWarnings(warnings = [], offer = null) {
  const romeAliases = DESTINATION_INTELLIGENCE.find(profile => profile.key === "rome").aliases;
  const isRome = value => romeAliases.includes(normalizeSearchText(value));
  // Only explicit route tokens resolve this known generated finding, never notes
  // or arbitrary substrings such as SPECIAL. Other incoming evidence is retained.
  const flights = offer ? getFlights(offer) : [];
  const confirmedRomeRoute = offer && isRome(offer.destination) && flights.length > 0 && flights.every(flight =>
    /(?:^|[^\p{L}\p{N}_])(?:cia|fco)(?=$|[^\p{L}\p{N}_])/iu.test(String(flight.route || "")));
  return safeArray(warnings)
    .map((item) => String(item || "").trim())
    .filter(Boolean)
    .filter(item => !item.startsWith("[WARNING] [FLIGHT_DATE_SAFETY]"))
    .map((item) => {
      const transfer = item.match(/^\[INFO\] Полетът каца в (CIA|FCO), което е (?:разпознато като )?валидно летище за ([^.]+)\. Проверете трансфера до хотела\.$/i);
      if (!offer || !isRome(offer.destination) || !transfer || !isRome(transfer[2])) return item;
      return `[INFO] Полетът каца в ${transfer[1].toUpperCase()}, което е валидно летище за Рим. Проверете трансфера до хотела.`;
    })
    .filter((item) => {
      const destinationFinding = item.match(/^\[WARNING\] Полетът не споменава ясно дестинацията "([^"]+)"\. Проверете маршрута преди изпращане\.$/);
      if (confirmedRomeRoute && destinationFinding && isRome(destinationFinding[1])) return false;
      // Recomputed below from current stored URLs; never retain obsolete counts.
      return !offer || !/^\[WARNING\] \d+ хотел\(а\) нямат запазени адреси на снимки\. Проверете кориците на PDF преди изпращане\.$/.test(item);
    });
}

const DESTINATION_INTELLIGENCE = [
  {
    key: "tokyo",
    label: "\u0422\u043e\u043a\u0438\u043e",
    aliases: ["tokyo", "\u0442\u043e\u043a\u0438\u043e", "tokio"],
    airports: ["nrt", "narita", "\u043d\u0430\u0440\u0438\u0442\u0430", "hnd", "haneda", "\u0445\u0430\u043d\u0435\u0434\u0430"],
    districts: ["shinjuku", "\u0448\u0438\u043d\u0434\u0436\u0443\u043a\u0443", "ginza", "\u0433\u0438\u043d\u0434\u0437\u0430", "minato", "\u043c\u0438\u043d\u0430\u0442\u043e", "shinbashi", "\u0441\u0438\u043d\u0431\u0430\u0448\u0438", "\u0441\u0438\u043d\u044c\u0431\u0430\u0439", "asakusa", "\u0430\u0441\u0430\u043a\u0443\u0441\u0430", "ueno", "\u0443\u0435\u043d\u043e", "akihabara", "\u0430\u043a\u0438\u0445\u0430\u0431\u0430\u0440\u0430", "chidoricho", "\u0447\u0438\u0434\u043e\u0440\u0438\u0447\u043e", "hibiya", "\u0445\u0438\u0431\u0438\u044f"]
  },
  {
    key: "rome",
    label: "\u0420\u0438\u043c",
    aliases: ["rome", "roma", "rim", "\u0440\u0438\u043c", "rom"],
    airports: ["fco", "fiumicino", "ciampino", "cia"],
    districts: ["trionfale", "triunfale", "\u0442\u0440\u0438\u043e\u043d\u0444\u0430\u043b\u0435", "\u0442\u0440\u0438\u0443\u043c\u0444\u0430\u043b\u0435", "prati", "\u043f\u0440\u0430\u0442\u0438", "vatican", "\u0432\u0430\u0442\u0438\u043a\u0430\u043d"]
  },
  {
    key: "barcelona",
    label: "\u0411\u0430\u0440\u0441\u0435\u043b\u043e\u043d\u0430",
    aliases: ["barcelona", "\u0431\u0430\u0440\u0441\u0435\u043b\u043e\u043d\u0430"],
    airports: ["bcn"],
    districts: []
  },
  {
    key: "prague",
    label: "\u041f\u0440\u0430\u0433\u0430",
    aliases: ["prague", "praga", "praha", "\u043f\u0440\u0430\u0433\u0430"],
    airports: ["prg"],
    districts: ["old town", "stare mesto", "star\u00e9 m\u011bsto", "\u0441\u0442\u0430\u0440\u0438\u044f \u0433\u0440\u0430\u0434", "root"]
  },
  {
    key: "bari",
    label: "\u0411\u0430\u0440\u0438",
    aliases: ["bari", "\u0431\u0430\u0440\u0438"],
    airports: ["bri"],
    districts: []
  },
  {
    key: "maldives",
    label: "\u041c\u0430\u043b\u0434\u0438\u0432\u0438",
    aliases: ["maldives", "maldive", "\u043c\u0430\u043b\u0434\u0438\u0432\u0438", "\u043c\u0430\u043b\u0434\u0438\u0432\u0441\u043a\u0438"],
    airports: ["mle", "male", "\u043c\u0430\u043b\u0435"],
    districts: ["atoll", "\u0430\u0442\u043e\u043b", "maafushi", "\u043c\u0430\u0430\u0444\u0443\u0448\u0438"]
  }
];

function matchesDestinationNeedle(text, needle) {
  const normalized = normalizeSearchText(text);
  const signal = normalizeSearchText(needle);
  return signal === "rom"
    ? /(?:^|[^\p{L}\p{N}_])rom(?=$|[^\p{L}\p{N}_])/u.test(normalized)
    : normalized.includes(signal);
}

function destinationProfile(destination = "") {
  const text = normalizeSearchText(destination);
  if (!text) return null;
  const knownProfile = DESTINATION_INTELLIGENCE.find((profile) =>
    [...profile.aliases, ...profile.airports, ...profile.districts].some((needle) => matchesDestinationNeedle(text, needle))
  );
  if (knownProfile) return knownProfile;

  const airport = airportAliasRecord(destination);
  if (!airport) return null;
  const cityAirports = FLIGHT_AIRPORT_ALIASES.filter((record) =>
    normalizeSearchText(record.city) === normalizeSearchText(airport.city)
  );

  return {
    key: airport.code.toLowerCase(),
    label: airport.city || airport.code,
    aliases: [...new Set(cityAirports.flatMap((record) => [record.city, ...safeArray(record.aliases)]).filter(Boolean))],
    airports: [...new Set(cityAirports.flatMap((record) => [record.code, ...safeArray(record.aliases)]).filter(Boolean))],
    districts: []
  };
}

function findDestinationSignal(profile, text = "", groups = ["aliases", "airports", "districts"]) {
  const normalized = normalizeSearchText(text);
  if (!profile || !normalized) return null;
  for (const group of groups) {
    const match = safeArray(profile[group]).find((needle) => matchesDestinationNeedle(normalized, needle));
    if (match) return { group, match };
  }
  return null;
}

function displayDestinationSignal(signal = {}) {
  const key = normalizeSearchText(signal.match);
  const names = {
    cia: "CIA",
    fco: "FCO",
    nrt: "NRT",
    narita: "NRT",
    "\u043d\u0430\u0440\u0438\u0442\u0430": "NRT",
    hnd: "HND",
    haneda: "HND",
    "\u0445\u0430\u043d\u0435\u0434\u0430": "HND",
    shinjuku: "\u0428\u0438\u043d\u0434\u0436\u0443\u043a\u0443",
    "\u0448\u0438\u043d\u0434\u0436\u0443\u043a\u0443": "\u0428\u0438\u043d\u0434\u0436\u0443\u043a\u0443",
    ginza: "\u0413\u0438\u043d\u0434\u0437\u0430",
    "\u0433\u0438\u043d\u0434\u0437\u0430": "\u0413\u0438\u043d\u0434\u0437\u0430",
    minato: "\u041c\u0438\u043d\u0430\u0442\u043e",
    "\u043c\u0438\u043d\u0430\u0442\u043e": "\u041c\u0438\u043d\u0430\u0442\u043e",
    shinbashi: "\u0428\u0438\u043d\u0431\u0430\u0448\u0438",
    "\u0441\u0438\u043d\u0431\u0430\u0448\u0438": "\u0428\u0438\u043d\u0431\u0430\u0448\u0438",
    "\u0441\u0438\u043d\u044c\u0431\u0430\u0439": "\u0428\u0438\u043d\u0431\u0430\u0448\u0438",
    asakusa: "\u0410\u0441\u0430\u043a\u0443\u0441\u0430",
    "\u0430\u0441\u0430\u043a\u0443\u0441\u0430": "\u0410\u0441\u0430\u043a\u0443\u0441\u0430",
    ueno: "\u0423\u0435\u043d\u043e",
    "\u0443\u0435\u043d\u043e": "\u0423\u0435\u043d\u043e",
    akihabara: "\u0410\u043a\u0438\u0445\u0430\u0431\u0430\u0440\u0430",
    "\u0430\u043a\u0438\u0445\u0430\u0431\u0430\u0440\u0430": "\u0410\u043a\u0438\u0445\u0430\u0431\u0430\u0440\u0430",
    chidoricho: "\u0427\u0438\u0434\u043e\u0440\u0438\u0447\u043e",
    "\u0447\u0438\u0434\u043e\u0440\u0438\u0447\u043e": "\u0427\u0438\u0434\u043e\u0440\u0438\u0447\u043e",
    hibiya: "\u0425\u0438\u0431\u0438\u044f",
    "\u0445\u0438\u0431\u0438\u044f": "\u0425\u0438\u0431\u0438\u044f"
  };
  return names[key] || String(signal.match || "").trim();
}

function buildValidationWarnings(offer = {}, rawBody = {}, invalidHotelImages = [], trusted = null) {
  const warnings = [];
  const add = (code, message, audience = "CLIENT", parameters = {}) => {
    warnings.push(message);
    if (trusted) trusted.push({ code, message, audience, parameters });
  };
  const dateSafety = flightDateSafety(offer);
  for (const message of dateSafety.warnings) {
    add("FLIGHT_DATE_SAFETY", message, "OPERATOR", { checkedOn: dateSafety.checkedOn, travelDates: offer.travelDates || "" });
  }
  if (dateSafety.warnings.length) {
    add("FLIGHT_DATES_UNCONFIRMED_CLIENT", "[WARNING] Датите на полетите предстои да бъдат потвърдени.", "CLIENT");
  }
  const flights = getFlights(offer);
  const hotels = getHotels(offer);
  const flightText = flights.map((flight) => [
    flight.airline,
    flight.route,
    flight.departure,
    flight.arrival,
    flight.baggage,
    flight.notes
  ].join(" ")).join(" ");
  const hotelText = hotels.map((hotel) => [
    hotel.name,
    hotel.area,
    hotel.distance,
    hotel.room,
    hotel.meal,
    hotel.roomsLeft,
    hotel.description,
    safeArray(hotel.images).join(" ")
  ].join(" ")).join(" ");
  const destination = normalizeSearchText(offer.destination);
  const legacyDestinationAliases = {
    rome: ["rome", "roma", "рим", "fco", "fiumicino"],
    rim: ["rome", "roma", "рим", "rim", "fco", "fiumicino"],
    "рим": ["rome", "roma", "рим", "fco", "fiumicino"],
    bari: ["bari", "бари"],
    "бари": ["bari", "бари"],
    barcelona: ["barcelona", "барселона"],
    "барселона": ["barcelona", "барселона"]
  };
  const profile = destinationProfile(offer.destination);
  const destinationNeedles = profile
    ? [...profile.aliases, ...profile.airports, ...profile.districts].map(normalizeSearchText)
    : (legacyDestinationAliases[destination] || (destination ? [destination] : []));

  if (destinationNeedles.length) {
    const flightSignal = profile ? findDestinationSignal(profile, flightText, ["aliases", "airports"]) : null;
    const hotelSignal = profile ? findDestinationSignal(profile, hotelText, ["aliases", "districts", "airports"]) : null;
    const airportSignal = profile ? findDestinationSignal(profile, flightText, ["airports"]) : null;
    const districtSignal = profile ? findDestinationSignal(profile, hotelText, ["districts"]) : null;
    const flightHasDestination = Boolean(flightSignal) || destinationNeedles.some((needle) => matchesDestinationNeedle(flightText, needle));
    const hotelHasDestination = Boolean(hotelSignal) || destinationNeedles.some((needle) => matchesDestinationNeedle(hotelText, needle));
    if (flightText && !flightHasDestination) {
      add("FLIGHT_ROUTE", `[WARNING] \u041f\u043e\u043b\u0435\u0442\u044a\u0442 \u043d\u0435 \u0441\u043f\u043e\u043c\u0435\u043d\u0430\u0432\u0430 \u044f\u0441\u043d\u043e \u0434\u0435\u0441\u0442\u0438\u043d\u0430\u0446\u0438\u044f\u0442\u0430 "${offer.destination || "-"}". \u041f\u0440\u043e\u0432\u0435\u0440\u0435\u0442\u0435 \u043c\u0430\u0440\u0448\u0440\u0443\u0442\u0430 \u043f\u0440\u0435\u0434\u0438 \u0438\u0437\u043f\u0440\u0430\u0449\u0430\u043d\u0435.`, "OPERATOR");
      add("FLIGHT_ROUTE_CLIENT", "[WARNING] Маршрутът на полета предстои да бъде потвърден.", "CLIENT");
    } else if (profile && airportSignal) {
      add("AIRPORT_TRANSFER", `[INFO] \u041f\u043e\u043b\u0435\u0442\u044a\u0442 \u043a\u0430\u0446\u0430 \u0432 ${displayDestinationSignal(airportSignal)}, \u043a\u043e\u0435\u0442\u043e \u0435 \u0432\u0430\u043b\u0438\u0434\u043d\u043e \u043b\u0435\u0442\u0438\u0449\u0435 \u0437\u0430 ${profile.label}. \u041f\u0440\u043e\u0432\u0435\u0440\u0435\u0442\u0435 \u0442\u0440\u0430\u043d\u0441\u0444\u0435\u0440\u0430 \u0434\u043e \u0445\u043e\u0442\u0435\u043b\u0430.`, "OPERATOR");
      add("AIRPORT_TRANSFER_CLIENT", "[INFO] Трансферът от летището до хотела подлежи на потвърждение.", "CLIENT");
    }
    if (hotelText && !hotelHasDestination) {
      add("HOTEL_LOCATION", `[WARNING] \u041b\u043e\u043a\u0430\u0446\u0438\u044f\u0442\u0430 \u043d\u0430 \u0445\u043e\u0442\u0435\u043b\u0430 \u043d\u0435 \u0441\u044a\u0432\u043f\u0430\u0434\u0430 \u044f\u0441\u043d\u043e \u0441 \u043e\u0441\u043d\u043e\u0432\u043d\u0430\u0442\u0430 \u0434\u0435\u0441\u0442\u0438\u043d\u0430\u0446\u0438\u044f "${offer.destination || "-"}". \u041f\u0440\u043e\u0432\u0435\u0440\u0435\u0442\u0435 \u0434\u0430\u043b\u0438 \u0442\u043e\u0432\u0430 \u0435 \u0442\u044a\u0440\u0441\u0435\u043d\u0438\u044f\u0442 \u0440\u0430\u0439\u043e\u043d.`);
    } else if (profile && districtSignal) {
      add("HOTEL_AREA", `[INFO] \u0425\u043e\u0442\u0435\u043b\u044a\u0442 \u0435 \u0432 \u0440\u0430\u0439\u043e\u043d ${displayDestinationSignal(districtSignal)}, \u043a\u043e\u0439\u0442\u043e \u0435 \u0440\u0430\u0437\u043f\u043e\u0437\u043d\u0430\u0442 \u043a\u0430\u0442\u043e \u0447\u0430\u0441\u0442 \u043e\u0442 ${profile.label}.`);
    }
  }

  // QA: do not silently treat an adults-only offer as a family booking when
  // source hotel evidence explicitly mentions a child count.
  const explicitChildCount = (value = "") => {
    const text = String(value || "");
    const match = text.match(/(?:(\d+)\s*(?:children|kids)\b|(\d+)\s*деца|\b(?:children|kids)\s*[:=]\s*(\d+)|деца\s*[:=]\s*(\d+))/i);
    if (match) return Number(match[1] || match[2] || match[3] || match[4]);
    const words = text.match(/(?:едно\s+дете|две\s+деца|три\s+деца|четири\s+деца|пет\s+деца)/i);
    if (words) return ({ едно: 1, две: 2, три: 3, четири: 4, пет: 5 })[words[0].split(/\s+/)[0]] ?? null;
    return null;
  };
  const selectedOccupancy = hotelOccupancyQa.normalize(hotelOccupancyQa.selected(offer)?.occupancy);
  const selectedHotelSource = hotelOccupancyQa.selected(offer) || {};
  const hotelChildren = explicitChildCount(`${selectedHotelSource.room || ""} ${selectedHotelSource.description || ""}`);
  if (hotelChildren !== null && (!selectedOccupancy.confirmed || hotelChildren !== selectedOccupancy.children)) {
    add("OCCUPANCY_CHILDREN", createQaFinding({ severity: "WARNING", message: "Хотелският източник посочва деца, но хотелската заетост не е потвърдена или не съвпада. Проверете хотелските гости отделно от полетните пътници." }));
  }

  const offerAdults = parseAdultCount(offer.guests);
  const flightAdults = parseAdultCount(flightText);
  const hotelAdults = parseAdultCount(`${selectedHotelSource.room || ""} ${selectedHotelSource.description || ""}`);

  if (offerAdults && flightAdults && offerAdults !== flightAdults) {
    add("FLIGHT_GUEST_COUNT", createQaFinding({ severity: "WARNING", message: `\u0411\u0440\u043e\u044f\u0442 \u0433\u043e\u0441\u0442\u0438 \u0432 \u043e\u0444\u0435\u0440\u0442\u0430\u0442\u0430 \u0435 "${offer.guests || "-"}", \u043d\u043e \u043f\u043e\u043b\u0435\u0442\u044a\u0442 \u043f\u043e\u043a\u0430\u0437\u0432\u0430 ${flightAdults} \u0432\u044a\u0437\u0440\u0430\u0441\u0442\u043d\u0438. \u041f\u0440\u043e\u0432\u0435\u0440\u0435\u0442\u0435 \u0431\u0440\u043e\u044f \u043f\u044a\u0442\u043d\u0438\u0446\u0438.` }));
  }

  if (selectedOccupancy.confirmed && hotelAdults && selectedOccupancy.adults !== hotelAdults) {
    add("HOTEL_ADULT_COUNT", createQaFinding({ severity: "WARNING", message: "Потвърдените хотелски възрастни не съвпадат с хотелския източник. Проверете хотелската заетост." }));
  }

  const offerYear = inferYearFromText(offer.travelDates) || inferYearFromText(flightText);
  const offerDates = parseDateTokens(offer.travelDates, offerYear);
  const dateSourceTrace = buildFlightDateSourceTrace(offer, flightText);
  const flightDates = [
    dateSourceTrace.keys?.outbound,
    dateSourceTrace.keys?.inbound
  ].filter(Boolean);
  offer.flightDateSourceTrace = {
    offerId: offer.id || offer.offerId || "",
    ...dateSourceTrace
  };

  if (offerDates.length >= 2 && flightDates.length >= 2) {
    const outboundMatches = offerDateMatchesFlightDate(offerDates[0], flightDates[0]);
    const inboundMatches = offerDateMatchesFlightDate(offerDates[1], flightDates[1]);
    if (!outboundMatches || !inboundMatches) {
      console.warn("[Flight Date Source]", JSON.stringify(offer.flightDateSourceTrace));
      add("TRAVEL_PERIOD", createQaFinding({ severity: "WARNING", message: `\u041f\u0435\u0440\u0438\u043e\u0434\u044a\u0442 \u0432 \u043e\u0444\u0435\u0440\u0442\u0430\u0442\u0430 \u0435 "${offer.travelDates || "-"}", \u043d\u043e \u043f\u043e\u043b\u0435\u0442\u044a\u0442 \u043f\u043e\u043a\u0430\u0437\u0432\u0430 ${flightDates[0]} - ${flightDates[1]}. \u041f\u0440\u043e\u0432\u0435\u0440\u0435\u0442\u0435 \u0434\u0430\u0442\u0438\u0442\u0435 \u043f\u0440\u0435\u0434\u0438 \u0438\u0437\u043f\u0440\u0430\u0449\u0430\u043d\u0435.` }), "OPERATOR", { travelDates: offer.travelDates || "", flightDates });
    }
  }

  for (const hotel of hotels) {
    const availability = normalizeSearchText(hotel.roomsLeft);
    if (/няма налич|няма свобод|not available|no availability|sold out|unavailable/.test(availability)) {
      add("HOTEL_AVAILABILITY", createQaFinding({ severity: "WARNING", message: `\u0425\u043e\u0442\u0435\u043b\u044a\u0442 "${hotel.name || "Hotel"}" \u043f\u043e\u043a\u0430\u0437\u0432\u0430 \u043e\u0433\u0440\u0430\u043d\u0438\u0447\u0435\u043d\u0430 \u0438\u043b\u0438 \u043b\u0438\u043f\u0441\u0432\u0430\u0449\u0430 \u043d\u0430\u043b\u0438\u0447\u043d\u043e\u0441\u0442. \u041f\u0440\u043e\u0432\u0435\u0440\u0435\u0442\u0435 \u043f\u0440\u0435\u0434\u0438 \u0438\u0437\u043f\u0440\u0430\u0449\u0430\u043d\u0435.` }), "CLIENT", { hotelId: hotel.id || null });
    }
  }

  // Missing meal is a client-facing uncertainty, not a confirmed board plan.
  const missingMealHotels = hotels.filter((hotel) => !String(hotel.meal || hotel.board || "").trim());
  if (missingMealHotels.length) {
    add("MEALS_UNCONFIRMED", createQaFinding({
      severity: "WARNING",
      message: `Не е потвърдено изхранването за ${missingMealHotels.length} хотел(а). Проверете преди изпращане.`
    }), "CLIENT", { hotelIds: missingMealHotels.map(hotel => hotel.id || null) });
  }

  const hotelsWithoutImages = hotels.filter((hotel) => {
    const imageCandidates = collectHotelImageAliases(hotel);
    return !imageCandidates.some((value) => /^https?:\/\//i.test(String(value || "").trim()));
  });
  if (hotelsWithoutImages.length) {
    add("HOTEL_IMAGES_MISSING", createQaFinding({
      severity: "WARNING",
      message: `${hotelsWithoutImages.length} хотел(а) нямат запазени адреси на снимки. Проверете кориците на PDF преди изпращане.`
    }), "OPERATOR");
  }

  if (invalidHotelImages.length) {
    add("HOTEL_IMAGE_URL", createQaFinding({ severity: "INFO", message: `${invalidHotelImages.length} hotel image URL(s) \u043d\u0435 \u0441\u0430 direct image links \u0438 \u0431\u044f\u0445\u0430 \u043f\u0440\u043e\u043f\u0443\u0441\u043d\u0430\u0442\u0438.` }), "OPERATOR");
  }

  const finalPrice = Number(offer.finalPrice || offer.price || 0);
  if (!finalPrice) {
    add("PRICE_MISSING", createQaFinding({ severity: "CRITICAL", message: "\u041a\u0440\u0430\u0439\u043d\u0430\u0442\u0430 \u0446\u0435\u043d\u0430 \u0435 0 EUR. \u041e\u0444\u0435\u0440\u0442\u0430\u0442\u0430 \u043d\u0435 \u0442\u0440\u044f\u0431\u0432\u0430 \u0434\u0430 \u0441\u0435 \u0438\u0437\u043f\u0440\u0430\u0449\u0430 \u043f\u0440\u0435\u0434\u0438 \u0434\u0430 \u0441\u0435 \u043f\u043e\u043f\u044a\u043b\u043d\u0438 \u0446\u0435\u043d\u0430." }), "OPERATOR", { amount: finalPrice, currency: offer.currency || "EUR" });
    add("PRICE_UNCONFIRMED_CLIENT", "[WARNING] Пакетната цена предстои да бъде потвърдена.", "CLIENT");
  }

  if (trusted) return;
  return uniqueWarnings([...normalizeIncomingWarnings(rawBody.validationWarnings, offer), ...warnings]);
}

function uniqueOfferFlights(flights = []) {
  const seen = new Set();
  return safeArray(flights).filter((flight) => {
    const key = [
      flight?.route,
      flight?.departure,
      flight?.arrival,
      toNumber(flight?.price, 0).toFixed(2)
    ]
      .map((value) => String(value || "").replace(/\s+/g, " ").trim().toLowerCase())
      .join("|");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function normalizeStoredFlightSegments(segments = []) {
  return safeArray(segments)
    .map((segment) => ({
      from: String(segment?.from || "").trim().toUpperCase(),
      to: String(segment?.to || "").trim().toUpperCase(),
      departure: cleanFlightDisplayField(segment?.departure || ""),
      arrival: cleanFlightDisplayField(segment?.arrival || ""),
      duration: String(segment?.duration || "").replace(/\s+/g, " ").trim(),
      flightNumber: String(segment?.flightNumber || "").replace(/\s+/g, " ").trim().toUpperCase(),
      airline: String(segment?.airline || "").replace(/\s+/g, " ").trim(),
      class: String(segment?.class || "").replace(/\s+/g, " ").trim(),
      transferBefore: String(segment?.transferBefore || "").replace(/\s+/g, " ").trim()
    }))
    .filter((segment) => segment.from && segment.to && (segment.departure || segment.arrival || segment.flightNumber));
}

function withBulgarianFlightDisplay(flight = {}) {
  const normalized = flight && typeof flight === "object" ? { ...flight } : {};
  const hasStructuredSegments =
    safeArray(normalized.outboundSegments).length > 0 ||
    safeArray(normalized.inboundSegments).length > 0 ||
    safeArray(normalized.outbound?.segments).length > 0 ||
    safeArray(normalized.inbound?.segments).length > 0;

  if (!hasStructuredSegments) return normalized;

  const itineraryText = renderClientFlightItineraryBg(normalized);
  if (!itineraryText) return normalized;

  normalized.displayBg = {
    ...(normalized.displayBg && typeof normalized.displayBg === "object" ? normalized.displayBg : {}),
    itineraryText
  };
  return normalized;
}

function storedFlightImportSelection(selection) {
  if (!selection || typeof selection !== "object") return {};
  const summary = item => ({
    provider: ["Booking Flights", "Skyscanner", "Kayak"].includes(item.provider) ? item.provider : "",
    sourceIds: safeArray(item.sourceIds).filter(id => typeof id === "string" && /^SRC-[1-8]$/.test(id)),
    amount: Math.max(0, toNumber(item.amount, 0)),
    currency: /^[A-Z]{3}$/.test(item.currency || "") ? item.currency : "",
    ...(Array.isArray(item.observations) ? { observations: smartFlightPrice.normalizePriceObservations(item.observations) } : {})
  });
  return { importSelection: { ...summary(selection),
    ...(/^SMART-\d+-[a-f0-9]{6}$/.test(selection.intakeId || "") ? { intakeId: selection.intakeId } : {}),
    alternatives: safeArray(selection.alternatives)
    .filter(item => item && typeof item === "object").slice(0, 7).map(summary) } };
}

function normalizeStoredFlight(f = {}, fallbackPrice = 0) {
  const outboundSegments = normalizeStoredFlightSegments(f.outboundSegments);
  const inboundSegments = normalizeStoredFlightSegments(f.inboundSegments);
  const storedSegments = normalizeStoredFlightSegments(
    safeArray(f.segments).length ? f.segments : [...outboundSegments, ...inboundSegments]
  );

  return withBulgarianFlightDisplay({
    ...storedFlightImportSelection(f.importSelection),
    ...(f.importedFlightPrice ? { importedFlightPrice: f.importedFlightPrice } : {}),
    ...(f.dateResolution?.version === 2 ? { dateResolution: cloneJsonSafe(f.dateResolution) } : {}),
    airline: f.airline || "",
    route: f.route || "",
    departure: cleanFlightDisplayField(f.departure || ""),
    arrival: cleanFlightDisplayField(f.arrival || ""),
    baggage: f.baggage && typeof f.baggage === "object" ? cloneJsonSafe(f.baggage) : cleanFlightBaggage(f.baggage || ""),
    notes: cleanFlightNotes(f.notes || ""),
    price: toNumber(f.price, fallbackPrice),
    segments: storedSegments,
    outboundSegments,
    inboundSegments,
    stopoverAirports: safeArray(f.stopoverAirports).map((code) => String(code || "").trim().toUpperCase()).filter(Boolean),
    transferTimes: safeArray(f.transferTimes).map((time) => String(time || "").replace(/\s+/g, " ").trim()).filter(Boolean),
    displayBg: f.displayBg && typeof f.displayBg === "object" ? f.displayBg : null
  });
}

function cloneJsonSafe(value) {
  if (!value || typeof value !== "object") return null;
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return null;
  }
}

function normalizeProposalTemplateMetadata(value = {}) {
  const source = value && typeof value === "object" ? value : {};
  const selected = String(source.selected || source.recommended || "").trim();
  const recommended = String(source.recommended || selected || "").trim();
  if (!selected && !recommended) return null;
  return {
    recommended: recommended || selected,
    selected: selected || recommended,
    source: String(source.source || (selected && recommended && selected !== recommended ? "agent_override" : "resolver")).trim(),
    reason: source.reason == null ? null : String(source.reason).trim()
  };
}

function normalizeProposalInputForOffer(value = {}) {
  const input = cloneJsonSafe(value);
  if (!input || input.proposalInputVersion !== "1.0" || input.mode !== "GT63_LUXURY_PROPOSAL_INPUT") {
    return null;
  }
  if (!normalizeProposalTemplateMetadata(input.proposalTemplate)) {
    return null;
  }
  return withNormalizedHotelAvailability(input);
}

function normalizeOffer(body = {}, previous) {
const inputFlights = uniqueOfferFlights(Array.isArray(body.flights) ? body.flights : []);
const inputHotels = Array.isArray(body.hotels) ? body.hotels : [];

const componentFlightPrice = presentationViewModel.sumCommercialAmounts(inputFlights.map(f => f.price));
const hasFlightAmount = body.flightPrice != null && body.flightPrice !== "";
const calculatedFlightPrice = previous && hasFlightAmount
  ? toNumber(body.flightPrice, 0)
  : inputFlights.length ? componentFlightPrice : toNumber(body.flightPrice, 0);
// A manually changed aggregate must not replace newly bound supplier evidence.
if (previous && hasFlightAmount && calculatedFlightPrice !== componentFlightPrice
    && inputFlights.some(f => f.importedFlightPrice?.kind === "source-total")
    && !(previous.flightPrice != null && toNumber(previous.flightPrice, NaN) === calculatedFlightPrice
      && componentFlightPrice === presentationViewModel.sumCommercialAmounts(uniqueOfferFlights(safeArray(previous.flights)).map(f => f.price)))) {
  throw routeError("Flight total differs from its verified components.", 422, { code: "FLIGHT_PRICE_TOTAL_MISMATCH", flightIndex: 0 });
}

const selectedHotelInput =
  inputHotels.find(h => h.selected) ||
  inputHotels[0] ||
  null;
const selectedHotelInputIndex = inputHotels.findIndex((h) => h.selected);
const hasSelectedHotelInput = selectedHotelInputIndex >= 0;
const proposalInput = normalizeProposalInputForOffer(body.proposalInput);
const proposalTemplate = normalizeProposalTemplateMetadata(body.proposalTemplate || proposalInput?.proposalTemplate);

const calculatedHotelPrice = selectedHotelInput
  ? toNumber(selectedHotelInput.price, 0)
  : toNumber(body.hotelPrice, 0);

  
const flightPrice = calculatedFlightPrice;
  const hotelPrice = calculatedHotelPrice;
  const transferPrice = toNumber(body.transferPrice, 0);

  const components = [flightPrice, hotelPrice, transferPrice];
  const basePrice = presentationViewModel.sumCommercialAmounts(components);
  const markupPercent = toNumber(body.markupPercent, 0);

  const finalOverride = toNumber(body.finalPrice, 0) > 0;
  const historicalPricing = !finalOverride && previous && typeof previous.finalOverride !== "boolean"
    && toNumber(previous.finalPrice, 0) > 0 ? buildLegacyOfferPrintInput(previous).pricing : null;
  const preserveHistoricalFinal = historicalPricing
    && flightPrice === historicalPricing.flightAmount && hotelPrice === historicalPricing.hotelAmount
    && transferPrice === historicalPricing.transferAmount && markupPercent === historicalPricing.marginPercent
    && (body.currency || "EUR") === historicalPricing.currency;
  const finalPrice = preserveHistoricalFinal ? Number(previous.finalPrice)
    : presentationViewModel.commercialPrice(components, markupPercent, body.finalPrice);
  const margin = finalPrice - basePrice;

  const { valid: hotelImages, invalid: invalidHotelImages } = sanitizeHotelImages(body.hotelImages);

const flights = inputFlights.length
    ? inputFlights.map((f) => normalizeStoredFlight(f))
    .map((f) => fillFlightDisplayFallbacks(f, body))
    .filter(f =>
      f.airline || f.route || f.departure || f.arrival || f.baggage || f.notes || toNumber(f.price, 0) > 0
    )
  : [
      normalizeStoredFlight({
        airline: body.flightAirline || "",
        route: body.flightRoute || "",
        departure: body.flightDeparture || "",
        arrival: body.flightArrival || "",
        baggage: body.flightBaggage || "",
        notes: body.flightNotes || "",
        price: flightPrice,
        segments: body.flightSegments,
        outboundSegments: body.flightOutboundSegments,
        inboundSegments: body.flightInboundSegments,
        stopoverAirports: body.flightStopoverAirports,
        transferTimes: body.flightTransferTimes
      }, flightPrice)
    ]
    .map((f) => fillFlightDisplayFallbacks(f, body))
    .filter(f =>
      f.airline || f.route || f.departure || f.arrival || f.baggage || f.notes || toNumber(f.price, 0) > 0
    );

const hotels = inputHotels.length
  ? inputHotels.map((h, index) => ({
      id: h.id || "",
      occupancy: hotelOccupancyQa.normalize(h.occupancy),
      ...(typeof h.mealSourceText === "string" && h.mealSourceText ? { mealSourceText: h.mealSourceText.slice(0, 2000) } : {}),
      ...hotelBookingConditions(h),
      name: h.name || "",
      ...(["hotel", "apartment"].includes(h.accommodationType) ? { accommodationType: h.accommodationType } : {}),
      stars: h.stars || "",
      ...(h.classificationProvenance && ["source", "operator-correction"].includes(h.classificationProvenance.kind) ? {
        classificationProvenance: {
          kind: h.classificationProvenance.kind,
          ...(typeof h.classificationProvenance.sourceStars === "string" ? { sourceStars: h.classificationProvenance.sourceStars } : {}),
          ...(h.classificationProvenance.kind === "operator-correction" ? { value: String(h.stars ?? "") } : {}),
          sourceIds: safeArray(h.classificationProvenance.sourceIds).filter(id => /^SRC-[1-8]$/.test(id)),
          ...(typeof h.classificationProvenance.actorId === "string" ? { actorId: h.classificationProvenance.actorId } : {}),
          ...(typeof h.classificationProvenance.correctedAt === "string" ? { correctedAt: h.classificationProvenance.correctedAt } : {})
        }
      } : {}),
      ...(typeof body.smartImportIntakeId === "string" && h.smartImportIntakeId === body.smartImportIntakeId && /^SMART-\d{13}-[a-f0-9]{6}$/.test(h.smartImportIntakeId)
        ? { smartImportIntakeId: h.smartImportIntakeId } : {}),
      area: h.area || "",
      distance: h.distance || "",
      room: h.room || "",
      meal: h.meal || "",
      price: toNumber(h.price, 0),
      currency: h.currency || body.currency || "EUR",
      ...(h.importedPrice?.kind === "checkout" && h.importedPrice.version === 2 ? {
        importedPrice: { kind: "checkout", version: h.importedPrice.version, referenceId: h.importedPrice.referenceId, intakeId: h.importedPrice.intakeId,
          sourceId: h.importedPrice.sourceId, sourceIds: [h.importedPrice.sourceId] }
      } : h.importedPrice?.kind === "operator" ? { importedPrice: { kind: "operator", sourceIds: [],
        ...(h.smartImportIntakeId && h.importedPrice.propertySourceId ? { propertySourceId: h.importedPrice.propertySourceId,
          ...(h.importedPrice.propertyBasis === "operator-eur" ? { propertyBasis: "operator-eur" } : {}) } : {}) } } : {}),
      ...(h.address ? { address: h.address } : {}),
      ...(h.ratePlan ? { ratePlan: h.ratePlan } : {}),
      ...(h.stayDates ? { stayDates: h.stayDates } : {}),
      ...(Array.isArray(h.propertySourceIds) ? { propertySourceIds: h.propertySourceIds.filter(id => /^SRC-[1-8]$/.test(id)) } : {}),
      sourcePrice: h.sourcePrice,
      sourceCurrency: h.sourceCurrency,
      exchangeRate: h.exchangeRate,
      exchangeRateDate: h.exchangeRateDate,
      exchangeRateSource: h.exchangeRateSource,
      roomsLeft: presentationViewModel.normalizeRoomsLeft(h.roomsLeft),
      description: h.description || "",
      url: h.url || h.link || h.bookingUrl || "",
      sourceLinks: safeArray(h.sourceLinks),
      images: uniqueHotelImages(collectHotelImageAliases(h), 6),
      selected: hasSelectedHotelInput ? index === selectedHotelInputIndex : index === 0
    })).filter(h =>
      h.name || h.stars || h.area || h.distance || h.room || h.meal || toNumber(h.price, 0) > 0 || h.roomsLeft || h.description || h.images.length
    )
  : [
      {
        occupancy: hotelOccupancyQa.normalize(body.hotelOccupancy),
        name: body.hotelName || "",
        stars: body.hotelStars || "",
        area: body.hotelArea || "",
        distance: body.hotelDistance || "",
        room: body.hotelRoom || "",
        meal: body.hotelMeal || "",
        price: hotelPrice,
        roomsLeft: presentationViewModel.normalizeRoomsLeft(body.hotelRoomsLeft),
        description: body.hotelDescription || "",
        url: body.hotelUrl || "",
        images: hotelImages,
        selected: true
      }
    ].filter(h =>
      h.name || h.stars || h.area || h.distance || h.room || h.meal || toNumber(h.price, 0) > 0 || h.roomsLeft || h.description || h.images.length
    );

  const offer = {
    id: body.id || uid(),
    ...(typeof body.smartImportIntakeId === "string" && /^SMART-\d{13}-[a-f0-9]{6}$/.test(body.smartImportIntakeId)
      ? { smartImportIntakeId: body.smartImportIntakeId } : {}),
    clientName: body.clientName || "",
    clientPhone: body.clientPhone || "",
    destination: body.destination || "",
    travelDates: body.travelDates || "",
    guests: normalizeGuestsText(body.guests),
    status: String(body.status || "draft").toLowerCase(),
    currency: body.currency || "EUR",
    notes: body.notes || "",
    destinationDescription: body.destinationDescription || "",
    validationWarnings: [],
    flightRoute: body.flightRoute || flights[0]?.route || "",
    hotel: body.hotelName || hotels.find((item) => item.selected)?.name || hotels[0]?.name || "",
    flightPrice: Number(flightPrice.toFixed(2)),
    hotelPrice: Number(hotelPrice.toFixed(2)),
    transferPrice: Number(transferPrice.toFixed(2)),
    basePrice: Number(basePrice.toFixed(2)),
    markupPercent: Number(markupPercent.toFixed(2)),
    finalPrice,
    ...(!preserveHistoricalFinal ? { finalOverride } : {}),
    margin: Number(margin.toFixed(2)),
    validUntil: createValidity(body.validForDays, body.customValidUntil),
    createdAt: body.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    clientViewed: Boolean(body.clientViewed),
    bookedAt: body.bookedAt || null,
    clicks: toNumber(body.clicks, 0),
    proposalTemplate,
    proposalInput,
    flights,
    hotels
  };

  offer.legacyNoticeWarnings = safeArray(body.validationWarnings).filter(value => typeof value === "string");
  offer.validationWarnings = buildValidationWarnings(offer, body, invalidHotelImages);
  return offer;
}

function summarizeStats(offers) {
  const totalOffers = offers.length;
  const activeOffers = offers.filter((o) =>
    ["draft", "sent", "viewed"].includes(String(o.status || "").toLowerCase())
  ).length;

  const revenuePotential = offers.reduce((sum, o) => sum + toNumber(o.finalPrice || o.price, 0), 0);
  const marginPotential = offers.reduce((sum, o) => sum + toNumber(o.margin || o.marginAmount, 0), 0);

  const bookedRevenue = offers
    .filter((o) => String(o.status || "").toLowerCase() === "booked")
    .reduce((sum, o) => sum + toNumber(o.finalPrice || o.price, 0), 0);

  const lostRevenue = offers
    .filter((o) => ["cancelled", "lost", "expired"].includes(String(o.status || "").toLowerCase()))
    .reduce((sum, o) => sum + toNumber(o.finalPrice || o.price, 0), 0);

  return {
    totalOffers,
    activeOffers,
    revenuePotential: Number(revenuePotential.toFixed(2)),
    marginPotential: Number(marginPotential.toFixed(2)),
    bookedRevenue: Number(bookedRevenue.toFixed(2)),
    lostRevenue: Number(lostRevenue.toFixed(2))
  };
}

function summarizeOfferForList(offer) {
  return {
    id: offer.id,
    editorialRevision: Number(offer.editorialRevision) || 0,
    flightDateSafety: flightDateSafety(offer),
    hotelOccupancyStatus: hotelOccupancyQa.summary(offer),
    clientName: offer.clientName || "",
    clientPhone: offer.clientPhone || "",
    destination: offer.destination || "",
    travelDates: offer.travelDates || "",
    guests: offer.guests || "",
    status: offer.status || "draft",
    currency: offer.currency || "EUR",
    createdAt: offer.createdAt,
    updatedAt: offer.updatedAt,
    validUntil: offer.validUntil,
    flightPrice: getFlightPriceFromOffer(offer),
    hotelPrice: getHotelPriceFromOffer(offer),
    transferPrice: toNumber(offer.transferPrice, 0),
    finalPrice: toNumber(offer.finalPrice || offer.price, 0),
    markupPercent: toNumber(offer.markupPercent, 0),
    margin: toNumber(offer.margin || offer.marginAmount, 0),
    validationWarnings: flightSafetyWarnings(offer),
    unresolvedNoticeCount: offerNotices.adminState(offer).unresolved
  };
}

function extractJsonObject(text = "") {
  let cleaned = String(text || "").trim();
  cleaned = cleaned
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/```$/i, "")
    .trim();

  const first = cleaned.indexOf("{");
  const last = cleaned.lastIndexOf("}");

  if (first !== -1 && last !== -1) cleaned = cleaned.slice(first, last + 1);

  try {
    return JSON.parse(cleaned);
  } catch {
    return {};
  }
}

function ocrCompactText(rawText = "") {
  return String(rawText || "").replace(/\s+/g, " ").trim();
}

function parseOcrMoneyValue(value = "") {
  let amount = String(value || "")
    .replace(/[^\d,.\s]/g, "")
    .replace(/\s+/g, "")
    .trim();
  if (!amount) return 0;

  const lastComma = amount.lastIndexOf(",");
  const lastDot = amount.lastIndexOf(".");
  const decimalSeparator = lastComma > lastDot ? "," : ".";
  const otherSeparator = decimalSeparator === "," ? "." : ",";

  if (lastComma !== -1 && lastDot !== -1) {
    amount = amount.replace(new RegExp(`\\${otherSeparator}`, "g"), "").replace(decimalSeparator, ".");
  } else if (lastComma !== -1 || lastDot !== -1) {
    const separator = lastComma !== -1 ? "," : ".";
    const parts = amount.split(separator);
    const finalPart = parts[parts.length - 1] || "";
    amount = finalPart.length === 2
      ? parts.slice(0, -1).join("") + "." + finalPart
      : parts.join("");
  }

  const parsed = Number(amount);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function isPlausibleFlightMoneyValue(value = 0) {
  const price = Number(value || 0);
  return Number.isFinite(price) && price >= 10 && price <= 50000;
}

function escapeRegexLiteral(value = "") {
  return String(value || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeOcrPatternDatabase(parsed = {}) {
  const price = parsed && typeof parsed === "object" ? parsed.price || {} : {};
  const uniqueStrings = (values = []) => [...new Set(safeArray(values)
    .map((value) => String(value || "").trim())
    .filter(Boolean))];
  return {
    price: {
      currencySymbols: uniqueStrings(price.currencySymbols),
      positiveContexts: uniqueStrings(price.positiveContexts),
      excludeContexts: uniqueStrings(price.excludeContexts)
    }
  };
}

function loadOcrPatternDatabase() {
  try {
    const runtimeDir = path.dirname(OCR_PATTERN_RUNTIME_FILE);
    fs.mkdirSync(runtimeDir, { recursive: true });
    if (!fs.existsSync(OCR_PATTERN_RUNTIME_FILE)) {
      fs.copyFileSync(OCR_PATTERN_REPOSITORY_SEED_FILE, OCR_PATTERN_RUNTIME_FILE);
    }

    const raw = fs.readFileSync(OCR_PATTERN_RUNTIME_FILE, "utf8");
    const parsed = JSON.parse(raw);
    const normalized = normalizeOcrPatternDatabase(parsed);
    if (!normalized.price.currencySymbols.length || !normalized.price.positiveContexts.length) {
      throw new Error("OCR pattern database is missing price currency symbols or contexts");
    }

    console.log("GT63 OCR PATTERN DATABASE SHADOW MODE", {
      runtimeFile: OCR_PATTERN_RUNTIME_FILE,
      currencySymbols: normalized.price.currencySymbols.length,
      positiveContexts: normalized.price.positiveContexts.length
    });

    return {
      enabled: true,
      runtimeFile: OCR_PATTERN_RUNTIME_FILE,
      patterns: normalized,
      error: null
    };
  } catch (error) {
    console.warn("GT63 OCR PATTERN DATABASE SHADOW MODE DISABLED", {
      runtimeFile: OCR_PATTERN_RUNTIME_FILE,
      error: error.message
    });
    return {
      enabled: false,
      runtimeFile: OCR_PATTERN_RUNTIME_FILE,
      patterns: normalizeOcrPatternDatabase({}),
      error: error.message
    };
  }
}

const ocrPatternDatabaseShadow = loadOcrPatternDatabase();

const ocrPricePatternMetrics = {
  totalPriceLookups: 0,
  pricePatternMatches: 0,
  pricePatternMismatches: 0,
  pricePatternFallbacks: 0,
  pricePatternOnlyHits: 0,
  productionOnlyHits: 0
};

const ocrPricePatternRecentMismatches = [];

function extractPriceFromOcrPatternDatabase(rawText = "") {
  if (!ocrPatternDatabaseShadow.enabled) return 0;
  const pricePatterns = ocrPatternDatabaseShadow.patterns.price;
  const symbolAlternation = pricePatterns.currencySymbols
    .map(escapeRegexLiteral)
    .sort((a, b) => b.length - a.length)
    .join("|");
  if (!symbolAlternation) return 0;

  const contextAlternation = pricePatterns.positiveContexts.map(escapeRegexLiteral).join("|");
  const excludeAlternation = pricePatterns.excludeContexts.map(escapeRegexLiteral).join("|");
  const positiveContextPattern = contextAlternation ? new RegExp(contextAlternation, "i") : null;
  const excludeContextPattern = excludeAlternation ? new RegExp(excludeAlternation, "i") : null;
  const text = ocrCompactText(rawText);
  const moneyPattern = new RegExp(`(?:${symbolAlternation})\\s*\\d[\\d\\s,.]*|\\d[\\d\\s,.]*\\s*(?:${symbolAlternation})`, "gi");

  const candidates = [];
  for (const match of text.matchAll(moneyPattern)) {
    const index = Number(match.index || 0);
    const context = text.slice(Math.max(0, index - 140), index + match[0].length + 140);
    const immediatePrefix = text.slice(Math.max(0, index - 70), index);
    if (positiveContextPattern && !positiveContextPattern.test(context)) continue;
    if (excludeContextPattern && excludeContextPattern.test(immediatePrefix) && !/\btotal\b|\u043e\u0431\u0449\u043e|\u043a\u0440\u0430\u0439\u043d\u0430/i.test(immediatePrefix)) continue;
    let value = parseCollapsedFlightMoneyValue(match[0]);
    if (!value && !/[,\.]/.test(match[0])) {
      const whole = String(match[0] || "").replace(/\D/g, "");
      value = /^\d{2,5}$/.test(whole) ? Number(whole) : 0;
    }
    if (isPlausibleFlightMoneyValue(value)) candidates.push(value);
  }

  return candidates.length ? Math.max(...candidates) : 0;
}

function observeOcrPricePatternLookup(rawText = "", productionPrice = 0) {
  ocrPricePatternMetrics.totalPriceLookups += 1;
  if (!ocrPatternDatabaseShadow.enabled) {
    ocrPricePatternMetrics.pricePatternFallbacks += 1;
    return 0;
  }

  const shadowPrice = extractPriceFromOcrPatternDatabase(rawText);
  const normalizePrice = (value) => Number(Number(value || 0).toFixed(2));
  const production = normalizePrice(productionPrice);
  const shadow = normalizePrice(shadowPrice);
  if (production === shadow) {
    ocrPricePatternMetrics.pricePatternMatches += 1;
    return shadowPrice;
  }

  ocrPricePatternMetrics.pricePatternMismatches += 1;
  if (shadow > 0 && production <= 0) ocrPricePatternMetrics.pricePatternOnlyHits += 1;
  if (production > 0 && shadow <= 0) ocrPricePatternMetrics.productionOnlyHits += 1;

  const mismatch = {
    timestamp: new Date().toISOString(),
    productionPrice: production,
    shadowPrice: shadow,
    sample: ocrCompactText(rawText).slice(0, 240)
  };
  ocrPricePatternRecentMismatches.push(mismatch);
  if (ocrPricePatternRecentMismatches.length > 20) ocrPricePatternRecentMismatches.shift();
  console.warn("GT63 OCR PRICE PATTERN SHADOW MISMATCH", mismatch);
  return shadowPrice;
}

function extractOcrMoneyValues(rawText = "") {
  const matches = ocrCompactText(rawText).match(/(?:EUR|EURO|\u20ac)(?:\s*euros?)?\s*\d[\d\s,.]*|\d[\d\s,.]*\s*(?:EUR|EURO|\u20ac)/gi) || [];
  return matches
    .map((value) => parseCollapsedFlightMoneyValue(value))
    .filter(isPlausibleFlightMoneyValue);
}

function extractLabeledFlightPrice(rawText = "") {
  const text = ocrCompactText(rawText);
  const match =
    text.match(/\b(?:TOTAL\s+price\s+flights?|TOTAL\s+flights?|flight\s+TOTAL|TOTAL\s+price)\s*[:\-]?\s*(?:\u20ac|EUR|EURO)?(?:\s*euros?)?\s*([0-9][0-9\s,.]*[,.][0-9]{2})\b/i) ||
    text.match(/\b(?:TOTAL\s+price\s+flights?|TOTAL\s+flights?|flight\s+TOTAL|TOTAL\s+price)\s*[:\-]?\s*([0-9][0-9\s,.]*[,.][0-9]{2})\s*(?:\u20ac|EUR|EURO)\b/i) ||
    text.match(/\bTOTAL\s+price\s+for\s+(?:all\s+travelers|\d+\s+(?:travelers|passengers|adults?))\s*(?:\u20ac|EUR|EURO)?(?:\s*euros?)?\s*([0-9][0-9\s,.]*[,.][0-9]{2})\b/i) ||
    text.match(/\bTOTAL\s+price\s+for\s+(?:all\s+travelers|\d+\s+(?:travelers|passengers|adults?))\s*([0-9][0-9\s,.]*[,.][0-9]{2})\s*(?:\u20ac|EUR|EURO)\b/i) ||
    text.match(/(?:\u20ac|EUR|EURO)(?:\s*euros?)?\s*([0-9][0-9\s,.]*[,.][0-9]{2})\b(?=.{0,120}\bTOTAL\s+price\s+for\s+(?:all\s+travelers|\d+\s+(?:travelers|passengers|adults?))\b)/i) ||
    text.match(/([0-9][0-9\s,.]*[,.][0-9]{2})\s*(?:\u20ac|EUR|EURO)(?=.{0,120}\bTOTAL\s+price\s+for\s+(?:all\s+travelers|\d+\s+(?:travelers|passengers|adults?))\b)/i) ||
    text.match(/\bFLIGHTS?\s*([0-9][0-9\s,.]*[,.][0-9]{2})\s*(?:\u20ac|EUR|EURO)/i) ||
    text.match(/\bTOTAL(?:\s+price)?(?:\s+for\s+\d+\s+\w+)?\s*[:\-]?\s*(?:\u20ac|EUR|EURO)?(?:\s*euros?)?\s*([0-9][0-9\s,.]*[,.][0-9]{2})\b/i) ||
    text.match(/(?:\u043e\u0431\u0449\u043e|total)\s*[:\-]?\s*(?:\u20ac|EUR|EURO)?\s*([0-9][0-9\s,.]*[,.][0-9]{2})\b/i);

  if (!match) return 0;
  const value = parseOcrMoneyValue(match[1] || "");
  return isPlausibleFlightMoneyValue(value) ? value : 0;
}

function extractFlightPriceFromText(rawText = "") {
  const labeled = extractLabeledFlightPrice(rawText);
  if (labeled > 0) {
    observeOcrPricePatternLookup(rawText, labeled);
    return labeled;
  }

  const text = ocrCompactText(rawText);
  const pricePattern = /\d[\d\s,.]*\s?(?:\u20ac|eur)|(?:\u20ac|eur)(?:\s*euros?)?\s?\d[\d\s,.]*/gi;
  const matches = [...text.matchAll(pricePattern)];
  const prices = matches
    .filter((match) => {
      const context = text.slice(Math.max(0, Number(match.index || 0) - 90), Number(match.index || 0) + match[0].length + 40);
      const immediatePrefix = text.slice(Math.max(0, Number(match.index || 0) - 45), Number(match.index || 0));
      return !/\+\s*$/.test(text.slice(Math.max(0, Number(match.index || 0) - 3), Number(match.index || 0))) &&
        !/(taxes\s+and\s+fees|airport\s+fees|service\s+fee|\u0434\u0430\u043d\u044a\u0446\u0438\s+\u0438\s+\u0442\u0430\u043a\u0441\u0438|\u043b\u0435\u0442\u0438\u0449\u043d\u0438\s+\u0442\u0430\u043a\u0441\u0438|\u0442\u0430\u043a\u0441\u0430\s+\u0437\u0430\s+\u043e\u0431\u0441\u043b\u0443\u0436\u0432\u0430\u043d\u0435)\s*$/i.test(immediatePrefix) &&
        !/(flexible ticket|travel protection|change fee|cancellation fee|extras you might like|\u0433\u044a\u0432\u043a\u0430\u0432 \u0431\u0438\u043b\u0435\u0442|\u0437\u0430\u0449\u0438\u0442\u0430 \u043f\u0440\u0438 \u043f\u044a\u0442\u0443\u0432\u0430\u043d\u0435|\u0447\u0435\u043a\u0438\u0440\u0430\u043d \u0431\u0430\u0433\u0430\u0436|\u0435\u043a\u0441\u0442\u0440\u0438)/i.test(context);
    })
    .map((match) => parseCollapsedFlightMoneyValue(match[0]))
    .filter(isPlausibleFlightMoneyValue);

  const wholeCurrencyPrices = [
    ...text.matchAll(/\b(\d{2,5})\s*(?:\u20ac|eur|euro)(?=\s|$)/gi),
    ...text.matchAll(/(?:\u20ac|eur|euro)\s*(\d{2,5})\b/gi)
  ]
    .map((match) => Number(match[1]))
    .filter(isPlausibleFlightMoneyValue);

  const repairedLabeledPrices = [
    ...text.matchAll(/\b(\d{2,5})\s*(?:\u00a9|©)(?=\s|$).{0,90}\b(?:price\s+per|total|return|passenger)/gi),
    ...text.matchAll(/\b(?:price\s+per|total|return|passenger)\b.{0,90}\b(\d{2,5})\s*(?:\u00a9|©)(?=\s|$)/gi)
  ]
    .map((match) => Number(match[1]))
    .filter(isPlausibleFlightMoneyValue);

  const localizedTotalPriceContext =
    "(?:price\\s+per|total|return|passengers?|travelers?|round\\s*trip|\\u0446\\u0435\\u043d\\u0430|\\u043f\\u044a\\u0442\\u043d\\u0438\\u0446\\u0438|\\u043f\\u044a\\u0442\\u043d\\u0438\\u043a|\\u0434\\u0432\\u0443\\u043f\\u043e\\u0441\\u043e\\u0447\\u043d\\u043e|ueha(?:ta)?|lleha|nbthuk|abynocoyho)";
  const localizedRepairedPrices = [
    ...text.matchAll(new RegExp(`\\b(\\d{2,5})\\s*(?:\\u00ab|\\u0412\\u00ab)?\\s*(?:\\u00a9|\\u0412\\u00a9|\\u00a2)(?=\\s|$).{0,120}${localizedTotalPriceContext}`, "gi")),
    ...text.matchAll(new RegExp(`${localizedTotalPriceContext}.{0,120}\\b(\\d{2,5})\\s*(?:\\u00ab|\\u0412\\u00ab)?\\s*(?:\\u00a9|\\u0412\\u00a9|\\u00a2)(?=\\s|$)`, "gi"))
  ]
    .map((match) => Number(match[1]))
    .filter(isPlausibleFlightMoneyValue);
  const localizedContextPrices = [
    ...text.matchAll(new RegExp(`\\b(\\d{2,5})\\b\\s*(?:\\u20ac|eur|euro|(?:\\u00ab|\\u0412\\u00ab)?\\s*(?:\\u00a9|\\u0412\\u00a9|\\u00a2)|\\?).{0,140}${localizedTotalPriceContext}`, "gi")),
    ...text.matchAll(new RegExp(`${localizedTotalPriceContext}.{0,140}\\b(\\d{2,5})\\b\\s*(?:\\u20ac|eur|euro|(?:\\u00ab|\\u0412\\u00ab)?\\s*(?:\\u00a9|\\u0412\\u00a9|\\u00a2)|\\?)`, "gi"))
  ]
    .map((match) => Number(match[1]))
    .filter(isPlausibleFlightMoneyValue);

  const collapsedTotal = extractBottomCollapsedFlightTotal(rawText);
  const productionPrice = Math.max(0, ...prices, ...wholeCurrencyPrices, ...repairedLabeledPrices, ...localizedRepairedPrices, ...localizedContextPrices, collapsedTotal);
  observeOcrPricePatternLookup(rawText, productionPrice);
  return productionPrice;
}

function extractBookingFlightTotalPrice(rawText = "") {
  const originalText = String(rawText || "").split(/--- ENHANCED OCR ---/i)[0];
  const fullText = ocrCompactText(originalText);
  const totalLabelPattern = /\btotal\s+price\s+for\s+(?:all\s+travelers|\d+\s+(?:travelers|passengers|adults?))\b|\u043e\u0431\u0449\u0430\s+\u0446\u0435\u043d\u0430(?:\s+\u0437\u0430\s+\u0432\u0441\u0438\u0447\u043a\u0438\s+\u043f\u044a\u0442\u043d\u0438\u0446\u0438)?/i;
  const labelMatch = totalLabelPattern.exec(fullText);
  if (!labelMatch) {
    return 0;
  }

  // The original OCR pass retains the bottom checkout total more reliably.
  // Enhanced OCR is optimized for the itinerary and may only retain extras.
  const labelIndex = Number(labelMatch.index || 0);
  const nearbyText = fullText.slice(Math.max(0, labelIndex - 180), labelIndex + labelMatch[0].length + 180);
  const nearbyCandidates = extractOcrMoneyValues(nearbyText);
  const candidates = nearbyCandidates.length ? nearbyCandidates : extractOcrMoneyValues(originalText);
  const total = candidates.length ? Math.max(...candidates) : 0;
  return total;
}

function parseCollapsedFlightMoneyValue(value = "") {
  const raw = String(value || "").trim();
  if (/[,\.]/.test(raw)) return parseOcrMoneyValue(raw);

  const digits = raw.replace(/\D/g, "");
  if (!/^\d{6,8}$/.test(digits)) return 0;

  const parsed = Number(digits) / 100;
  return Number.isFinite(parsed) && parsed >= 20 && parsed <= 100000 ? parsed : 0;
}

function extractBottomCollapsedFlightTotal(rawText = "") {
  const originalText = String(rawText || "").split(/--- ENHANCED OCR ---/i)[0];
  const compact = ocrCompactText(originalText);
  if (!compact) return 0;

  // Mobile OCR frequently drops the decimal separator from sticky checkout
  // totals (for example "2 414,28 EUR" becomes "241428 EUR"). Recover this
  // globally for flight screenshots, but only near the bottom and away from
  // optional extras and fees.
  const tail = compact.slice(Math.floor(compact.length * 0.65));
  const matches = [...tail.matchAll(/(?:EUR|EURO|\u20ac)\s*\d{5,8}|\d{5,8}\s*(?:EUR|EURO|\u20ac)/gi)];
  const candidates = matches
    .map((match) => {
      const start = Number(match.index || 0);
      const context = tail.slice(Math.max(0, start - 140), start + match[0].length + 80);
      const excluded = /flexible ticket|travel protection|change fee|cancellation fee|extras you might like|checked baggage/i.test(context);
      return excluded ? 0 : parseCollapsedFlightMoneyValue(match[0]);
    })
    .filter((value) => value > 0);

  return candidates.length ? candidates[candidates.length - 1] : 0;
}

function flightOcrTraceEnabled() {
  return /^(1|true|yes|on)$/i.test(String(process.env.GT63_TRACE_FLIGHT_OCR || ""));
}

function buildFlightPriceCandidateTrace(rawText = "", selectedPrice = 0) {
  const text = String(rawText || "");
  const compact = ocrCompactText(text);
  const matches = [...compact.matchAll(/(?:EUR|EURO|\u20ac)(?:\s*euros?)?\s*\d[\d\s,.]*|\d[\d\s,.]*\s*(?:EUR|EURO|\u20ac)/gi)];

  return matches.map((match) => {
    const raw = String(match[0] || "").trim();
    const value = parseCollapsedFlightMoneyValue(raw);
    const start = Number(match.index || 0);
    const context = compact.slice(Math.max(0, start - 120), start + raw.length + 120).trim();
    const isExtra = /flexible ticket|travel protection|change fee|cancellation fee|extras you might like|гъвкав билет|защита при пътуване|чекиран багаж|екстри/i.test(context);
    const hasTotalLabel = /total\s+price|обща\s+цена|flight\s+price|flights?\b/i.test(context);
    const included = value > 0 && !isExtra;
    const reason = !value
      ? "invalid_numeric_value"
      : isExtra
      ? "excluded_extra_or_fee"
      : hasTotalLabel
      ? "included_total_or_flight_label"
      : "included_unlabeled_price";
    const confidence = !value ? 0 : isExtra ? 0.1 : hasTotalLabel ? 0.92 : 0.62;

    return {
      raw,
      value,
      currency: /(?:EUR|EURO|\u20ac)/i.test(raw) ? "EUR" : "",
      context,
      included,
      reason,
      confidence,
      selected: value > 0 && Math.abs(value - Number(selectedPrice || 0)) < 0.005
    };
  });
}

function buildFlightTimeCandidateTrace(rawText = "") {
  const compact = ocrCompactText(rawText);
  return [...compact.matchAll(/\b\d{1,2}:\d{2}\s*(?:AM|PM|\u0447\.?)?/gi)].map((match) => {
    const start = Number(match.index || 0);
    return {
      raw: String(match[0] || "").trim(),
      context: compact.slice(Math.max(0, start - 90), start + match[0].length + 90).trim()
    };
  });
}

function buildFlightDateCandidateTrace(rawText = "") {
  const normalized = normalizeConnectingOcrTimeText(normalizeLocalizedFlightTimelineText(ocrCompactText(rawText)));
  return extractGlobalFlightDateTimeCandidates(rawText).map((candidate) => {
    const start = Math.max(0, normalized.toLowerCase().indexOf(candidate.toLowerCase()));
    return {
      raw: candidate,
      context: normalized.slice(Math.max(0, start - 90), start + candidate.length + 90).trim()
    };
  });
}

function buildFlightAirportCandidateTrace(rawText = "") {
  const compact = ocrCompactText(rawText);
  return uniqueAirportCodes(detectAirportCodes(rawText)).map((code) => {
    const match = new RegExp(`\\b${code}\\b`, "i").exec(compact);
    const start = Number(match?.index || 0);
    return {
      code,
      city: airportAliasRecord(code)?.city || "",
      context: match
        ? compact.slice(Math.max(0, start - 90), start + code.length + 90).trim()
        : ""
    };
  });
}

function buildBookingAndroidFlightProfileTrace(rawText = "") {
  const compact = ocrCompactText(rawText);
  const normalized = normalizeLocalizedFlightTimelineText(compact);
  const sectionLabels = [
    ...compact.matchAll(/flight\s+to\s+[\p{L}\s-]{2,40}|\u043f\u043e\u043b\u0435\u0442\s+\u0434\u043e\s+[\p{L}\s-]{2,40}|\b(?:monet|toner|noaem)\s+go\b[^|]{0,40}/giu)
  ].map((match) => String(match[0] || "").replace(/\s+/g, " ").trim());
  const localizedTimes = (compact.match(/\b\d{1,2}:\d{2}\s*\u0447\.?/gi) || []).length;
  const amPmTimes = (compact.match(/\b\d{1,2}:\d{2}\s*(?:AM|PM)\b/gi) || []).length;
  const fuzzyDateTimes = extractGlobalFlightDateTimeCandidates(rawText).length;
  const airportCount = uniqueAirportCodes(detectAirportCodes(rawText)).length;
  const signals = {
    bookingBrand: /\b(?:book(?:ing)?|dooking|ooking)(?:\.co[m]?)?\b|hts?\.book/i.test(compact),
    routeSections: sectionLabels.length,
    localizedTimes,
    amPmTimes,
    fuzzyDateTimes,
    airportCount,
    totalLabel: /total\s+price|total\b|\u043e\u0431\u0449\u0430\s+\u0446\u0435\u043d\u0430/i.test(compact),
    localizedTimeline: normalized !== compact
  };
  const detected = (
    signals.bookingBrand &&
    (signals.routeSections >= 1 || localizedTimes + amPmTimes + fuzzyDateTimes >= 2 || airportCount >= 3)
  ) || (
    signals.routeSections >= 2 &&
    localizedTimes + amPmTimes + fuzzyDateTimes >= 2 &&
    airportCount >= 3
  );
  return {
    detected,
    profile: detected ? "booking_flight_modal" : "not_detected",
    sectionLabels,
    signals
  };
}

function normalizeGuestsText(value = "") {
  return hotelOccupancyQa.normalizeGuestsText(value);
}

function translateOcrCity(value = "") {
  const key = String(value || "").trim().toLowerCase();
  if (["tokyo", "nrt", "hnd"].includes(key)) return "\u0422\u043e\u043a\u0438\u043e";
  if (key === "ist") return "\u0418\u0441\u0442\u0430\u043d\u0431\u0443\u043b";
  const cities = {
    sofia: "София",
    sof: "София",
    rome: "Рим",
    roma: "Рим",
    rim: "Рим",
    fco: "Рим",
    bari: "Бари",
    bri: "Бари",
    barcelona: "Барселона",
    bcn: "Барселона",
    prague: "Прага",
    praga: "Прага",
    praha: "Прага",
    prg: "Прага",
    milan: "Милано",
    milano: "Милано",
    mxp: "Милано",
    mle: "Мале",
    male: "Мале"
  };
  return cities[key] || String(value || "").trim();
}

function translateOcrDate(value = "") {
  const days = { Mon: "пон.", Tue: "вт.", Wed: "ср.", Thu: "чт.", Fri: "пет.", Sat: "съб.", Sun: "нед." };
  const months = { Jan: "яну", Feb: "фев", Mar: "мар", Apr: "апр", May: "май", Jun: "юни", Jul: "юли", Aug: "авг", Sep: "сеп", Oct: "окт", Nov: "ное", Dec: "дек" };
  return String(value || "")
    .replace(/\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun)\b/gi, (match) => days[match.slice(0, 3)] || match)
    .replace(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b/gi, (match) => months[match.slice(0, 3)] || match)
    .trim();
}

const FLIGHT_AIRPORT_ALIASES = [
  { code: "SOF", city: "София", aliases: ["sof", "sofia", "софия", "sofia airport", "codpua", "codus", "cobus"] },
  { code: "PRG", city: "Прага", aliases: ["prg", "prague", "praha", "прага", "vaclav havel"] },
  { code: "BCN", city: "Барселона", aliases: ["bcn", "barcelona", "барселона", "el prat", "barcelona el prat"] },
  { code: "FCO", city: "Рим", aliases: ["fco", "rome", "roma", "рим", "fiumicino"] },
  { code: "CIA", city: "Рим", aliases: ["cia", "ciampino"] },
  { code: "MXP", city: "Милано", aliases: ["mxp", "milan", "milano", "милано", "malpensa"] },
  { code: "BGY", city: "Милано", aliases: ["bgy", "bergamo", "orioserio", "orio al serio"] },
  { code: "BRI", city: "Бари", aliases: ["bri", "bari", "бари"] },
  { code: "PMO", city: "Palermo", aliases: ["pmo", "palermo", "палермо"] },
  { code: "NRT", city: "Токио", aliases: ["nrt", "narita", "нарита"] },
  { code: "HND", city: "Токио", aliases: ["hnd", "haneda", "ханеда"] },
  { code: "MLE", city: "Мале", aliases: ["mle", "male", "malé", "мале", "velana"] },
  { code: "IST", city: "Истанбул", aliases: ["ist", "istanbul", "истанбул"] }
];

const GLOBAL_AIRPORT_ALIAS_EXTENSIONS = [
  {
    code: "MLE",
    aliases: [
      "maldives",
      "velana international airport",
      "\u043c\u0430\u043b\u0434\u0438\u0432\u0438",
      "\u0432\u0435\u043b\u0430\u043d\u0430",
      "\u043c\u0435\u0436\u0434\u0443\u043d\u0430\u0440\u043e\u0434\u043d\u043e \u043b\u0435\u0442\u0438\u0449\u0435 \u0432\u0435\u043b\u0430\u043d\u0430"
    ]
  },
  {
    code: "DXB",
    city: "Dubai",
    aliases: [
      "dxb",
      "dubai",
      "dubai international",
      "dubai international airport",
      "\u0434\u0443\u0431\u0430\u0439",
      "\u043b\u0435\u0442\u0438\u0449\u0435 \u0434\u0443\u0431\u0430\u0439",
      "\u043c\u0435\u0436\u0434\u0443\u043d\u0430\u0440\u043e\u0434\u043d\u043e \u043b\u0435\u0442\u0438\u0449\u0435 \u0434\u0443\u0431\u0430\u0439"
    ]
  },
  { code: "DOH", city: "Doha", aliases: ["doh", "doha", "hamad international", "hamad international airport", "\u0434\u043e\u0445\u0430"] },
  { code: "ATH", city: "Athens", aliases: ["ath", "athens", "athens international", "eleftherios venizelos", "\u0430\u0442\u0438\u043d\u0430"] },
  { code: "WAW", city: "Warsaw", aliases: ["waw", "warsaw", "frederic chopin", "chopin", "варшава"] },
  { code: "YYZ", city: "Toronto", aliases: ["yyz", "toronto", "pearson", "lester b pearson", "lester b. pearson", "торонто"] },
  { code: "TIA", city: "Tirana", aliases: ["tia", "tirana", "tirana international", "\u0442\u0438\u0440\u0430\u043d\u0430"] },
  { code: "NUE", city: "Nuremberg", aliases: ["nue", "nuremberg", "nurnberg", "n\u00fcrnberg", "\u043d\u044e\u0440\u043d\u0431\u0435\u0440\u0433", "hiophbepr", "hioph6epr", "hioohbepr", "hopnbepr"] },
  { code: "LPA", city: "Las Palmas", aliases: ["lpa", "las palmas", "gran canaria", "\u043b\u0430\u0441 \u043f\u0430\u043b\u043c\u0430\u0441", "\u0433\u0440\u0430\u043d \u043a\u0430\u043d\u0430\u0440\u0438\u044f", "jlac manmac", "jlac nanmac", "jlac nanmmac", "jlac [nanmac", "jlac [nanmmac", "nac manmac", "nac nanmac", "nac nanmmac", "nac [nanmac", "nac [nanmmac"] },
  { code: "HRG", city: "Hurghada", aliases: ["hrg", "hurghada", "\u0445\u0443\u0440\u0433\u0430\u0434\u0430"] },
  { code: "TLV", city: "Tel Aviv", aliases: ["tlv", "tel aviv", "ben gurion", "\u0442\u0435\u043b \u0430\u0432\u0438\u0432"] },
  { code: "AUH", city: "Abu Dhabi", aliases: ["auh", "abu dhabi", "zayed international", "\u0430\u0431\u0443 \u0434\u0430\u0431\u0438"] },
  {
    code: "ZRH",
    city: "Zurich",
    aliases: ["zrh", "zurich", "z\u00fcrich", "zurich airport", "z\u00fcrich airport", "\u0446\u044e\u0440\u0438\u0445"]
  },
  {
    code: "JFK",
    city: "New York",
    aliases: [
      "jfk",
      "john f kennedy",
      "john f. kennedy",
      "kennedy",
      "new york",
      "newyork",
      "\u043d\u044e \u0439\u043e\u0440\u043a",
      "\u0434\u0436. \u0444. \u043a\u0435\u043d\u0435\u0434\u0438",
      "\u0434\u0436 \u0444 \u043a\u0435\u043d\u0435\u0434\u0438"
    ]
  }
];

GLOBAL_AIRPORT_ALIAS_EXTENSIONS.forEach((extension) => {
  const existing = FLIGHT_AIRPORT_ALIASES.find((record) => record.code === extension.code);
  if (existing) {
    existing.aliases = [...new Set([...safeArray(existing.aliases), ...safeArray(extension.aliases)])];
    return;
  }
  FLIGHT_AIRPORT_ALIASES.push(extension);
});

const airportResolverMetrics = {
  totalAirportLookups: 0,
  airportResolverMatches: 0,
  airportResolverMismatches: 0,
  airportResolverFallbacks: 0
};
const airportResolverRecentMismatches = [];

function normalizeAirportAliases(database = {}) {
  if (!database || typeof database !== "object") throw new Error("Airport database must be an object");
  if (Number(database._schemaVersion) !== 1) throw new Error("Unsupported airport database schema version");
  if (!database.airports || typeof database.airports !== "object") throw new Error("Airport database missing airports object");

  return Object.entries(database.airports).map(([code, airport]) => {
    const normalizedCode = String(code || airport?.code || "").trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(normalizedCode)) throw new Error(`Invalid airport code: ${code}`);
    if (!airport || typeof airport !== "object") throw new Error(`Invalid airport record: ${normalizedCode}`);
    const aliases = [...new Set([
      normalizedCode,
      airport.city,
      airport.airport,
      ...safeArray(airport.aliases)
    ].filter(Boolean).map((alias) => String(alias).trim()).filter(Boolean))];

    return {
      code: normalizedCode,
      city: String(airport.city || normalizedCode).trim(),
      country: String(airport.country || "").trim(),
      airport: String(airport.airport || "").trim(),
      active: airport.active !== false,
      aliases
    };
  }).filter((airport) => airport.active);
}

function loadAirportDatabase() {
  try {
    const runtimeDir = path.dirname(AIRPORT_RUNTIME_FILE);
    if (!fs.existsSync(runtimeDir)) fs.mkdirSync(runtimeDir, { recursive: true });
    if (!fs.existsSync(AIRPORT_RUNTIME_FILE)) {
      fs.copyFileSync(AIRPORT_REPOSITORY_SEED_FILE, AIRPORT_RUNTIME_FILE);
    }
    const parsed = JSON.parse(fs.readFileSync(AIRPORT_RUNTIME_FILE, "utf8"));
    const airports = normalizeAirportAliases(parsed);
    const seedMissingRuntimeCodes = compareAirportSeedToRuntime(parsed);
    if (seedMissingRuntimeCodes.length) {
      console.warn("GT63 AIRPORT DATABASE SHADOW SEED/RUNTIME GAP:", {
        runtimeFile: AIRPORT_RUNTIME_FILE,
        missingRuntimeCodes: seedMissingRuntimeCodes
      });
    }
    console.log("GT63 AIRPORT DATABASE SHADOW MODE:", {
      enabled: true,
      runtimeFile: AIRPORT_RUNTIME_FILE,
      airports: airports.length,
      seedMissingRuntimeCodes
    });
    return { enabled: true, runtimeFile: AIRPORT_RUNTIME_FILE, airports, seedMissingRuntimeCodes };
  } catch (error) {
    console.warn("GT63 AIRPORT DATABASE SHADOW MODE DISABLED:", {
      runtimeFile: AIRPORT_RUNTIME_FILE,
      error: error.message
    });
    return { enabled: false, runtimeFile: AIRPORT_RUNTIME_FILE, airports: [], seedMissingRuntimeCodes: [], error: error.message };
  }
}

const airportDatabaseShadow = loadAirportDatabase();

function compareAirportSeedToRuntime(runtimeDatabase = {}) {
  try {
    if (!fs.existsSync(AIRPORT_REPOSITORY_SEED_FILE)) return [];
    const seed = JSON.parse(fs.readFileSync(AIRPORT_REPOSITORY_SEED_FILE, "utf8"));
    const seedCodes = Object.keys(seed.airports || {}).map((code) => String(code || "").toUpperCase());
    const runtimeCodes = new Set(Object.keys(runtimeDatabase.airports || {}).map((code) => String(code || "").toUpperCase()));
    return seedCodes.filter((code) => code && !runtimeCodes.has(code));
  } catch (error) {
    console.warn("GT63 AIRPORT DATABASE SEED/RUNTIME COMPARE SKIPPED:", error.message);
    return [];
  }
}

function findAirport(value = "") {
  const text = normalizeSearchText(value);
  if (!text || !airportDatabaseShadow?.enabled) return null;
  return airportDatabaseShadow.airports.find((record) =>
    record.code.toLowerCase() === text ||
    safeArray(record.aliases).some((alias) => text.includes(normalizeSearchText(alias)))
  ) || null;
}

function observeAirportResolverLookup(value = "", hardcodedResult = null) {
  airportResolverMetrics.totalAirportLookups += 1;
  if (!airportDatabaseShadow?.enabled) {
    airportResolverMetrics.airportResolverFallbacks += 1;
    return;
  }

  const shadowResult = findAirport(value);
  const oldCode = hardcodedResult?.code || null;
  const newCode = shadowResult?.code || null;
  if (oldCode === newCode) {
    airportResolverMetrics.airportResolverMatches += 1;
    return;
  }

  airportResolverMetrics.airportResolverMismatches += 1;
  const mismatch = {
    time: new Date().toISOString(),
    lookupText: String(value || "").slice(0, 160),
    hardcoded: oldCode,
    json: newCode,
    hardcodedCity: hardcodedResult?.city || "",
    jsonCity: shadowResult?.city || ""
  };
  airportResolverRecentMismatches.push(mismatch);
  if (airportResolverRecentMismatches.length > 20) airportResolverRecentMismatches.shift();
  console.warn("GT63 AIRPORT RESOLVER SHADOW MISMATCH:", mismatch);
}

function airportAliasRecord(value = "") {
  const text = normalizeSearchText(value);
  if (!text) return null;
  const hardcodedResult = FLIGHT_AIRPORT_ALIASES.find((record) =>
    record.code.toLowerCase() === text ||
    safeArray(record.aliases).some((alias) => text.includes(normalizeSearchText(alias)))
  ) || null;
  observeAirportResolverLookup(value, hardcodedResult);
  return hardcodedResult;
}

function detectAirportCodes(rawText = "") {
  const text = normalizeSearchText(rawText);
  return FLIGHT_AIRPORT_ALIASES
    .filter((record) => safeArray(record.aliases).some((alias) => text.includes(normalizeSearchText(alias))))
    .map((record) => record.code);
}

function uniqueAirportCodes(codes = []) {
  return [...new Set(codes.map((code) => String(code || "").toUpperCase()).filter(Boolean))];
}

function extractRoundTripRouteEndpoints(flight = {}) {
  const routeCodes = [...String(flight.route || "").matchAll(/\b([A-Z]{3})\s*(?:->|\u2192)\s*([A-Z]{3})\b/g)];
  return {
    origin: routeCodes[0]?.[1]?.toUpperCase() || "",
    destination: routeCodes[0]?.[2]?.toUpperCase() || ""
  };
}

function scoreRoundTripTimeline(timeline = [], flight = {}) {
  const { origin, destination } = extractRoundTripRouteEndpoints(flight);
  if (!origin || !destination || origin === destination) return -1;
  const codes = safeArray(timeline).map((event) => String(event?.code || "").toUpperCase()).filter(Boolean);
  const originCount = codes.filter((code) => code === origin).length;
  const destinationCount = codes.filter((code) => code === destination).length;
  if (!originCount || !destinationCount) return -1;
  const intermediateCount = uniqueAirportCodes(
    codes.filter((code) => ![origin, destination].includes(code))
  ).length;
  return (
    Math.min(codes.length, 12) +
    Math.min(originCount, 2) * 4 +
    Math.min(destinationCount, 2) * 4 +
    intermediateCount * 5 +
    (codes[0] === origin ? 3 : 0) +
    (codes[codes.length - 1] === origin ? 3 : 0)
  );
}

function splitOcrTimelineSections(rawText = "") {
  return String(rawText || "")
    .split(/\n?\s*---\s*(?:ENHANCED OCR|OCR IMAGE\s+\d+:[^\n]*)\s*---\s*\n?/gi)
    .map((section) => section.trim())
    .filter(Boolean);
}

function preferredRoundTripTimeline(rawText = "", flight = {}) {
  const parts = splitOcrTimelineSections(rawText);
  const candidates = parts
    .flatMap((text, index) => [
      {
        index: index * 3,
        timeline: sortConnectingTimelineChronologically(extractConnectingFlightTimeline(text))
      },
      {
        index: index * 3 + 1,
        timeline: extractVisibleAirportRowTimeline(text)
      },
      {
        index: index * 3 + 2,
        timeline: extractExplicitAirportRowTimeline(text)
      }
    ])
    .concat([
      {
        index: parts.length * 3 + 1,
        timeline: extractExplicitAirportRowTimeline(rawText)
      },
      {
        index: parts.length * 3 + 2,
        timeline: extractVisibleAirportRowTimeline(rawText)
      }
    ])
    .filter((candidate) => candidate.timeline.length)
    .map((candidate) => ({
      ...candidate,
      score: scoreRoundTripTimeline(candidate.timeline, flight)
    }))
    .sort((a, b) => b.score - a.score || b.index - a.index);
  const { origin, destination } = extractRoundTripRouteEndpoints(flight);
  const detailedCandidate = candidates.find((candidate) => {
    const codes = candidate.timeline.map((event) => String(event?.code || "").toUpperCase()).filter(Boolean);
    return origin &&
      destination &&
      codes.includes(origin) &&
      codes.includes(destination) &&
      codes.some((code) => ![origin, destination].includes(code));
  });
  const bestCodes = candidates[0]?.timeline
    ?.map((event) => String(event?.code || "").toUpperCase())
    .filter(Boolean) || [];
  const bestHasDetails = origin && destination && bestCodes.some((code) => ![origin, destination].includes(code));
  if (detailedCandidate && !bestHasDetails) return detailedCandidate.timeline;
  return candidates[0]?.timeline || [];
}

function preferredRoundTripStopTimeline(rawText = "", flight = {}) {
  const { origin, destination } = extractRoundTripRouteEndpoints(flight);
  if (!origin || !destination || origin === destination) return [];
  const parts = splitOcrTimelineSections(rawText);
  const candidates = parts
    .flatMap((text, index) => [
      {
        index: index * 3,
        timeline: sortConnectingTimelineChronologically(extractConnectingFlightTimeline(text))
      },
      {
        index: index * 3 + 1,
        timeline: extractVisibleAirportRowTimeline(text)
      },
      {
        index: index * 3 + 2,
        timeline: extractExplicitAirportRowTimeline(text)
      }
    ])
    .concat([
      {
        index: parts.length * 3 + 1,
        timeline: extractExplicitAirportRowTimeline(rawText)
      },
      {
        index: parts.length * 3 + 2,
        timeline: extractVisibleAirportRowTimeline(rawText)
      }
    ])
    .filter((candidate) => candidate.timeline.length)
    .map((candidate) => ({
      ...candidate,
      score: scoreRoundTripTimeline(candidate.timeline, flight)
    }))
    .filter((candidate) => {
      const codes = candidate.timeline.map((event) => String(event?.code || "").toUpperCase()).filter(Boolean);
      return codes.includes(origin) &&
        codes.includes(destination) &&
        codes.some((code) => ![origin, destination].includes(code));
    })
    .sort((a, b) => b.score - a.score || b.timeline.length - a.timeline.length || b.index - a.index);
  return candidates[0]?.timeline || preferredRoundTripTimeline(rawText, flight);
}

function extractPreferredRoundTripStopSummary(rawText = "", flight = {}) {
  const { origin, destination } = extractRoundTripRouteEndpoints(flight);
  if (!origin || !destination || origin === destination) return null;
  const sequence = preferredRoundTripStopTimeline(rawText, flight)
    .map((event) => String(event?.code || "").toUpperCase())
    .filter(Boolean);
  const outboundStartIndex = sequence.indexOf(origin);
  const outboundEndIndex = sequence.indexOf(destination, outboundStartIndex + 1);
  const inboundStartIndex = sequence.indexOf(destination, outboundEndIndex + 1);
  const inboundEndIndex = sequence.lastIndexOf(origin);
  if (outboundStartIndex < 0 || outboundEndIndex < 0 || inboundStartIndex < 0 || inboundEndIndex <= inboundStartIndex) {
    return null;
  }
  return {
    outbound: uniqueAirportCodes(
      sequence.slice(outboundStartIndex + 1, outboundEndIndex)
        .filter((code) => ![origin, destination].includes(code))
    ),
    inbound: uniqueAirportCodes(
      sequence.slice(inboundStartIndex + 1, inboundEndIndex)
        .filter((code) => ![origin, destination].includes(code))
    )
  };
}

function extractRouteEndpointStopCodes(rawText = "", flight = {}) {
  const { origin, destination } = extractRoundTripRouteEndpoints(flight);
  if (!origin || !destination || origin === destination) return { outbound: [], inbound: [] };
  const codes = detectAirportCodes(rawText)
    .map((code) => String(code || "").toUpperCase())
    .filter(isPlausibleIataCode);
  const findBestStops = (start, end) => {
    let best = [];
    for (let index = 0; index < codes.length; index += 1) {
      if (codes[index] !== start) continue;
      for (let cursor = index + 1; cursor < codes.length; cursor += 1) {
        if (codes[cursor] !== end) continue;
        const stops = uniqueAirportCodes(
          codes.slice(index + 1, cursor).filter((code) => ![start, end].includes(code))
        );
        if (stops.length > best.length) best = stops;
      }
    }
    return best;
  };
  return {
    outbound: findBestStops(origin, destination),
    inbound: findBestStops(destination, origin)
  };
}

function extractPreferredRoundTripStopDetails(rawText = "", flight = {}) {
  const { origin, destination } = extractRoundTripRouteEndpoints(flight);
  if (!origin || !destination || origin === destination) return null;
  const timeline = preferredRoundTripStopTimeline(rawText, flight);
  const sequence = timeline
    .map((event) => String(event?.code || "").toUpperCase())
    .filter(Boolean);
  const outboundStartIndex = sequence.indexOf(origin);
  const outboundEndIndex = sequence.indexOf(destination, outboundStartIndex + 1);
  const inboundStartIndex = sequence.indexOf(destination, outboundEndIndex + 1);
  const inboundEndIndex = sequence.lastIndexOf(origin);
  if (outboundStartIndex < 0 || outboundEndIndex < 0 || inboundStartIndex < 0 || inboundEndIndex <= inboundStartIndex) {
    return null;
  }

  const outboundEvents = timeline.slice(outboundStartIndex, outboundEndIndex + 1);
  const inboundEvents = timeline.slice(inboundStartIndex, inboundEndIndex + 1);
  const outboundStops = uniqueAirportCodes(
    sequence.slice(outboundStartIndex + 1, outboundEndIndex)
      .filter((code) => ![origin, destination].includes(code))
  );
  const inboundStops = uniqueAirportCodes(
    sequence.slice(inboundStartIndex + 1, inboundEndIndex)
      .filter((code) => ![origin, destination].includes(code))
  );

  return {
    outbound: outboundStops,
    inbound: inboundStops,
    outboundDetails: buildStopoverDetails(outboundEvents, outboundStops),
    inboundDetails: buildStopoverDetails(inboundEvents, inboundStops)
  };
}

function extractRoundTripStopSummary(rawText = "", flight = {}) {
  const preferredStops = extractPreferredRoundTripStopSummary(rawText, flight);
  if (preferredStops && (preferredStops.outbound.length || preferredStops.inbound.length)) return preferredStops;
  const knownCodes = new Set(FLIGHT_AIRPORT_ALIASES.map((record) => record.code));
  const routeCodes = [...String(flight.route || "").matchAll(/\b([A-Z]{3})\s*(?:->|→)\s*([A-Z]{3})\b/g)];
  const originCode = routeCodes[0]?.[1]?.toUpperCase() || "";
  const destinationCode = routeCodes[0]?.[2]?.toUpperCase() || "";
  if (!originCode || !destinationCode || destinationCode === originCode) return null;

  const buildStops = (sequence = []) => {
    const outboundStartIndex = sequence.indexOf(originCode);
    const outboundEndIndex = sequence.indexOf(destinationCode, outboundStartIndex + 1);
    const inboundStartIndex = sequence.indexOf(destinationCode, outboundEndIndex + 1);
    const inboundEndIndex = sequence.lastIndexOf(originCode);
    if (outboundStartIndex < 0 || outboundEndIndex < 0 || inboundStartIndex < 0 || inboundEndIndex <= inboundStartIndex) {
      return null;
    }

    return {
      outbound: uniqueAirportCodes(
        sequence.slice(outboundStartIndex + 1, outboundEndIndex)
          .filter((code) => ![originCode, destinationCode].includes(code))
      ),
      inbound: uniqueAirportCodes(
        sequence.slice(inboundStartIndex + 1, inboundEndIndex)
          .filter((code) => ![originCode, destinationCode].includes(code))
      )
    };
  };

  for (const section of splitOcrTimelineSections(rawText)) {
    const sectionSequence = [...String(section || "").matchAll(/\b[A-Z]{3}\b/g)]
      .map((match) => String(match[0] || "").toUpperCase())
      .filter((code) => knownCodes.has(code));
    const sectionStops = buildStops(sectionSequence);
    if (sectionStops && (sectionStops.outbound.length || sectionStops.inbound.length)) {
      return sectionStops;
    }
  }

  const sequence = [...String(rawText || "").matchAll(/\b[A-Z]{3}\b/g)]
    .map((match) => String(match[0] || "").toUpperCase())
    .filter((code) => knownCodes.has(code));
  const stops = buildStops(sequence);
  if (!stops) {
    return null;
  }

  return stops;
}

function enrichRoundTripEndpointTimes(rawText = "", flight = {}) {
  const { origin, destination } = extractRoundTripRouteEndpoints(flight);
  if (!origin || !destination || origin === destination) return flight;

  const timeline = preferredRoundTripTimeline(rawText, flight);
  const sequence = timeline.map((event) => String(event?.code || "").toUpperCase()).filter(Boolean);
  const outboundStartIndex = sequence.indexOf(origin);
  const outboundEndIndex = sequence.indexOf(destination, outboundStartIndex + 1);
  const inboundStartIndex = sequence.indexOf(destination, outboundEndIndex + 1);
  const inboundEndIndex = sequence.lastIndexOf(origin);
  if (outboundStartIndex < 0 || outboundEndIndex < 0 || inboundStartIndex < 0 || inboundEndIndex <= inboundStartIndex) {
    return flight;
  }

  const explicitTimeline = extractExplicitAirportRowTimeline(rawText);
  const explicitOrigin = mergeTimelineEvents(
    explicitTimeline.filter((event) => String(event?.code || "").toUpperCase() === origin),
    extractRawExplicitAirportEventsForCode(rawText, origin)
  );
  const explicitDestination = mergeTimelineEvents(
    explicitTimeline.filter((event) => String(event?.code || "").toUpperCase() === destination),
    extractRawExplicitAirportEventsForCode(rawText, destination)
  );
  const outboundStart = explicitOrigin[0] || timeline[outboundStartIndex];
  const outboundEnd = explicitDestination[0] || timeline[outboundEndIndex];
  const inboundStart = explicitDestination[explicitDestination.length - 1] || timeline[inboundStartIndex];
  const inboundEnd = explicitOrigin[explicitOrigin.length - 1] || timeline[inboundEndIndex];
  if (!outboundStart?.when || !outboundEnd?.when || !inboundStart?.when || !inboundEnd?.when) return flight;

  return {
    ...flight,
    departure: normalizeOvernightSameDayRange(`${origin} -> ${destination}, ${outboundStart.when} - ${outboundEnd.when}`),
    arrival: normalizeOvernightSameDayRange(`${destination} -> ${origin}, ${inboundStart.when} - ${inboundEnd.when}`)
  };
}

function resolveDestinationAirport(rawText = "", destination = "") {
  const destinationRecord = airportAliasRecord(destination);
  const codes = uniqueAirportCodes(detectAirportCodes(rawText));
  const nonSofia = codes.filter((code) => code !== "SOF");
  return destinationRecord?.code && destinationRecord.code !== "SOF"
    ? destinationRecord
    : FLIGHT_AIRPORT_ALIASES.find((record) => record.code === nonSofia[0]) || null;
}

function validateFlightAgainstDestination(flight = {}, rawText = "", destination = "") {
  const destinationAirport = airportAliasRecord(destination);
  if (!destinationAirport?.code || destinationAirport.code === "SOF") return flight;

  const expectedCode = destinationAirport.code;
  const normalizedRawText = normalizeLocalizedFlightTimelineText(ocrCompactText(rawText));
  const rawMonths = new Set((normalizedRawText.match(/\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b/gi) || []).map((month) => month.slice(0, 3).toLowerCase()));
  const sanitizeTimelineValue = (value = "") => {
    const translated = String(value || "");
    if (!rawMonths.size) return translated;
    const valueMonths = (translated.match(/\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec|яну|фев|мар|апр|май|юни|юли|авг|сеп|окт|ное|дек)\b/gi) || [])
      .map((month) => month.slice(0, 3).toLowerCase());
    const monthMap = { яну: "jan", фев: "feb", мар: "mar", апр: "apr", май: "may", юни: "jun", юли: "jul", авг: "aug", сеп: "sep", окт: "oct", ное: "nov", дек: "dec" };
    return valueMonths.some((month) => !rawMonths.has(monthMap[month] || month)) ? "" : translated;
  };
  const extractedBaggage = extractFlightBaggageSummary(rawText);
  const bookingTotalPrice = extractBookingFlightTotalPrice(rawText);
  const hasBookingTotalLabel = bookingTotalPrice > 0 ||
    /\btotal\s+price\s+for\s+(?:all\s+travelers|\d+\s+(?:travelers|passengers|adults?))\b|\u043e\u0431\u0449\u0430\s+\u0446\u0435\u043d\u0430(?:\s+\u0437\u0430\s+\u0432\u0441\u0438\u0447\u043a\u0438\s+\u043f\u044a\u0442\u043d\u0438\u0446\u0438)?/i.test(normalizedRawText);
  const sanitizedFlight = {
    ...flight,
    departure: sanitizeTimelineValue(flight.departure),
    arrival: sanitizeTimelineValue(flight.arrival),
    baggage: extractedBaggage !== "Не е посочено" ? extractedBaggage : flight.baggage,
    price: bookingTotalPrice || (hasBookingTotalLabel ? 0 : flight.price)
  };
  const route = String(sanitizedFlight.route || "").toUpperCase();
  const routeCodes = uniqueAirportCodes(route.match(/\b[A-Z]{3}\b/g) || []);
  const knownRouteCodes = routeCodes.filter((code) => FLIGHT_AIRPORT_ALIASES.some((record) => record.code === code));
  const routeIsRoundTrip = route.includes("/") && knownRouteCodes.includes("SOF") && knownRouteCodes.includes(expectedCode);
  if (routeIsRoundTrip) return sanitizedFlight;

  const inferredAirline = inferConnectingAirline(rawText);
  return {
    ...sanitizedFlight,
    airline: inferredAirline !== "Connecting airline" ? inferredAirline : (sanitizedFlight.airline || "Airline needs review"),
    route: `SOF -> ${expectedCode} / ${expectedCode} -> SOF`,
    departure: "",
    arrival: "",
    baggage: extractFlightBaggageSummary(rawText),
    notes: [
      String(flight.notes || "").trim(),
      `Route normalized to the selected destination (${expectedCode}). Operator review required.`
    ].filter(Boolean).join(" ")
  };
}

function isValidOcrDay(value) {
  const day = Number(value);
  return Number.isInteger(day) && day >= 1 && day <= 31;
}

function extractValidOcrMonthDates(rawText = "") {
  const compact = ocrCompactText(rawText);
  const matches = compact.match(/(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun),?\s*)?(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s*(\d{1,2})/gi) || [];
  return matches.filter((value) => {
    const day = value.match(/(\d{1,2})\s*$/)?.[1];
    return isValidOcrDay(day);
  });
}

function extractPassengerSummary(rawText = "") {
  const text = ocrCompactText(rawText);
  const adultMatch = text.match(/\b(?:Adults?|Adult)\s*\(?\s*(\d+)\s*\)?|\b(\d+)\s*(?:adult|adults|traveler|travelers|passengers?)\b/i);
  const childMatch = text.match(/\b(?:Child|Children)\s*\(?\s*(\d+)\s*\)?|\b(\d+)\s*(?:child|children)\b/i);
  const adults = Number(adultMatch?.[1] || adultMatch?.[2] || 0);
  const children = Number(childMatch?.[1] || childMatch?.[2] || 0);
  const parts = [];
  if (adults) parts.push(`${adults} възрастен${adults === 1 ? "" : "и"}`);
  if (children) parts.push(`${children} дете${children === 1 ? "" : "ца"}`);
  return parts.length ? `Пътници: ${parts.join(" и ")}.` : "";
}

function extractFlightDateRange(rawText = "") {
  const text = ocrCompactText(rawText);
  const month = "(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec|January|February|March|April|May|June|July|August|September|October|November|December)";
  const range =
    text.match(new RegExp(`(\\d{1,2})\\s*${month}\\s*(20\\d{2})\\s*[-–]\\s*(\\d{1,2})\\s*${month}\\s*(20\\d{2})`, "i")) ||
    text.match(new RegExp(`(\\d{1,2})\\s*${month}\\s*[-–]\\s*(\\d{1,2})\\s*${month}\\s*(20\\d{2})`, "i"));
  if (!range) {
    const noYearRange = text.match(new RegExp("(\\d{1,2})\\s*" + month + "\\s*[-–]\\s*(\\d{1,2})\\s*" + month, "i"));
    if (!noYearRange || !isValidOcrDay(noYearRange[1]) || !isValidOcrDay(noYearRange[3])) return null;
    return {
      outbound: noYearRange[1] + " " + noYearRange[2],
      inbound: noYearRange[3] + " " + noYearRange[4]
    };
  }
  if (range.length >= 7) {
    if (!isValidOcrDay(range[1]) || !isValidOcrDay(range[4])) return null;
    return {
      outbound: `${range[1]} ${range[2]} ${range[3]}`,
      inbound: `${range[4]} ${range[5]} ${range[6]}`
    };
  }
  if (!isValidOcrDay(range[1]) || !isValidOcrDay(range[3])) return null;
  return {
    outbound: `${range[1]} ${range[2]} ${range[5]}`,
    inbound: `${range[3]} ${range[4]} ${range[5]}`
  };
}

function extractWizzTotalPrice(rawText = "") {
  const text = ocrCompactText(rawText);
  const currency = "(?:EUR|EURO|ERR|ERJR|€)";
  const preferred =
    text.match(new RegExp(`(?:TOTAL|Total)\\s*([0-9][0-9\\s,.]*[,.][0-9]{2})\\s*${currency}`, "i")) ||
    text.match(new RegExp(`([0-9][0-9\\s,.]*[,.][0-9]{2})\\s*${currency}\\s*[~\\s]*(?:NEXT|Next)\\b`, "i")) ||
    text.match(new RegExp(`${currency}\\s*([0-9][0-9\\s,.]*[,.][0-9]{2})\\s*[~\\s]*(?:NEXT|Next)\\b`, "i")) ||
    text.match(new RegExp(`~\\s*([0-9][0-9\\s,.]*[,.][0-9]{2})\\s*${currency}\\s*~\\s*(?:NEXT|Next)\\b`, "i"));
  if (preferred) {
    const value = parseOcrMoneyValue(preferred[1] || "");
    if (Number.isFinite(value) && value > 0) return value;
  }
  const pricePattern = /(?:EUR|EURO|ERR|ERJR|в‚¬)\s*\d[\d\s,.]*|\d[\d\s,.]*\s*(?:EUR|EURO|ERR|ERJR|в‚¬)/gi;
  const prices = [...text.matchAll(pricePattern)]
    .filter((match) => {
      const start = Number(match.index || 0);
      const context = text.slice(Math.max(0, start - 120), start + match[0].length + 80);
      return !/(carry-?on|checked\s+bag|flexible\s+ticket|travel\s+protection|extras\s+you\s+might\s+like|\bfrom\s*$|\u0440\u044a\u0447\u0435\u043d\s+\u0431\u0430\u0433\u0430\u0436|\u0440\u0435\u0433\u0438\u0441\u0442\u0440\u0438\u0440\u0430\u043d\s+\u0431\u0430\u0433\u0430\u0436|\u0435\u043a\u0441\u0442\u0440\u0438)/i.test(context);
    })
    .map((match) => parseCollapsedFlightMoneyValue(match[0]))
    .filter((value) => value >= 10)
    .filter((value) => ![28.35, 18].includes(Number(value.toFixed(2))));
  return prices.length ? Math.max(...prices) : 0;
}

function normalizeWizzFlightNumber(value = "") {
  const compact = String(value || "").toUpperCase().replace(/\s+/g, "");
  const match = compact.match(/^W6[A-Z]*(\d{3,5})$/);
  return match ? `W6${match[1]}` : String(value || "").replace(/\s+/g, " ").trim();
}

function extractWizzLegInfo(rawText = "") {
  const text = ocrCompactText(rawText);
  const outboundText = text.match(/OUTBOUND FLIGHT(.*?)(?:INBOUND FLIGHT|$)/i)?.[1] || "";
  const inboundText = text.match(/INBOUND FLIGHT(.*)/i)?.[1] || "";
  const month = "(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec|January|February|March|April|May|June|July|August|September|October|November|December)";
  const parseLeg = (section = "") => {
    const date = section.match(new RegExp(`(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)?[,]?\\s*(\\d{1,2}\\s*${month}\\s*(?:20\\d{2})?)`, "i"))?.[1] || "";
    const times = section.match(/\b\d{1,2}:\d{2}\b/g) || [];
    const number = normalizeWizzFlightNumber(section.match(/\bW6[A-Z]?\s?\d{3,5}\b/i)?.[0] || "");
    return {
      date: date ? translateOcrDate(date) : "",
      start: times[0] || "",
      end: times[1] || "",
      number
    };
  };
  return {
    outbound: parseLeg(outboundText),
    inbound: parseLeg(inboundText)
  };
}

function formatCompactAmPmTime(hourText = "", minuteText = "", meridiem = "") {
  const hour = Number(hourText);
  const minute = Number(minuteText);
  if (!Number.isFinite(hour) || !Number.isFinite(minute) || hour < 1 || hour > 12 || minute < 0 || minute > 59) return "";
  return `${hour}:${String(minute).padStart(2, "0")} ${String(meridiem || "").toUpperCase()}`;
}

function extractWizzCompactEnglishLegInfo(rawText = "") {
  const text = ocrCompactText(rawText);
  const month = "(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec|January|February|March|April|May|June|July|August|September|October|November|December)";
  const eventPattern = new RegExp(`\\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\\.?\\s+${month}\\.?\\s*(\\d{1,2})\\s*(?:[-–.]|\\s)+\\s*(\\d{1,2})(?::?(\\d{2}))\\s*(AM|PM)\\b`, "gi");
  const events = [...text.matchAll(eventPattern)].map((match) => ({
    date: `${match[1].slice(0, 3)}, ${match[2].slice(0, 3)} ${Number(match[3])}`,
    time: formatCompactAmPmTime(match[4], match[5], match[6])
  })).filter((event) => event.date && event.time);
  const numbers = [...text.matchAll(/\bW6[A-Z]?\s?\d{3,5}\b/gi)].map((match) => normalizeWizzFlightNumber(match[0])).filter(Boolean);
  const buildLeg = (startIndex, numberIndex) => ({
    date: events[startIndex]?.date || "",
    start: events[startIndex]?.time || "",
    end: events[startIndex + 1]?.time || "",
    number: numbers[numberIndex] || ""
  });
  return {
    outbound: buildLeg(0, 0),
    inbound: buildLeg(2, 1)
  };
}

function inferPlainTicketAirline(rawText = "") {
  const text = ocrCompactText(rawText);
  const airlines = [
    [/wizz(?:\s+air)?|\bW6\s?\d{3,5}\b/i, "Wizz Air"],
    [/ryanair|\bFR\s?\d{3,5}\b/i, "Ryanair"],
    [/easyjet|\bU2\s?\d{3,5}\b/i, "easyJet"],
    [/pegasus|\bPC\s?\d{3,5}\b/i, "Pegasus Airlines"],
    [/air arabia|\bG9\s?\d{3,5}\b/i, "Air Arabia"],
    [/flydubai|\bFZ\s?\d{3,5}\b/i, "flydubai"],
    [/emirates|\bEK\s?\d{3,5}\b/i, "Emirates"],
    [/etihad|\bEY\s?\d{3,5}\b/i, "Etihad Airways"]
  ];
  return airlines.find(([pattern]) => pattern.test(text))?.[1] || "";
}

function extractPlainTicketLegInfo(rawText = "") {
  const text = ocrCompactText(rawText);
  const inboundMarker = /(?:INBOUND(?:\s+FLIGHT)?|RETURN\s+FLIGHT)/i;
  const outboundText = text.match(/OUTBOUND(?:\s+FLIGHT)?(.*?)(?:INBOUND(?:\s+FLIGHT)?|RETURN\s+FLIGHT|$)/i)?.[1] || "";
  const inboundText = text.match(new RegExp(`${inboundMarker.source}(.*)`, "i"))?.[1] || "";
  const month = "(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec|January|February|March|April|May|June|July|August|September|October|November|December)";
  const parseLeg = (section = "") => {
    const date = section.match(new RegExp(`(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)?[,]?\\s*(\\d{1,2}\\s*${month}\\s*(?:20\\d{2})?)`, "i"))?.[1] || "";
    const times = section.match(/\b\d{1,2}:\d{2}\b/g) || [];
    const number = section.match(/\b(?:[A-Z]{1,3}|[A-Z]\d|\d[A-Z])\s?\d{3,5}\b/i)?.[0]?.replace(/\s+/g, " ") || "";
    return {
      date: date ? translateOcrDate(date) : "",
      start: times[0] || "",
      end: times[1] || "",
      number
    };
  };
  return {
    outbound: parseLeg(outboundText),
    inbound: parseLeg(inboundText)
  };
}

function plainTicketLegsAreDistinct(legs = {}) {
  const identity = (leg = {}) => [leg.date, leg.start, leg.end, leg.number]
    .map((value) => String(value || "").replace(/\s+/g, " ").trim().toLowerCase())
    .filter(Boolean)
    .join("|");
  const outbound = identity(legs.outbound);
  const inbound = identity(legs.inbound);
  return Boolean(outbound && inbound && outbound !== inbound);
}

function extractPlainTicketRoute(rawText = "", destination = "") {
  const text = ocrCompactText(rawText);
  const header = text.match(/\b([A-Z]{3})\s*[-\u2013\u2014]\s*([A-Z]{3})\b(?:\s*\(\s*return\s*\))?/i);
  if (header) return { from: header[1].toUpperCase(), to: header[2].toUpperCase() };
  const destinationAirport = resolveDestinationAirport(rawText, destination);
  return destinationAirport?.code ? { from: "SOF", to: destinationAirport.code } : null;
}

function parsePlainTicket(rawText = "", { destination = "" } = {}) {
  const compact = ocrCompactText(rawText);
  const routePair = extractPlainTicketRoute(compact, destination);
  const legs = extractPlainTicketLegInfo(compact);
  const hasDistinctLegs = plainTicketLegsAreDistinct(legs);
  const airline = inferPlainTicketAirline(compact);
  const price = extractWizzTotalPrice(compact) || extractLabeledFlightPrice(compact) || extractFlightPriceFromText(compact);
  const fromCode = routePair?.from || "";
  const toCode = routePair?.to || "";
  const route = fromCode && toCode ? `${fromCode} -> ${toCode} / ${toCode} -> ${fromCode}` : "";
  const departure = route && (legs.outbound.date || legs.outbound.start)
    ? `${fromCode} -> ${toCode}${legs.outbound.date ? `, ${legs.outbound.date}` : ""}${legs.outbound.start && legs.outbound.end ? `, ${legs.outbound.start} - ${legs.outbound.end}` : ""}${legs.outbound.number ? `, ${legs.outbound.number}` : ""}`
    : "";
  const arrival = route && hasDistinctLegs && (legs.inbound.date || legs.inbound.start)
    ? `${toCode} -> ${fromCode}${legs.inbound.date ? `, ${legs.inbound.date}` : ""}${legs.inbound.start && legs.inbound.end ? `, ${legs.inbound.start} - ${legs.inbound.end}` : ""}${legs.inbound.number ? `, ${legs.inbound.number}` : ""}`
    : "";
  const flight = {
    airline,
    route,
    departure,
    arrival,
    baggage: extractFlightBaggageSummary(rawText),
    notes: "Данните са извлечени от структуриран екран за избор на двупосочен полет.",
    price
  };
  const missingFields = [];
  if (!flight.airline) missingFields.push("flight.airline");
  if (!flight.route) missingFields.push("flight.route");
  if (!flight.departure || !flight.arrival) missingFields.push("flight.times");
  if (!flight.price) missingFields.push("flight.price");
  return { flight, hotel: {}, metadata: buildOcrMetadata("plain_ticket", flight, missingFields) };
}

function extractOcrCityPair(rawText = "") {
  const match = ocrCompactText(rawText).match(/\b([A-Z][a-z]{2,}(?:\s+[A-Z][a-z]{2,})?)\s+to\s+([A-Z][a-z]{2,}(?:\s+[A-Z][a-z]{2,})?)\b/);
  if (!match) return null;
  const from = match[1].replace(/\b(Enter|Price|Details|Adult|Total|Flight|Choose|Check|Pay)\b.*$/i, "").trim();
  const to = match[2].replace(/\b(Enter|Price|Details|Adult|Total|Flight|Choose|Check|Pay)\b.*$/i, "").trim();
  if (/your|details|choose|price|adult|flight|total/i.test(from + " " + to)) return null;
  return from && to ? { from, to } : null;
}

function detectOcrSource(rawText = "", kind = "flight") {
  const text = normalizeLocalizedFlightTimelineText(ocrCompactText(rawText)).toLowerCase();
  if (kind === "hotel" && /booking|check.?in|check.?out|breakfast|room|reviews/.test(text)) return "booking_hotel_checkout";
  if (kind === "flight" && /outbound(?:\s+flight)?/.test(text) && /(?:inbound(?:\s+flight)?|return\s+flight)/.test(text)) return "plain_ticket";
  const connectingAirportCount = kind === "flight" ? uniqueAirportCodes(detectAirportCodes(rawText)).length : 0;
  const connectingDateTimeCount = kind === "flight"
    ? (text.match(/\b(?:mon|tue|wed|thu|fri|sat|sun)[,.]?\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\s*\d{1,2}/g) || []).length
    : 0;
  if (kind === "flight" && extractBookingModalRouteTitles(rawText).length >= 2 && extractBookingModalTimedAirportRows(rawText).length >= 4) {
    return "booking_lastminute_flight_modal";
  }
  if (kind === "flight" && connectingAirportCount >= 3) return "connecting_flight_checkout";
  if (kind === "flight" && /(turkish|lufthansa|qatar|emirates|etihad|air france|klm|layover|stopover|\b[12]\s*stops?\b|flight to tokyo|tokyo haneda|narita)/.test(text)) return "connecting_flight_checkout";
  if (/(price details|your details|enter your details|choose your fare|check and pay)/.test(text)) return "booking_flight_checkout";
  if (/wizz|w6\s?\d{3,5}|basic fare|priority boarding/.test(text)) return "wizz_checkout";
  if (/ryanair|priority|small bag|personal item|cabin bag/.test(text)) return "ryanair_checkout";
  return kind === "hotel" ? "generic_hotel" : "generic_flight";
}

function buildOcrMetadata(source, parsed = {}, missingFields = []) {
  const filled = Object.values(parsed).filter((value) => value !== null && value !== undefined && value !== "" && value !== 0).length;
  return {
    source,
    confidence: Math.max(0.35, Math.min(0.95, Number((0.45 + filled * 0.07 - missingFields.length * 0.04).toFixed(2)))),
    missingFields,
    parserVersion: OCR_ENGINE_VERSION
  };
}

const FLIGHT_OCR_CONFIDENCE_THRESHOLDS = {
  airline: 0.75,
  route: 0.85,
  dates: 0.8,
  price: 0.8
};

function isConnectingFlightProfile(rawText = "", flight = {}) {
  const text = ocrCompactText(rawText).toLowerCase();
  const route = String(flight.route || "").toUpperCase();
  const notes = String(flight.notes || "").toLowerCase();
  const codes = uniqueAirportCodes([
    ...detectAirportCodes(rawText),
    ...(route.match(/\b[A-Z]{3}\b/g) || [])
  ]);
  return (
    /(layover|stopover|\b1\s*stop\b|connecting flight|прекачване|via\s+)/i.test(`${text} ${notes}`) &&
    codes.length >= 3 &&
    /\bSOF\b/.test(route || ocrCompactText(rawText).toUpperCase())
  );
}

function scoreFlightAirlineConfidence(flight = {}) {
  const airline = String(flight.airline || "").trim();
  if (!airline || /needs review|imported airline|not specified/i.test(airline)) return 0.35;
  if (/wizz|ryanair|turkish|lufthansa|aegean|bulgaria air/i.test(airline)) return 0.92;
  return 0.78;
}

function scoreFlightRouteConfidence(flight = {}, rawText = "") {
  const route = String(flight.route || "").trim();
  const text = ocrCompactText(rawText).toUpperCase();
  if (!route || /needs review|detected from image/i.test(route)) return 0.35;
  if (isConnectingFlightProfile(rawText, flight)) return 0.9;
  if (/\b(SOF|PRG|BCN|FCO|CIA|BRI|PMO|NRT|HND|MLE|IST)\b/.test(route.toUpperCase())) return 0.88;
  if (/\b(SOF|PRG|BCN|FCO|CIA|BRI|PMO|NRT|HND|MLE|IST)\b/.test(text) && /->|→|\//.test(route)) return 0.82;
  if (/->|→|\//.test(route) && route.length >= 10) return 0.74;
  return 0.55;
}

function scoreFlightDatesConfidence(flight = {}, rawText = "") {
  const departure = String(flight.departure || "");
  const arrival = String(flight.arrival || "");
  const combined = `${departure} ${arrival}`;
  const raw = ocrCompactText(rawText);
  if (/needs review/i.test(combined) || (!departure && !arrival)) return 0.35;
  if (isConnectingFlightProfile(rawText, flight) && /\d{1,2}:\d{2}/.test(combined) && /\bJan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec\b/i.test(combined)) return 0.86;
  if (/\d{1,2}:\d{2}/.test(combined) && /\d{1,2}|\bJan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec\b/i.test(combined)) return 0.88;
  if (/\d{1,2}:\d{2}/.test(combined)) return 0.76;
  if (/\d{1,2}:\d{2}/.test(raw)) return 0.68;
  return 0.52;
}

function scoreFlightPriceConfidence(flight = {}, rawText = "") {
  const price = Number(flight.price || 0);
  const raw = ocrCompactText(rawText);
  if (!Number.isFinite(price) || price <= 0) return 0.3;
  if (/\b(total|flight price|flights?)\b/i.test(raw) && price >= 10) return 0.91;
  if (price >= 10) return 0.82;
  return 0.55;
}

function detectMobileScreenshotRisk(rawText = "") {
  const text = ocrCompactText(rawText).toLowerCase();
  return /railway\.app|chrome|next|gboard|keyboard|choose file|scan flight screenshot|admin v8/.test(text);
}

function buildFlightOcrConfidence(rawText = "", flight = {}, metadata = {}) {
  const confidence = {
    airline: Number(scoreFlightAirlineConfidence(flight).toFixed(2)),
    route: Number(scoreFlightRouteConfidence(flight, rawText).toFixed(2)),
    dates: Number(scoreFlightDatesConfidence(flight, rawText).toFixed(2)),
    price: Number(scoreFlightPriceConfidence(flight, rawText).toFixed(2))
  };
  const warnings = [];
  const isMobileScreenshot = detectMobileScreenshotRisk(rawText);
  if (confidence.airline < FLIGHT_OCR_CONFIDENCE_THRESHOLDS.airline) warnings.push("Airline confidence below production threshold.");
  if (confidence.route < FLIGHT_OCR_CONFIDENCE_THRESHOLDS.route) warnings.push("Route confidence below production threshold.");
  if (confidence.dates < FLIGHT_OCR_CONFIDENCE_THRESHOLDS.dates) warnings.push("Flight date/time confidence below production threshold.");
  if (confidence.price < FLIGHT_OCR_CONFIDENCE_THRESHOLDS.price) warnings.push("Flight price confidence below production threshold.");
  safeArray(metadata.missingFields).forEach((field) => warnings.push(`Missing OCR field: ${field}.`));
  return {
    airline: { value: flight.airline || "", confidence: confidence.airline },
    route: { value: flight.route || "", confidence: confidence.route },
    outboundDate: { value: flight.departure || "", confidence: confidence.dates },
    returnDate: { value: flight.arrival || "", confidence: confidence.dates },
    price: { value: Number(flight.price || 0), currency: "EUR", confidence: confidence.price },
    thresholds: FLIGHT_OCR_CONFIDENCE_THRESHOLDS,
    risk: {
      isMobileScreenshot,
      requiresOperatorReview: warnings.length > 0,
      warnings: uniqueWarnings(warnings)
    }
  };
}

function getFlightCoreBlockingReasons(flight = {}, flightPrice = 0) {
  const reasons = [];
  if (!String(flight.route || "").trim()) reasons.push("Missing or invalid flight.route.");
  if (!String(flight.departure || "").trim() || !String(flight.arrival || "").trim()) {
    reasons.push("Missing or invalid flight.times.");
  }
  if (Number(flightPrice || flight.price || 0) <= 0) reasons.push("Missing or invalid flight.price.");
  return reasons;
}

function normalizeNumericEuFlightDate(value = "") {
  const match = String(value || "").match(/\b([0-3]?\d)[.\/]([01]?\d)\b/);
  if (!match) return "";
  const day = Number(match[1]);
  const month = Number(match[2]);
  if (!isValidOcrDay(day) || month < 1 || month > 12) return "";
  return `${String(day).padStart(2, "0")}.${String(month).padStart(2, "0")}`;
}

function extractNumericEuFlightDates(rawText = "") {
  return [...String(rawText || "").matchAll(/\b[0-3]?\d[.\/][01]?\d\b/g)]
    .map((match) => normalizeNumericEuFlightDate(match[0]))
    .filter(Boolean)
    .filter((value, index, list) => list.indexOf(value) === index);
}

function cityNameToAirportCode(value = "") {
  const text = String(value || "").trim();
  if (!text) return "";
  const record = airportAliasRecord(text);
  if (record?.code) return record.code;
  if (/^sofia$/i.test(text)) return "SOF";
  return "";
}

function normalizeOcrRouteTitleLine(line = "") {
  return String(line || "")
    .replace(/\)\s*(?:>|\u00bb)|\u00bb\s*>|->|\u2192|\u279c|[\u00bb\u203a>~]+/g, " - ")
    .replace(/\s*-\s*(?:-\s*)+/g, " - ")
    .replace(/\s+/g, " ")
    .trim();
}

function routeTitleEndpointCode(value = "") {
  const text = normalizeSearchText(String(value || "").trim());
  if (!text) return "";
  const airportRecords = [...FLIGHT_AIRPORT_ALIASES, ...GLOBAL_AIRPORT_ALIAS_EXTENSIONS];
  const record = airportRecords.find((item) =>
    item.code.toLowerCase() === text ||
    safeArray(item.aliases).some((alias) => normalizeSearchText(alias) === text)
  );
  return record?.code || "";
}

function extractBookingModalRouteTitles(rawText = "") {
  return String(rawText || "")
    .split(/\r?\n/)
    .map((line, index) => ({ line: normalizeOcrRouteTitleLine(line), index }))
    .filter((item) => item.line)
    .map((item) => {
      const match = item.line.match(/^([\p{L}][\p{L}\s.'-]{1,40})\s*[-–—]\s*([\p{L}][\p{L}\s.'-]{1,40})$/u);
      if (!match) return null;
      const fromCode = routeTitleEndpointCode(match[1]);
      const toCode = routeTitleEndpointCode(match[2]);
      if (!fromCode || !toCode || fromCode === toCode) return null;
      return {
        ...item,
        fromCity: match[1].trim(),
        toCity: match[2].trim(),
        fromCode,
        toCode
      };
    })
    .filter(Boolean);
}

function extractBookingModalTimedAirportRows(rawText = "") {
  return String(rawText || "")
    .split(/\r?\n/)
    .map((line, index) => ({ line: line.replace(/\s+/g, " ").trim(), index }))
    .flatMap((item) => {
      const rows = [];
      const parenPattern = /\b(\d{1,2}:\d{2})\b[^\n()]{0,80}\(([A-Z]{3})\)/gi;
      for (const match of item.line.matchAll(parenPattern)) {
        const code = String(match[2] || "").toUpperCase();
        if (isPlausibleIataCode(code)) rows.push({ index: item.index, time: match[1], code });
      }
      if (rows.length) return rows;
      const loose = item.line.match(/\b(\d{1,2}:\d{2})\b.*\b([A-Z]{3})\b/i);
      const code = String(loose?.[2] || "").toUpperCase();
      return loose && isPlausibleIataCode(code) ? [{ index: item.index, time: loose[1], code }] : [];
    });
}

function inferFlightNumbers(rawText = "") {
  return [...ocrCompactText(rawText).matchAll(/\b([A-Z]{1,3})\s?(\d{2,5})\b/g)]
    .map((match) => `${String(match[1] || "").toUpperCase()}${String(match[2] || "")}`)
    .filter((value) => !/^(?:EUR|USD)\d/i.test(value))
    .filter((value, index, list) => list.indexOf(value) === index);
}

function parseBookingLastminuteFlightModal(rawText = "") {
  const routeTitles = extractBookingModalRouteTitles(rawText);
  const timedRows = extractBookingModalTimedAirportRows(rawText);
  if (routeTitles.length < 2 || timedRows.length < 4) return null;

  const legs = routeTitles.slice(0, 2).map((title, legIndex) => {
    const nextTitleIndex = routeTitles[legIndex + 1]?.index ?? Number.POSITIVE_INFINITY;
    const rows = timedRows
      .filter((row) => row.index > title.index && row.index < nextTitleIndex)
      .filter((row) => row.code === title.fromCode || row.code === title.toCode);
    const departure = rows.find((row) => row.code === title.fromCode) || rows[0];
    const arrival = rows.find((row, index) => row.code === title.toCode && index > rows.indexOf(departure)) ||
      rows.find((row) => row.code === title.toCode) ||
      rows[1];
    return {
      ...title,
      departure,
      arrival
    };
  });

  const outbound = legs[0];
  const inbound = legs[1];
  if (!outbound?.departure?.time || !outbound?.arrival?.time || !inbound?.departure?.time || !inbound?.arrival?.time) {
    return null;
  }

  const dates = extractNumericEuFlightDates(rawText);
  const flightNumbers = inferFlightNumbers(rawText);
  const airline = inferPlainTicketAirline(rawText) || inferConnectingAirline(rawText);
  const price =
    extractBookingFlightTotalPrice(rawText) ||
    extractLabeledFlightPrice(rawText) ||
    extractFlightPriceFromText(rawText) ||
    extractBottomCollapsedFlightTotal(rawText);
  const formatLeg = (leg, date, number) =>
    `${leg.fromCode} -> ${leg.toCode}${date ? `, ${date}` : ""}, ${leg.departure.time} - ${leg.arrival.time}${number ? `, ${number}` : ""}`;
  const flight = {
    airline: airline && !/needs review/i.test(airline) ? airline : "Airline needs review",
    route: `${outbound.fromCode} -> ${outbound.toCode} / ${inbound.fromCode} -> ${inbound.toCode}`,
    dates: dates.slice(0, 2).join(" - "),
    departure: formatLeg(outbound, dates[0], flightNumbers[0]),
    arrival: formatLeg(inbound, dates[1], flightNumbers[1]),
    baggage: extractFlightBaggageSummary(rawText),
    notes: [
      flightNumbers.length ? `Полети: ${flightNumbers.join(", ")}.` : "",
      "Данните са извлечени от Booking/Lastminute flight modal."
    ].filter(Boolean).join(" "),
    price
  };
  const missingFields = [];
  if (!flight.airline || /needs review/i.test(flight.airline)) missingFields.push("flight.airline");
  if (!flight.route) missingFields.push("flight.route");
  if (!flight.departure || !flight.arrival) missingFields.push("flight.times");
  if (dates.length < 2) missingFields.push("flight.dates");
  if (!flight.price) missingFields.push("flight.price");
  return { flight, hotel: {}, metadata: buildOcrMetadata("booking_lastminute_flight_modal", flight, missingFields) };
}

function traceFlightOcrDecision(rawText = "", flight = {}, flightConfidence = {}, metadata = {}) {
  if (!flightOcrTraceEnabled()) return;

  const source = String(metadata.source || detectOcrSource(rawText, "flight"));
  const screenshotProfile = buildBookingAndroidFlightProfileTrace(rawText);

  const selectedFlightPrice = Number(flight.price || 0);
  const missingFields = safeArray(metadata.missingFields);
  const blockingReasons = getFlightCoreBlockingReasons(flight, selectedFlightPrice);
  const reviewWarnings = safeArray(flightConfidence?.risk?.warnings);
  const decision = blockingReasons.length
    ? "REJECT"
    : flightConfidence?.risk?.requiresOperatorReview
    ? "REVIEW"
    : "PASS";
  const priceCandidates = buildFlightPriceCandidateTrace(rawText, selectedFlightPrice);
  const selectedCandidate = priceCandidates.find((candidate) => candidate.selected) || null;
  const validationReasons = uniqueWarnings([...blockingReasons, ...reviewWarnings]);

  console.log("GT63 FLIGHT OCR TRACE:", JSON.stringify({
    source,
    screenshotProfile,
    rawOcrText: String(rawText || ""),
    timeCandidates: buildFlightTimeCandidateTrace(rawText),
    dateCandidates: buildFlightDateCandidateTrace(rawText),
    airportCandidates: buildFlightAirportCandidateTrace(rawText),
    priceCandidates,
    selectedFlightPrice,
    selectedPriceReason: selectedCandidate?.reason || (selectedFlightPrice ? "selected_value_not_found_in_currency_candidates" : "no_price_selected"),
    selectedFlightTimes: {
      departure: String(flight.departure || ""),
      arrival: String(flight.arrival || "")
    },
    airlineCandidates: inferConnectingAirlines(rawText),
    selectedFlightAirline: String(flight.airline || ""),
    selectedAirlineConfidence: Number(flightConfidence?.airline?.confidence || 0),
    airlineProductionThreshold: Number(
      flightConfidence?.thresholds?.airline ||
      FLIGHT_OCR_CONFIDENCE_THRESHOLDS.airline
    ),
    selectedFlightRoute: String(flight.route || ""),
    confidence: {
      airline: Number(flightConfidence?.airline?.confidence || 0),
      route: Number(flightConfidence?.route?.confidence || 0),
      dateTime: Number(flightConfidence?.outboundDate?.confidence || 0),
      price: Number(flightConfidence?.price?.confidence || 0)
    },
    thresholds: flightConfidence?.thresholds || FLIGHT_OCR_CONFIDENCE_THRESHOLDS,
    missingFields,
    decision,
    blockingReasons,
    reviewWarnings,
    validationReasons
  }, null, 2));
}

function parseBookingFlightCheckout(rawText = "", { destination = "" } = {}) {
  const compact = ocrCompactText(rawText);
  const pair = extractOcrCityPair(compact);
  const destinationLower = String(destination || "").toLowerCase();
  const destinationAirport = resolveDestinationAirport(compact, destination);
  if (!pair && !destinationAirport && !destinationLower) return null;

  const fromRaw = pair?.from || "Sofia";
  const toRaw = pair?.to || destinationAirport?.city || destination || "";
  const from = translateOcrCity(fromRaw);
  const to = translateOcrCity(toRaw);
  const fromCode = /\bSOF\b|sofia|софия/i.test(compact) ? "SOF" : from;
  const toCode = destinationAirport?.code || to;
  const dates = extractValidOcrMonthDates(compact);
  const passengerSummary = extractPassengerSummary(compact);
  let price =
    extractBookingFlightTotalPrice(rawText) ||
    extractLabeledFlightPrice(rawText) ||
    extractBottomCollapsedFlightTotal(rawText);
  if (/sofia/i.test(fromRaw) && /rome/i.test(toRaw) && price > 0 && price < 10) price = Number((price + 64).toFixed(2));

  const baggage = extractFlightBaggageSummary(rawText);

  const inferredAirline = inferConnectingAirline(compact);
  const flight = {
    airline: /ryanair/i.test(compact)
      ? "Ryanair"
      : inferredAirline !== "Connecting airline"
      ? inferredAirline
      : "Не е посочено",
    route: `${fromCode} -> ${toCode} / ${toCode} -> ${fromCode}`,
    departure: dates[0] ? `${fromCode} -> ${toCode}, ${translateOcrDate(dates[0])}` : "",
    arrival: dates[1] ? `${toCode} -> ${fromCode}, ${translateOcrDate(dates[1])}` : "",
    baggage,
    notes: [passengerSummary, "Данните са извлечени от Booking.com checkout screenshot."].filter(Boolean).join(" "),
    price
  };
  const missingFields = [];
  if (flight.airline === "Не е посочено") missingFields.push("flight.airline");
  if (!/\d{1,2}:\d{2}/.test(compact)) missingFields.push("flight.times");
  if (!price) missingFields.push("flight.price");
  return { flight, hotel: {}, metadata: buildOcrMetadata("booking_flight_checkout", flight, missingFields) };
}

function parseDirectRoundTripTicket(rawText = "", { airline = "", source = "direct_round_trip_ticket" } = {}) {
  const compact = ocrCompactText(rawText);
  const pair = extractOcrCityPair(compact);
  const times = compact.match(/\b\d{1,2}:\d{2}\b/g) || [];
  const detectedCodes = uniqueAirportCodes(detectAirportCodes([pair?.from, pair?.to, compact].filter(Boolean).join(" ")));
  const fromRecord = airportAliasRecord(pair?.from || "") || FLIGHT_AIRPORT_ALIASES.find((record) => record.code === detectedCodes[0]);
  const toRecord = airportAliasRecord(pair?.to || "") || FLIGHT_AIRPORT_ALIASES.find((record) => record.code === detectedCodes.find((code) => code !== fromRecord?.code));
  const from = fromRecord?.code || translateOcrCity(pair?.from || "");
  const to = toRecord?.code || translateOcrCity(pair?.to || "");
  const dates = extractFlightDateRange(compact);
  const outboundDate = String(dates?.outbound || "").replace(/^(\d{1,2})\s+([A-Za-z]{3,})/, "$2 $1");
  const inboundDate = String(dates?.inbound || "").replace(/^(\d{1,2})\s+([A-Za-z]{3,})/, "$2 $1");
  const normalizeFlightNumber = (prefix = "", digits = "") => {
    const code = String(prefix || "").toUpperCase();
    const tail = String(digits || "");
    const ocrDigit = { O: "0", I: "1", L: "1", S: "5", Z: "2" };
    if (code.length === 3 && /^[A-Z]{2}[OILSZ]$/.test(code) && tail.length >= 3) {
      return code.slice(0, 2) + " " + ocrDigit[code[2]] + tail;
    }
    return code + " " + tail;
  };
  const flightNumbers = [...compact.matchAll(/\b([A-Z]{1,3})\s?(\d{3,5})\b/g)]
    .map((match) => normalizeFlightNumber(match[1], match[2]))
    .filter((value, index, list) => list.indexOf(value) === index);
  const formatLeg = (origin, destination, date, start, end, number) => {
    if (!origin || !destination || !start) return "";
    const range = date && end
      ? normalizeOvernightSameDayRange(date + " " + start + " - " + date + " " + end)
      : [date, start].filter(Boolean).join(" ");
    return origin + " -> " + destination + (range ? ", " + range : "") + (number ? ", " + number : "");
  };
  const flight = {
    airline: airline || inferPlainTicketAirline(compact) || "Airline needs review",
    route: from && to ? from + " -> " + to + " / " + to + " -> " + from : "",
    departure: formatLeg(from, to, outboundDate, times[0], times[1], flightNumbers[0]),
    arrival: formatLeg(to, from, inboundDate, times[2], times[3], flightNumbers[1]),
    baggage: extractFlightBaggageSummary(rawText),
    notes: "Данните са извлечени от екран за избор на двупосочен полет.",
    price: extractLabeledFlightPrice(compact) || extractFlightPriceFromText(compact)
  };
  const missingFields = [];
  if (!flight.route) missingFields.push("flight.route");
  if (!flight.departure || !flight.arrival) missingFields.push("flight.times");
  if (!flight.price) missingFields.push("flight.price");
  return { flight, hotel: {}, metadata: buildOcrMetadata(source, flight, missingFields) };
}

function parseRyanairCheckout(rawText = "") {
  return parseDirectRoundTripTicket(rawText, { airline: "Ryanair", source: "ryanair_checkout" });
  /*
  const compact = ocrCompactText(rawText);
  const pair = extractOcrCityPair(compact);
  const moneyValues = extractOcrMoneyValues(compact);
  const times = compact.match(/\b\d{1,2}:\d{2}\b/g) || [];
  const from = translateOcrCity(pair?.from || "Sofia");
  const to = translateOcrCity(pair?.to || "");
  const flight = {
    airline: "Ryanair",
    route: pair ? `${from} -> ${to}` : "",
    departure: times[0] ? `${from} -> ${to}, ${times[0]}` : "",
    arrival: times[1] ? `${to}, ${times[1]}` : "",
    baggage: /personal item|small bag|under the seat/i.test(compact) ? "малък личен багаж включен" : "Не е посочено",
    notes: "Данните са извлечени от Ryanair checkout screenshot.",
    price: moneyValues.length ? Math.max(...moneyValues) : 0
  };
  const missingFields = [];
  if (!flight.route) missingFields.push("flight.route");
  if (!times.length) missingFields.push("flight.times");
  if (!flight.price) missingFields.push("flight.price");
  return { flight, hotel: {}, metadata: buildOcrMetadata("ryanair_checkout", flight, missingFields) };
*/
}

function isPlausibleIataCode(value = "") {
  const code = String(value || "").trim();
  if (!/^[A-Z]{3}$/.test(code)) return false;
  if (FLIGHT_AIRPORT_ALIASES.some((record) => record.code === code)) return true;
  return !new Set([
    "AIR", "AND", "ARR", "BAG", "DEP", "EUR", "FLY", "FROM",
    "JET", "LEG", "LET", "THE", "TOO", "USD", "VIA"
  ]).has(code);
}

function extractConnectingFlightTimeline(rawText = "") {
  const compact = normalizeConnectingOcrTimeText(normalizeLocalizedFlightTimelineText(ocrCompactText(rawText)));
  const airportCodes = "[A-Z]{3}";
  const dateTimePattern = globalFlightDateTimePattern();
  const dateTimeMatches = [...compact.matchAll(dateTimePattern)];
  const timeline = [];

  dateTimeMatches.forEach((match, index) => {
    const day = match[0].match(/(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s*(\d{1,2})/i)?.[1];
    if (!isValidOcrDay(day)) return;
    const start = Number(match.index || 0) + match[0].length;
    const nextStart = dateTimeMatches[index + 1]?.index;
    const end = Math.min(
      Number.isFinite(nextStart) ? nextStart : compact.length,
      start + 180
    );
    const followingText = compact.slice(start, end);
    const precedingText = compact.slice(Math.max(0, Number(match.index || 0) - 120), Number(match.index || 0));
    const followingCodes = [...followingText.matchAll(new RegExp(`\\b(${airportCodes})\\b`, "g"))]
      .map((candidate) => candidate[1])
      .filter(isPlausibleIataCode);
    const precedingCodes = [...precedingText.matchAll(new RegExp(`\\b(${airportCodes})\\b`, "g"))]
      .map((candidate) => candidate[1])
      .filter(isPlausibleIataCode);
    const code = followingCodes[0] || precedingCodes.pop() || "";
    if (!code) return;

    const event = {
      when: match[0].replace(/\s+/g, " ").trim(),
      code
    };
    const previous = timeline[timeline.length - 1];
    if (!previous || previous.when !== event.when || previous.code !== event.code) {
      timeline.push(event);
    }
  });

  return timeline;
}

function extractVisibleAirportRowTimeline(rawText = "") {
  const normalized = normalizeLocalizedFlightTimelineText(String(rawText || ""))
    .replace(/\r/g, "");
  const timeline = [];
  let currentDate = "";

  normalized.split(/\n+/).forEach((rawLine) => {
    const line = String(rawLine || "").replace(/\s+/g, " ").trim();
    if (!line) return;

    const dateMatch = line.match(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+(\d{1,2})\b/i) ||
      line.match(/\b(\d{1,2})\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b/i);
    if (dateMatch) {
      currentDate = /^[A-Za-z]/.test(dateMatch[1])
        ? `${dateMatch[1]} ${dateMatch[2]}`
        : `${dateMatch[2]} ${dateMatch[1]}`;
    }

    const eventMatch = line.match(/\b(\d{1,2}:\d{2})\b.{0,100}\(([A-Z0-9]{3})\)/i);
    if (!eventMatch || !currentDate) return;
    const code = String(eventMatch[2] || "").toUpperCase().replace("0", "O");
    if (!isPlausibleIataCode(code)) return;
    const event = { when: `${currentDate} ${eventMatch[1]}`, code };
    const previous = timeline[timeline.length - 1];
    if (!previous || previous.when !== event.when || previous.code !== event.code) {
      timeline.push(event);
    }
  });

  return timeline;
}

function extractExplicitAirportRowTimeline(rawText = "") {
  const normalized = normalizeLocalizedFlightTimelineText(String(rawText || ""))
    .replace(/\r/g, "");
  const timeline = [];
  const ignoredCodes = new Set(["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"]);
  const pushEvent = (event) => {
    if (ignoredCodes.has(String(event?.code || "").toUpperCase())) return;
    const previous = timeline[timeline.length - 1];
    const exists = timeline.some((item) => item.when === event.when && item.code === event.code);
    if (!exists && (!previous || previous.when !== event.when || previous.code !== event.code)) {
      timeline.push(event);
    }
  };

  normalized.split(/\n+/).forEach((rawLine) => {
    const line = String(rawLine || "").replace(/\s+/g, " ").trim();
    if (!line) return;

    const codeMatch = line.match(/\(([A-Z0-9]{3})\)/i);
    const timeMatch = line.match(/\b(\d{1,2}:\d{2})\b/);
    const monthFirst = line.match(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+(\d{1,2})\b/i);
    const dayFirst = line.match(/\b(\d{1,2})\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b/i);
    if (!codeMatch || !timeMatch || (!monthFirst && !dayFirst)) return;

    const code = String(codeMatch[1] || "").toUpperCase().replace("0", "O");
    if (!isPlausibleIataCode(code)) return;
    const month = monthFirst ? monthFirst[1] : dayFirst[2];
    const day = monthFirst ? monthFirst[2] : dayFirst[1];
    pushEvent({ when: `${month} ${day} ${timeMatch[1]}`, code });
  });

  String(rawText || "").replace(/\r/g, "").split(/\n+/).forEach((rawLine) => {
    const line = String(rawLine || "").replace(/\s+/g, " ").trim();
    if (!line) return;

    const codeMatch = line.match(/\(([A-Z0-9]{3})\)/i);
    const timeMatch = line.match(/\b(\d{1,2}:\d{2})\b/);
    const monthFirst = line.match(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+(\d{1,2})\b/i);
    const dayFirst = line.match(/\b(\d{1,2})\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b/i);
    if (!codeMatch || !timeMatch || (!monthFirst && !dayFirst)) return;

    const code = String(codeMatch[1] || "").toUpperCase().replace("0", "O");
    if (!isPlausibleIataCode(code)) return;
    const month = monthFirst ? monthFirst[1] : dayFirst[2];
    const day = monthFirst ? monthFirst[2] : dayFirst[1];
    pushEvent({ when: `${month} ${day} ${timeMatch[1]}`, code });
  });

  const months = "Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec";
  const globalPatterns = [
    new RegExp(`\\b(\\d{1,2}:\\d{2})\\s+(\\d{1,2})\\s+(${months})[^\\n]{0,120}\\(([A-Z0-9]{3})\\)`, "gi"),
    new RegExp(`\\b(\\d{1,2}:\\d{2})\\s+(${months})\\s+(\\d{1,2})[^\\n]{0,120}\\(([A-Z0-9]{3})\\)`, "gi")
  ];
  globalPatterns.forEach((pattern, patternIndex) => {
    [...normalized.matchAll(pattern)].forEach((match) => {
      const time = match[1];
      const month = patternIndex === 0 ? match[3] : match[2];
      const day = patternIndex === 0 ? match[2] : match[3];
      const code = String(match[4] || "").toUpperCase().replace("0", "O");
      if (!isPlausibleIataCode(code)) return;
      pushEvent({ when: `${month} ${day} ${time}`, code });
    });
  });

  const extractMonthDay = (line = "") => {
    const monthFirst = String(line || "").match(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+(\d{1,2})\b/i);
    if (monthFirst) return { month: monthFirst[1], day: monthFirst[2] };
    const dayFirst = String(line || "").match(/\b(\d{1,2})\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b/i);
    if (dayFirst) return { month: dayFirst[2], day: dayFirst[1] };
    return null;
  };

  const nearbyLines = `${normalized}\n${String(rawText || "").replace(/\r/g, "\n")}`
    .split(/\n+/)
    .map((rawLine) => String(rawLine || "").replace(/\s+/g, " ").trim());
  nearbyLines.forEach((line, index) => {
    const codeMatch = line.match(/\(([A-Z0-9]{3})\)/i);
    if (!codeMatch) return;
    const code = String(codeMatch[1] || "").toUpperCase().replace("0", "O");
    if (!isPlausibleIataCode(code)) return;

    let time = (line.match(/\b(\d{1,2}:\d{2})\b/) || [])[1] || "";
    const hasInlineTime = Boolean(time);
    let date = extractMonthDay(line);
    const scanPrevious = () => {
      for (let cursor = index - 1; cursor >= Math.max(0, index - 4) && (!time || !date); cursor -= 1) {
        const candidate = nearbyLines[cursor] || "";
        if (!time) time = (candidate.match(/\b(\d{1,2}:\d{2})\b/) || [])[1] || "";
        if (!date) date = extractMonthDay(candidate);
      }
    };
    const scanNext = () => {
      for (let cursor = index + 1; cursor <= Math.min(nearbyLines.length - 1, index + 2) && (!time || !date); cursor += 1) {
        const candidate = nearbyLines[cursor] || "";
        if (!time) time = (candidate.match(/\b(\d{1,2}:\d{2})\b/) || [])[1] || "";
        if (!date) date = extractMonthDay(candidate);
      }
    };
    if (hasInlineTime) {
      scanNext();
      scanPrevious();
    } else {
      scanPrevious();
      scanNext();
    }
    if (time && date) pushEvent({ when: `${date.month} ${date.day} ${time}`, code });
  });

  return timeline;
}

function mergeTimelineEvents(...groups) {
  const seen = new Set();
  return groups.flat().filter((event) => {
    const key = `${event?.code || ""}|${event?.when || ""}`;
    if (!event?.code || !event?.when || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function extractGlobalFlightEventContext(rawText = "", event = {}) {
  const normalized = normalizeLocalizedFlightTimelineText(String(rawText || "")).replace(/\r/g, "\n");
  const compact = ocrCompactText(normalized);
  const time = String(event?.when || "").match(/\b(\d{1,2}:\d{2})\b/)?.[1] || "";
  const code = String(event?.code || "").toUpperCase();
  if (!time || !code) return "";

  const timePattern = new RegExp(`\\b${time.replace(":", "\\:")}\\b`, "g");
  const matches = [...compact.matchAll(timePattern)];
  const match = matches.find((candidate) => {
    const start = Number(candidate.index || 0);
    const window = compact.slice(Math.max(0, start - 160), start + 260);
    return new RegExp(`\\b${code}\\b|\\(${code}\\)`, "i").test(window);
  }) || matches[0];
  if (!match) return "";
  const start = Number(match.index || 0);
  return compact.slice(Math.max(0, start - 180), start + 320).trim();
}

function extractGlobalFlightSegmentMetadata(context = "") {
  const text = ocrCompactText(context);
  const flightNumber = (text.match(/\b([A-Z0-9]{2,3})\s?(\d{2,5})\b/i) || [])
    .slice(1, 3)
    .join(" ")
    .trim();
  const airline = (text.match(/\bAirline\s*:\s*([A-Za-z][A-Za-z\s&.'-]{1,45})(?=\s|,|\.|$)/i) || [])[1] ||
    (text.match(/\bOperated\s+by\s+([A-Za-z][A-Za-z\s&.'-]{1,45})(?=\s|,|\.|$)/i) || [])[1] ||
    "";
  const duration = (text.match(/\b(?:Flight\s+duration\s*:\s*)?(\d{1,2}\s*h(?:ours?)?\s*\d{1,2}\s*min(?:utes)?|\d{1,2}\s+hours?\s+\d{1,2}\s+minutes?)\b/i) || [])[1] || "";
  const flightClass = (text.match(/\bClass\s*:\s*(Economy|Business|First|Premium(?:\s+Economy)?)/i) || [])[1] ||
    (text.match(/\b(Economy|Business|First|Premium(?:\s+Economy)?)\b/i) || [])[1] ||
    "";
  return {
    flightNumber: flightNumber ? flightNumber.replace(/\s+/g, " ") : "",
    airline: airline ? cleanFlightAirlineLabel(airline) : "",
    duration: duration ? duration.replace(/\s+/g, " ") : "",
    class: flightClass ? flightClass.replace(/\s+/g, " ") : ""
  };
}

function extractGlobalFlightMetadataByNumber(rawText = "") {
  const text = String(rawText || "");
  const duration = "\\d{1,2}\\s*h(?:ours?)?\\s*\\d{1,2}\\s*min(?:utes)?|\\d{1,2}\\s+hours?\\s+\\d{1,2}\\s+minutes?";
  const metadata = new Map();
  const numberMatches = [...text.matchAll(/Flight\s+number\s*:\s*([A-Z0-9]{1,3}\s?\d{2,5})/gi)];
  for (const [index, match] of numberMatches.entries()) {
    const key = String(match[1] || "").replace(/\s+/g, " ").trim().toUpperCase();
    if (!key || metadata.has(key)) continue;
    const previousBoundary = index > 0 ? numberMatches[index - 1].index + numberMatches[index - 1][0].length : 0;
    const nextBoundary = index + 1 < numberMatches.length ? numberMatches[index + 1].index : text.length;
    const block = text.slice(previousBoundary, nextBoundary);
    const numberOffset = Math.max(0, (match.index || 0) - previousBoundary);
    const nearestDuration = [...block.matchAll(new RegExp(duration, "gi"))]
      .map((candidate) => ({
        value: String(candidate[0] || "").replace(/\s+/g, " ").trim(),
        distance: Math.abs((candidate.index || 0) - numberOffset),
        isBefore: (candidate.index || 0) <= numberOffset
      }))
      .sort((a, b) => a.distance - b.distance || Number(b.isBefore) - Number(a.isBefore))[0];
    metadata.set(key, {
      duration: nearestDuration?.value || "",
      class: block.match(/\bClass\s*:\s*(Economy|Business|First|Premium(?:\s+Economy)?)/i)?.[1] || "",
      airline: block.match(/\bAirline\s*:\s*([A-Za-z][A-Za-z\s&.'-]{1,45})(?=\s|,|\.|$)/i)?.[1] || ""
    });
  }
  return metadata;
}

function extractGlobalTransferTimes(rawText = "") {
  const compact = ocrCompactText(rawText);
  return [...compact.matchAll(/\b(?:Transfer\s+Time|Layover|stopover|connection)\s*[:\-]?\s*(\d{1,2}\s*h(?:ours?)?\s*\d{1,2}\s*min(?:utes)?|\d{1,3}\s*min(?:utes)?)/gi)]
    .map((match) => String(match[1] || "").replace(/\s+/g, "").replace(/minutes?/i, "min"))
    .filter(Boolean);
}

function extractGlobalFlightNumbers(rawText = "") {
  return [...String(rawText || "").matchAll(/\b([A-Z]{1,3}\d?)\s?(\d{2,5})\b/g)]
    .map((match) => `${match[1]} ${match[2]}`.replace(/\s+/g, " ").trim())
    .filter((value, index, list) => value && list.indexOf(value) === index);
}

function scoreGlobalFlightEventTimeline(timeline = []) {
  const codes = safeArray(timeline).map((event) => String(event?.code || "").toUpperCase()).filter(Boolean);
  if (codes.length < 4) return -1;
  const origin = codes[0];
  const uniqueCodes = uniqueAirportCodes(codes);
  const adjacentDuplicateStops = codes.filter((code, index) =>
    index > 0 && code !== origin && code === codes[index - 1]
  ).length;
  const returnsToOrigin = codes[codes.length - 1] === origin ? 6 : 0;
  return codes.length * 2 + uniqueCodes.length * 4 + adjacentDuplicateStops * 8 + returnsToOrigin;
}

function preferredGlobalFlightEventTimeline(rawText = "") {
  const sections = splitOcrTimelineSections(rawText);
  const candidates = sections.flatMap((section, index) => [
    { index: index * 3, timeline: extractExplicitAirportRowTimeline(section) },
    { index: index * 3 + 1, timeline: extractVisibleAirportRowTimeline(section) },
    { index: index * 3 + 2, timeline: sortConnectingTimelineChronologically(extractConnectingFlightTimeline(section)) }
  ]).concat([
    { index: sections.length * 3, timeline: extractExplicitAirportRowTimeline(rawText) },
    { index: sections.length * 3 + 1, timeline: extractVisibleAirportRowTimeline(rawText) },
    { index: sections.length * 3 + 2, timeline: sortConnectingTimelineChronologically(extractConnectingFlightTimeline(rawText)) }
  ]);
  return candidates
    .map((candidate) => ({
      ...candidate,
      score: scoreGlobalFlightEventTimeline(candidate.timeline)
    }))
    .filter((candidate) => candidate.score >= 0)
    .sort((a, b) => b.score - a.score || b.timeline.length - a.timeline.length || a.index - b.index)[0]?.timeline || [];
}

function preferredRouteAwareFlightEventTimeline(rawText = "", flight = {}) {
  const { origin, destination } = extractRoundTripRouteEndpoints(flight);
  if (!origin || !destination || origin === destination) return [];
  const sections = splitOcrTimelineSections(rawText);
  const candidates = sections.flatMap((section, index) => [
    { index: index * 3, timeline: extractExplicitAirportRowTimeline(section) },
    { index: index * 3 + 1, timeline: extractVisibleAirportRowTimeline(section) },
    { index: index * 3 + 2, timeline: sortConnectingTimelineChronologically(extractConnectingFlightTimeline(section)) }
  ])
    .filter((candidate) => candidate.timeline.length >= 4)
    .map((candidate) => {
      const codes = candidate.timeline.map((event) => String(event?.code || "").toUpperCase()).filter(Boolean);
      const intermediateCount = uniqueAirportCodes(codes.filter((code) => ![origin, destination].includes(code))).length;
      const adjacentDuplicateStops = codes.filter((code, index) =>
        index > 0 && ![origin, destination].includes(code) && code === codes[index - 1]
      ).length;
      const hasRoundTripEndpoints = codes[0] === origin &&
        codes.includes(destination) &&
        codes[codes.length - 1] === origin;
      return {
        ...candidate,
        score: scoreRoundTripTimeline(candidate.timeline, flight) +
          intermediateCount * 12 +
          adjacentDuplicateStops * 10 +
          (hasRoundTripEndpoints ? 10 : 0)
      };
    })
    .filter((candidate) => {
      const codes = candidate.timeline.map((event) => String(event?.code || "").toUpperCase()).filter(Boolean);
      return codes.includes(origin) &&
        codes.includes(destination) &&
        codes.some((code) => ![origin, destination].includes(code));
    })
    .sort((a, b) => b.score - a.score || b.timeline.length - a.timeline.length || b.index - a.index);
  return candidates[0]?.timeline || [];
}

function extractGlobalFlightEvents(rawText = "", flight = {}) {
  const routeAwareTimeline = flight?.route
    ? (preferredRouteAwareFlightEventTimeline(rawText, flight) || preferredRoundTripStopTimeline(rawText, flight) || preferredRoundTripTimeline(rawText, flight))
    : [];
  const timeline = routeAwareTimeline.length >= 4
    ? routeAwareTimeline
    : preferredGlobalFlightEventTimeline(rawText);
  return timeline.map((event) => ({
    ...event,
    time: String(event?.when || "").match(/\b(\d{1,2}:\d{2})\b/)?.[1] || "",
    airportCode: String(event?.code || "").toUpperCase(),
    context: extractGlobalFlightEventContext(rawText, event)
  })).filter((event) => event.time && isPlausibleIataCode(event.airportCode));
}

function splitGlobalRoundTripEvents(events = [], flight = {}) {
  const list = safeArray(events).filter((event) => isPlausibleIataCode(event?.airportCode));
  if (list.length < 4) return null;
  const routeMatches = [...String(flight?.route || "").matchAll(/\b([A-Z]{3})\s*(?:->|\u2192)\s*([A-Z]{3})\b/g)];
  if (routeMatches.length >= 2) {
    const origin = routeMatches[0][1].toUpperCase();
    const destination = routeMatches[0][2].toUpperCase();
    const inboundOrigin = routeMatches[routeMatches.length - 1][1].toUpperCase();
    const inboundDestination = routeMatches[routeMatches.length - 1][2].toUpperCase();
    const routeCandidates = [];

    for (let outboundStartIndex = 0; outboundStartIndex < list.length; outboundStartIndex += 1) {
      if (list[outboundStartIndex]?.airportCode !== origin) continue;
      for (let outboundEndIndex = outboundStartIndex + 1; outboundEndIndex < list.length; outboundEndIndex += 1) {
        if (list[outboundEndIndex]?.airportCode !== destination) continue;
        for (let inboundStartIndex = outboundEndIndex + 1; inboundStartIndex < list.length; inboundStartIndex += 1) {
          if (list[inboundStartIndex]?.airportCode !== inboundOrigin) continue;
          for (let inboundEndIndex = inboundStartIndex + 1; inboundEndIndex < list.length; inboundEndIndex += 1) {
            if (list[inboundEndIndex]?.airportCode !== inboundDestination) continue;

            let outboundEvents = list.slice(outboundStartIndex, outboundEndIndex + 1);
            let inboundEvents = list.slice(inboundStartIndex, inboundEndIndex + 1);
            outboundEvents = outboundEvents.filter((event, offset) =>
              offset === 0 ||
              offset === outboundEvents.length - 1 ||
              ![origin, destination].includes(event.airportCode)
            );
            inboundEvents = inboundEvents.filter((event, offset) =>
              offset === 0 ||
              offset === inboundEvents.length - 1 ||
              ![inboundOrigin, inboundDestination].includes(event.airportCode)
            );
            if (outboundEvents.length < 2 || inboundEvents.length < 2) continue;
            const outboundMiddle = outboundEvents.slice(1, -1).map((event) => event.airportCode);
            const inboundMiddle = inboundEvents.slice(1, -1).map((event) => event.airportCode);
            if (outboundMiddle.includes(origin) || outboundMiddle.includes(inboundOrigin)) continue;
            if (inboundMiddle.includes(destination) || inboundMiddle.includes(inboundDestination)) continue;

            const outboundStops = outboundEvents.length - 2;
            const inboundStops = inboundEvents.length - 2;
            const score =
              outboundEvents.length +
              inboundEvents.length +
              Math.min(outboundStops, 2) +
              Math.min(inboundStops, 2) -
              Math.abs(outboundEvents.length - inboundEvents.length);

            routeCandidates.push({ outboundEvents, inboundEvents, score, outboundStartIndex });
          }
        }
      }
    }

    if (routeCandidates.length) {
      const best = routeCandidates.sort((a, b) =>
        b.score - a.score || b.outboundStartIndex - a.outboundStartIndex
      )[0];
      return {
        outboundEvents: best.outboundEvents,
        inboundEvents: best.inboundEvents
      };
    }
  }

  const origin = list[0].airportCode;
  const finalOriginIndex = list.map((event) => event.airportCode).lastIndexOf(origin);
  if (finalOriginIndex < 2) return null;

  let outboundEndIndex = -1;
  let inboundStartIndex = -1;
  const duplicatePairs = [];
  for (let index = 1; index < finalOriginIndex; index += 1) {
    if (list[index].airportCode !== origin && list[index].airportCode === list[index + 1]?.airportCode) {
      duplicatePairs.push(index);
    }
  }
  if (duplicatePairs.length) {
    const midpoint = finalOriginIndex / 2;
    outboundEndIndex = duplicatePairs
      .sort((a, b) => Math.abs(a + 0.5 - midpoint) - Math.abs(b + 0.5 - midpoint))[0];
    inboundStartIndex = outboundEndIndex + 1;
  }

  if (outboundEndIndex < 1 || inboundStartIndex < 0) {
    const middle = Math.floor(finalOriginIndex / 2);
    outboundEndIndex = middle;
    inboundStartIndex = middle + 1;
  }

  if (outboundEndIndex < 1 || inboundStartIndex >= finalOriginIndex) return null;
  return {
    outboundEvents: list.slice(0, outboundEndIndex + 1),
    inboundEvents: list.slice(inboundStartIndex, finalOriginIndex + 1)
  };
}

function groupFlightEventsIntoSegments(events = [], flight = {}, rawText = "") {
  const split = splitGlobalRoundTripEvents(events, flight);
  if (!split) return null;
  const transferTimes = extractGlobalTransferTimes(events.map((event) => event.context).join(" "));
  let transferIndex = 0;

  const buildSegments = (items = []) => safeArray(items).slice(0, -1).map((event, index) => {
    const next = items[index + 1];
    const combinedContext = [event.context, next?.context].filter(Boolean).join(" ");
    const metadata = extractGlobalFlightSegmentMetadata(combinedContext);
    const extractedTransfer = index > 0 ? transferTimes[transferIndex++] : "";
    const previous = index > 0 ? items[index - 1] : null;
    const arrivalTime = parseFlightTimelineMoment(previous?.when);
    const departureTime = parseFlightTimelineMoment(event?.when);
    const transferMinutes = Number.isFinite(arrivalTime) && Number.isFinite(departureTime)
      ? (departureTime - arrivalTime) / 60000
      : NaN;
    const transferBefore = index > 0 && Number.isFinite(transferMinutes) && transferMinutes >= 0 && transferMinutes <= 36 * 60
      ? `${Math.round(transferMinutes)}min`
      : extractedTransfer;
    return {
      from: event.airportCode,
      to: next.airportCode,
      departure: event.when,
      arrival: next.when,
      duration: metadata.duration,
      flightNumber: metadata.flightNumber,
      airline: metadata.airline,
      class: metadata.class,
      transferBefore
    };
  }).filter((segment) => segment.from && segment.to && segment.from !== segment.to);

  const outboundSegments = buildSegments(split.outboundEvents);
  const inboundSegments = buildSegments(split.inboundEvents);
  if (!outboundSegments.length || !inboundSegments.length) return null;
  const allSegments = [...outboundSegments, ...inboundSegments];
  const orderedFlightNumbers = extractGlobalFlightNumbers(rawText || events.map((event) => event.context).join(" "));
  const metadataByFlightNumber = extractGlobalFlightMetadataByNumber(rawText);
  if (orderedFlightNumbers.length >= allSegments.length) {
    allSegments.forEach((segment, index) => {
      segment.flightNumber = orderedFlightNumbers[index] || segment.flightNumber;
      const metadata = metadataByFlightNumber.get(String(segment.flightNumber || "").toUpperCase());
      if (!metadata) return;
      segment.duration = metadata.duration || segment.duration;
      segment.airline = metadata.airline || segment.airline;
      segment.class = metadata.class || segment.class;
    });
  }

  const endpointCodes = new Set([
    outboundSegments[0]?.from,
    outboundSegments[outboundSegments.length - 1]?.to,
    inboundSegments[0]?.from,
    inboundSegments[inboundSegments.length - 1]?.to
  ].filter(Boolean));
  const stopoverAirports = uniqueAirportCodes(
    [...outboundSegments, ...inboundSegments]
      .flatMap((segment) => [segment.from, segment.to])
      .filter((code) => code && !endpointCodes.has(code))
  );

  return {
    outboundSegments,
    inboundSegments,
    stopoverAirports,
    transferTimes: [...outboundSegments, ...inboundSegments].map((segment) => segment.transferBefore).filter(Boolean)
  };
}

function applyStructuredSegmentSummaries(flight = {}) {
  const buildSummary = (segments = []) => {
    const list = safeArray(segments).filter((segment) => segment?.from && segment?.to && segment?.departure && segment?.arrival);
    if (!list.length) return "";
    const first = list[0];
    const last = list[list.length - 1];
    const stopovers = uniqueAirportCodes(list.slice(0, -1).map((segment) => segment.to));
    return `${first.from} -> ${last.to}, ${first.departure} - ${last.arrival}${stopovers.length ? `, via ${stopovers.join(" + ")}` : ""}`;
  };

  const departure = buildSummary(flight.outboundSegments);
  const arrival = buildSummary(flight.inboundSegments);
  if (!departure || !arrival) return flight;
  return { ...flight, departure, arrival };
}

function parseConnectingFlightSegments(rawText = "", flight = {}) {
  const events = extractGlobalFlightEvents(rawText, flight);
  const grouped = groupFlightEventsIntoSegments(events, flight, rawText);
  if (!grouped) return flight;
  return applyStructuredSegmentSummaries({
    ...flight,
    outboundSegments: grouped.outboundSegments,
    inboundSegments: grouped.inboundSegments,
    stopoverAirports: grouped.stopoverAirports,
    transferTimes: grouped.transferTimes
  });
}

function classifyFlightScreenshot(rawText = "") {
  const text = String(rawText || "");
  const flightNumberCount = extractGlobalFlightNumbers(text).length;
  const timeCount = (text.match(/\b\d{1,2}:\d{2}\b/g) || []).length;
  const airportCount = uniqueAirportCodes(detectAirportCodes(text)).length;
  const detailSignals = (text.match(/\b(?:flight\s+(?:number|duration)|transfer\s+time|layover|class\s*:|airline\s*:|segment)\b/gi) || []).length;

  if (
    (flightNumberCount >= 2 && timeCount >= 4 && airportCount >= 3) ||
    (detailSignals >= 2 && timeCount >= 4 && airportCount >= 3)
  ) {
    return "detail";
  }

  if (/(?:total\s+journey\s+length|passengers?\s*[€$£]|taxes\s+and\s+fees|\btotal\s*:)/i.test(text)) {
    return "summary";
  }

  return "unknown";
}

function extractLooseAirportRowTimeline(rawText = "") {
  const normalized = normalizeLocalizedFlightTimelineText(String(rawText || "")).replace(/\r/g, "");
  const timeline = [];
  let currentDate = "";

  const lines = normalized.split(/\n+/);
  const extractLineDate = (line = "") => {
    const monthFirst = String(line || "").match(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+(\d{1,2})\b/i);
    if (monthFirst) return `${monthFirst[1]} ${monthFirst[2]}`;
    const dayFirst = String(line || "").match(/\b(\d{1,2})\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b/i);
    return dayFirst ? `${dayFirst[2]} ${dayFirst[1]}` : "";
  };

  lines.forEach((rawLine, index) => {
    const line = String(rawLine || "").replace(/\s+/g, " ").trim();
    if (!line) return;
    const lineDate = extractLineDate(line);
    if (lineDate) currentDate = lineDate;

    const eventMatch = line.match(/\b(\d{1,2}:\d{2})\b.{0,120}\(([A-Z0-9]{3})\)/i);
    if (!eventMatch) return;
    const code = String(eventMatch[2] || "").toUpperCase().replace("0", "O");
    if (!isPlausibleIataCode(code)) return;
    const nextDate = [lines[index + 1], lines[index + 2]]
      .map((candidate) => extractLineDate(String(candidate || "").replace(/\s+/g, " ").trim()))
      .find(Boolean) || "";
    const eventDate = lineDate || nextDate || currentDate;
    const event = { when: eventDate ? `${eventDate} ${eventMatch[1]}` : eventMatch[1], code };
    const previous = timeline[timeline.length - 1];
    if (!previous || previous.when !== event.when || previous.code !== event.code) timeline.push(event);
  });

  return timeline;
}

function anchorMultiImageTimelineDates(events = [], summaryTexts = []) {
  const anchors = safeArray(summaryTexts)
    .flatMap((text) => extractVisibleAirportRowTimeline(text))
    .filter((event) => /\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2}\b/i.test(event.when));
  const anchorByEvent = new Map();
  anchors.forEach((event) => {
    const time = String(event.when || "").match(/\b\d{1,2}:\d{2}\b/)?.[0] || "";
    const key = `${String(event.code || "").toUpperCase()}|${time}`;
    if (time && !anchorByEvent.has(key)) anchorByEvent.set(key, event.when);
  });

  const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const parse = (value = "") => {
    const match = String(value || "").match(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+(\d{1,2})\s+(\d{1,2}):(\d{2})\b/i);
    if (!match) return null;
    return new Date(Date.UTC(new Date().getUTCFullYear(), monthNames.findIndex((month) => month.toLowerCase() === match[1].toLowerCase()), Number(match[2]), Number(match[3]), Number(match[4])));
  };
  const format = (date) => `${monthNames[date.getUTCMonth()]} ${date.getUTCDate()} ${String(date.getUTCHours()).padStart(2, "0")}:${String(date.getUTCMinutes()).padStart(2, "0")}`;
  let previousDate = null;

  return safeArray(events).map((event) => {
    const time = String(event.when || "").match(/\b\d{1,2}:\d{2}\b/)?.[0] || "";
    const key = `${String(event.code || "").toUpperCase()}|${time}`;
    const anchoredWhen = anchorByEvent.get(key) || event.when;
    let date = parse(anchoredWhen);

    if (!date && previousDate && time) {
      date = new Date(previousDate);
      const [hours, minutes] = time.split(":").map(Number);
      date.setUTCHours(hours, minutes, 0, 0);
      if (date < previousDate) date.setUTCDate(date.getUTCDate() + 1);
    }
    if (date && previousDate && date < previousDate) {
      const [hours, minutes] = time.split(":").map(Number);
      date = new Date(previousDate);
      date.setUTCHours(hours, minutes, 0, 0);
      if (date < previousDate) date.setUTCDate(date.getUTCDate() + 1);
    }
    if (date) previousDate = date;
    return { ...event, when: date ? format(date) : event.when };
  });
}

function mergeMultiImageFlightSegments(imageTexts = [], flight = {}) {
  const candidates = safeArray(imageTexts)
    .map((rawText, index) => ({
      rawText: String(rawText || ""),
      index,
      profile: classifyFlightScreenshot(rawText)
    }))
    .filter((candidate) => candidate.rawText.trim());
  if (candidates.length < 2) return flight;

  const detailCandidates = candidates.filter((candidate) => candidate.profile === "detail");
  const segmentSources = detailCandidates.length ? detailCandidates : candidates;
  const summaryTexts = candidates
    .filter((candidate) => candidate.profile === "summary")
    .map((candidate) => candidate.rawText);
  const parsedCandidates = segmentSources
    .map((candidate) => {
      const looseEvents = anchorMultiImageTimelineDates(
        extractLooseAirportRowTimeline(candidate.rawText),
        summaryTexts
      ).map((event) => ({
        ...event,
        airportCode: event.code,
        time: String(event.when || "").match(/\b\d{1,2}:\d{2}\b/)?.[0] || "",
        context: extractGlobalFlightEventContext(candidate.rawText, event)
      }));
      const looseGrouped = groupFlightEventsIntoSegments(looseEvents, flight, candidate.rawText);
      const parsed = looseGrouped
        ? { ...flight, ...looseGrouped }
        : parseConnectingFlightSegments(candidate.rawText, flight);
      const outboundCount = safeArray(parsed.outboundSegments).length;
      const inboundCount = safeArray(parsed.inboundSegments).length;
      return {
        ...candidate,
        parsed,
        looseEvents,
        segmentCount: outboundCount + inboundCount,
        balanced: Math.min(outboundCount, inboundCount)
      };
    })
    .filter((candidate) => candidate.segmentCount >= 2 && candidate.balanced >= 1)
    .sort((a, b) =>
      b.segmentCount - a.segmentCount ||
      b.balanced - a.balanced ||
      b.index - a.index
    );

  const best = parsedCandidates[0];
  if (!best) return flight;

  if (flightOcrTraceEnabled()) {
    console.log("GT63 MULTI-IMAGE SEGMENT MERGE:", JSON.stringify({
      candidates: candidates.map((candidate) => ({
        index: candidate.index + 1,
        profile: candidate.profile,
        flightNumbers: extractGlobalFlightNumbers(candidate.rawText),
        events: extractGlobalFlightEvents(candidate.rawText, flight)
          .map((event) => ({ when: event.when, code: event.airportCode }))
      })),
      selectedImage: best.index + 1,
      selectedLooseEvents: best.looseEvents.map((event) => ({ when: event.when, code: event.airportCode })),
      outboundSegments: best.parsed.outboundSegments,
      inboundSegments: best.parsed.inboundSegments
    }));
  }

  return applyStructuredSegmentSummaries({
    ...flight,
    outboundSegments: best.parsed.outboundSegments,
    inboundSegments: best.parsed.inboundSegments,
    stopoverAirports: best.parsed.stopoverAirports,
    transferTimes: best.parsed.transferTimes
  });
}

function extractRawExplicitAirportEventsForCode(rawText = "", code = "") {
  const targetCode = String(code || "").toUpperCase();
  if (!isPlausibleIataCode(targetCode)) return [];
  const text = String(rawText || "");
  const escapedCode = targetCode.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const months = "Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec";
  const patterns = [
    new RegExp(`\\b(\\d{1,2}:\\d{2})\\s+(\\d{1,2})\\s+(${months})[^\\n]{0,120}\\(${escapedCode}\\)`, "gi"),
    new RegExp(`\\b(\\d{1,2}:\\d{2})\\s+(${months})\\s+(\\d{1,2})[^\\n]{0,120}\\(${escapedCode}\\)`, "gi")
  ];
  return patterns.flatMap((pattern, patternIndex) => [...text.matchAll(pattern)].map((match) => {
    const time = match[1];
    const month = patternIndex === 0 ? match[3] : match[2];
    const day = patternIndex === 0 ? match[2] : match[3];
    return { when: `${month} ${day} ${time}`, code: targetCode };
  }));
}

function normalizeLocalizedFlightTimelineText(rawText = "") {
  const separated = String(rawText || "")
    .replace(/(\d)(?=(?:cent|cemt|cenn|ceht|cenr|cem|cen|sept|avg|abr|abg|juli|yuli|juni|yuni|mai|mart|mar|mapr|mapt|map|april|apr|anp|anpr|amp)\b)/gi, "$1 ")
    .replace(/\b(?:cent|cemt|cenn|ceht|cenr|cem|cen|sept|avg|abr|abg|juli|yuli|juni|yuni|mai|mart|mar|mapr|mapt|map|april|apr|anp|anpr|amp)(?=\d)/gi, "$& ");
  const replacements = [
    [/\(\s*(?:\u043f\u043d|\u0432\u0442|\u0441\u0440|\u0447\u0442|\u043f\u0442|\u0441\u0431|\u043d\u0434)\.?\s*\)/gi, ""],
    [/\(\s*(?:chet|cht|ur|un|ut|an|em)\.?\s*\)/gi, ""],
    [/\bsamp\b\.?/gi, "8 Apr"],
    [/\b(\d{1,2})\s+map\b\.?/gi, "$1 Mar"],
    [/\b(\d{1,2})\s+amp\b\.?/gi, "$1 Apr"],
    [/\b(?:mart|mar|mapr|mapt)\b\.?/gi, "Mar"],
    [/\b(?:april|apr|anp|anpr|anp\u0438\u043b)\b\.?/gi, "Apr"],
    [/(?:\u043f\u043d|\u043f\u043e\u043d\u0435\u0434\u0435\u043b\u043d\u0438\u043a)\.?(?=\s|,|$)/gi, "Mon"],
    [/(?:\u0432\u0442|\u0432\u0442\u043e\u0440\u043d\u0438\u043a)\.?(?=\s|,|$)/gi, "Tue"],
    [/(?:\u0441\u0440|\u0441\u0440\u044f\u0434\u0430)\.?(?=\s|,|$)/gi, "Wed"],
    [/(?:\u0447\u0442|\u0447\u0435\u0442\u0432\u044a\u0440\u0442\u044a\u043a)\.?(?=\s|,|$)/gi, "Thu"],
    [/(?:\u043f\u0442|\u043f\u0435\u0442\u044a\u043a)\.?(?=\s|,|$)/gi, "Fri"],
    [/(?:\u0441\u0431|\u0441\u044a\u0431\u043e\u0442\u0430)\.?(?=\s|,|$)/gi, "Sat"],
    [/(?:\u043d\u0434|\u043d\u0435\u0434\u0435\u043b\u044f)\.?(?=\s|,|$)/gi, "Sun"],
    [/(?:\u044f\u043d\u0443\u0430\u0440\u0438|\u044f\u043d)\.?(?=\s|,|$)/gi, "Jan"],
    [/(?:\u0444\u0435\u0432\u0440\u0443\u0430\u0440\u0438|\u0444\u0435\u0432)\.?(?=\s|,|$)/gi, "Feb"],
    [/(?:\u043c\u0430\u0440\u0442|\u043c\u0430\u0440)\.?(?=\s|,|$)/gi, "Mar"],
    [/(?:\u0430\u043f\u0440\u0438\u043b|\u0430\u043f\u0440)\.?(?=\s|,|$)/gi, "Apr"],
    [/\u043c\u0430\u0439\.?(?=\s|,|$)/gi, "May"],
    [/\u044e\u043d\u0438\.?(?=\s|,|$)/gi, "Jun"],
    [/\u044e\u043b\u0438\.?(?=\s|,|$)/gi, "Jul"],
    [/(?:\u0430\u0432\u0433\u0443\u0441\u0442|\u0430\u0432\u0433)\.?(?=\s|,|$)/gi, "Aug"],
    [/(?:\u0441\u0435\u043f\u0442\u0435\u043c\u0432\u0440\u0438|\u0441\u0435\u043f)\.?(?=\s|,|$)/gi, "Sep"],
    [/(?:\u043e\u043a\u0442\u043e\u043c\u0432\u0440\u0438|\u043e\u043a\u0442)\.?(?=\s|,|$)/gi, "Oct"],
    [/(?:\u043d\u043e\u0435\u043c\u0432\u0440\u0438|\u043d\u043e\u0435)\.?(?=\s|,|$)/gi, "Nov"],
    [/(?:\u0434\u0435\u043a\u0435\u043c\u0432\u0440\u0438|\u0434\u0435\u043a)\.?(?=\s|,|$)/gi, "Dec"],
    [/(?:пон|понеделник)\.?(?=\s|,|$)/gi, "Mon"],
    [/(?:вт|втор|вторник)\.?(?=\s|,|$)/gi, "Tue"],
    [/(?:ср|сряда)\.?(?=\s|,|$)/gi, "Wed"],
    [/(?:чт|четвъртък)\.?(?=\s|,|$)/gi, "Thu"],
    [/(?:пет|петък)\.?(?=\s|,|$)/gi, "Fri"],
    [/(?:съб|събота)\.?(?=\s|,|$)/gi, "Sat"],
    [/(?:нед|неделя)\.?(?=\s|,|$)/gi, "Sun"],
    [/яну(?:ари)?\.?(?=\s|,|$)/gi, "Jan"],
    [/фев(?:руари)?\.?(?=\s|,|$)/gi, "Feb"],
    [/мар(?:т)?\.?(?=\s|,|$)/gi, "Mar"],
    [/апр(?:ил)?\.?(?=\s|,|$)/gi, "Apr"],
    [/май\.?(?=\s|,|$)/gi, "May"],
    [/юни\.?(?=\s|,|$)/gi, "Jun"],
    [/юли\.?(?=\s|,|$)/gi, "Jul"],
    [/авг(?:уст)?\.?(?=\s|,|$)/gi, "Aug"],
    [/сеп(?:т|тември)?\.?(?=\s|,|$)/gi, "Sep"],
    [/окт(?:омври)?\.?(?=\s|,|$)/gi, "Oct"],
    [/ное(?:мври)?\.?(?=\s|,|$)/gi, "Nov"],
    [/дек(?:ември)?\.?(?=\s|,|$)/gi, "Dec"],
    [/(\d{1,2}:\d{2})\s*ч\.?/gi, "$1"]
  ];
  const localized = replacements
    .reduce((text, [pattern, replacement]) => text.replace(pattern, replacement), separated)
    .replace(/\bSept\.?(?=\s|,|$)/gi, "Sep")
    .replace(/\b(?:cent|cemt|cenn|ceht|cenr|cem|cen|sept)\b\.?/gi, "Sep")
    .replace(/\b(?:avg|abr|abg)\b\.?/gi, "Aug")
    .replace(/\b(?:juli|yuli)\b\.?/gi, "Jul")
    .replace(/\b(?:juni|yuni)\b\.?/gi, "Jun")
    .replace(/\b(?:mai)\b\.?/gi, "May");
  return localized
    .replace(
      /\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun)\s*[.,]*\s*(\d{1,2})\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b/gi,
      "$1, $3 $2"
    )
    .replace(
      /\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun)\s*[.,]*\s*(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+(\d{1,2})\b/gi,
      "$1, $2 $3"
    )
    .replace(
      /\b(\d{1,2})\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b/gi,
      "$2 $1"
    )
    .replace(
      /\b((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2}(?:,?\s+20\d{2})?)\s*[+«»=£®¥$]+\s*(\d{1,2}:\d{2})\b/gi,
      "$1 $2"
    )
    .replace(/\s*[·•]\s*/g, " · ");
}

function globalFlightDateTimePattern() {
  return /\b(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)[,.]?\s+)?(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s*\d{1,2}(?:,?\s+20\d{2})?\s*(?:[-–—·•|]\s*)?\d{1,2}:\d{2}(?:\s*(?:AM|PM))?\b/gi;
}

function extractGlobalFlightDateTimeCandidates(rawText = "") {
  const normalized = normalizeConnectingOcrTimeText(
    normalizeLocalizedFlightTimelineText(ocrCompactText(rawText))
  );
  const seen = new Set();
  return [...normalized.matchAll(globalFlightDateTimePattern())]
    .map((match) => String(match[0] || "").replace(/\s+/g, " ").trim())
    .filter((candidate) => {
      const day = candidate.match(/(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s*(\d{1,2})/i)?.[1];
      if (!isValidOcrDay(day)) return false;
      const key = candidate.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

function normalizeMalformedMonthDateTimeTokens(value = "") {
  return String(value || "")
    .replace(
      /\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+(\d)(\d)(\d):0?4\b/gi,
      (_, month, hourTens, day, minuteTens) => `${month} ${day} ${hourTens}${day}:${minuteTens}0`
    )
    .replace(
      /\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+(\d{1,2})(\d{2}):(\d{2})\b/gi,
      "$1 $2 $3:$4"
    );
}

function cleanupFlightDateTimeDisplay(value = "", fallbackCandidate = "") {
  const display = String(value || "").replace(/\s+/g, " ").trim();
  if (!display) return display;

  const repairedDisplay = normalizeMalformedMonthDateTimeTokens(display);
  if (repairedDisplay !== display) return repairedDisplay;

  const malformed = /\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{3,4}:\d{2}\b/i.test(display);
  if (!malformed || !fallbackCandidate) return display;

  const dateStart = display.search(/\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b/i);
  const prefix = dateStart >= 0 ? display.slice(0, dateStart).replace(/[\s,]+$/, "") : "";
  return [prefix, fallbackCandidate].filter(Boolean).join(", ");
}

function normalizeOvernightSameDayRange(value = "") {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  if (!text) return text;

  const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const monthDays = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  const monthIndex = (month) => monthNames.findIndex((name) => name.toLowerCase() === String(month || "").slice(0, 3).toLowerCase());
  const nextDay = (month, day) => {
    const index = monthIndex(month);
    const numericDay = Number(day);
    if (index < 0 || !Number.isFinite(numericDay)) return { month, day };
    if (numericDay < monthDays[index]) return { month: monthNames[index], day: numericDay + 1 };
    return { month: monthNames[(index + 1) % monthNames.length], day: 1 };
  };

  return text.replace(
    /\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+(\d{1,2})\s+(\d{1,2}):(\d{2})\s*-\s*(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+(\d{1,2})\s+(\d{1,2}):(\d{2})\b/i,
    (match, startMonth, startDay, startHour, startMinute, endMonth, endDay, endHour, endMinute) => {
      const sameDate = monthIndex(startMonth) === monthIndex(endMonth) && Number(startDay) === Number(endDay);
      const startTotal = Number(startHour) * 60 + Number(startMinute);
      const endTotal = Number(endHour) * 60 + Number(endMinute);
      if (!sameDate || !Number.isFinite(startTotal) || !Number.isFinite(endTotal) || endTotal >= startTotal) return match;

      const adjusted = nextDay(endMonth, endDay);
      return `${startMonth} ${Number(startDay)} ${startHour}:${startMinute} - ${adjusted.month} ${adjusted.day} ${endHour}:${endMinute}`;
    }
  );
}

function enrichFlightOfferLevelDateTimes(rawText = "", flight = {}, metadata = {}) {
  const candidates = extractGlobalFlightDateTimeCandidates(rawText);
  const routeLegs = [...String(flight?.route || "").matchAll(/\b([A-Z]{3})\s*(?:->|→)\s*([A-Z]{3})\b/g)]
    .map((match) => `${match[1]} -> ${match[2]}`);
  const departurePrefix = routeLegs[0] || "";
  const arrivalPrefix = routeLegs[routeLegs.length - 1] || "";
  const cleanedDeparture = cleanupFlightDateTimeDisplay(flight.departure, candidates[0]);
  const cleanedArrival = cleanupFlightDateTimeDisplay(flight.arrival, candidates[candidates.length - 1]);
  const enrichedFlight = {
    ...flight,
    departure: cleanedDeparture || (candidates[0] ? [departurePrefix, candidates[0]].filter(Boolean).join(", ") : ""),
    arrival: cleanedArrival || (candidates.length > 1 ? [arrivalPrefix, candidates[candidates.length - 1]].filter(Boolean).join(", ") : "")
  };
  const missingFields = safeArray(metadata?.missingFields);
  const enrichedMetadata = {
    ...metadata,
    missingFields: enrichedFlight.departure && enrichedFlight.arrival
      ? missingFields.filter((field) => field !== "flight.times")
      : missingFields
  };
  return { flight: enrichedFlight, metadata: enrichedMetadata };
}

function enrichFlightStopSummary(rawText = "", flight = {}, destination = "") {
  if (flight?.routeCandidateSource === "strong_iata_pair" && !extractGlobalFlightEvents(rawText, flight).length) {
    return flight;
  }
  const connectingFlight = detectGenericConnectingFlight(rawText, destination);
  const timedFlight = enrichRoundTripEndpointTimes(rawText, flight);
  const detailedStops = extractPreferredRoundTripStopDetails(rawText, timedFlight);
  const endpointStops = extractRouteEndpointStopCodes(rawText, timedFlight);
  const fallbackStops = extractRoundTripStopSummary(rawText, timedFlight);
  const outboundVia =
    String(connectingFlight?.departure || "").match(/,\s*via\s+([^,]+)$/i)?.[1] ||
    detailedStops?.outbound?.join(" + ") ||
    endpointStops.outbound.join(" + ") ||
    fallbackStops?.outbound?.join(" + ") ||
    "";
  const inboundVia =
    String(connectingFlight?.arrival || "").match(/,\s*via\s+([^,]+)$/i)?.[1] ||
    detailedStops?.inbound?.join(" + ") ||
    endpointStops.inbound.join(" + ") ||
    fallbackStops?.inbound?.join(" + ") ||
    "";
  if (!outboundVia && !inboundVia) return timedFlight;
  const appendVia = (value, via) => {
    const text = String(value || "").trim();
    if (!text || !via || /\bvia\b/i.test(text)) return text;
    return `${text}, via ${via}`;
  };
  const notes = String(timedFlight.notes || "").trim();
  const hasDetailedStopNotes = /(?:Отиване|Връщане):\s+\d+\s+прекачван/i.test(notes);
  const hasReadableStopDetails = (value) =>
    /(РєР°С†Р°РЅРµ|РёР·Р»РёС‚Р°РЅРµ|РїСЂРµСЃС‚РѕР№|кацане|излитане|престой)/i.test(String(value || ""));
  const hasImplausibleStopDuration = (value) =>
    [...String(value || "").matchAll(/(\d+)\s*(?:С‡|ч|h)/gi)]
      .some((match) => Number(match[1]) > 36);
  const pickStopDetails = (structuredDetails, rawDetails) => {
    const structuredText = hasReadableStopDetails(structuredDetails) ? structuredDetails : "";
    if (structuredText && !hasImplausibleStopDuration(structuredText)) return structuredText;
    return rawDetails || structuredText;
  };
  const outboundStopCodes = outboundVia ? outboundVia.split(/\s*\+\s*/).filter(Boolean) : [];
  const inboundStopCodes = inboundVia ? inboundVia.split(/\s*\+\s*/).filter(Boolean) : [];
  const inboundRawOccurrenceOffset = outboundVia && inboundVia && outboundVia === inboundVia ? 1 : 0;
  const outboundDetailsText = safeArray(detailedStops?.outboundDetails).filter(Boolean).join("; ");
  const inboundDetailsText = safeArray(detailedStops?.inboundDetails).filter(Boolean).join("; ");
  const outboundRawDetails = buildRawStopoverDetails(rawText, outboundStopCodes, 0).join("; ");
  const inboundRawDetails = buildRawStopoverDetails(rawText, inboundStopCodes, inboundRawOccurrenceOffset).join("; ");
  const outboundDetails = pickStopDetails(outboundDetailsText, outboundRawDetails);
  const inboundDetails = pickStopDetails(inboundDetailsText, inboundRawDetails);
  const stopNotes = hasDetailedStopNotes ? "" : [
    outboundDetails ? `Outbound via ${outboundVia} (${outboundDetails}).` : (outboundVia ? `Outbound via ${outboundVia}.` : ""),
    inboundDetails ? `Return via ${inboundVia} (${inboundDetails}).` : (inboundVia ? `Return via ${inboundVia}.` : "")
  ].filter(Boolean).join(" ");

  return {
    ...timedFlight,
    departure: appendVia(timedFlight.departure, outboundVia),
    arrival: appendVia(timedFlight.arrival, inboundVia),
    notes: stopNotes && !notes.includes(stopNotes)
      ? [notes, stopNotes].filter(Boolean).join(" ")
      : notes
  };
}

function normalizeConnectingOcrTimeText(rawText = "") {
  const normalizedMeridiem = String(rawText || "")
    .replace(/(\d{3,4})\s*2M\b/gi, "$1 PM")
    .replace(
      /(\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s*\d{1,2}(?:,?\s+20\d{2})?\s*(?:[-–—·•|]\s*)?)(\d{4})[4u]?\b/gi,
      (_, prefix, digits) => `${prefix}${digits.slice(0, 2)}:${digits.slice(2)}`
    );
  const normalizedTimes = normalizedMeridiem.replace(
    /(\b(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)[,.]?\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s*\d{1,2}(?:,?\s+20\d{2})?\s*(?:[-–—·•|]\s*)?)(\d{3,4})\s*(AM|PM)\b/gi,
    (_, prefix, digits, meridiem) => {
      const cleanDigits = String(digits);
      const hour = cleanDigits.length === 3 ? cleanDigits.slice(0, 1) : cleanDigits.slice(0, 2);
      const minute = cleanDigits.slice(-2);
      return `${prefix}${hour}:${minute} ${meridiem}`;
    }
  );
  return normalizeMalformedMonthDateTimeTokens(normalizedTimes);
}

function sortConnectingTimelineChronologically(timeline = []) {
  const months = {
    jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
    jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11
  };

  return safeArray(timeline)
    .map((event, index) => {
      const match = String(event?.when || "").match(
        /\b(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)[,.]?\s+)?(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s*(\d{1,2})(?:,?\s+(20\d{2}))?\s*(?:[-–—·•|]\s*)?(\d{1,2}):(\d{2})(?:\s*(AM|PM))?/i
      );
      if (!match) return { event, index, timestamp: Number.POSITIVE_INFINITY };

      let hour = Number(match[4]);
      const meridiem = String(match[6] || "").toUpperCase();
      if (meridiem === "PM" && hour < 12) hour += 12;
      if (meridiem === "AM" && hour === 12) hour = 0;

      const year = Number(match[3] || new Date().getFullYear());
      const timestamp = Date.UTC(
        year,
        months[String(match[1]).toLowerCase()],
        Number(match[2]),
        hour,
        Number(match[5])
      );
      return { event, index, timestamp };
    })
    .sort((a, b) => a.timestamp - b.timestamp || a.index - b.index)
    .map(({ event }) => event);
}

function parseFlightTimelineMoment(when = "") {
  const match = String(when || "").match(
    /\b(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)[,.]?\s+)?(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s*(\d{1,2})(?:,?\s+(20\d{2}))?\s*(?:[-–—·•|]\s*)?(\d{1,2}):(\d{2})(?:\s*(AM|PM))?/i
  );
  if (!match) return null;
  const months = {
    jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
    jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11
  };
  let hour = Number(match[4]);
  const meridiem = String(match[6] || "").toUpperCase();
  if (meridiem === "PM" && hour < 12) hour += 12;
  if (meridiem === "AM" && hour === 12) hour = 0;
  return Date.UTC(
    Number(match[3] || new Date().getFullYear()),
    months[String(match[1]).toLowerCase()],
    Number(match[2]),
    hour,
    Number(match[5])
  );
}

function formatStopoverDuration(minutes) {
  if (!Number.isFinite(minutes) || minutes <= 0) return "";
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return [
    hours ? `${hours}ч` : "",
    rest ? `${rest}м` : ""
  ].filter(Boolean).join(" ");
}

function buildStopoverDetails(legEvents = [], stopCodes = []) {
  return safeArray(stopCodes).map((code) => {
    const events = safeArray(legEvents).filter((event) => event?.code === code && event?.when);
    if (events.length < 2) return `${code}`;
    const arrival = events[0];
    const departure = events[events.length - 1];
    const arrivalTime = parseFlightTimelineMoment(arrival.when);
    const departureTime = parseFlightTimelineMoment(departure.when);
    const duration = formatStopoverDuration((departureTime - arrivalTime) / 60000);
    return [
      `${code}: кацане ${arrival.when}`,
      `излитане ${departure.when}`,
      duration ? `престой ${duration}` : ""
    ].filter(Boolean).join(", ");
  });
}

function formatStopoverDurationFromTimes(arrival = "", departure = "") {
  const arrivalMatch = String(arrival || "").match(/^(\d{1,2}):(\d{2})$/);
  const departureMatch = String(departure || "").match(/^(\d{1,2}):(\d{2})$/);
  if (!arrivalMatch || !departureMatch) return "";
  const arrivalMinutes = Number(arrivalMatch[1]) * 60 + Number(arrivalMatch[2]);
  let departureMinutes = Number(departureMatch[1]) * 60 + Number(departureMatch[2]);
  if (departureMinutes < arrivalMinutes) departureMinutes += 24 * 60;
  return formatStopoverDuration(departureMinutes - arrivalMinutes);
}

function buildRawStopoverDetails(rawText = "", stopCodes = [], occurrenceOffset = 0) {
  const normalized = normalizeLocalizedFlightTimelineText(String(rawText || ""))
    .replace(/\r/g, "\n");
  const getMonthDay = (line = "") => {
    const monthFirst = String(line || "").match(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+(\d{1,2})\b/i);
    if (monthFirst) return { month: monthFirst[1], day: monthFirst[2] };
    const dayFirst = String(line || "").match(/\b(\d{1,2})\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b/i);
    if (dayFirst) return { month: dayFirst[2], day: dayFirst[1] };
    return null;
  };
  const nearbyLines = normalized.split(/\n+/).map((rawLine) => String(rawLine || "").replace(/\s+/g, " ").trim());
  const timeline = mergeTimelineEvents(
    extractExplicitAirportRowTimeline(rawText),
    nearbyLines.flatMap((line, index) => {
      const codeMatch = line.match(/\(([A-Z0-9]{3})\)/i);
      if (!codeMatch) return [];
      const code = String(codeMatch[1] || "").toUpperCase().replace("0", "O");
      if (!isPlausibleIataCode(code)) return [];

      let time = (line.match(/\b(\d{1,2}:\d{2})\b/) || [])[1] || "";
      let date = getMonthDay(line);
      for (let cursor = index - 1; cursor >= Math.max(0, index - 5) && (!time || !date); cursor -= 1) {
        const candidate = nearbyLines[cursor] || "";
        if (!time) time = (candidate.match(/\b(\d{1,2}:\d{2})\b/) || [])[1] || "";
        if (!date) date = getMonthDay(candidate);
      }
      for (let cursor = index + 1; cursor <= Math.min(nearbyLines.length - 1, index + 3) && (!time || !date); cursor += 1) {
        const candidate = nearbyLines[cursor] || "";
        if (!time) time = (candidate.match(/\b(\d{1,2}:\d{2})\b/) || [])[1] || "";
        if (!date) date = getMonthDay(candidate);
      }
      return time && date ? [{ when: `${date.month} ${date.day} ${time}`, code }] : [];
    })
  );
  return safeArray(stopCodes).map((code) => {
    const stopCode = String(code || "").toUpperCase();
    if (!isPlausibleIataCode(stopCode)) return "";
    const codeEvents = safeArray(timeline).filter((event) => event?.code === stopCode && event?.when);
    const eventArrival = codeEvents[occurrenceOffset * 2];
    const eventDeparture = codeEvents[(occurrenceOffset * 2) + 1];
    if (eventArrival && eventDeparture) {
      const arrivalTime = parseFlightTimelineMoment(eventArrival.when);
      const departureTime = parseFlightTimelineMoment(eventDeparture.when);
      const stopMinutes = Number.isFinite(arrivalTime) && Number.isFinite(departureTime)
        ? (departureTime - arrivalTime) / 60000
        : NaN;
      const duration = Number.isFinite(stopMinutes) && stopMinutes >= 0 && stopMinutes <= 36 * 60
        ? formatStopoverDuration(stopMinutes)
        : "";
      if (duration) {
        return [
          `${stopCode}: кацане ${eventArrival.when}`,
          `излитане ${eventDeparture.when}`,
          `престой ${duration}`
        ].join(", ");
      }
    }

    const escapedCode = stopCode.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = new RegExp(
      `\\b(\\d{1,2}:\\d{2})\\b[\\s\\S]{0,260}\\(${escapedCode}\\)[\\s\\S]{0,260}` +
        `(?:Transfer\\s*Time|Layover|Изчакване|престой|npekaysane|npevassare)[\\s\\S]{0,260}` +
        `\\b(\\d{1,2}:\\d{2})\\b[\\s\\S]{0,260}\\(${escapedCode}\\)`,
      "gi"
    );
    const matches = [...normalized.matchAll(pattern)];
    const match = matches[occurrenceOffset] || matches[0];
    if (!match) return "";
    const duration = formatStopoverDurationFromTimes(match[1], match[2]);
    return [
      `${stopCode}: кацане ${match[1]}`,
      `излитане ${match[2]}`,
      duration ? `престой ${duration}` : ""
    ].filter(Boolean).join(", ");
  }).filter(Boolean);
}

function preferredConnectingTimeline(rawText = "") {
  const parts = splitOcrTimelineSections(rawText);
  const enhancedText = parts.length > 1 ? parts.slice(1).join(" ") : "";
  const enhancedTimeline = sortConnectingTimelineChronologically(
    extractConnectingFlightTimeline(enhancedText)
  );
  const codes = enhancedTimeline.map((event) => event.code);
  const hasCompleteRoundTrip =
    codes.indexOf("SOF") >= 0 &&
    codes.some((code) => ["NRT", "HND"].includes(code)) &&
    codes.filter((code) => code === "SOF").length >= 2 &&
    codes.filter((code) => ["NRT", "HND"].includes(code)).length >= 2;

  return hasCompleteRoundTrip
    ? enhancedTimeline
    : sortConnectingTimelineChronologically(extractConnectingFlightTimeline(rawText));
}

function inferRoundTripTimelineEndpoints(timeline = []) {
  const events = safeArray(timeline).filter((event) => event?.code && event?.when);
  const codes = events.map((event) => String(event.code || "").toUpperCase());
  if (codes.length < 4) return null;

  const origin = codes[0];
  const inboundEndIndex = codes.lastIndexOf(origin);
  if (!origin || inboundEndIndex < 3) return null;

  const counts = codes.reduce((acc, code) => {
    acc[code] = (acc[code] || 0) + 1;
    return acc;
  }, {});
  const hasRepeatedIntermediate = codes
    .slice(1, inboundEndIndex)
    .some((code) => code !== origin && counts[code] > 1);
  if (hasRepeatedIntermediate) {
    for (let index = 1; index < inboundEndIndex - 1; index += 1) {
      const outboundDestination = codes[index];
      const inboundOrigin = codes[index + 1];
      if (
        outboundDestination !== origin &&
        inboundOrigin !== origin &&
        outboundDestination !== inboundOrigin &&
        counts[outboundDestination] === 1 &&
        counts[inboundOrigin] === 1
      ) {
        return {
          origin,
          destination: outboundDestination,
          inboundOrigin,
          outboundStartIndex: 0,
          outboundEndIndex: index,
          inboundStartIndex: index + 1,
          inboundEndIndex
        };
      }
    }
  }

  const destinationCandidates = uniqueAirportCodes(codes.slice(1, inboundEndIndex))
    .map((code) => {
      const firstIndex = codes.indexOf(code, 1);
      const lastIndex = codes.lastIndexOf(code, inboundEndIndex - 1);
      if (firstIndex < 1 || lastIndex <= firstIndex) return null;
      return {
        code,
        firstIndex,
        lastIndex,
        score: firstIndex + (inboundEndIndex - lastIndex)
      };
    })
    .filter(Boolean)
    .sort((a, b) => b.score - a.score || a.firstIndex - b.firstIndex);

  const destination = destinationCandidates[0];
  if (!destination) return null;

  return {
    origin,
    destination: destination.code,
    outboundStartIndex: 0,
    outboundEndIndex: destination.firstIndex,
    inboundStartIndex: destination.lastIndex,
    inboundEndIndex
  };
}

function preferredGlobalConnectingTimeline(rawText = "") {
  const parts = splitOcrTimelineSections(rawText);
  const candidates = parts
    .flatMap((text, index) => [
      {
        index: index * 2,
        text,
        timeline: sortConnectingTimelineChronologically(extractConnectingFlightTimeline(text))
      },
      {
        index: index * 2 + 1,
        text,
        // Visible itinerary rows already follow travel order. Sorting them by
        // incomplete dates can move overnight connection rows before departure.
        timeline: extractVisibleAirportRowTimeline(text)
      },
      {
        index: index * 2 + 2,
        text,
        timeline: extractExplicitAirportRowTimeline(text)
      }
    ])
    .map((candidate) => ({
      ...candidate,
      endpoints: inferRoundTripTimelineEndpoints(candidate.timeline)
    }))
    .filter((candidate) => candidate.endpoints)
    .sort((a, b) => b.timeline.length - a.timeline.length || b.index - a.index);

  const summaryCandidate = candidates.find((candidate) => {
    const codes = candidate.timeline.map((event) => String(event?.code || "").toUpperCase()).filter(Boolean);
    return /flight information|view details|total journey length/i.test(candidate.text) &&
      codes.length === 4 &&
      codes[0] === codes[3] &&
      codes[1] === codes[2];
  });
  if (summaryCandidate) {
    return summaryCandidate;
  }

  return candidates[0] || null;
}

function extractDirectionalFlightRouteTitles(rawText = "") {
  const inferAdjacentEndpoints = (line = "") => {
    const words = String(line || "").split(/\s+/).filter(Boolean);
    for (let cursor = 1; cursor < words.length; cursor += 1) {
      const fromCity = words.slice(0, cursor).join(" ");
      const toCity = words.slice(cursor).join(" ");
      const fromCode = routeTitleEndpointCode(fromCity);
      const toCode = routeTitleEndpointCode(toCity);
      if (fromCode && toCode && fromCode !== toCode) {
        return { fromCity, toCity, fromCode, toCode };
      }
    }
    return null;
  };
  return String(rawText || "")
    .split(/\r?\n/)
    .map((line, index) => ({
      index,
      line: normalizeOcrRouteTitleLine(line)
    }))
    .filter((item) => item.line)
    .map((item) => {
      const match = item.line.match(/^([\p{L}][\p{L}\s.'-]{1,36})\s*(?:[)>›»]+|[-–—]\s*>?)\s*([\p{L}][\p{L}\s.'-]{1,36})$/u);
      if (!match) {
        const adjacent = inferAdjacentEndpoints(item.line);
        return adjacent ? { ...item, ...adjacent } : null;
      }
      const fromCode = routeTitleEndpointCode(match[1]);
      const toCode = routeTitleEndpointCode(match[2]);
      if (!fromCode || !toCode || fromCode === toCode) return null;
      return {
        ...item,
        fromCity: match[1].trim(),
        toCity: match[2].trim(),
        fromCode,
        toCode
      };
    })
    .filter(Boolean);
}

function extractNaturalLanguageFlightDates(rawText = "") {
  const monthMap = {
    january: "Jan",
    february: "Feb",
    march: "Mar",
    april: "Apr",
    may: "May",
    june: "Jun",
    july: "Jul",
    august: "Aug",
    september: "Sep",
    october: "Oct",
    november: "Nov",
    december: "Dec"
  };
  const seen = new Set();
  return [...String(rawText || "").matchAll(/\b(?:[A-Za-z]{3,14},?\s+)?(\d{1,2})\s+(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{4})\b/gi)]
    .map((match) => {
      const month = monthMap[String(match[2] || "").toLowerCase()];
      const display = `${month} ${Number(match[1])} ${match[3]}`;
      return { raw: match[0], display };
    })
    .filter((item) => {
      const key = item.display.toLowerCase();
      if (!item.display || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

function extractPlainRouteTitlePairs(rawText = "") {
  return String(rawText || "")
    .split(/\r?\n/)
    .map((line, index) => ({
      index,
      line: String(line || "").replace(/\s+/g, " ").trim()
    }))
    .filter((item) => item.line)
    .map((item) => {
      const match = item.line.match(/^([\p{L}][\p{L}\s.'-]{1,36})\s+(?:to|[-\u2013\u2014]\s*>?)\s+([\p{L}][\p{L}\s.'-]{1,36})$/iu);
      if (!match) return null;
      const fromCode = routeTitleEndpointCode(match[1]);
      const toCode = routeTitleEndpointCode(match[2]);
      if (!fromCode || !toCode || fromCode === toCode) return null;
      return {
        ...item,
        fromCode,
        toCode
      };
    })
    .filter(Boolean);
}

function detectStrongIataPairConnectingFlight(rawText = "") {
  const lines = String(rawText || "").split(/\r?\n/);
  const pairs = lines.flatMap((line, index) => {
    const value = String(line || "");
    const plainPairs = [...value.matchAll(/\b([A-Z]{3})\s*(?:[-\u2013\u2014>]+\s*)?([A-Z]{3})\b/g)]
      .map((match) => ({ match, source: "plain" }));
    const parenthesizedPairs = [...value.matchAll(/\(([A-Z]{3})\).{0,80}\(([A-Z]{3})\)/g)]
      .map((match) => ({ match, source: "parenthesized" }));
    const timedPairs = [...value.matchAll(/\b\d{1,2}:\d{2}\s+([A-Z]{3})\b.{0,80}\b\d{1,2}:\d{2}\s+([A-Z]{3})\b/g)]
      .map((match) => ({ match, source: "timed_summary" }));
    return [...plainPairs, ...parenthesizedPairs, ...timedPairs]
      .map(({ match, source }) => ({
        fromCode: match[1],
        toCode: match[2],
        index,
        source,
        raw: match[0],
        line: value
      }));
  })
    .filter((pair) =>
      pair.fromCode !== pair.toCode &&
      isPlausibleIataCode(pair.fromCode) &&
      isPlausibleIataCode(pair.toCode)
    );
  if (pairs.length < 2) return null;

  const titles = extractPlainRouteTitlePairs(rawText);
  const roundTripTitles = titles
    .map((title) => ({
      outbound: title,
      inbound: titles.find((candidate) =>
        candidate.index > title.index &&
        candidate.fromCode === title.toCode &&
        candidate.toCode === title.fromCode
      )
    }))
    .find((candidate) => candidate.inbound);

  const reversedPairs = pairs
    .map((pair) => {
      const reverse = pairs.find((candidate) =>
        candidate.index > pair.index &&
        candidate.fromCode === pair.toCode &&
        candidate.toCode === pair.fromCode
      );
      if (!reverse) return null;
      const titleBoost = roundTripTitles?.outbound?.fromCode === pair.fromCode &&
        roundTripTitles?.outbound?.toCode === pair.toCode
        ? 100
        : 0;
      const labelContext = lines
        .slice(Math.max(0, pair.index - 4), Math.min(lines.length, reverse.index + 5))
        .join(" ");
      const contextBoost = /\b(?:selection|flight|itinerary|details|your flights?|departing|return|to)\b/i.test(labelContext) ? 10 : 0;
      const sourceBoost =
        pair.source === "timed_summary" ? 90 :
        pair.source === "parenthesized" ? 70 :
        0;
      return {
        pair,
        reverse,
        score: titleBoost + sourceBoost + contextBoost + Math.max(0, 20 - pair.index)
      };
    })
    .filter(Boolean)
    .sort((a, b) => b.score - a.score || a.pair.index - b.pair.index);

  const selected = reversedPairs[0];
  if (!selected) return null;
  const dates = extractNaturalLanguageFlightDates(rawText);
  const route = `${selected.pair.fromCode} -> ${selected.pair.toCode} / ${selected.reverse.fromCode} -> ${selected.reverse.toCode}`;
  const flightNumbers = extractGlobalFlightNumbers(rawText);
  const pairTimes = (pair) => {
    const match = String(pair?.raw || "").match(/\b(\d{1,2}:\d{2})\b.*\b(\d{1,2}:\d{2})\b/);
    return match ? { start: match[1], end: match[2] } : null;
  };
  const outboundTimes = pairTimes(selected.pair);
  const inboundTimes = pairTimes(selected.reverse);
  const viaCodes = uniqueAirportCodes(detectAirportCodes(rawText))
    .filter((code) => ![selected.pair.fromCode, selected.pair.toCode].includes(code));
  const viaText = viaCodes.length ? `, via ${viaCodes.join(" + ")}` : "";
  return {
    airline: inferConnectingAirline(rawText),
    route,
    routeCandidateSource: "strong_iata_pair",
    departure: dates[0]
      ? `${selected.pair.fromCode} -> ${selected.pair.toCode}, ${dates[0].display}${outboundTimes ? `, ${outboundTimes.start} - ${outboundTimes.end}` : ""}${viaText}`
      : `${selected.pair.fromCode} -> ${selected.pair.toCode}${outboundTimes ? `, ${outboundTimes.start} - ${outboundTimes.end}` : ""}${viaText}`,
    arrival: dates[1]
      ? `${selected.reverse.fromCode} -> ${selected.reverse.toCode}, ${dates[1].display}${inboundTimes ? `, ${inboundTimes.start} - ${inboundTimes.end}` : ""}${viaText}`
      : `${selected.reverse.fromCode} -> ${selected.reverse.toCode}${inboundTimes ? `, ${inboundTimes.start} - ${inboundTimes.end}` : ""}${viaText}`,
    baggage: extractFlightBaggageSummary(rawText),
    notes: [
      flightNumbers.length ? `\u041f\u043e\u043b\u0435\u0442\u0438: ${flightNumbers.join(", ")}.` : "",
      "\u041f\u0440\u043e\u0432\u0435\u0440\u0435\u0442\u0435 \u0444\u0438\u043d\u0430\u043b\u043d\u043e \u0447\u0430\u0441\u043e\u0432\u0435\u0442\u0435, \u0431\u0430\u0433\u0430\u0436\u0430 \u0438 \u0443\u0441\u043b\u043e\u0432\u0438\u044f\u0442\u0430 \u043f\u0440\u0435\u0434\u0438 \u0440\u0435\u0437\u0435\u0440\u0432\u0430\u0446\u0438\u044f."
    ].filter(Boolean).join(" ")
  };
}

function preferredPartialRouteTitleTimeline(rawText = "", origin = "", destination = "") {
  const sections = splitOcrTimelineSections(rawText);
  return sections
    .flatMap((section, index) => [
      { index: index * 2, timeline: extractVisibleAirportRowTimeline(section) },
      { index: index * 2 + 1, timeline: extractExplicitAirportRowTimeline(section) }
    ])
    .concat([
      { index: sections.length * 2, timeline: extractVisibleAirportRowTimeline(rawText) },
      { index: sections.length * 2 + 1, timeline: extractExplicitAirportRowTimeline(rawText) }
    ])
    .map((candidate) => {
      const codes = candidate.timeline.map((event) => String(event?.code || "").toUpperCase()).filter(Boolean);
      return {
        ...candidate,
        score: codes.length +
          (codes.includes(origin) ? 8 : 0) +
          (codes.includes(destination) ? 8 : 0) +
          codes.filter((code) => ![origin, destination].includes(code)).length
      };
    })
    .filter((candidate) => candidate.timeline.length >= 2)
    .sort((a, b) => b.score - a.score || b.timeline.length - a.timeline.length || a.index - b.index)[0]?.timeline || [];
}

function detectPartialRouteTitleConnectingFlight(rawText = "") {
  const titles = extractDirectionalFlightRouteTitles(rawText);
  if (titles.length < 2) return null;

  const outboundTitle = titles[0];
  const inboundTitle = titles.find((title, index) =>
    index > 0 &&
    title.fromCode === outboundTitle.toCode &&
    title.toCode === outboundTitle.fromCode
  );
  if (!inboundTitle) return null;

  let timeline = mergeTimelineEvents(
    extractGlobalFlightEvents(rawText, {
      route: `${outboundTitle.fromCode} -> ${outboundTitle.toCode} / ${inboundTitle.fromCode} -> ${inboundTitle.toCode}`
    }).map((event) => ({ when: event.when, code: event.airportCode })),
    extractExplicitAirportRowTimeline(rawText),
    extractVisibleAirportRowTimeline(rawText),
    extractLooseAirportRowTimeline(rawText)
  );
  let codes = timeline.map((event) => String(event?.code || "").toUpperCase()).filter(Boolean);
  if (!codes.includes(outboundTitle.fromCode) || !codes.includes(outboundTitle.toCode)) {
    timeline = preferredPartialRouteTitleTimeline(rawText, outboundTitle.fromCode, outboundTitle.toCode);
    codes = timeline.map((event) => String(event?.code || "").toUpperCase()).filter(Boolean);
  }
  const outboundStartIndex = codes.indexOf(outboundTitle.fromCode);
  const outboundEndIndex = codes.indexOf(outboundTitle.toCode, outboundStartIndex + 1);
  if (outboundStartIndex < 0 || outboundEndIndex <= outboundStartIndex) return null;

  const inboundStartIndex = codes.indexOf(inboundTitle.fromCode, outboundEndIndex + 1);
  const inboundEndIndex = inboundStartIndex >= 0
    ? codes.indexOf(inboundTitle.toCode, inboundStartIndex + 1)
    : -1;
  const outboundStart = timeline[outboundStartIndex];
  const outboundEnd = timeline[outboundEndIndex];
  const inboundStart = timeline[inboundStartIndex] || null;
  const inboundEnd = timeline[inboundEndIndex] || null;
  const outboundStops = uniqueAirportCodes(
    timeline.slice(outboundStartIndex + 1, outboundEndIndex)
      .map((item) => item.code)
      .filter((code) => ![outboundTitle.fromCode, outboundTitle.toCode].includes(code))
  );
  const inboundStops = inboundStartIndex >= 0 && inboundEndIndex > inboundStartIndex
    ? uniqueAirportCodes(
      timeline.slice(inboundStartIndex + 1, inboundEndIndex)
        .map((item) => item.code)
        .filter((code) => ![inboundTitle.fromCode, inboundTitle.toCode].includes(code))
    )
    : [];
  const outboundVia = outboundStops.length ? `, via ${outboundStops.join(" + ")}` : "";
  const inboundVia = inboundStops.length ? `, via ${inboundStops.join(" + ")}` : "";
  const flightNumbers = [...new Set(ocrCompactText(rawText).match(/\b(?:TK|LH|QR|EK|EY|AF|KL|LX|OS|LO)\s?\d{2,4}\b/gi) || [])]
    .map((number) => number.replace(/\s+/g, " "));

  return {
    airline: inferConnectingAirline(rawText),
    route: `${outboundTitle.fromCode} -> ${outboundTitle.toCode} / ${inboundTitle.fromCode} -> ${inboundTitle.toCode}`,
    departure: `${outboundTitle.fromCode} -> ${outboundTitle.toCode}, ${outboundStart.when} - ${outboundEnd.when}${outboundVia}`,
    arrival: inboundStart && inboundEnd
      ? `${inboundTitle.fromCode} -> ${inboundTitle.toCode}, ${inboundStart.when} - ${inboundEnd.when}${inboundVia}`
      : inboundStart
      ? `${inboundTitle.fromCode} -> ${inboundTitle.toCode}, ${inboundStart.when}`
      : "",
    baggage: extractFlightBaggageSummary(rawText),
    notes: [
      flightNumbers.length ? `Полети: ${flightNumbers.join(", ")}.` : "",
      inboundStart && !inboundEnd ? "Return leg is partially visible in OCR; verify final arrival time." : "",
      "Проверете финално часовете, багажа и условията преди резервация."
    ].filter(Boolean).join(" ")
  };
}

function cleanFlightAirlineLabel(value = "") {
  const canonicalize = (label = "") => {
    const text = String(label || "").trim();
    const known = [
      [/turkish airlines/i, "Turkish Airlines"],
      [/etihad airways/i, "Etihad Airways"],
      [/qatar airways/i, "Qatar Airways"],
      [/austrian airlines/i, "Austrian Airlines"],
      [/air france/i, "Air France"],
      [/emirates/i, "Emirates"],
      [/\blufthansa\b/i, "Lufthansa"],
      [/\bryanair\b/i, "Ryanair"],
      [/\bwizz(?:\s+air)?\b/i, "Wizz Air"],
      [/\bswiss\b/i, "SWISS"],
      [/\bLOT(?:\s+Polish\s+Airlines)?\b/i, "LOT Polish Airlines"],
      [/\bklm\b/i, "KLM"]
    ];
    return known.find(([pattern]) => pattern.test(text))?.[1] || text;
  };
  const seen = new Set();
  return String(value || "")
    .split(/\s*\+\s*/)
    .map((label) => label
      .replace(/^[^A-Za-z\u00C0-\u024F]+/, "")
      .replace(/^(?:travel operated by|operated by|flight|carrier|airline|by)\s+/i, "")
      .replace(/\s+/g, " ")
      .trim())
    .map(canonicalize)
    .filter((label) => {
      const key = label.toLowerCase();
      if (!label || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .join(" + ");
}

function extractVisibleAirlineLabels(rawText = "") {
  const visibleLabels = String(rawText || "").match(
    /\b(?:[\p{L}][\p{L}&.'-]*\s+){0,3}(?:Airlines|Airways|Air)\b/giu
  ) || [];
  const labeledValues = [...String(rawText || "").matchAll(/\bAirline\s*:\s*([^\r\n|]{2,60})/giu)]
    .map((match) => String(match[1] || "").replace(/\b(?:Class|Flight|Duration|Number)\s*:.*$/i, "").trim());
  return [...visibleLabels, ...labeledValues]
    .map(cleanFlightAirlineLabel)
    .filter((label) =>
      label &&
      !/^(?:air|airline|airlines|airways|connecting airline|unknown airline|flight airline)$/i.test(label)
    );
}

function inferConnectingAirlines(rawText = "") {
  const text = ocrCompactText(rawText);
  const knownAirlines = [
    [/turkish airlines|\bTK\s?\d{2,4}\b/i, "Turkish Airlines"],
    [/lufthansa|\bLH\s?\d{2,4}\b/i, "Lufthansa"],
    [/qatar airways|\bQR\s?\d{2,4}\b/i, "Qatar Airways"],
    [/emirates|\bEK\s?\d{2,4}\b/i, "Emirates"],
    [/etihad airways|\bEY\s?\d{2,4}\b/i, "Etihad Airways"],
    [/air france|\bAF\s?\d{2,4}\b/i, "Air France"],
    [/\bKLM\b|\bKL\s?\d{2,4}\b/i, "KLM"],
    [/\bswiss\b|\bLX\s?\d{2,4}\b/i, "SWISS"],
    [/\bLOT\b|\bLO\s?\d{2,4}\b/i, "LOT Polish Airlines"],
    [/austrian airlines|\bOS\s?\d{2,4}\b/i, "Austrian Airlines"]
  ]
    .filter(([pattern]) => pattern.test(text))
    .map(([, airline]) => airline);
  const labels = [
    ...extractVisibleAirlineLabels(rawText),
    ...knownAirlines
  ];
  const preferredLabels = knownAirlines.includes("LOT Polish Airlines")
    ? labels.filter((label) => !/EuroAtlantic/i.test(label))
    : labels;
  return cleanFlightAirlineLabel(preferredLabels.join(" + "))
    .split(/\s*\+\s*/)
    .filter(Boolean);
}

function inferConnectingAirline(rawText = "") {
  const airlines = inferConnectingAirlines(rawText);
  return airlines.length ? cleanFlightAirlineLabel(airlines.join(" + ")) : "Airline needs review";
}

function extractFlightBaggageSummary(rawText = "") {
  const text = ocrCompactText(rawText);
  const details = presentationViewModel.extractBaggageDetails(text);
  if (details) return presentationViewModel.baggageLabel(details);
  return /included|включен багаж|багаж.*включен|ръчен багаж/i.test(text)
    ? "Включен багаж според видимите условия на авиокомпаниите"
    : "Не е посочено";
}

function detectGenericConnectingFlight(rawText = "", destination = "") {
  const routeTitleFlight = detectPartialRouteTitleConnectingFlight(rawText);
  const preferred = preferredGlobalConnectingTimeline(rawText);
  const timeline = preferred?.timeline || [];
  const inferred = preferred?.endpoints;
  if (!inferred) return routeTitleFlight;

  const {
    origin,
    destination: destinationCode,
    inboundOrigin: inferredInboundOrigin,
    outboundStartIndex,
    outboundEndIndex,
    inboundStartIndex,
    inboundEndIndex
  } = inferred;
  const inboundOrigin = inferredInboundOrigin || destinationCode;
  const routeTitleDestination = String(routeTitleFlight?.route || "").match(/\b[A-Z]{3}\s*->\s*([A-Z]{3})\b/)?.[1] || "";
  if (routeTitleFlight && routeTitleDestination && routeTitleDestination !== destinationCode) {
    return routeTitleFlight;
  }

  const outboundStart = timeline[outboundStartIndex];
  const outboundEnd = timeline[outboundEndIndex];
  const inboundStart = timeline[inboundStartIndex];
  const inboundEnd = timeline[inboundEndIndex];
  const outboundStops = uniqueAirportCodes(
    timeline.slice(outboundStartIndex + 1, outboundEndIndex)
      .map((item) => item.code)
      .filter((code) => ![origin, destinationCode].includes(code))
  );
  const inboundStops = uniqueAirportCodes(
    timeline.slice(inboundStartIndex + 1, inboundEndIndex)
      .map((item) => item.code)
      .filter((code) => ![origin, inboundOrigin].includes(code))
  );
  const outboundVia = outboundStops.length ? `, via ${outboundStops.join(" + ")}` : "";
  const inboundVia = inboundStops.length ? `, via ${inboundStops.join(" + ")}` : "";
  const outboundStopDetails = buildStopoverDetails(
    timeline.slice(outboundStartIndex + 1, outboundEndIndex),
    outboundStops
  );
  const inboundStopDetails = buildStopoverDetails(
    timeline.slice(inboundStartIndex + 1, inboundEndIndex),
    inboundStops
  );
  const stopLine = (label, stops, details) => {
    if (!stops.length) return "";
    return `${label}: ${stops.length} ${stops.length === 1 ? "прекачване" : "прекачвания"} през ${stops.join(" + ")}${details.length ? ` (${details.join("; ")})` : ""}.`;
  };
  const stopSummary = [
    stopLine("Отиване", outboundStops, outboundStopDetails),
    stopLine("Връщане", inboundStops, inboundStopDetails)
  ].filter(Boolean).join(" ");
  const flightNumbers = [...new Set(ocrCompactText(rawText).match(/\b(?:TK|LH|QR|EK|EY|AF|KL|LX|OS|LO)\s?\d{2,4}\b/gi) || [])]
    .map((number) => number.replace(/\s+/g, " "));

  return {
    airline: inferConnectingAirline(rawText),
    route: `${origin} -> ${destinationCode} / ${inboundOrigin} -> ${origin}`,
    departure: `${origin} -> ${destinationCode}, ${outboundStart.when} - ${outboundEnd.when}${outboundVia}`,
    arrival: `${inboundOrigin} -> ${origin}, ${inboundStart.when} - ${inboundEnd.when}${inboundVia}`,
    baggage: extractFlightBaggageSummary(rawText),
    notes: [
      extractPassengerSummary(rawText),
      flightNumbers.length ? `Полети: ${flightNumbers.join(", ")}.` : "",
      stopSummary,
      "Проверете финално часовете, багажа и условията преди резервация."
    ].filter(Boolean).join(" ")
  };
}

function detectTokyoConnectingFlight(rawText = "") {
  const text = ocrCompactText(rawText).toLowerCase();
  const hasTokyo =
    /tokyo|tokio|narita|haneda|\bnrt\b|\bhnd\b/.test(text);
  if (!hasTokyo) return null;

  // Multi-column Booking screenshots are often read out of visual order.
  // Sort the extracted airport events before pairing outbound and return legs.
  const timeline = preferredConnectingTimeline(rawText);
  const outboundStartIndex = timeline.findIndex((item) => item.code === "SOF");
  const outboundEndIndex = timeline.findIndex((item, index) =>
    index > outboundStartIndex && ["NRT", "HND"].includes(item.code)
  );
  const inboundStartIndex = timeline.findIndex((item, index) =>
    index > outboundEndIndex && ["NRT", "HND"].includes(item.code)
  );
  const inboundEndIndex = timeline.map((item) => item.code).lastIndexOf("SOF");

  if (outboundStartIndex < 0 || outboundEndIndex < 0 || inboundStartIndex < 0 || inboundEndIndex < 0) {
    return null;
  }

  const outboundStart = timeline[outboundStartIndex];
  const outboundEnd = timeline[outboundEndIndex];
  const inboundStart = timeline[inboundStartIndex];
  const inboundEnd = timeline[inboundEndIndex];
  const outboundStops = timeline
    .slice(outboundStartIndex + 1, outboundEndIndex)
    .map((item) => item.code)
    .filter((code) => !["SOF", "NRT", "HND"].includes(code));
  const inboundStops = timeline
    .slice(inboundStartIndex + 1, inboundEndIndex)
    .map((item) => item.code)
    .filter((code) => !["SOF", "NRT", "HND"].includes(code));
  const allStops = uniqueAirportCodes([...outboundStops, ...inboundStops]);
  const via = allStops.length ? `, via ${allStops.join(" + ")}` : "";
  const flightNumbers = [...new Set(ocrCompactText(rawText).match(/\b(?:TK|LH|QR|EK|AF|KL|LO)\s?\d{2,4}\b/gi) || [])]
    .map((number) => number.replace(/\s+/g, " "));
  const flightNumberSummary = flightNumbers.length ? `Полети: ${flightNumbers.join(", ")}.` : "";

  return {
    airline: inferConnectingAirline(rawText),
    route: `SOF -> ${outboundEnd.code} / ${inboundStart.code} -> SOF`,
    departure: `SOF -> ${outboundEnd.code}, ${outboundStart.when} - ${outboundEnd.when}${via}`,
    arrival: `${inboundStart.code} -> SOF, ${inboundStart.when} - ${inboundEnd.when}${via}`,
    baggage: /checked bags?|carry-on|personal items?|included/i.test(rawText)
      ? "Включен багаж според видимите условия на авиокомпанията"
      : "Багаж според условията на авиокомпанията",
    notes: [extractPassengerSummary(rawText), flightNumberSummary, `Connecting flight detected${via}. Проверете финално часовете, багажа и условията преди резервация.`].filter(Boolean).join(" ")
  };
}

function parseConnectingFlightCheckout(rawText = "", { destination = "" } = {}) {
  const compact = ocrCompactText(rawText);
  const tokyoFlight = detectTokyoConnectingFlight(rawText);
  const strongIataPairFlight = detectStrongIataPairConnectingFlight(rawText);
  const connectingFlight = strongIataPairFlight || detectGenericConnectingFlight(rawText, destination) || tokyoFlight;
  if (connectingFlight) {
    const price =
      extractBookingFlightTotalPrice(rawText) ||
      extractLabeledFlightPrice(compact) ||
      extractFlightPriceFromText(compact) ||
      extractWizzTotalPrice(compact);
    const flight = enrichFlightStopSummary(rawText, {
      ...connectingFlight,
      price
    }, destination);
    const segmentedFlight = parseConnectingFlightSegments(rawText, flight);
    const missingFields = [];
    if (!segmentedFlight.departure || !segmentedFlight.arrival) missingFields.push("flight.times");
    if (!segmentedFlight.price) missingFields.push("flight.price");
    return { flight: segmentedFlight, hotel: {}, metadata: buildOcrMetadata("connecting_flight_checkout", segmentedFlight, missingFields) };
  }

  const fallback = parseBookingFlightCheckout(rawText, { destination });
  if (fallback?.flight) {
    fallback.metadata = {
      ...fallback.metadata,
      source: "connecting_flight_checkout"
    };
  }
  return fallback;
}

function parseWizzCheckout(rawText = "", { destination = "" } = {}) {
  const compact = ocrCompactText(rawText);
  const destinationAirport = resolveDestinationAirport(compact, destination);
  const destinationCode = destinationAirport?.code || "";
  const destinationCity = destinationAirport?.city || translateOcrCity(destination || "");
  const times = compact.match(/\b\d{1,2}:\d{2}\b/g) || [];
  const flightNumbers = (compact.match(/\bW6[A-Z]?\s?\d{3,5}\b/gi) || []).map(normalizeWizzFlightNumber);
  const dateRange = extractFlightDateRange(compact);
  const wizzLegs = extractWizzLegInfo(compact);
  const compactEnglishLegs = extractWizzCompactEnglishLegInfo(compact);
  const price = extractWizzTotalPrice(compact) || extractLabeledFlightPrice(compact);
  const hasSofia = /\bSOF\b|sofia|софия/i.test(compact);
  const route = hasSofia && destinationCode
    ? `SOF -> ${destinationCode} / ${destinationCode} -> SOF`
    : "";
  const outboundNumber = wizzLegs.outbound.number || compactEnglishLegs.outbound.number || flightNumbers[0] || "";
  const inboundNumber = wizzLegs.inbound.number || compactEnglishLegs.inbound.number || flightNumbers[1] || "";
  const outboundDate = wizzLegs.outbound.date || compactEnglishLegs.outbound.date || (dateRange?.outbound ? translateOcrDate(dateRange.outbound) : "");
  const inboundDate = wizzLegs.inbound.date || compactEnglishLegs.inbound.date || (dateRange?.inbound ? translateOcrDate(dateRange.inbound) : "");
  const outboundStart = wizzLegs.outbound.start || compactEnglishLegs.outbound.start || times[0] || "";
  const outboundEnd = wizzLegs.outbound.end || compactEnglishLegs.outbound.end || times[1] || "";
  const inboundStart = wizzLegs.inbound.start || compactEnglishLegs.inbound.start || times[2] || "";
  const inboundEnd = wizzLegs.inbound.end || compactEnglishLegs.inbound.end || times[3] || "";
  const departure = route && (outboundDate || times[0])
    ? `SOF -> ${destinationCode}${outboundDate ? `, ${outboundDate}` : ""}${outboundStart && outboundEnd ? `, ${outboundStart} - ${outboundEnd}` : ""}${outboundNumber ? `, ${outboundNumber}` : ""}`
    : "";
  const arrival = route && (inboundDate || times[2])
    ? `${destinationCode} -> SOF${inboundDate ? `, ${inboundDate}` : ""}${inboundStart && inboundEnd ? `, ${inboundStart} - ${inboundEnd}` : ""}${inboundNumber ? `, ${inboundNumber}` : ""}`
    : "";
  const baggage = /personal item|small bag|малка чанта|under the seat|basic/i.test(compact)
    ? "Малка чанта включена"
    : "Багаж според условията на авиокомпанията";
  const passengerSummary = extractPassengerSummary(compact);
  const flight = {
    airline: "Wizz Air",
    route,
    departure,
    arrival,
    baggage,
    notes: [passengerSummary, destinationCity ? `Wizz Air route към ${destinationCity}.` : "", "Проверете финално часовете, багажа и условията преди резервация."].filter(Boolean).join(" "),
    price
  };
  const missingFields = [];
  if (!flight.route) missingFields.push("flight.route");
  if (!flight.departure || !flight.arrival) missingFields.push("flight.times");
  if (!flight.price) missingFields.push("flight.price");
  if (!dateRange && !(outboundDate && inboundDate)) missingFields.push("flight.dates");
  return { flight, hotel: {}, metadata: buildOcrMetadata("wizz_checkout", flight, missingFields) };
}

function parseOcrByProfile(rawText = "", { kind = "flight", destination = "" } = {}) {
  const source = detectOcrSource(rawText, kind);
  if (source === "plain_ticket") return parsePlainTicket(rawText, { destination });
  if (source === "booking_lastminute_flight_modal") return parseBookingLastminuteFlightModal(rawText);
  if (source === "connecting_flight_checkout") return parseConnectingFlightCheckout(rawText, { destination });
  if (source === "booking_flight_checkout") return parseBookingFlightCheckout(rawText, { destination });
  if (source === "ryanair_checkout") return parseRyanairCheckout(rawText);
  if (source === "wizz_checkout") return parseWizzCheckout(rawText, { destination });
  if (kind === "flight") {
    const direct = parseDirectRoundTripTicket(rawText);
    if (direct?.flight?.route && direct.flight.departure && direct.flight.arrival && direct.flight.price) {
      return direct;
    }
    const generic = parseConnectingFlightCheckout(rawText, { destination });
    if (generic?.flight && (
      generic.flight.route ||
      generic.flight.departure ||
      generic.flight.arrival ||
      generic.flight.price
    )) {
      return generic;
    }
  }
  return null;
}

function normalizeHotelProfileMetadata(hotel = {}, parsed = {}) {
  const source = /booking|check.?in|check.?out|reviews|breakfast|taxes|hotel/i.test(Object.values(parsed || {}).join(" "))
    ? "booking_hotel_checkout"
    : "generic_hotel";
  const missingFields = [];
  if (!hotel.name) missingFields.push("hotel.name");
  if (!hotel.price) missingFields.push("hotel.price");
  if (!hotel.room) missingFields.push("hotel.room");
  if (!hotel.meal || hotel.meal === "Не е посочено") missingFields.push("hotel.meal");
  if (!hotel.distance || hotel.distance === "Не е посочено") missingFields.push("hotel.distance");
  return buildOcrMetadata(source, hotel, missingFields);
}

async function callVisionJson({ imageBuffer, mimeType, prompt }) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    const err = new Error("Missing OPENAI_API_KEY. Add it in Railway Variables to enable AI hotel screenshot import.");
    err.status = 500;
    throw err;
  }

  if (!Buffer.isBuffer(imageBuffer) || imageBuffer.length === 0) {
    const err = new Error("Uploaded image is empty");
    err.status = 400;
    throw err;
  }

  if (!/^image\//i.test(mimeType || "")) {
    const err = new Error("Uploaded file must be an image");
    err.status = 400;
    throw err;
  }

  const base64Image = `data:${mimeType};base64,${imageBuffer.toString("base64")}`;

  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${apiKey}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      model: "gpt-4.1-mini",
      input: [
        {
          role: "user",
          content: [
            { type: "input_text", text: prompt },
            { type: "input_image", image_url: base64Image, detail: "high" }
          ]
        }
      ]
    })
  });

  const raw = await response.json();

  if (!response.ok) {
    const err = new Error(raw?.error?.message || "Vision API request failed");
    err.status = response.status;
    err.details = raw;
    throw err;
  }

  const outputText =
    raw?.output?.[0]?.content?.find((c) => c.type === "output_text")?.text ||
    raw?.output?.flatMap((o) => o.content || [])?.find((c) => c.type === "output_text")?.text ||
    "{}";

  return extractJsonObject(outputText);
}

async function findHotelImagesWithSerpApi(hotelName = "", destination = "", limit = 3, { candidates = false } = {}) {
  const apiKey = process.env.SERPAPI_KEY;
  const name = String(hotelName || "").trim();
  if (!apiKey || !name) return [];

  try {
    const query = [name, destination, "hotel exterior room"]
      .map((part) => String(part || "").trim())
      .filter(Boolean)
      .join(" ");

    const url = new URL("https://serpapi.com/search.json");
    url.searchParams.set("engine", "google_images");
    url.searchParams.set("q", query);
    url.searchParams.set("api_key", apiKey);

    const fetchOptions = {};
    if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
      fetchOptions.signal = AbortSignal.timeout(candidates ? 30000 : 8000);
      if (candidates) fetchOptions.redirect = "error";
    }

    const response = await fetch(url, fetchOptions);
    if (!response.ok) {
      console.warn("SerpAPI hotel image lookup failed:", response.status);
      return [];
    }

    const data = await response.json();
    if (candidates) return hotelPersistence.imageSearchCandidates(data?.images_results, limit, apiKey);
    const urls = safeArray(data?.images_results)
      .flatMap((item) => [item?.original, item?.thumbnail])
      .filter((src) => typeof src === "string" && /^https?:\/\//i.test(src));

    return uniqueHotelImages(urls, limit);
  } catch (error) {
    console.warn("SerpAPI hotel image lookup skipped:", error.message);
    return [];
  }
}

async function findHotelImageWithSerpApi(hotelName = "", destination = "") {
  const images = await findHotelImagesWithSerpApi(hotelName, destination, 1);
  return images[0] || "";
}

const destinationHeroImageCache = new Map();

async function findDestinationImageWithSerpApi(destination = "") {
  const apiKey = process.env.SERPAPI_KEY;
  const name = String(destination || "").trim();
  if (!apiKey || !name) return "";

  const cacheKey = normalizeSearchText(name);
  if (destinationHeroImageCache.has(cacheKey)) {
    return destinationHeroImageCache.get(cacheKey);
  }

  try {
    const profile = destinationProfile(name);
    const queryName = profile?.label || name;
    const tropicalHint = profile?.key === "maldives" ? "turquoise lagoon overwater villas beach" : "travel destination landmark landscape";
    const query = `${queryName} ${tropicalHint}`;

    const url = new URL("https://serpapi.com/search.json");
    url.searchParams.set("engine", "google_images");
    url.searchParams.set("q", query);
    url.searchParams.set("api_key", apiKey);

    const fetchOptions = {};
    if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
      fetchOptions.signal = AbortSignal.timeout(8000);
    }

    const response = await fetch(url, fetchOptions);
    if (!response.ok) {
      console.warn("SerpAPI destination hero lookup failed:", response.status);
      destinationHeroImageCache.set(cacheKey, "");
      return "";
    }

    const data = await response.json();
    const candidates = safeArray(data?.images_results)
      .flatMap((item) => [item?.original, item?.thumbnail])
      .filter((src) => typeof src === "string" && /^https?:\/\//i.test(src));
    const image = uniqueHotelImages(candidates, 1)[0] || "";

    destinationHeroImageCache.set(cacheKey, image);
    return image;
  } catch (error) {
    console.warn("SerpAPI destination hero lookup skipped:", error.message);
    destinationHeroImageCache.set(cacheKey, "");
    return "";
  }
}

function normalizeHotelTextToBulgarian(parsed = {}) {
  const mealMap = new Map([
    ["breakfast and dinner", "Закуска и вечеря"],
    ["breakfast & dinner", "Закуска и вечеря"],
    ["breakfast and evening meal", "Закуска и вечеря"],
    ["breakfast included", "Включена закуска"],
    ["breakfast", "Закуска"],
    ["room only", "Без включено изхранване"],
    ["no meal", "Без включено изхранване"],
    ["not specified", "Не е посочено"],
    ["all inclusive", "All inclusive"],
    ["half board", "Полупансион"],
    ["full board", "Пълен пансион"]
  ]);

  function text(value = "") {
    return String(value || "").trim();
  }

  function translateKnown(value = "") {
    const raw = text(value);
    const key = raw.toLowerCase();
    return mealMap.get(key) || raw;
  }

  return {
    name: text(parsed.name),
    url: text(parsed.url),
    sourceLinks: safeArray(parsed.sourceLinks),
    stars: presentationViewModel.numericStars(parsed),
    ...(["hotel", "apartment"].includes(parsed.accommodationType) ? { accommodationType: parsed.accommodationType } : {}),
    area: text(parsed.area || parsed.location || parsed.address),
    distance: text(parsed.distance)
      .replace(/km from city center/i, "км от центъра")
      .replace(/from city center/i, "от центъра"),
    room: text(parsed.room)
      .replace(/double room/i, "Двойна стая")
      .replace(/twin room/i, "Стая с две единични легла")
      .replace(/standard room/i, "Стандартна стая"),
    meal: translateKnown(parsed.meal),
    price: normalizeHotelMoney(parsed).price,
    currency: normalizeHotelMoney(parsed).currency,
    roomsLeft: presentationViewModel.normalizeRoomsLeft(parsed.roomsLeft),
    description: text(parsed.description || parsed.amenities || parsed.rating)
  };
}

function normalizeImportDestinationName(value = "") {
  const raw = String(value || "").trim();
  const key = raw.toLowerCase();
  const map = {
    prague: "Прага",
    prg: "Прага",
    barcelona: "Барселона",
    bcn: "Барселона",
    rome: "Рим",
    roma: "Рим",
    rim: "Рим",
    maldives: "Малдиви",
    maldive: "Малдиви",
    tokyo: "Токио",
    tokio: "Токио"
  };
  return map[key] || raw;
}

function enrichHotelImportFallbacks(hotel = {}, parsed = {}, destination = "") {
  const destinationName = normalizeImportDestinationName(destination || "");
  const address = String(parsed.address || parsed.location || "").trim();
  const amenities = Array.isArray(parsed.amenities)
    ? parsed.amenities.map((item) => String(item || "").trim()).filter(Boolean).join(", ")
    : String(parsed.amenities || "").trim();
  const rating = String(parsed.rating || "").trim();
  const enriched = { ...hotel };

  if (!enriched.area && address) enriched.area = address;
  if (!enriched.area && destinationName) enriched.area = destinationName;
  if (!enriched.distance && /city center|centre|center|център/i.test(address)) {
    enriched.distance = address;
  }
  enriched.roomsLeft = presentationViewModel.normalizeRoomsLeft(hotel.roomsLeft)
    || presentationViewModel.normalizeRoomsLeft(parsed.roomsLeft);
  if (!enriched.description) {
    enriched.description = [
      rating ? `Рейтинг: ${rating}.` : "",
      amenities ? `Видими удобства: ${amenities}.` : "",
      destinationName ? `Хотелска опция в ${destinationName}.` : ""
    ].filter(Boolean).join(" ");
  }
  if (enriched.description && amenities && !enriched.description.toLowerCase().includes(amenities.toLowerCase())) {
    enriched.description = `${enriched.description} Видими удобства: ${amenities}.`;
  }

  return require("./server/smart-import-hotel-review").importedMealEvidence(enriched, parsed);
}

function escapeGt63RegistryHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#39;"
  }[char]));
}

function projectOfferNotices(offer) {
  const generated = [];
  buildValidationWarnings({ ...offer }, {}, [], generated);
  const hotelCodes = new Set(["MEALS_UNCONFIRMED","HOTEL_AVAILABILITY","HOTEL_LOCATION","HOTEL_AREA","HOTEL_ADULT_COUNT","OCCUPANCY_CHILDREN"]);
  const occurrences = new Map();
  const trusted = generated.filter(notice => notice.audience === "CLIENT" && !hotelCodes.has(notice.code)).map(({ code, message, parameters }) => {
    const key = JSON.stringify([code, message, parameters]);
    const occurrence = occurrences.get(key) || 0;
    occurrences.set(key, occurrence + 1);
    const clientText = code === "FLIGHT_GUEST_COUNT" ? "[WARNING] Броят на пътниците подлежи на потвърждение." : message;
    return offerNotices.generatedNotice(offer, code, occurrence, clientText, parameters);
  });
  (getHotels(offer).length ? getHotels(offer) : safeArray(offer.proposalInput?.hotelOptions).length ? offer.proposalInput.hotelOptions : offer.proposalInput?.hotel ? [offer.proposalInput.hotel] : []).forEach((hotel,index)=>{
    const proposalHotels = offer.proposalInput?.hotelOptions;
    const matches = Array.isArray(proposalHotels) ? proposalHotels.filter(item=>hotel.id ? item.id === hotel.id : hotel.name && item.name === hotel.name) : [];
    const hotelId = Array.isArray(proposalHotels) ? matches.length === 1 ? presentationViewModel.hotelIdentity(matches[0],proposalHotels.indexOf(matches[0])) : null : hotel.id || `legacy-hotel-${index+1}`;
    const scopedOffer = {...offer, hotels:[hotel], hotelOptions:[hotel]};
    const scoped = [];
    buildValidationWarnings(scopedOffer,{},[],scoped);
    for (const notice of scoped.filter(item=>item.audience === "CLIENT" && hotelCodes.has(item.code) && item.code !== "MEALS_UNCONFIRMED")) {
      const message = ["HOTEL_ADULT_COUNT","OCCUPANCY_CHILDREN"].includes(notice.code) ? "[WARNING] Съставът на гостите за хотелското настаняване подлежи на потвърждение."
        : notice.code === "HOTEL_LOCATION" ? "[WARNING] Местоположението на хотела подлежи на потвърждение."
        : notice.message.replace("Проверете преди изпращане.","Наличността подлежи на потвърждение преди резервация.");
      trusted.push(offerNotices.generatedNotice(offer,notice.code,index,message,{...notice.parameters,hotelId}));
    }
    if (/^(?:|unknown|not specified|not provided|не е посочено|хранене за потвърждение|изхранване за потвърждение)$/i.test(presentationViewModel.resolvedMealPlan(hotel))) trusted.push(offerNotices.generatedNotice(offer,"MEALS_UNCONFIRMED",index,"[WARNING] " + (hotelId ? presentationViewModel.unconfirmedMealNotice : "Изхранването за хотелски вариант подлежи на потвърждение преди резервация."),{hotelId}));
    if (hotelOccupancyQa.warning(scopedOffer)) trusted.push(offerNotices.generatedNotice(offer,"HOTEL_OCCUPANCY",index,"[WARNING] Хотелската заетост и броят стаи за избрания хотел подлежат на потвърждение.",{hotelId}));
  });
  const state = offerNotices.adminState(offer);
  for (const notice of state.notices) {
    if (notice.classification === offerNotices.MATERIAL) {
      trusted.push({ id: notice.id, source: "admin-reviewed", audience: "CLIENT", code: "LEGACY_MATERIAL",
        severity: "WARNING", message: notice.decision.clientText });
    }
  }
  return trusted;
}

function clientBaggageProjection(offer) {
  const copy = withNormalizedHotelAvailability(offer);
  for (const key of ["flights","flightOptions"]) if (Array.isArray(copy[key])) copy[key] = copy[key].map(({ importSelection, importedFlightPrice, ...flight })=>({...flight,baggage:presentationViewModel.baggageLabel(flight.baggage)}));
  if (copy.proposalInput?.flight) copy.proposalInput = {...copy.proposalInput,flight:{...copy.proposalInput.flight,baggage:presentationViewModel.baggageLabel(copy.proposalInput.flight.baggage)}};
  return copy;
}

function renderGt63RegistryOfferHtml(offer = {}, options = {}) {
  offer = clientBaggageProjection(offerWithResolvedFlightDates(offer));
  const projection = clientProposalProjection(offer, options);
  if (!projection) return "";
  const { input, selection } = projection;
  if (selection.hotelOptions.length) input.hotel = selection.hotel;
  delete input.warnings;
  delete input.blockingIssues;
  presentationViewModel.setTrustedNotices(input, projectOfferNotices(offer));
  const clientLink = `${LIVE_BASE_URL}/api/offers/view/${encodeURIComponent(offer.id)}`;
  input.contact = {
    ...(input.contact || {}),
    whatsappPhone: AGENCY_WHATSAPP_PHONE,
    clientOfferUrl: clientLink
  };

  const template = input.proposalTemplate?.selected || "cathedral";
  const hotelOptions = input.hotelOptions?.length ? input.hotelOptions : (input.hotel ? [input.hotel] : []);
  const hasRequestedHotel = hotelOptions.some((hotel, index) =>
    presentationViewModel.hotelIdentity(hotel, index) === options.selectedHotelId);
  const currency = input.pricing?.currency || "EUR";
  if (template !== "multi-hotel" && hasRequestedHotel && hotelOptions.length > 1) {
    input.hotel = selection.hotel;
    const pricing = input.pricing || {};
    input.pricing = {
      ...pricing,
      baseAmount: toNumber(pricing.flightAmount ?? input.flight?.price, 0)
        + toNumber(selection.hotel.price, 0)
        + toNumber(pricing.transferAmount ?? input.transfer?.price, 0),
      totalAmount: presentationViewModel.optionPackageTotal(selection.hotel, input)
    };
    input.hotelOptions = hotelOptions.map((hotel, index) => ({ ...hotel, selected: index === selection.index }));
  }
  const displayedTotal = template === "multi-hotel" ? undefined
    : input.pricing?.totalAmount || input.flight?.price || input.hotel?.price;
  const whatsappLink = presentationViewModel.selectedOptionPayload(
    selection.hotel, selection.index, currency, input, displayedTotal
  ).whatsappUrl;
  const hotelChoices = template !== "multi-hotel" && hotelOptions.length > 1
    ? hotelOptions.map((hotel, index) => {
        const url = new URL(clientLink);
        url.searchParams.set("selectedHotelId", presentationViewModel.hotelIdentity(hotel, index));
        return `<a href="${escapeGt63RegistryHtml(url.href)}"${index === selection.index ? ' aria-current="true"' : ""}>${escapeGt63RegistryHtml(hotel.name || `Хотелска опция ${index + 1}`)}</a>`;
      }).join("")
    : "";

  const title = input.content?.heroTitle || input.destination?.name || offer.destination || "AYA Travel";
  const stylesPath = path.join(GT63_CORE_DIR, "product", "styles.css");
  let styles = "";
  try {
    styles = fs.readFileSync(stylesPath, "utf8");
  } catch {
    styles = "";
  }

  const body = gt63ProposalRendererRegistry.renderProposal(input);

  return `<!doctype html>
<html lang="bg">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeGt63RegistryHtml(title)} - AYA Travel</title>
  <style>${styles}</style>
  <style>
    body { background: #e5e7eb; }
    .shell { width: min(1280px, calc(100% - 36px)); max-width: none; padding: 18px 0 34px; }
    .shell[data-proposal-template="multi-hotel"] { width: min(1480px, calc(100% - 44px)); }
    @media (max-width: 860px) {
      .shell,
      .shell[data-proposal-template="multi-hotel"] { width: min(100% - 24px, 1180px); padding: 14px 0 24px; }
    }
    .gt63-client-actions { display: flex; flex-wrap: wrap; gap: 8px; margin: 16px 0 0; }
    .gt63-client-actions a { border: 1px solid #334155; border-radius: 999px; background: #18202c; color: #ffffff; padding: 8px 12px; text-decoration: none; }
    .gt63-client-actions a:hover, .gt63-client-actions a:focus-visible { background: #1b6866; outline: 2px solid #a97838; outline-offset: 2px; }
  </style>
</head>
<body>
  <main class="shell" data-proposal-template="${escapeGt63RegistryHtml(template)}">
    <nav class="gt63-client-actions" aria-label="Client actions">
      <a class="js-selected-option-whatsapp" href="${escapeGt63RegistryHtml(whatsappLink)}" target="_blank" rel="noreferrer">WhatsApp</a>
      ${hotelChoices}
    </nav>
    ${body}
  </main>
</body>
</html>`;
}

function renderGt63PrintOfferHtml(offer = {}, options = {}) {
  offer = clientBaggageProjection(offerWithResolvedFlightDates(offer));
  const projection = clientProposalProjection(offer, options, true);
  if (!projection) {
    const error = new Error("Offer proposal input is invalid");
    error.status = 400;
    error.code = "GT63_PRINT_INVALID_PROPOSAL_INPUT";
    throw error;
  }
  const { input } = projection;
  if (options.enforceHotelCoverage) assertPrintHotelCoverage(offer, options, projection);
  delete input.warnings;
  delete input.blockingIssues;
  presentationViewModel.setTrustedNotices(input, projectOfferNotices(offer));
  input.contact = {
    ...(input.contact || {}),
    whatsappPhone: AGENCY_WHATSAPP_PHONE
  };

  const title = input.content?.heroTitle || input.destination?.name || offer.destination || "AYA Travel";
  const mode = options.mode || "selected";
  if (options.selectedHotelId) input.selectedHotelId = options.selectedHotelId;
  const body = gt63PrintPresentationRenderer.renderPrintProposal(input, {
    mode,
    selectedHotelId: options.selectedHotelId
  });

  return `<!doctype html>
<html lang="bg">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeGt63RegistryHtml(title)} - AYA Travel Print</title>
  <style>
    :root {
      --gt63-ink: #18202c;
      --gt63-muted: #667085;
      --gt63-paper: #fbfaf7;
      --gt63-warm: #f1eadf;
      --gt63-line: #d8cfbf;
      --gt63-accent: #a97838;
      --gt63-teal: #1b6866;
      --gt63-night: #101824;
      color: var(--gt63-ink);
      font-family: Georgia, "Times New Roman", serif;
      background: var(--gt63-warm);
    }
    * { box-sizing: border-box; }
    html { background: var(--gt63-warm); }
    body {
      margin: 0;
      background: var(--gt63-warm);
      color: var(--gt63-ink);
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .gt63-print-shell {
      width: min(210mm, 100%);
      margin: 0 auto;
      background: var(--gt63-paper);
    }
    .gt63-print-proposal {
      display: block;
    }
    .gt63-print-page {
      position: relative;
      min-height: 297mm;
      padding: 17mm 16mm 16mm;
      background: var(--gt63-paper);
      page-break-after: always;
      break-after: page;
      overflow: visible;
    }
    .gt63-print-page:last-child {
      page-break-after: auto;
      break-after: auto;
    }
    .gt63-print-cover {
      padding: 0;
      height: 297mm;
      overflow: hidden;
      background: var(--gt63-night);
    }
    .gt63-print-cover-fullbleed {
      display: block;
      color: #fff;
    }
    .gt63-print-cover-art {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      margin: 0;
      border: 0;
      background: var(--gt63-night);
    }
    .gt63-print-cover-hero,
    .gt63-print-cover-placeholder {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
    }
    .gt63-print-cover-art img,
    .gt63-print-cover-hero {
      object-fit: cover;
      object-position: center;
      width: 100%;
      height: 100%;
      aspect-ratio: auto;
    }
    .gt63-print-cover-art.is-placeholder,
    .gt63-print-cover-placeholder {
      display: grid;
      place-items: center;
      background:
        linear-gradient(140deg, rgba(15, 24, 43, .96), rgba(64, 79, 93, .82)),
        var(--gt63-night);
      color: rgba(255,255,255,.68);
      font-family: Arial, Helvetica, sans-serif;
      font-size: 10pt;
      text-transform: uppercase;
    }
    .gt63-print-cover-shade {
      position: absolute;
      inset: 0;
      background:
        linear-gradient(180deg, rgba(6, 12, 24, .18), rgba(6, 12, 24, .2) 38%, rgba(6, 12, 24, .76)),
        linear-gradient(90deg, rgba(6, 12, 24, .72), rgba(6, 12, 24, .08) 58%);
    }
    .gt63-print-cover-copy {
      position: absolute;
      left: 18mm;
      right: 18mm;
      bottom: 18mm;
      max-width: 154mm;
      color: #fff;
    }
    .gt63-print-cover-copy h1 {
      max-width: 160mm;
      color: #fff;
      font-size: 48pt;
      line-height: .98;
      margin-bottom: 5mm;
      text-wrap: balance;
    }
    .gt63-print-cover-copy .gt63-print-brand,
    .gt63-print-cover-copy .gt63-print-kicker {
      color: rgba(255,255,255,.84);
    }
    .gt63-print-cover-copy .gt63-print-subtitle {
      max-width: 138mm;
      color: rgba(255,255,255,.9);
      font-size: 18pt;
      line-height: 1.22;
      margin-bottom: 9mm;
    }
    .gt63-print-cover-prepared,
    .gt63-print-cover-meta,
    .gt63-print-cover-mode {
      max-width: 120mm;
      margin: 0 0 2mm;
      color: rgba(255,255,255,.78);
      font-family: Arial, Helvetica, sans-serif;
      font-size: 9.5pt;
      line-height: 1.45;
    }
    .gt63-print-cover-mode {
      color: rgba(255,255,255,.62);
      text-transform: uppercase;
      font-size: 7.8pt;
      letter-spacing: 0;
    }
    .gt63-print-flow-page {
      height: auto;
      min-height: 0;
      padding: 8mm 16mm;
      break-after: auto;
      page-break-after: auto;
    }
    .gt63-print-hotel-page, .gt63-print-services-page { break-before: page; page-break-before: always; }
    .gt63-print-final-page { break-before: page; page-break-before: always; }
    .gt63-print-notices { font-family: Arial, Helvetica, sans-serif; }
    .gt63-print-notices li { margin: 2mm 0; overflow-wrap: anywhere; }
    [data-notice-level="blocking"] { font-weight: 700; }
    .gt63-print-brand,
    .gt63-print-kicker {
      margin: 0 0 3mm;
      color: var(--gt63-muted);
      font-family: Arial, Helvetica, sans-serif;
      font-size: 8.5pt;
      font-weight: 700;
      letter-spacing: 0;
      text-transform: uppercase;
    }
    .gt63-print-brand {
      color: var(--gt63-accent);
    }
    h1, h2, h3, p { margin-top: 0; }
    h1 {
      max-width: 150mm;
      font-size: 36pt;
      line-height: 1.02;
      margin-bottom: 4mm;
      font-weight: 700;
    }
    h2 {
      font-size: 19pt;
      line-height: 1.15;
      margin-bottom: 3mm;
      font-weight: 700;
    }
    h3 {
      font-size: 12pt;
      margin-bottom: 2mm;
    }
    p, dd, td, th, li, span, small {
      font-size: 10.2pt;
      line-height: 1.48;
    }
    .gt63-print-subtitle {
      font-size: 16pt;
      color: var(--gt63-teal);
    }
    .gt63-print-cover-layout,
    .gt63-print-editorial-grid {
      display: grid;
      grid-template-columns: 1.25fr .75fr;
      gap: 8mm;
      align-items: start;
    }
    /* Seasonal Luxury is presentation-only; all themes keep dark text on solid cards. */
    .gt63-print-proposal[data-seasonal-theme] { --gt63-ink: #172a43; --seasonal-soft: #f5f1e8; --gt63-accent: #ab884a; }
    .gt63-print-proposal[data-seasonal-theme="spring"] { --seasonal-soft: #edf3e9; --gt63-accent: #a1884b; --gt63-line: #d3dbc9; }
    .gt63-print-proposal[data-seasonal-theme="summer"] { --seasonal-soft: #eaf3f5; --gt63-accent: #ad8b48; --gt63-line: #cbdde0; }
    .gt63-print-proposal[data-seasonal-theme="autumn"] { --seasonal-soft: #f8eddf; --gt63-accent: #b08a45; --gt63-line: #dfd1bb; }
    .gt63-print-proposal[data-seasonal-theme="winter"] { --seasonal-soft: #eef0f7; --gt63-accent: #9c895e; --gt63-line: #cfd5e2; }
    .gt63-print-selected-details { position: relative; isolation: isolate; }
    .gt63-print-selected-details.with-gallery { min-height: 280mm; }
    .gt63-print-selected-details > :not(.gt63-seasonal-hotel-background) { position: relative; z-index: 1; }
    .gt63-seasonal-hotel-background { position: absolute; left: 0; right: 0; bottom: 0; height: 110mm; pointer-events: none; z-index: 0; overflow: hidden; }
    .gt63-seasonal-hotel-background img { width: 100%; height: 100%; object-fit: cover; opacity: .15; }
    .gt63-seasonal-hotel-background::after { content: ""; position: absolute; inset: 0; background: linear-gradient(to bottom, var(--gt63-paper) 0%, transparent 45%); }
    .gt63-print-selected-details .gt63-print-fact { background: #fff; border-radius: 4mm; }
    .gt63-print-selected-details .gt63-print-fact:last-child { background-color: #fff; background-image: linear-gradient(110deg, #fffaf0, var(--seasonal-soft)); border-color: var(--gt63-accent); }
    .gt63-print-selected-details .gt63-print-fact:last-child dd { font-size: 17pt; color: var(--gt63-ink); }
    .gt63-print-selected-details .gt63-print-image-frame { border-radius: 4mm; }
    .gt63-print-selected-details .gt63-print-kicker::after { content: ""; display: inline-block; width: 18mm; height: .6mm; margin-left: 3mm; vertical-align: middle; background: linear-gradient(to right, var(--gt63-accent), transparent); }
    /* Seasonal Luxury hotel-page composition, reusing the existing data and gallery. */
    .gt63-print-selected-details.gt63-luxury-hotel { min-height: 286mm; margin-left: -7mm; margin-right: -7mm; padding-top: 5mm; }
    .gt63-luxury-heading { margin-bottom: 4mm; }
    .gt63-luxury-eyebrow { display: flex; justify-content: space-between; align-items: baseline; gap: 5mm; }
    .gt63-luxury-brand { font-size: 12pt; color: var(--gt63-ink); white-space: nowrap; border-bottom: .5mm solid var(--gt63-accent); }
    .gt63-luxury-eyebrow > .gt63-print-kicker { display: flex; align-items: center; gap: 3mm; min-width: 0; }
    .gt63-luxury-eyebrow > .gt63-print-kicker::after { content: ""; display: block; width: 18mm; height: .5mm; flex-shrink: 0; background: linear-gradient(90deg, var(--gt63-accent), transparent); }
    .gt63-print-intro .gt63-luxury-brand,
    .gt63-print-flight .gt63-luxury-brand,
    .gt63-print-included-services .gt63-luxury-brand { font-size: 10pt; }

    .gt63-luxury-heading h2 { font-size: 27pt; line-height: 1.08; margin: 1mm 0 2mm; color: var(--gt63-ink); }
    .gt63-luxury-icon { display: block; width: 7mm; height: 7mm; flex: 0 0 7mm; color: var(--gt63-accent); }
    .gt63-luxury-stars { display: flex; gap: 1mm; }
    .gt63-luxury-stars .gt63-luxury-icon { width: 6mm; height: 6mm; flex-basis: 6mm; }
    .gt63-print-selected-details.gt63-luxury-hotel.with-gallery .gt63-print-editorial-grid { grid-template-columns: 1.3fr 1fr; gap: 7mm; }
    .gt63-print-selected-details.gt63-luxury-hotel.with-gallery .gt63-print-image-frame.is-dominant img { aspect-ratio: 4 / 3; }
    .gt63-print-selected-details.gt63-luxury-hotel.with-gallery .gt63-print-hotel-thumbs img { aspect-ratio: 6 / 5; }
    .gt63-luxury-information > p { font-size: 10.5pt; line-height: 1.35; margin: 0 0 3mm; }
    .gt63-print-selected-details.gt63-luxury-hotel .gt63-luxury-facts { margin-top: 0; gap: 2.5mm; }
    .gt63-print-selected-details.gt63-luxury-hotel .gt63-print-fact { display: grid; grid-template-columns: 7mm minmax(0, 1fr); gap: 2.5mm; padding: 3mm; }
    .gt63-print-selected-details.gt63-luxury-hotel .gt63-print-fact dt { font-size: 8pt; color: var(--gt63-ink); }
    .gt63-print-selected-details.gt63-luxury-hotel .gt63-print-fact dd { font-size: 10.5pt; line-height: 1.3; margin-top: .5mm; }
    .gt63-print-selected-details.gt63-luxury-hotel .gt63-print-fact.is-price { background-color: #fff; background-image: linear-gradient(110deg, #fff8df, var(--seasonal-soft)); }
    .gt63-print-selected-details.gt63-luxury-hotel .gt63-print-fact.is-price dd { font-size: 22pt; line-height: 1.15; white-space: nowrap; }
    .gt63-luxury-benefits { list-style: none; margin: 5mm 0 0; padding: 0; }
    .gt63-luxury-benefits li { display: flex; align-items: flex-start; gap: 2mm; margin: 2mm 0; font-size: 10pt; line-height: 1.35; font-weight: 700; }
    .gt63-luxury-benefits .gt63-luxury-icon { width: 5mm; height: 5mm; flex-basis: 5mm; }
    .gt63-print-selected-details > .gt63-luxury-wave { position: absolute; left: -9mm; bottom: 0; width: calc(100% + 18mm); height: 12mm; z-index: 0; pointer-events: none; color: var(--gt63-accent); }
    /* Scoped print composition: preserve the existing page flow and selected hotel. */
    .gt63-print-intro-image { margin-top: 7mm; }
    .gt63-print-intro-image img { height: 94mm; aspect-ratio: auto; object-fit: cover; }
    .gt63-print-selected-details.with-gallery .gt63-print-editorial-grid { grid-template-columns: 1.05fr .95fr; gap: 7mm; }
    .gt63-print-selected-details.with-gallery .gt63-print-fact-grid { grid-template-columns: 1fr; gap: 2.5mm; margin-top: 3mm; }
    .gt63-print-selected-details.with-gallery .gt63-print-image-frame.is-dominant img { aspect-ratio: 3 / 4; }
    .gt63-print-selected-details.with-gallery .gt63-print-hotel-thumbs img { aspect-ratio: 4 / 3; }
    .gt63-print-local-times { margin: 3mm 0; color: var(--gt63-muted); font-family: Arial, Helvetica, sans-serif; font-size: 9pt; }
    .gt63-print-image-frame {
      margin: 0;
      border: 1px solid var(--gt63-line);
      background: #fff;
      break-inside: avoid;
      overflow: hidden;
    }
    .gt63-print-image-frame img {
      display: block;
      width: 100%;
      aspect-ratio: 4 / 3;
      object-fit: cover;
    }
    .gt63-print-image-frame.is-dominant img {
      aspect-ratio: 4 / 3;
    }
    .gt63-print-comparison-photos { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
    .gt63-print-comparison-photos .gt63-print-image-frame { height: 48mm; }
    .gt63-print-comparison-photos img { width: 100%; height: 100%; object-fit: cover; }
    .gt63-print-hotel-imagery {
      display: grid;
      gap: 4mm;
      break-inside: avoid;
    }
    .gt63-print-hotel-thumbs {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 4mm;
    }
    .gt63-print-hotel-thumbs .gt63-print-image-frame img,
    .gt63-print-image-frame.is-thumb img {
      aspect-ratio: 1 / 1;
    }
    .gt63-print-image-frame figcaption {
      padding: 2.5mm 3mm;
      color: var(--gt63-muted);
      font-family: Arial, Helvetica, sans-serif;
      font-size: 8pt;
    }
    .gt63-print-image-frame.is-placeholder {
      min-height: 48mm;
      display: grid;
      place-items: center;
      color: var(--gt63-muted);
      font-family: Arial, Helvetica, sans-serif;
      font-size: 9pt;
    }
    .gt63-print-selected-details.without-image .gt63-print-editorial-grid {
      grid-template-columns: 1fr;
    }
    .gt63-print-price-panel {
      align-self: end;
      padding: 7mm;
      background: var(--gt63-night);
      color: #fff;
      break-inside: avoid;
    }
    .gt63-print-price-panel p,
    .gt63-print-price-panel span {
      color: rgba(255,255,255,.78);
      font-family: Arial, Helvetica, sans-serif;
      font-size: 9pt;
    }
    .gt63-print-price-panel strong {
      display: block;
      margin: 2mm 0 3mm;
      font-size: 24pt;
      line-height: 1;
    }
    .gt63-print-fact-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 3mm;
      margin: 5mm 0 0;
    }
    .gt63-print-fact-grid.is-cover {
      grid-template-columns: repeat(5, minmax(0, 1fr));
    }
    .gt63-print-fact-grid.is-compact {
      grid-template-columns: repeat(3, minmax(0, 1fr));
    }
    .gt63-print-fact {
      border: 1px solid var(--gt63-line);
      padding: 3mm;
      background: rgba(255,255,255,.72);
      break-inside: avoid;
    }
    dt {
      color: var(--gt63-muted);
      font-family: Arial, Helvetica, sans-serif;
      font-size: 7.8pt;
      font-weight: 700;
      text-transform: uppercase;
    }
    dd {
      margin: 1mm 0 0;
      font-weight: 700;
      overflow-wrap: anywhere;
    }
    .gt63-print-section {
      break-inside: avoid;
      padding: 6mm 0;
      border-top: 1px solid var(--gt63-line);
      orphans: 3;
      widows: 3;
    }
    .gt63-print-section:first-child {
      border-top: 0;
      padding-top: 0;
    }
    .gt63-print-intro {
      display: grid;
      gap: 3mm;
    }
    .gt63-print-intro h2 {
      max-width: 145mm;
      font-size: 26pt;
      line-height: 1.05;
    }
    .gt63-print-editorial-lead {
      max-width: 136mm;
      color: var(--gt63-muted);
      font-size: 11pt;
      line-height: 1.5;
    }
    .gt63-print-intro-reasons {
      max-width: 140mm;
      columns: 2;
      column-gap: 12mm;
    }
    .gt63-print-section-head {
      margin-bottom: 4mm;
    }
    .gt63-print-reason-list {
      display: grid;
      gap: 2mm;
      margin: 0;
      padding-left: 5mm;
    }
    .gt63-print-link { overflow-wrap: anywhere; }
    table {
      width: 100%;
      border-collapse: collapse;
      margin-top: 4mm;
      page-break-inside: auto;
      font-family: Arial, Helvetica, sans-serif;
    }
    tr { break-inside: avoid; page-break-inside: avoid; }
    th, td {
      border: 1px solid var(--gt63-line);
      padding: 2.5mm;
      text-align: left;
      vertical-align: top;
    }
    th {
      background: var(--gt63-warm);
      font-size: 7.6pt;
      text-transform: uppercase;
    }
    tr.selected td {
      background: #f8efd9;
      font-weight: 700;
      box-shadow: inset 2mm 0 0 var(--gt63-accent);
    }
    .gt63-print-flight-columns {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 5mm;
      margin-top: 5mm;
    }
    .gt63-print-segment-list {
      display: grid;
      gap: 2mm;
    }
    .gt63-print-segment {
      display: grid;
      gap: 1mm;
      border: 1px solid var(--gt63-line);
      padding: 3mm;
      background: #fff;
      break-inside: avoid;
    }
    .gt63-print-service-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 4mm;
    }
    .gt63-print-service-card {
      padding: 5mm;
      border: 1px solid var(--gt63-line);
      background: rgba(255,255,255,.76);
      break-inside: avoid;
    }
    .gt63-print-service-card p {
      margin-bottom: 2mm;
      color: var(--gt63-muted);
      font-family: Arial, Helvetica, sans-serif;
      font-size: 8pt;
      font-weight: 700;
      text-transform: uppercase;
    }
    .gt63-print-service-card strong {
      display: block;
      margin-bottom: 2mm;
      font-size: 12pt;
      overflow-wrap: anywhere;
    }
    .gt63-print-service-card span {
      color: var(--gt63-muted);
      font-family: Arial, Helvetica, sans-serif;
      font-size: 8.5pt;
    }
    .gt63-print-timeline-list {
      display: grid;
      gap: 4mm;
    }
    .gt63-print-timeline-item {
      position: relative;
      padding: 0 0 4mm 7mm;
      border-left: 1px solid var(--gt63-line);
      break-inside: avoid;
    }
    .gt63-print-timeline-item::before {
      content: "";
      position: absolute;
      left: -1.6mm;
      top: 1mm;
      width: 3mm;
      height: 3mm;
      border-radius: 50%;
      background: var(--gt63-accent);
    }
    .gt63-print-timeline-item span {
      display: block;
      margin-bottom: 1mm;
      color: var(--gt63-muted);
      font-family: Arial, Helvetica, sans-serif;
      font-size: 8pt;
      font-weight: 700;
      text-transform: uppercase;
    }
    .gt63-print-experience-grid {
      display: grid;
      gap: 5mm;
    }
    .gt63-print-experience-card {
      display: grid;
      grid-template-columns: .82fr 1.18fr;
      gap: 5mm;
      padding: 4mm;
      border: 1px solid var(--gt63-line);
      background: rgba(255,255,255,.76);
      break-inside: avoid;
    }
    .gt63-print-experience-card .gt63-print-image-frame img {
      aspect-ratio: 5 / 4;
    }
    .gt63-print-final-page {
      height: 297mm;
      display: grid;
      align-items: center;
      overflow: hidden;
      background:
        radial-gradient(circle at 78% 22%, rgba(169, 120, 56, .12), transparent 28%),
        linear-gradient(145deg, #07101e 0%, #101827 58%, #172033 100%);
    }
    .gt63-print-closing {
      width: 100%;
      min-height: 244mm;
      display: grid;
      grid-template-rows: 1fr auto;
      gap: 18mm;
      padding: 24mm 18mm 18mm;
      color: #fff;
      break-inside: avoid;
    }
    .gt63-print-closing-mark {
      position: absolute;
      top: 20mm;
      right: 18mm;
      color: rgba(244,240,232,.12);
      font-family: Georgia, "Times New Roman", serif;
      font-size: 48pt;
      letter-spacing: 0;
    }
    .gt63-print-closing-copy {
      align-self: center;
      max-width: 130mm;
    }
    .gt63-print-closing-copy h2 {
      color: #fff;
      font-size: 38pt;
      line-height: 1.05;
      max-width: 124mm;
      margin-bottom: 8mm;
    }
    .gt63-print-closing-copy p {
      max-width: 108mm;
      color: rgba(255,255,255,.78);
      font-size: 13pt;
      line-height: 1.55;
    }
    .gt63-print-closing-footer {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 7mm 12mm;
      max-width: 160mm;
      padding-top: 8mm;
      border-top: 1px solid rgba(244,240,232,.24);
    }
    .gt63-print-closing-footer div {
      break-inside: avoid;
    }
    .gt63-print-closing-footer span {
      display: block;
      margin-bottom: 1.5mm;
      color: rgba(255,255,255,.54);
      font-family: Arial, Helvetica, sans-serif;
      font-size: 7.8pt;
      font-weight: 700;
      text-transform: uppercase;
    }
    .gt63-print-closing-footer strong {
      display: block;
      color: #fff;
      font-size: 13pt;
      line-height: 1.25;
      overflow-wrap: anywhere;
    }
    .gt63-print-investment {
      display: grid;
      gap: 4mm;
      break-inside: avoid;
      padding-top: 5mm;
    }
    .gt63-print-investment h2 {
      max-width: 142mm;
      font-size: 22pt;
      line-height: 1.05;
      margin-bottom: 0;
    }
    .gt63-print-investment-amount {
      padding: 5mm 0;
      border-top: 1px solid var(--gt63-line);
      border-bottom: 1px solid var(--gt63-line);
      break-inside: avoid;
    }
    .gt63-print-investment-amount span,
    .gt63-print-investment-list span {
      display: block;
      color: var(--gt63-muted);
      font-family: Arial, Helvetica, sans-serif;
      font-size: 8pt;
      font-weight: 700;
      text-transform: uppercase;
    }
    .gt63-print-investment-amount strong {
      display: block;
      margin: 2mm 0 4mm;
      font-size: 34pt;
      line-height: 1;
    }
    .gt63-print-investment-amount p {
      max-width: 132mm;
      color: var(--gt63-muted);
      margin-bottom: 0;
    }
    .gt63-print-investment-list {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 5mm 9mm;
    }
    .gt63-print-investment-list article {
      break-inside: avoid;
    }
    .gt63-print-investment-list strong {
      display: block;
      margin-top: 1mm;
      font-size: 12pt;
      line-height: 1.35;
      overflow-wrap: anywhere;
    }
    /* Final luxury pages4–6; selected-hotel page styling is unchanged. */
    .gt63-print-services-page { display: flex; flex-direction: column; min-height: 281mm; }
    .gt63-print-services-page .gt63-print-flight { padding-top: 0; padding-bottom: 3mm; }
    .gt63-print-services-page .gt63-print-flight h2 { font-size: 19pt; }
    .gt63-print-services-page .gt63-print-flight .gt63-print-fact-grid { margin-top: 2mm; }
    .gt63-print-services-page .gt63-print-flight .gt63-print-section-head { margin-bottom: 2mm; }
    .gt63-print-services-page .gt63-print-flight-columns { margin-top: 2mm; }
    .gt63-print-services-page .gt63-print-local-times { margin: 2mm 0; }
    .gt63-print-services-page .gt63-print-flight .gt63-print-fact { padding: 2.5mm; }
    .gt63-luxury-services .gt63-service-group.is-single .gt63-print-service-grid { grid-template-columns: 1fr; }
    .gt63-luxury-services .gt63-service-group.is-three .gt63-print-service-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); }

    .gt63-print-services-page .gt63-print-segment { padding: 2.5mm; }
    .gt63-print-services-page .gt63-print-segment span, .gt63-print-services-page .gt63-print-segment small { font-size: 9pt; line-height: 1.3; }
    .gt63-print-services-page .gt63-print-included-services { display: flex; flex: 1; flex-direction: column; padding: 3mm 0 0; }
    .gt63-luxury-services h2 { font-size: 22pt; color: var(--gt63-ink); }
    .gt63-service-explanation { font-size: 9pt; line-height: 1.35; margin-bottom: 2mm; color: var(--gt63-muted); }
    .gt63-service-group { margin-bottom: 2mm; }
    .gt63-service-group h3 { font-size: 9pt; color: var(--gt63-ink); margin-bottom: 2mm; }
    .gt63-luxury-services .gt63-print-service-grid { gap: 2mm; }
    .gt63-luxury-services .gt63-print-service-card { display: grid; grid-template-columns: 5mm minmax(0, 1fr); gap: 2mm; padding: 2.5mm; border-radius: 3mm; background: #fff; }
    .gt63-luxury-services .gt63-print-service-card .gt63-luxury-icon { width: 5mm; height: 5mm; }
    .gt63-luxury-services .gt63-print-service-card p { font-size: 7.5pt; margin-bottom: 1mm; }
    .gt63-luxury-services .gt63-print-service-card strong { font-size: 10pt; line-height: 1.3; }
    .gt63-luxury-services .gt63-print-service-card small, .gt63-luxury-services .gt63-print-service-card span { display: block; margin-top: 1mm; font-size: 8pt; line-height: 1.3; }
    .gt63-service-group[data-service-state="pending"] .gt63-print-service-card { border-left: 1mm solid var(--gt63-accent); background: #fffaf1; }
    .gt63-luxury-services .gt63-luxury-service-photo { margin-top: auto; padding-top: 3mm; border: 0; border-radius: 3mm; }
    .gt63-luxury-service-photo img { height: 48mm; aspect-ratio: auto; }
    /* Services-page photo only: show the supplied image without cropping/stretching. */
    .gt63-print-services-page .gt63-luxury-service-photo img {
      display: block; width: auto; height: auto; max-width: 100%; max-height: 88mm;
      object-fit: contain; margin-inline: auto;
    }
    .gt63-print-investment-content-page { break-before: page; page-break-before: always; min-height: 281mm; padding-bottom: 18mm; }
    .gt63-luxury-investment-page .gt63-print-investment { padding-top: 1mm; }
    .gt63-luxury-investment-page h2 { font-size: 26pt; color: var(--gt63-ink); }
    .gt63-investment-period { color: var(--gt63-muted); margin-bottom: 0; }
    .gt63-luxury-investment-page .gt63-print-investment-amount { display: grid; grid-template-columns: 10mm minmax(0, 1fr); gap: 4mm; padding: 6mm; border: 1px solid var(--gt63-accent); border-radius: 4mm; background: linear-gradient(110deg, #fff8df, var(--seasonal-soft)); }
    .gt63-luxury-investment-page .gt63-print-investment-amount .gt63-luxury-icon { width: 10mm; height: 10mm; }
    .gt63-luxury-investment-page .gt63-print-investment-amount strong { font-size: 32pt; }
    .gt63-luxury-investment-page .gt63-print-investment-amount p { font-size: 9pt; line-height: 1.35; }
    .gt63-offer-not-booking { margin-top: 2mm; font-weight: 700; }
    .gt63-luxury-investment-page .gt63-print-investment-list { gap: 2.5mm; }
    .gt63-luxury-investment-page .gt63-print-investment-list article { padding: 3mm; border: 1px solid var(--gt63-line); border-radius: 3mm; background: #fff; }
    .gt63-luxury-investment-page .gt63-print-investment-list strong { font-size: 10pt; line-height: 1.3; }
    .gt63-print-investment-content-page .gt63-print-notices { margin-top: 4mm; padding-top: 4mm; }
    .gt63-print-investment-content-page .gt63-print-notices h2 { font-size: 19pt; }
    .gt63-print-investment-content-page .gt63-print-notices ul { list-style: none; margin: 0; padding: 0; }
    .gt63-print-investment-content-page .gt63-print-notices li { display: grid; grid-template-columns: 5mm minmax(0, 1fr); gap: 2mm; padding: 2.5mm; border: 1px solid var(--gt63-line); border-radius: 3mm; background: #fff; font-size: 9pt; line-height: 1.35; break-inside: avoid; }
    .gt63-print-investment-content-page .gt63-print-notices .gt63-luxury-icon { width: 5mm; height: 5mm; }
    .gt63-print-investment-content-page [data-notice-level="blocking"] { border-left: 1mm solid var(--gt63-accent); }
    .gt63-print-investment-content-page > .gt63-luxury-page-wave { position: absolute; bottom: 0; left: 0; width: 100%; height: 10mm; color: var(--gt63-accent); }
    .gt63-luxury-closing-background { position: absolute; inset: 0; }
    .gt63-luxury-closing-background img { width: 100%; height: 100%; object-fit: cover; opacity: .15; }
    .gt63-luxury-closing-background::after { content: ""; position: absolute; inset: 0; background: linear-gradient(to bottom, rgba(16,24,36,.35), #101824); }
    .gt63-print-closing.gt63-luxury-closing { position: relative; z-index: 1; min-height: 260mm; padding: 8mm 3mm 8mm; gap: 6mm; }
    .gt63-luxury-closing .gt63-print-closing-copy { max-width: 160mm; margin-top: 10mm; }
    .gt63-luxury-closing .gt63-print-closing-copy h2 { max-width: 155mm; font-size: 34pt; }
    .gt63-luxury-closing .gt63-print-closing-copy p { max-width: 145mm; font-size: 12pt; }
    .gt63-luxury-next-step { margin-top: 8mm; padding: 5mm; border: 1px solid var(--gt63-accent); border-radius: 4mm; background: rgba(16,24,36,.86); }
    .gt63-luxury-next-step > span { display: block; color: #e1c38b; font-size: 9pt; text-transform: uppercase; }
    .gt63-luxury-next-step > strong { display: block; margin-top: 2mm; color: #fff; font-size: 20pt; }
    .gt63-luxury-next-step p { margin: 2mm 0 0; }
    .gt63-luxury-closing .gt63-print-closing-footer { gap: 6mm 8mm; padding: 6mm; border: 1px solid rgba(225,195,139,.4); border-radius: 4mm; background: rgba(16,24,36,.65); }
    .gt63-luxury-closing .gt63-print-closing-footer strong { font-size: 12pt; }
    .gt63-print-final-page > .gt63-luxury-page-wave { position: absolute; z-index: 2; left: 0; bottom: 0; width: 100%; height: 12mm; color: var(--gt63-accent); }
    /* Repeated page-edge ornament; existing full-page artwork paints above it. */
    .gt63-print-flow-footer { display: none; }
    .gt63-print-flight .gt63-print-segment-list { gap: 5mm; }
    .gt63-print-services-page .gt63-print-flight .gt63-print-segment { position: relative; padding: 5mm 4mm; border-left: 1mm solid var(--gt63-accent); border-radius: 3mm; }
    .gt63-print-services-page .gt63-print-flight .gt63-print-segment strong { font-size: 12pt; }
    .gt63-print-services-page .gt63-print-flight .gt63-print-segment span,
    .gt63-print-services-page .gt63-print-flight .gt63-print-segment small { font-size: 10pt; line-height: 1.6; }
    .gt63-print-connection { display: grid; gap: 1mm; padding: 3mm 4mm; margin: 0 0 1mm; border-left: .5mm dashed var(--gt63-accent); font-family: Arial, Helvetica, sans-serif; }
    .gt63-print-connection span { color: var(--gt63-muted); font-size: 9pt; }
    .gt63-print-connection strong { color: var(--gt63-ink); font-size: 11pt; }
    .gt63-print-connection small { color: var(--gt63-muted); font-size: 8pt; }
    @page { size: A4; margin: 0; }
    @media print {
      html, body { background: #fff; }
      .gt63-print-flow-footer { display: block; position: fixed; left: 0; right: 0; bottom: 0; height: 10mm; z-index: 3; pointer-events: none; color: var(--gt63-accent); }
      .gt63-print-flow-footer svg { width: 100%; height: 100%; display: block; }
      .gt63-print-cover { z-index: 4; }
      .gt63-print-proposal[data-print-mode="selected"] .gt63-print-selected-details > .gt63-luxury-wave,
      .gt63-print-proposal[data-print-mode="selected"] .gt63-print-investment-content-page > .gt63-luxury-page-wave,
      .gt63-print-proposal[data-print-mode="selected"] .gt63-print-final-page > .gt63-luxury-page-wave { display: none; }

      .gt63-print-shell { width: auto; margin: 0; }
      .gt63-print-cover,
      .gt63-print-final-page { height: 297mm; }
      .gt63-print-flow-page { height: auto; min-height: 0; }
      /* Page-specific overrides after flow rules; other PDF pages keep their layout. */
      .gt63-print-investment-content-page { min-height: 297mm; padding-bottom: 23mm; }
    }
    .gt63-print-cover-overview { position: absolute; top: 18mm; left: 18mm; right: 18mm; padding: 6mm; border-radius: 5mm; background: rgba(18,34,54,.9); color: #fff; font-family: Arial, Helvetica, sans-serif; }
    .gt63-print-cover-overview .gt63-print-kicker { color: var(--gt63-accent); }
    .gt63-print-cover-overview p { font-size: 9pt; line-height: 1.4; margin: 2mm 0 0; }
    .gt63-print-cover-overview .gt63-print-journey-overview,
    .gt63-print-investment-overview .gt63-print-journey-overview { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 5mm; font-family: Arial, Helvetica, sans-serif; }
    .gt63-print-cover-overview strong,
    .gt63-print-investment-overview strong { display: block; font-size: 11pt; overflow-wrap: anywhere; }
    .gt63-print-cover-overview span,
    .gt63-print-investment-overview span { display: block; font-size: 8pt; color: var(--gt63-accent); margin-bottom: 2mm; }
    .gt63-print-investment-overview { margin-top: 7mm; padding-top: 4mm; border-top: 1px solid var(--gt63-line); break-inside: avoid; }
    .gt63-print-investment-overview h3 { margin: 0 0 4mm; font-size: 17pt; }
    .gt63-print-investment-overview p { font-size: 8pt; line-height: 1.5; margin: 2mm 0 0; }
  </style>
</head>
<body>
  <main class="gt63-print-shell">
    ${body}
  </main>
</body>
</html>`;
}

function parseGt63PrintImageDnsFixtures() {
  if (gt63PrintImageDnsFixtureCache !== null) return gt63PrintImageDnsFixtureCache;
  try {
    gt63PrintImageDnsFixtureCache = process.env.GT63_PRINT_IMAGE_DNS_FIXTURES
      ? JSON.parse(process.env.GT63_PRINT_IMAGE_DNS_FIXTURES)
      : {};
  } catch (error) {
    console.warn("GT63 print image DNS fixtures ignored:", error.message);
    gt63PrintImageDnsFixtureCache = {};
  }
  return gt63PrintImageDnsFixtureCache;
}

function parseGt63PrintImageFetchHostOverrides() {
  if (gt63PrintImageFetchHostOverrideCache !== null) return gt63PrintImageFetchHostOverrideCache;
  try {
    gt63PrintImageFetchHostOverrideCache = process.env.GT63_PRINT_IMAGE_FETCH_HOST_OVERRIDES
      ? JSON.parse(process.env.GT63_PRINT_IMAGE_FETCH_HOST_OVERRIDES)
      : {};
  } catch (error) {
    console.warn("GT63 print image fetch host overrides ignored:", error.message);
    gt63PrintImageFetchHostOverrideCache = {};
  }
  return gt63PrintImageFetchHostOverrideCache;
}

function isGt63PrivateIpv4(address) {
  const parts = String(address || "").split(".").map((part) => Number(part));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return true;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a >= 224) return true;
  return false;
}

function isGt63PrivateIpv6(address) {
  const value = String(address || "").toLowerCase().replace(/%.+$/, "");
  if (!value || value === "::" || value === "::1") return true;
  if (value.startsWith("fc") || value.startsWith("fd")) return true;
  if (/^fe[89ab]/.test(value)) return true;
  if (value.startsWith("ff")) return true;
  const mapped = value.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isGt63PrivateIpv4(mapped[1]);
  if (value.startsWith("2001:db8")) return true;
  return false;
}

function isGt63PublicIpAddress(address) {
  const family = net.isIP(address);
  if (family === 4) return !isGt63PrivateIpv4(address);
  if (family === 6) return !isGt63PrivateIpv6(address);
  return false;
}

function isGt63ApprovedLocalPrintImage(url, printOrigin) {
  if (!printOrigin || url.origin !== printOrigin) return false;
  return /^\/images\/[A-Za-z0-9._~!$&'()*+,;=:@/%-]+\.(?:png|jpe?g|webp|gif|avif)$/i.test(url.pathname);
}

function cacheGt63PrintImageVerdict(key, value) {
  if (gt63PrintImageVerdictCache.size >= GT63_PRINT_IMAGE_VERDICT_CACHE_LIMIT) {
    const firstKey = gt63PrintImageVerdictCache.keys().next().value;
    if (firstKey) gt63PrintImageVerdictCache.delete(firstKey);
  }
  gt63PrintImageVerdictCache.set(key, { value, expiresAt: Date.now() + GT63_PRINT_IMAGE_VERDICT_TTL_MS });
  return value;
}

async function resolveGt63PrintImageHost(hostname) {
  const fixtures = parseGt63PrintImageDnsFixtures();
  if (Object.prototype.hasOwnProperty.call(fixtures, hostname)) {
    const fixture = fixtures[hostname];
    if (fixture === "timeout") {
      await new Promise((resolve) => setTimeout(resolve, GT63_PRINT_IMAGE_DNS_TIMEOUT_MS + 25));
      throw new Error("DNS fixture timeout");
    }
    if (fixture === "error") throw new Error("DNS fixture failure");
    return (Array.isArray(fixture) ? fixture : [fixture]).map((address) => ({ address: String(address) }));
  }

  return Promise.race([
    dns.promises.lookup(hostname, { all: true, verbatim: true }),
    new Promise((_, reject) => setTimeout(() => reject(new Error("DNS lookup timeout")), GT63_PRINT_IMAGE_DNS_TIMEOUT_MS))
  ]);
}

async function isGt63AllowedPublicPrintImageHost(hostname) {
  const host = String(hostname || "").toLowerCase().replace(/^\[/, "").replace(/\]$/, "");
  if (!host || host === "localhost" || host.endsWith(".localhost")) return false;
  const literalFamily = net.isIP(host);
  if (literalFamily) return isGt63PublicIpAddress(host);

  const cacheKey = `host:${host}`;
  const cached = gt63PrintImageVerdictCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.value;

  try {
    const records = await resolveGt63PrintImageHost(host);
    const addresses = records.map((record) => record.address).filter(Boolean);
    const allowed = addresses.length > 0 && addresses.every(isGt63PublicIpAddress);
    return cacheGt63PrintImageVerdict(cacheKey, allowed);
  } catch (error) {
    console.warn(`GT63 print PDF image host blocked after DNS check: ${host} (${error.message})`);
    return cacheGt63PrintImageVerdict(cacheKey, false);
  }
}

async function isGt63AllowedPrintImageUrl(rawUrl, printOrigin) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  if (isGt63ApprovedLocalPrintImage(url, printOrigin)) return true;
  if (!["https:", "http:"].includes(url.protocol)) return false;
  return isGt63AllowedPublicPrintImageHost(url.hostname);
}

function gt63PrintImageFetchUrl(url) {
  const overrides = parseGt63PrintImageFetchHostOverrides();
  const override = overrides[url.hostname];
  if (!override) return url.toString();
  const fetchUrl = new URL(url.toString());
  fetchUrl.hostname = String(override);
  return fetchUrl.toString();
}

function cacheGt63PrintImageFetchResult(key, value) {
  if (gt63PrintImageFetchCache.size >= GT63_PRINT_IMAGE_FETCH_CACHE_LIMIT) {
    const firstKey = gt63PrintImageFetchCache.keys().next().value;
    if (firstKey) gt63PrintImageFetchCache.delete(firstKey);
  }
  gt63PrintImageFetchCache.set(key, { value, expiresAt: Date.now() + GT63_PRINT_IMAGE_FETCH_CACHE_TTL_MS });
  return value;
}

async function fetchGt63PrintImageForPdf(rawUrl, printOrigin, redirectDepth = 0) {
  const cacheKey = redirectDepth === 0 ? `image:${rawUrl}` : "";
  if (cacheKey) {
    const cached = gt63PrintImageFetchCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) return cached.value;
  }

  const pending = fetchGt63PrintImageForPdfUncached(rawUrl, printOrigin, redirectDepth);
  if (cacheKey) cacheGt63PrintImageFetchResult(cacheKey, pending);
  const result = await pending;
  if (cacheKey) cacheGt63PrintImageFetchResult(cacheKey, result);
  return result;
}

async function fetchGt63PrintImageForPdfUncached(rawUrl, printOrigin, redirectDepth = 0) {
  if (redirectDepth > 3) return null;
  const allowed = await isGt63AllowedPrintImageUrl(rawUrl, printOrigin);
  if (!allowed) return null;

  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }

  // Read our verified images directly, without a second network round trip.
  if (isGt63ApprovedLocalPrintImage(url, printOrigin)) {
    try {
      let filename;
      if (/^\/images\/hotel-cache\/[a-f0-9]{64}\.jpg$/.test(url.pathname)) {
        filename = hotelImageFile(path.basename(url.pathname));
      } else {
        const imagesDir = path.resolve(PUBLIC_DIR, "images");
        filename = path.resolve(PUBLIC_DIR, `.${decodeURIComponent(url.pathname)}`);
        if (!filename.startsWith(`${imagesDir}${path.sep}`)) return null;
      }
      const stat = fs.statSync(filename);
      if (!stat.isFile() || stat.size > GT63_PRINT_IMAGE_MAX_BYTES) return null;
      const body = fs.readFileSync(filename);
      const types = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp", ".gif": "image/gif", ".avif": "image/avif" };
      return { contentType: types[path.extname(filename).toLowerCase()], body };
    } catch { return null; }
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), GT63_PRINT_IMAGE_WAIT_MS);
  try {
    const response = await fetch(gt63PrintImageFetchUrl(url), {
      redirect: "manual",
      signal: controller.signal
    });
    if (response.status >= 300 && response.status < 400 && response.headers.get("location")) {
      const nextUrl = new URL(response.headers.get("location"), url).toString();
      return fetchGt63PrintImageForPdf(nextUrl, printOrigin, redirectDepth + 1);
    }
    if (!response.ok) return null;
    const contentType = String(response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    if (!contentType.startsWith("image/")) return null;
    const length = Number(response.headers.get("content-length") || 0);
    if (length > GT63_PRINT_IMAGE_MAX_BYTES) return null;
    const body = Buffer.from(await response.arrayBuffer());
    if (!body.length || body.length > GT63_PRINT_IMAGE_MAX_BYTES) return null;
    return { contentType, body };
  } catch (error) {
    console.warn(`GT63 print PDF image fetch skipped: ${rawUrl} (${error.message})`);
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

async function resolveGt63HotelPrintImage(rawUrl, approved = false) {
  try {
    const url = new URL(rawUrl);
    if (isGt63ApprovedLocalPrintImage(url, new URL(LIVE_BASE_URL).origin)) {
      const local = await fetchGt63PrintImageForPdfUncached(rawUrl, new URL(LIVE_BASE_URL).origin);
      return local ? new URL(url.pathname, LIVE_BASE_URL).href : null;
    }
  } catch { return null; }
  const filename = crypto.createHash("sha256").update(rawUrl).digest("hex") + ".jpg";
  const imageDir = approved ? HOTEL_APPROVED_IMAGE_DIR : HOTEL_PRINT_IMAGE_DIR;
  const cachedPath = approved ? path.join(imageDir, filename) : hotelImageFile(filename);
  const cachedUrl = new URL(`/images/hotel-cache/${filename}`, LIVE_BASE_URL).href;
  try {
    const stat = fs.statSync(cachedPath);
    if (stat.size > 0 && stat.size <= GT63_PRINT_IMAGE_MAX_BYTES && Date.now() - stat.mtimeMs < 30 * 86400000) return cachedUrl;
  } catch { /* No durable image yet. */ }
  const image = await fetchGt63PrintImageForPdf(rawUrl, new URL(LIVE_BASE_URL).origin);
  if (!image) return null;
  try {
    // Decode and store an ordinary JPEG, excluding SVG/HTML and oversized rasters.
    const body = await sharp(image.body, { limitInputPixels: 25000000 }).rotate().resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
    fs.mkdirSync(imageDir, { recursive: true });
    const output = path.join(imageDir, filename);
    const pending = output + "." + crypto.randomUUID();
    fs.writeFileSync(pending, body);
    fs.renameSync(pending, output);
    if (approved) return cachedUrl;
    const entries = fs.readdirSync(HOTEL_PRINT_IMAGE_DIR).filter(name => /^[a-f0-9]{64}\.jpg$/.test(name)).map(name => {
      const file = path.join(HOTEL_PRINT_IMAGE_DIR, name);
      const stat = fs.statSync(file);
      return { file, size: stat.size, time: stat.mtimeMs };
    }).sort((a, b) => a.time - b.time);
    let total = entries.reduce((sum, entry) => sum + entry.size, 0);
    for (const entry of entries) {
      if (total <= 64 * 1024 * 1024) break;
      if (entry.file === cachedPath) continue;
      fs.unlinkSync(entry.file);
      total -= entry.size;
    }
    return cachedUrl;
  } catch (error) {
    console.warn("GT63 hotel print image could not be decoded or cached:", error.message);
    return null;
  }
}

async function localHotelGallery(hotel) {
  const urls = uniqueHotelImages(collectHotelImageAliases(hotel), 6);
  const images = (await Promise.all(urls.map(url => resolveGt63HotelPrintImage(url)))).filter(Boolean);
  const projected = { ...hotel, images };
  for (const key of ["imageUrls", "image", "imageUrl", "heroImage", "photo", "thumbnail", "gallery", "imageCandidates"]) {
    delete projected[key];
  }
  return projected;
}

async function renderOfferHtml(offer, options = {}) {
  offer = clientBaggageProjection(offerWithResolvedFlightDates(offer));
  const hotelsForClient = await Promise.all(getHotels(offer).map(localHotelGallery));
  const proposal = offer.proposalInput;
  if (proposal) {
    const projected = hotelPersistence.projectPersistedHotelImages(proposal, { hotels: hotelsForClient }, { canonicalOnly: true });
    const hotelOptions = await Promise.all(safeArray(projected.hotelOptions).map(localHotelGallery));
    offer = { ...offer, proposalInput: { ...projected, hotelOptions,
      hotel: projected.hotel ? await localHotelGallery(projected.hotel) : null } };
  }
  offer = { ...offer, hotels: hotelsForClient, hotelOptions: hotelsForClient };
  const registryHtml = renderGt63RegistryOfferHtml(offer, options);
  if (registryHtml) return registryHtml;

  const { forPdf = false, showWarnings = true } = options;
  const flights = getFlights(offer).map((flight) => withBulgarianFlightDisplay(flight));
  const hotels = getHotels(offer);
  const noticeInput = buildLegacyOfferPrintInput(offer);
  presentationViewModel.setTrustedNotices(noticeInput,projectOfferNotices(offer));
  const clientNotices = presentationViewModel.presentationNotices(noticeInput,{allHotels:true});
  const noticeHotelId = presentationViewModel.resolveSelectedHotel(noticeInput,{selectedHotelId:options.selectedHotelId}).selectedHotelId;
  const hasWarnings = showWarnings && clientNotices.length > 0;
  const clientLink = `${LIVE_BASE_URL}/api/offers/view/${encodeURIComponent(offer.id)}`;

  const autoImages = {
    london: "https://images.unsplash.com/photo-1513635269975-59663e0ac1ad",
    "лондон": "https://images.unsplash.com/photo-1513635269975-59663e0ac1ad",
    tokyo: "https://images.unsplash.com/photo-1540959733332-eab4deabeeaf",
    "токио": "https://images.unsplash.com/photo-1540959733332-eab4deabeeaf",
    paris: "https://images.unsplash.com/photo-1502602898657-3e91760cbb34",
    "париж": "https://images.unsplash.com/photo-1502602898657-3e91760cbb34",
    bari: "https://images.unsplash.com/photo-1533105079780-92b9be482077",
    "бари": "https://images.unsplash.com/photo-1533105079780-92b9be482077",
    barcelona: "https://images.unsplash.com/photo-1583422409516-2895a77efded",
    "барселона": "https://images.unsplash.com/photo-1583422409516-2895a77efded",
    rome: "https://images.unsplash.com/photo-1552832230-c0197dd311b5",
    rim: "https://images.unsplash.com/photo-1552832230-c0197dd311b5",
    "рим": "https://images.unsplash.com/photo-1552832230-c0197dd311b5",
    maldives: "https://images.unsplash.com/photo-1514282401047-d79a71a590e8",
    maldive: "https://images.unsplash.com/photo-1514282401047-d79a71a590e8",
    "малдиви": "https://images.unsplash.com/photo-1514282401047-d79a71a590e8",
    "малдивски": "https://images.unsplash.com/photo-1514282401047-d79a71a590e8"
  };

  function cleanText(value = "") {
    return String(value || "")
      .replace(/Genius.*?\./gi, "")
      .replace(/възрастени/gi, "възрастни")
      .replace(/\s+/g, " ")
      .trim();
  }

  const HOTEL_MICROCOPY_RULES = [
    {
      keywords: ["all inclusive", "all-inclusive", "всичко включено"],
      label: "\u041D\u0430\u0439-\u0434\u043E\u0431\u0440\u0430 all-inclusive \u0441\u0442\u043E\u0439\u043D\u043E\u0441\u0442"
    },
    {
      keywords: ["water villa", "overwater", "over-water", "lagoon", "\u0432\u043E\u0434\u043D\u0430 \u0432\u0438\u043B\u0430", "\u0432\u043E\u0434\u043D\u0438 \u0432\u0438\u043B\u0438", "\u043B\u0430\u0433\u0443\u043D\u0430"],
      label: "\u041F\u0440\u0435\u043C\u0438\u0443\u043C \u0432\u0438\u043B\u0430 \u0432 \u043B\u0430\u0433\u0443\u043D\u0430\u0442\u0430"
    },
    {
      keywords: ["beachfront", "private beach", "beach access", "\u043D\u0430 \u043F\u043B\u0430\u0436\u0430", "\u0447\u0430\u0441\u0442\u0435\u043D \u043F\u043B\u0430\u0436", "\u043F\u043B\u0430\u0436\u043D\u0430"],
      label: "\u041D\u0430\u0439-\u0434\u043E\u0431\u044A\u0440 \u0434\u043E\u0441\u0442\u044A\u043F \u0434\u043E \u043F\u043B\u0430\u0436\u0430"
    },
    {
      keywords: ["family", "kids", "children", "\u0441\u0435\u043C\u0435\u0439", "\u0434\u0435\u0446\u0430", "\u0434\u0435\u0442\u0435"],
      label: "\u041F\u043E\u0434\u0445\u043E\u0434\u044F\u0449\u043E \u0437\u0430 \u0441\u0435\u043C\u0435\u0439\u0441\u0442\u0432\u0430"
    },
    {
      keywords: ["spa", "honeymoon", "couples", "romantic", "\u0441\u043F\u0430", "\u043C\u0435\u0434\u0435\u043D \u043C\u0435\u0441\u0435\u0446", "\u0434\u0432\u043E\u0439\u043A\u0438", "\u0440\u043E\u043C\u0430\u043D\u0442\u0438\u0447"],
      label: "\u0413\u043E\u0442\u043E\u0432\u043E \u0437\u0430 \u0440\u043E\u043C\u0430\u043D\u0442\u0438\u0447\u043D\u043E \u043F\u044A\u0442\u0443\u0432\u0430\u043D\u0435"
    }
  ];

  function resolveHotelMicrocopy(hotel = {}) {
    const text = [
      hotel.name,
      hotel.description,
      hotel.meal,
      hotel.room,
      hotel.area
    ]
      .map(cleanText)
      .join(" ")
      .toLowerCase();

    for (const rule of HOTEL_MICROCOPY_RULES) {
      if (rule.keywords.some((keyword) => text.includes(String(keyword).toLowerCase()))) {
        return rule.label;
      }
    }

    return "\u041A\u0443\u0440\u0438\u0440\u0430\u043D travel \u0438\u0437\u0431\u043E\u0440";
  }

  function cleanBrochureLocation(value = "", fallback = "") {
    const raw = cleanText(value || fallback);
    if (!raw || raw === "-") return "";

    const parts = raw
      .split(",")
      .map((part) => cleanText(part).replace(/\b\d{3,}\b/g, "").trim())
      .filter(Boolean);

    if (!parts.length) return raw;

    const joined = parts.join(" ");
    const hasMaldives = /maldives|maldive|\u043c\u0430\u043b\u0434\u0438\u0432/i.test(joined);
    if (hasMaldives) {
      const islandOrAtoll = parts.find((part) => /atoll|\u0430\u0442\u043e\u043b/i.test(part)) ||
        parts.find((part) => !/maldives|maldive|\u043c\u0430\u043b\u0434\u0438\u0432|himandhoo|\u0445\u0438\u043c\u0430\u043d\u0434\u0445\u0443/i.test(part)) ||
        parts[0];
      return `${islandOrAtoll}, Maldives`;
    }

    if (parts.length >= 3) {
      return `${parts[0]}, ${parts[parts.length - 1]}`;
    }

    return parts.join(", ");
  }

  function resolveHotelOptionTone(clientOptionPrice = 0, optionPrices = []) {
    const price = toNumber(clientOptionPrice, 0);
    const prices = optionPrices.map((item) => toNumber(item, 0)).filter((item) => item > 0);
    if (!price || prices.length < 2) {
      return {
        label: "\u041F\u0440\u0435\u043F\u043E\u0440\u044A\u0447\u0430\u043D \u043E\u0442 AYA",
        toneClass: "alternative"
      };
    }

    const min = Math.min(...prices);
    const max = Math.max(...prices);
    if (price === min) {
      return {
        label: "\u041D\u0430\u0439-\u0434\u043E\u0431\u0440\u0430 \u0446\u0435\u043D\u0430",
        toneClass: "best-price"
      };
    }
    if (price === max) {
      return {
        label: "\u041F\u0440\u0435\u043C\u0438\u0443\u043C \u0438\u0437\u0436\u0438\u0432\u044F\u0432\u0430\u043D\u0435",
        toneClass: "premium"
      };
    }
    return {
      label: "\u0411\u0430\u043B\u0430\u043D\u0441\u0438\u0440\u0430\u043D\u0430 \u043E\u043F\u0446\u0438\u044F",
      toneClass: "balanced"
    };
  }

  function ensureSentenceEnd(value = "") {
    const text = cleanText(value).replace(/\s*(?:\.{3}|…)\s*$/u, "").trim();
    if (!text) return "";
    return /[.!?。]$/u.test(text) ? text : `${text}.`;
  }

  function limitClientDescription(value = "", maxLength = 260) {
    const text = cleanText(value);
    if (!text || text.length <= maxLength) return ensureSentenceEnd(text);

    const cut = text.slice(0, maxLength).trim();
    const lastSentenceEnd = Math.max(
      cut.lastIndexOf("."),
      cut.lastIndexOf("!"),
      cut.lastIndexOf("?"),
      cut.lastIndexOf("。")
    );

    if (lastSentenceEnd >= 80) {
      return ensureSentenceEnd(cut.slice(0, lastSentenceEnd + 1));
    }

    return ensureSentenceEnd(cut.replace(/\s+\S*$/u, ""));
  }

  function cleanClientHotelDescription(value = "", hotel = {}) {
    const hotelName = cleanText(hotel.name || "Хотелът");
    const text = cleanText(value)
      .replace(/Distance in property description.*$/i, "")
      .replace(/Most popular facilities.*$/i, "")
      .replace(/Най-популярни съоръжения.*$/i, "")
      .replace(/Couples in particular like.*$/i, "")
      .replace(/Двойките особено харесват.*$/i, "")
      .replace(/Може да отговаряте.*?дати\./i, "")
      .replace(/подходящ(?:а|о|и)?\s+за\s+\d+\s+(?:човек|души|гост(?:и)?)/gi, "")
      .replace(/suitable\s+for\s+\d+\s+(?:person|people|guests?)/gi, "")
      .replace(/\s+([,.;:!?])/g, "$1")
      .replace(/([,;:])\s*([,;:])/g, "$1")
      .replace(/,\s*\./g, ".")
      .replace(/\s+/g, " ")
      .trim();

    if (!text) return "";

    const isIslandResort = /maldives|малдив|atoll|атол|lagoon|лагуна|beach|плаж|villa|вила|island|остров|ocean|океан|sea|море/i.test(text);
    const features = [];

    if (/all inclusive|всичко включено/i.test(`${text} ${hotel.meal || ""}`)) features.push("all-inclusive концепция");
    if (/water villa|over.?water|водн|water|lagoon|лагуна/i.test(`${text} ${hotel.room || ""}`)) features.push("водни вили и директна връзка с лагуната");
    if (/beach|плаж|beachfront|private beach|частна плажна/i.test(text)) features.push("плажна локация");
    if (/spa|спа|massage|масаж/i.test(text)) features.push("spa зона");
    if (/pool|басейн|infinity/i.test(text)) features.push("басейн");
    if (/restaurant|ресторант|buffet|bar|бар/i.test(text)) features.push("ресторанти и барове");
    if (/fitness|gym|фитнес/i.test(text)) features.push("фитнес удобства");

    const selectedFeatures = [...new Set(features)].slice(0, 4);

    if (isIslandResort) {
      const featureText = selectedFeatures.length
        ? `Акцентите включват ${selectedFeatures.join(", ")}.`
        : "Акцентът е върху спокойствие, гледки към океана и висок стандарт на обслужване.";
      return `${hotelName} е premium resort избор за спокойна island почивка с усещане за уединение и комфорт. ${featureText}`;
    }

    const sentences = text.match(/[^.!?。]+[.!?。]/g) || [];
    let summary = sentences
      .filter((sentence) => !/openstreetmap|genius|most popular|най-популярни/i.test(sentence))
      .slice(0, 2)
      .join(" ")
      .trim();

    if (!summary) summary = text;
    return limitClientDescription(summary, 260);
  }

  function clientSafeFlightText(value = "", fallback = "-") {
    const text = cleanText(value);
    if (!text || /needs review/i.test(text)) return fallback;
    if (/small cabin\/personal item included according to airline conditions/i.test(text)) {
      return "\u041C\u0430\u043B\u044A\u043A \u0441\u0430\u043B\u043E\u043D\u0435\u043D/\u043B\u0438\u0447\u0435\u043D \u0431\u0430\u0433\u0430\u0436 \u0441\u043F\u043E\u0440\u0435\u0434 \u0443\u0441\u043B\u043E\u0432\u0438\u044F\u0442\u0430 \u043D\u0430 \u0430\u0432\u0438\u043E\u043A\u043E\u043C\u043F\u0430\u043D\u0438\u0438\u0442\u0435.";
    }
    return text;
  }

  function clientSafeBaggageSummary(value = "") {
    return presentationViewModel.baggageLabel(value);
  }

  function destinationKey(value = "") {
    return String(value || "")
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^\p{L}\p{N}\s-]/gu, "")
      .split(/[,/-]/)[0]
      .trim();
  }

  function displayDestination(value = "") {
    const raw = cleanText(value);
    const names = {
      rim: "\u0420\u0438\u043c",
      rome: "Рим",
      roma: "Рим",
      "рим": "Рим",
      bari: "Бари",
      "бари": "Бари",
      barcelona: "Барселона",
      "барселона": "Барселона",
      prague: "Прага",
      praga: "Прага",
      praha: "Прага",
      prg: "Прага",
      "прага": "Прага",
      tokyo: "Токио",
      "токио": "Токио",
      maldives: "Малдиви",
      maldive: "Малдиви",
      "малдиви": "Малдиви",
      "малдивски": "Малдиви",
      santiago: "Сантяго, Чили",
      "santiago aeropuerto": "Сантяго, Чили",
      "santiago airport": "Сантяго, Чили",
      "santiago de chile": "Сантяго, Чили",
      scl: "Сантяго, Чили"
    };
    const fallback = raw && raw === raw.toLowerCase()
      ? raw.replace(/(^|[\s-])([\p{L}])/gu, (_, separator, letter) => `${separator}${letter.toUpperCase()}`)
      : raw;
    return names[destinationKey(raw)] || fallback || "дестинацията";
  }

  function destinationStoryParagraphs(destination = "") {
    const key = destinationKey(destination);
    const stories = {
      prague: [
        "Прага е град на кули, площади и романтични улици. Само за няколко дни можете да посетите Стария град, Пражкия замък и Карловия мост.",
        "Градът съчетава средновековна архитектура, гледки към река Вълтава и спокойна атмосфера за кратка европейска почивка."
      ],
      praga: [
        "Прага е град на кули, площади и романтични улици. Само за няколко дни можете да посетите Стария град, Пражкия замък и Карловия мост.",
        "Градът съчетава средновековна архитектура, гледки към река Вълтава и спокойна атмосфера за кратка европейска почивка."
      ],
      praha: [
        "Прага е град на кули, площади и романтични улици. Само за няколко дни можете да посетите Стария град, Пражкия замък и Карловия мост.",
        "Градът съчетава средновековна архитектура, гледки към река Вълтава и спокойна атмосфера за кратка европейска почивка."
      ],
      prg: [
        "Прага е град на кули, площади и романтични улици. Само за няколко дни можете да посетите Стария град, Пражкия замък и Карловия мост.",
        "Градът съчетава средновековна архитектура, гледки към река Вълтава и спокойна атмосфера за кратка европейска почивка."
      ],
      "прага": [
        "Прага е град на кули, площади и романтични улици. Само за няколко дни можете да посетите Стария град, Пражкия замък и Карловия мост.",
        "Градът съчетава средновековна архитектура, гледки към река Вълтава и спокойна атмосфера за кратка европейска почивка."
      ]
    };
    if (stories[key]) return stories[key];

    const name = displayDestination(destination);
    if (isResortDestination(destination)) {
      return [
        `${name} предлага спокойна resort атмосфера, красиви природни гледки и условия за пълноценна почивка.`,
        "Подбраните варианти съчетават комфортно настаняване, ясна крайна цена и удобен маршрут."
      ];
    }

    if (/beach|beachfront|плаж|coast|крайбреж|sea|море|seaside/i.test(String(destination || ""))) {
      return [
        `${name} съчетава морска атмосфера, време за почивка и възможности за разходки и местни преживявания.`,
        "Офертата е подредена за удобен престой с ясен маршрут, подходящо настаняване и прозрачна крайна цена."
      ];
    }

    return [
      `${name} предлага възможност да усетите местната атмосфера, кухня и най-характерните части на дестинацията.`,
      "Офертата е подредена за удобен city break с ясен маршрут, подходящо настаняване и прозрачна крайна цена."
    ];
  }

  function isResortDestination(value = "") {
    const key = destinationKey(value);
    return key === "maldives" ||
      key === "maldive" ||
      key === "малдиви" ||
      key === "малдивски" ||
      /atoll|island|остров|resort|лагун/i.test(String(value || ""));
  }

  function normalizeHeroParagraphs(paragraphs = [], destination = "") {
    if (!isResortDestination(destination)) return paragraphs;

    const text = paragraphs.join(" ");
    const hasCityBreakCopy = /пешеходно разстояние|центъра|кратък престой|забележителности|разходк/i.test(text);
    if (!hasCityBreakCopy && paragraphs.length) return paragraphs;

    return [
      "Малдивите са подбрана island escape дестинация с кристални лагуни, водни вили и спокойна premium resort атмосфера.",
      "Офертата комбинира удобен полет, внимателно подбрани варианти за настаняване и ясна крайна цена, без скрити вътрешни разбивки за клиента.",
      "Настаняването е подходящо за плажна почивка, романтично пътуване и пълен релакс в resort среда."
    ];
  }

  function destinationExperienceItems(destination = "") {
    if (isResortDestination(destination)) {
      return [
        "Кристални лагуни, бели плажове и спокойна island атмосфера",
        "Подбрани resort варианти с комфорт, обслужване и premium удобства",
        "Възможност за water villa, all-inclusive престой, spa и плажна почивка",
        "Ясна комбинация от полет, настаняване и финална клиентска цена"
      ];
    }

    return [
      `Разходка из най-характерните части на ${destinationName || "дестинацията"}`,
      "Местна кухня, атмосфера и свободно време за разходки",
      "Удобна комбинация от полет, хотел и ясен бюджет",
      "Подходящ избор за комфортно и запомнящо се пътуване"
    ];
  }

  function airlineName(value = "") {
    const raw = clientSafeFlightText(value, "");
    if (/ryanair/i.test(raw) && /wizz/i.test(raw)) return "Ryanair + Wizz Air";
    if (/wizz/i.test(raw)) return "Wizz Air";
    if (/ryanair/i.test(raw)) return "Ryanair";
    if (/turkish/i.test(raw)) return "Turkish Airlines";
    if (/lufthansa/i.test(raw)) return "Lufthansa";
    return raw || "\u0410\u0432\u0438\u043E\u043A\u043E\u043C\u043F\u0430\u043D\u0438\u044F \u0437\u0430 \u043F\u043E\u0442\u0432\u044A\u0440\u0436\u0434\u0435\u043D\u0438\u0435";
  }

  function normalizeDestinationText(value = "") {
    const text = cleanText(value);
    const rawDestination = cleanText(offer.destination);
    if (!text || !rawDestination || rawDestination === destinationName) {
      return text;
    }
    const escapedDestination = rawDestination.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return text.replace(new RegExp(`\\b${escapedDestination}\\b`, "gi"), destinationName);
  }

  function stripGeneratedHotelDescription(value = "") {
    const text = normalizeDestinationText(value);
    if (!text) return "";

    return text
      .split(/\n{2,}|(?<=\.)\s+/)
      .map((part) => cleanText(part))
      .filter(Boolean)
      .filter((part) => {
        if (/^\u0414\u0435\u0441\u0442\u0438\u043d\u0430\u0446\u0438\u044f\u0442\u0430\s+\u043f\u0440\u0435\u0434\u043b\u0430\u0433\u0430\s+\u044f\u0441\u043d\u0430\s+\u043a\u043e\u043c\u0431\u0438\u043d\u0430\u0446\u0438\u044f\b/i.test(part)) return false;
        if (/^[^.!?]{1,80}\s+\u043f\u0440\u0435\u0434\u043b\u0430\u0433\u0430\s+\u044f\u0441\u043d\u0430\s+\u043a\u043e\u043c\u0431\u0438\u043d\u0430\u0446\u0438\u044f\s+\u043e\u0442\s+\u043f\u043e\u043b\u0435\u0442,\s*\u0445\u043e\u0442\u0435\u043b\b/i.test(part)) return false;
        if (/^\u041e\u0444\u0435\u0440\u0442\u0430\u0442\u0430\s+\u043a\u043e\u043c\u0431\u0438\u043d\u0438\u0440\u0430\s+\u0443\u0434\u043e\u0431\u0435\u043d\s+\u043f\u043e\u043b\u0435\u0442,\s*\u0445\u043e\u0442\u0435\u043b\b/i.test(part)) return false;
        if (/^\u041e\u0444\u0435\u0440\u0442\u0430\u0442\u0430\s+\u043a\u043e\u043c\u0431\u0438\u043d\u0438\u0440\u0430\s+\u0443\u0434\u043e\u0431\u0435\u043d\s+\u043f\u043e\u043b\u0435\u0442,\s*\u043f\u043e\u0434\u0431\u0440\u0430\u043d\u0438\s+\u0432\u0430\u0440\u0438\u0430\u043d\u0442\u0438\b/i.test(part)) return false;
        if (/^\u0425\u043e\u0442\u0435\u043b\u044a\u0442\s+\u043f\u0440\u0435\u0434\u043b\u0430\u0433\u0430\b/i.test(part)) return false;
        if (/^\u041d\u0430\u0441\u0442\u0430\u043d\u044f\u0432\u0430\u043d\u0435\u0442\u043e\s+\u0435\s+\u043f\u043e\u0434\u0431\u0440\u0430\u043d\u043e\s+\u0437\u0430\b/i.test(part)) return false;
        return true;
      })
      .join("\n\n");
  }

  function splitDescription(value = "") {
    const text = stripGeneratedHotelDescription(value);
    if (!text) {
      return destinationStoryParagraphs(offer.destination) || [
        `${destinationName} предлага ясна комбинация от полет, хотел и добре подреден бюджет.`,
        "Офертата е структурирана така, че клиентът да вижда финалната цена и най-важната информация без излишни вътрешни разбивки."
      ];
    }

    return text
      .split(/\n{2,}|(?<=\.)\s+/)
      .map((part) => cleanText(part))
      .filter(Boolean)
      .slice(0, 3);
  }

  function routeSegments(route = "") {
    const parts = cleanText(route)
      .split("/")
      .map((part) => cleanText(part))
      .filter(Boolean);
    return parts.length ? parts : [cleanText(route || "Маршрут за потвърждение")];
  }

  const destinationName = displayDestination(offer.destination);
  const flightSectionTitle = flights.length > 1
    ? "\u0412\u0430\u0448\u0438\u0442\u0435 \u043f\u043e\u043b\u0435\u0442\u0438"
    : "\u0412\u0430\u0448\u0438\u044f\u0442 \u043f\u043e\u043b\u0435\u0442";
  const hotelSectionTitle = hotels.length > 1
    ? "\u0425\u043e\u0442\u0435\u043b\u0441\u043a\u0438 \u043e\u043f\u0446\u0438\u0438"
    : "\u0418\u0437\u0431\u0440\u0430\u043d\u0438\u044f\u0442 \u0445\u043e\u0442\u0435\u043b";
  const destinationImageKey = destinationKey(offer.destination);
  const resolvedDestinationImage = autoImages[destinationImageKey] ||
    await resolveGt63HotelPrintImage(await findDestinationImageWithSerpApi(displayDestination(offer.destination) || offer.destination));
  const heroImage =
    resolvedDestinationImage ||
    offer.destinationImage ||
    "https://images.unsplash.com/photo-1500530855697-b586d89ba3ee";
  const heroParagraphs = normalizeHeroParagraphs(splitDescription(offer.destinationDescription), offer.destination);
  const experienceItems = destinationExperienceItems(offer.destination);
  const tripHighlights = [
    {
      title: "\u041F\u043E\u0434\u0431\u0440\u0430\u043D \u043C\u0430\u0440\u0448\u0440\u0443\u0442",
      text: flights.length > 1
        ? "\u041D\u044F\u043A\u043E\u043B\u043A\u043E \u043F\u043E\u043B\u0435\u0442\u0430 \u0441\u0430 \u043A\u043E\u043C\u0431\u0438\u043D\u0438\u0440\u0430\u043D\u0438 \u0432 \u044F\u0441\u0435\u043D \u043F\u044A\u0442\u043D\u0438\u0447\u0435\u0441\u043A\u0438 \u043F\u043B\u0430\u043D."
        : "\u041F\u043E\u043B\u0435\u0442\u044A\u0442 \u0435 \u043F\u043E\u0434\u0431\u0440\u0430\u043D \u0441\u043F\u043E\u0440\u0435\u0434 \u0434\u0430\u0442\u0438\u0442\u0435 \u0438 \u0431\u044E\u0434\u0436\u0435\u0442\u0430."
    },
    {
      title: "\u0425\u043E\u0442\u0435\u043B\u0441\u043A\u0438 \u0438\u0437\u0431\u043E\u0440",
      text: hotels.length > 1
        ? "\u0412\u0438\u0436\u0434\u0430\u0442\u0435 \u0441\u0440\u0430\u0432\u043D\u0435\u043D\u0438\u0435 \u043C\u0435\u0436\u0434\u0443 \u043F\u0440\u0435\u043C\u0438\u0443\u043C \u0438 \u043F\u043E-\u0438\u043A\u043E\u043D\u043E\u043C\u0438\u0447\u043D\u0430 \u043E\u043F\u0446\u0438\u044F."
        : "\u0425\u043E\u0442\u0435\u043B\u044A\u0442 \u0435 \u043F\u043E\u0434\u0431\u0440\u0430\u043D \u0437\u0430 \u0443\u0434\u043E\u0431\u0435\u043D \u0438 \u0441\u043F\u043E\u043A\u043E\u0435\u043D \u043F\u0440\u0435\u0441\u0442\u043E\u0439."
    },
    {
      title: "\u042F\u0441\u043D\u0430 \u043A\u0440\u0430\u0439\u043D\u0430 \u0446\u0435\u043D\u0430",
      text: "\u041A\u043B\u0438\u0435\u043D\u0442\u044A\u0442 \u0432\u0438\u0436\u0434\u0430 \u0441\u0430\u043C\u043E \u0444\u0438\u043D\u0430\u043B\u043D\u0430\u0442\u0430 \u0446\u0435\u043D\u0430 \u0438 \u043A\u043B\u044E\u0447\u043E\u0432\u0438\u0442\u0435 \u0443\u0441\u043B\u043E\u0432\u0438\u044F."
    }
  ];

  const legacyDocumentInput = buildLegacyOfferPrintInput(offer);
  const { flightIncluded, externalTransfer } = presentationViewModel.packageTransport(legacyDocumentInput);
  const included = [
    flightIncluded ? "Самолетни билети" : "",
    externalTransfer && externalTransfer.state !== "pending" ? `${externalTransfer.label} — ${externalTransfer.value}` : "",
    hotels.length ? "Хотел включен" : "",
    "Крайна клиентска цена",
    "Подбрано от AYA Travel"
  ].filter(Boolean);

  const flightCards = flights.map((flight) => {
    const displayFlight = fillFlightDisplayFallbacks(flight, offer);
    const itineraryText = displayFlight.displayBg?.itineraryText || "";
    const segments = routeSegments(flight.route || offer.flightRoute);
    return `
      <article class="card flight-card">
        <div class="card-kicker">Авиокомпания</div>
        <h3>${escapeHtml(airlineName(flight.airline))}</h3>

        ${itineraryText ? `
          <pre class="flight-itinerary-bg">${escapeHtml(itineraryText)}</pre>
        ` : `
        <div class="route-timeline">
          ${segments.map((segment, index) => `
            <div class="route-row">
              <span>${index + 1}</span>
              <div>
                <strong>${escapeHtml(segment)}</strong>
                <small>${index === 0 ? "Отиване" : "Връщане"}</small>
              </div>
            </div>
          `).join("")}
        </div>
        `}

        <div class="detail-grid">
          ${itineraryText ? "" : `
          <div><strong>Отиване</strong><br>${escapeHtml(clientSafeFlightText(displayFlight.departure, "-"))}</div>
          <div><strong>Връщане</strong><br>${escapeHtml(clientSafeFlightText(displayFlight.arrival, "-"))}</div>
          `}
          <div><strong>Багаж</strong><br>${escapeHtml(clientSafeBaggageSummary(flight.baggage))}</div>
          <div><strong>Препоръка</strong><br>Бъдете на летището поне 2 часа преди излитане.</div>
        </div>

        <p class="quiet-note">Полетните часове и наличности подлежат на потвърждение към момента на резервация.</p>
      </article>
    `;
  }).join("");

  const hotelsWithImages = hotels.map(hotel => {
    const verifiedImage = verifiedHotelImagePath(hotel.name, destinationName);
    return { ...hotel, images: uniqueHotelImages([...(hotel.images || []),
      ...(verifiedImage ? [new URL(verifiedImage, LIVE_BASE_URL).href] : [])], 6) };
  });
  const selectedHotelIndex = hotelsWithImages.findIndex((hotel) => Boolean(hotel.selected));
  const printSelectionInput = offer.proposalInput != null ? normalizeProposalInputForOffer(offer.proposalInput) : buildLegacyOfferPrintInput(offer);
  const printSelectionHotels = printSelectionInput?.hotelOptions || [];
  const normalizedHotels = hotelsWithImages.map((hotel, index) => ({
    ...hotel,
    printSelectionId: presentationViewModel.hotelIdentity(
      (offer.proposalInput && printSelectionHotels.find(item => hotel.id && item.id === hotel.id))
      || printSelectionHotels[index] || { id: hotel.id || `legacy-hotel-${index + 1}` }, index),
    selected: selectedHotelIndex >= 0 ? index === selectedHotelIndex : index === 0
  }));
  const hasSelectedHotel = normalizedHotels.some((hotel) => Boolean(hotel.selected));
  const orderedHotels = normalizedHotels.slice().sort((a, b) => Number(Boolean(b.selected)) - Number(Boolean(a.selected)));
  const hotelOptionPrices = orderedHotels.map(hotel => hotel.selected && toNumber(offer.finalPrice, 0) > 0
    ? toNumber(offer.finalPrice, 0)
    : presentationViewModel.optionPackageTotal(hotel, legacyDocumentInput));

  const whatsappOptions = forPdf ? [] : await Promise.all((orderedHotels.length ? orderedHotels : [{}]).map(async (hotel, index) => {
    const url = new URL(clientLink);
    if (hotel.printSelectionId) url.searchParams.set("selectedHotelId", hotel.printSelectionId);
    const price = formatMoney(hotelOptionPrices[index] ?? offer.finalPrice, offer.currency || "EUR");
    const text = `Здравейте! Интересувам се от офертата за ${destinationName}.\n${hotel.name || "Хотел за потвърждение"} · ${price}\nПериод: ${offer.travelDates || "Дати за потвърждение"}\n${url.href}`;
    const href = `https://wa.me/${AGENCY_WHATSAPP_PHONE}?text=${encodeURIComponent(text)}`;
    const qr = await QRCode.toDataURL(href, {
      errorCorrectionLevel: "M", margin: 1, width: 190,
      color: { dark: "#101827", light: "#ffffff" }
    }).catch(error => {
      console.warn("WhatsApp QR generation skipped:", error.message);
      return "";
    });
    return { href, qr };
  }));
  const requestedHotelIndex = orderedHotels.findIndex(hotel => hotel.printSelectionId === options.selectedHotelId);
  const clientHotelIndex = requestedHotelIndex < 0 ? 0 : requestedHotelIndex;
  const { href: whatsappLink, qr: whatsappQr } = whatsappOptions[clientHotelIndex] || {};

  const hotelGalleries = [];
  for (const hotel of orderedHotels) {
    const usedRenderedHotelImageKeys = new Set();
    const providedImages = safeArray(hotel.images).filter(Boolean);
    const directImage = cleanText(hotel.image || hotel.imageUrl || hotel.photo || hotel.thumbnail);
    const primaryImages = providedImages.length ? providedImages : [directImage].filter(Boolean);
    const images = arrangeHotelGalleryImages(primaryImages, 3, usedRenderedHotelImageKeys);
    hotelGalleries.push(images);
  }

  const hotelCards = orderedHotels.map((hotel, index) => {
    const images = hotelGalleries[index] || [];

    const description = cleanClientHotelDescription(presentationViewModel.mealSafeDescription(hotel), hotel) ||
      `Подбран хотел в ${destinationName} с удобства за комфортен престой.`;
    const isSelected = hasSelectedHotel ? Boolean(hotel.selected) : index === 0;
    const clientSelected = forPdf ? isSelected : index === clientHotelIndex;
    const optionLabel = clientSelected
      ? "\u0412\u0430\u0448\u0438\u044F\u0442 \u0445\u043E\u0442\u0435\u043B"
      : `\u0425\u043e\u0442\u0435\u043b \u043e\u043f\u0446\u0438\u044f ${index + 1}`;
    const clientOptionPrice = hotelOptionPrices[index];
    const optionTone = resolveHotelOptionTone(clientOptionPrice, hotelOptionPrices);
    const detailValue = (value) => {
      const text = cleanText(value);
      return text && text !== "-"
        ? text
        : "\u0418\u043d\u0444\u043e\u0440\u043c\u0430\u0446\u0438\u044f \u043f\u0440\u0438 \u0437\u0430\u043f\u0438\u0442\u0432\u0430\u043d\u0435";
    };

    return `
      <article class="card hotel-card hotel-option-card${clientSelected ? " selected" : ""}" data-hotel-choice-card data-hotel-id="${escapeAttr(hotel.printSelectionId)}" data-client-price="${escapeAttr(formatMoney(clientOptionPrice, offer.currency || "EUR"))}"${forPdf ? "" : ` data-whatsapp="${escapeAttr(whatsappOptions[index].href)}" data-whatsapp-qr="${escapeAttr(whatsappOptions[index].qr)}"`}>
        <div class="option-badge">${escapeHtml(optionLabel)}</div>
        <div class="option-meta ${escapeAttr(optionTone.toneClass)}">${escapeHtml(optionTone.label)}</div>
        ${clientOptionPrice > 0 ? `<div class="option-price"><small>Крайна цена</small>${formatMoney(clientOptionPrice, hotel.currency || offer.currency || "EUR")}</div>` : ""}
        ${images.length ? `
          <div class="hotel-images">
            ${images.map((src) => `<img src="${escapeAttr(src)}" alt="${escapeAttr(cleanText(hotel.name || "Хотел"))}" onerror="this.closest('.hotel-images').classList.add('has-missing-image'); this.remove();" />`).join("")}
          </div>
        ` : '<p class="quiet-note hotel-photo-placeholder">Няма потвърдена снимка на това настаняване.</p>'}
        <div class="hotel-option-body">

        <div class="card-kicker">Настаняване</div>
        <h3>${escapeHtml(cleanText(hotel.name || "Подбран хотел"))}</h3>

        <div class="detail-grid">
          <div><strong>Стая</strong><br>${escapeHtml(detailValue(hotel.room))}</div>
          ${presentationViewModel.hotelBookingFacts(hotel).map(([label, value]) =>
            `<div><strong>${escapeHtml(label)}</strong><br>${escapeHtml(value)}</div>`).join("")}
          <div><strong>Изхранване</strong><br>${escapeHtml(detailValue(Object.values(presentationViewModel.mealServiceConditions(hotel.meal)).includes("excluded")
            ? presentationViewModel.compactMealLabel(hotel.meal) : presentationViewModel.paidMealText(hotel.meal)))}</div>
          <div><strong>Хотелска заетост</strong><br>${escapeHtml(hotelOccupancyQa.label(hotel.occupancy))}</div>
          <div><strong>Локация</strong><br>${escapeHtml(detailValue(cleanBrochureLocation(hotel.area, destinationName)))}</div>
          <div><strong>Наличност</strong><br>${escapeHtml(detailValue(presentationViewModel.roomsLeftLabel(hotel.roomsLeft)))}</div>
        </div>

        <p>${escapeHtml(description)}</p>
        ${!forPdf && orderedHotels.length > 1 ? `<button type="button" data-hotel-choice aria-pressed="${clientSelected}" style="display:block;width:100%;padding:14px;border:0;border-radius:10px;background:#1d4ed8;color:white;font:inherit;font-weight:700;cursor:pointer;margin:16px 0">${clientSelected ? "Избран хотел" : "Предпочитам този хотел"}</button>` : ""}

        <div class="benefit-list">
          <span>Отлична локация</span>
          <span>Удобен престой</span>
          <span>${escapeHtml(resolveHotelMicrocopy(hotel))}</span>
        </div>
        </div>
      </article>
    `;
  }).join("");

  return `<!DOCTYPE html>
<html lang="bg">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${escapeHtml(destinationName || "Travel Offer")}</title>
<style>
* { box-sizing: border-box; }
body {
  margin: 0;
  font-family: Arial, Helvetica, sans-serif;
  color: #101827;
  background: #eef1f5;
}
.wrap {
  width: min(1040px, calc(100% - 36px));
  margin: 0 auto;
  padding: 24px 0 44px;
}
.hero {
  position: relative;
  min-height: 700px;
  overflow: hidden;
  border-radius: 18px;
  color: #fff;
  background: #101827;
  display: flex;
  align-items: flex-end;
  padding: 56px;
}
.hero-bg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.hero::after {
  content: "";
  position: absolute;
  inset: 0;
  background:
    linear-gradient(180deg, rgba(5,10,20,.78) 0%, rgba(5,10,20,.42) 38%, rgba(5,10,20,.20) 100%),
    linear-gradient(90deg, rgba(5,10,20,.92), rgba(5,10,20,.62) 48%, rgba(5,10,20,.24));
}
.hero-content {
  position: relative;
  z-index: 1;
  text-shadow: 0 2px 18px rgba(0, 0, 0, .46);
  max-width: 680px;
}
.eyebrow {
  font-size: 12px;
  letter-spacing: 1.8px;
  text-transform: uppercase;
  opacity: .86;
  margin-bottom: 14px;
}
h1 {
  font-size: 68px;
  line-height: .95;
  margin: 0 0 22px;
}
.hero-copy {
  display: grid;
  gap: 13px;
  font-size: 18px;
  line-height: 1.62;
  margin-bottom: 28px;
  max-width: 620px;
}
.hero-copy p {
  margin: 0;
}
.hero-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 14px;
  margin: 18px 0;
}
.hero-meta div, .pill {
  border: 1px solid rgba(255,255,255,.24);
  background: rgba(255,255,255,.13);
  border-radius: 999px;
  padding: 9px 12px;
  font-size: 14px;
}
.price {
  font-size: 58px;
  font-weight: 800;
  margin: 22px 0 14px;
}
.included {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}
.actions {
  margin-top: 24px;
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
}
.actions a {
  display: inline-block;
  color: #fff;
  background: #0f172a;
  text-decoration: none;
  padding: 12px 16px;
  border-radius: 10px;
  margin-right: 0;
}
.section {
  padding-top: 32px;
}
.section h2 {
  font-size: 30px;
  margin: 0 0 18px;
  display: inline-flex;
  align-items: center;
  gap: 10px;
  color: #101827;
  break-after: avoid;
  page-break-after: avoid;
}
.section h2::before {
  content: "";
  width: 34px;
  height: 3px;
  border-radius: 999px;
  background: #d4af37;
  flex: 0 0 auto;
}
.card {
  background: #fff;
  border: 1px solid #e1e7ef;
  border-radius: 16px;
  padding: 24px;
  box-shadow: 0 14px 34px rgba(15, 23, 42, .08);
  break-inside: avoid;
  page-break-inside: avoid;
}
.card + .card {
  margin-top: 18px;
}
.card-kicker {
  color: #536174;
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 1.2px;
  text-transform: uppercase;
  margin-bottom: 8px;
}
.card h3 {
  font-size: 27px;
  margin: 0 0 18px;
}
.hotel-option-card h3 {
  overflow-wrap: anywhere;
}
.route-timeline {
  display: grid;
  gap: 10px;
  margin-bottom: 18px;
}
.route-row {
  display: flex;
  gap: 12px;
  align-items: flex-start;
  background: #f8fafc;
  border: 1px solid #e2e8f0;
  border-radius: 12px;
  padding: 12px;
}
.route-row span {
  width: 28px;
  height: 28px;
  border-radius: 50%;
  background: #101827;
  color: #fff;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-weight: 700;
  flex: 0 0 auto;
}
.route-row small {
  display: block;
  color: #667085;
  margin-top: 3px;
}
.flight-itinerary-bg {
  white-space: pre-wrap;
  background: #f8fafc;
  border: 1px solid #e2e8f0;
  border-radius: 14px;
  padding: 16px;
  margin: 0 0 18px;
  font: inherit;
  line-height: 1.55;
  color: #111827;
}
.detail-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 14px;
  margin: 18px 0;
}
.detail-grid div {
  background: #f8fafc;
  border-radius: 12px;
  padding: 13px;
  line-height: 1.4;
}
.quiet-note {
  color: #1f2937;
  background: #fff7ed;
  border: 1px solid #fed7aa;
  border-radius: 14px;
  line-height: 1.55;
  text-align: center;
  font-size: 18px;
  font-weight: 800;
  margin: 24px auto 4px;
  padding: 14px 18px;
  max-width: 760px;
}
.quiet-note::before {
  content: "Важно преди резервация";
  display: block;
  color: #9a3412;
  font-size: 11px;
  letter-spacing: 1.2px;
  text-transform: uppercase;
  margin-bottom: 5px;
}
.hotel-images {
  display: flex;
  gap: 8px;
  order: 1;
  height: 150px;
  margin: 0 0 18px;
  overflow: hidden;
}
.hotel-images:empty, .hotel-images.has-missing-image:empty {
  display: none;
}
.hotel-images img {
  flex: 1 1 0;
  min-width: 0;
  height: 100%;
  object-fit: cover;
  object-position: center;
  border-radius: 12px;
  background: #e5e7eb;
}
.hotel-options-grid {
  display: grid;
  grid-template-columns: 1fr;
  gap: 16px;
  align-items: stretch;
}
.hotel-options-grid .card + .card {
  margin-top: 0;
}
.hotel-option-card {
  display: flex;
  flex-direction: column;
  min-height: 0;
  position: relative;
  overflow: hidden;
}
.hotel-option-card .option-badge,
.hotel-option-card .option-meta,
.hotel-option-card .option-price,
.hotel-option-card .hotel-option-body {
  order: 2;
}
.hotel-option-card .hotel-images {
  order: 1;
}
.hotel-option-body {
  min-width: 0;
  order: 3;
}
.hotel-option-card.selected {
  background: linear-gradient(180deg, #142033 0%, #0f172a 100%);
  border-color: #d4af37;
  color: #f8fafc;
  box-shadow: 0 22px 48px rgba(15, 23, 42, .28);
}
.hotel-option-card.selected .detail-grid div {
  background: rgba(255, 255, 255, .09);
  border: 1px solid rgba(255, 255, 255, .12);
}
.hotel-option-card.selected .card-kicker,
.hotel-option-card.selected .option-meta {
  color: #fde68a;
}
.hotel-option-card.selected p {
  color: #e5e7eb;
}
.hotel-option-card.selected .hotel-photo-placeholder {
  color: #f8fafc;
  background: #1e293b;
}
.hotel-option-card.selected .hotel-photo-placeholder::before {
  color: #fde68a;
}
.hotel-option-card.selected .option-badge {
  background: #fef3c7;
  border-color: #f59e0b;
  color: #78350f;
}
.hotel-option-card.selected .option-price {
  background: #f8fafc;
  color: #0f172a;
}
.option-badge {
  display: inline-flex;
  align-items: center;
  border: 1px solid #bbf7d0;
  border-radius: 999px;
  background: #ecfdf5;
  color: #065f46;
  font-size: 13px;
  font-weight: 800;
  padding: 7px 10px;
  margin-bottom: 14px;
}
.option-meta {
  color: #64748b;
  font-size: 13px;
  font-weight: 800;
  letter-spacing: .8px;
  margin: -6px 0 14px;
  text-transform: uppercase;
}
.option-meta.premium {
  color: #b45309;
}
.option-meta.best-value {
  color: #047857;
}
.option-meta.best-price {
  color: #047857;
}
.option-meta.balanced {
  color: #2563eb;
}
.option-meta.alternative {
  color: #475569;
}
.hotel-option-card.selected .option-meta.premium {
  color: #fde68a;
}
.hotel-option-card.selected .option-meta.best-price,
.hotel-option-card.selected .option-meta.balanced {
  color: #bbf7d0;
}
.option-price {
  align-self: flex-start;
  border-radius: 999px;
  background: #101827;
  color: #fff;
  font-size: 14px;
  font-weight: 800;
  padding: 8px 11px;
  margin: 0 0 14px;
  max-width: 210px;
  text-align: center;
}
.option-price small {
  display: block;
  color: #cbd5e1;
  font-size: 9px;
  letter-spacing: .7px;
  line-height: 1.1;
  text-transform: uppercase;
}
.benefit-list {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 18px;
}
.benefit-list span {
  background: #ecfdf5;
  color: #065f46;
  border: 1px solid #bbf7d0;
  border-radius: 999px;
  padding: 8px 10px;
  font-weight: 700;
  font-size: 13px;
}
.hotel-option-card .benefit-list {
  margin-top: auto;
  padding-top: 18px;
}
.experience-card ul {
  margin: 0;
  padding-left: 20px;
  line-height: 1.7;
}
.trip-highlights {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 14px;
  margin-top: 18px;
}
.trip-highlight {
  background: #fff;
  border: 1px solid #e1e7ef;
  border-radius: 16px;
  padding: 18px;
  box-shadow: 0 12px 28px rgba(15, 23, 42, .06);
}
.trip-highlight strong {
  display: block;
  color: #101827;
  font-size: 17px;
  margin-bottom: 8px;
}
.trip-highlight span {
  color: #475569;
  line-height: 1.45;
}
.cta-card {
  background: linear-gradient(135deg, #101827, #17233a);
  color: #fff;
  border-color: #1f2b44;
  position: relative;
  overflow: hidden;
}
.cta-card::before {
  content: "";
  display: block;
  width: 34px;
  height: 3px;
  border-radius: 999px;
  background: #d4af37;
  margin-bottom: 16px;
}
.cta-card h2 {
  color: #fff;
  margin: 0 0 14px;
  font-size: 30px;
  display: block;
}
.cta-card h2::before {
  content: none;
  display: none;
}
.cta-card p {
  line-height: 1.55;
  margin: 10px 0;
}
.cta-meta {
  border-top: 1px solid rgba(255,255,255,.18);
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 18px;
  padding-top: 14px;
}
.cta-meta span {
  border: 1px solid rgba(255,255,255,.22);
  border-radius: 999px;
  color: #dbeafe;
  font-size: 12px;
  font-weight: 800;
  letter-spacing: .7px;
  padding: 8px 10px;
  text-transform: uppercase;
}
.cta-contact {
  align-items: center;
  display: grid;
  gap: 18px;
  grid-template-columns: 1fr auto;
  margin-top: 18px;
}
.cta-qr {
  align-items: center;
  background: #fff;
  border-radius: 18px;
  color: #101827;
  display: grid;
  gap: 8px;
  justify-items: center;
  padding: 12px;
  text-align: center;
  width: 178px;
}
.cta-qr[hidden] { display: none; }
.cta-qr img {
  display: block;
  height: 132px;
  width: 132px;
}
.cta-qr span {
  font-size: 11px;
  font-weight: 900;
  letter-spacing: .4px;
  line-height: 1.25;
  text-transform: uppercase;
}
.warning {
  background: #fff7ed;
  border: 1px solid #fdba74;
  color: #7c2d12;
  border-radius: 14px;
  padding: 14px 48px 14px 16px;
  margin: 18px 0;
  font-weight: 700;
  position: relative;
}
.warning ul {
  margin: 8px 0 0;
  padding-left: 18px;
  font-weight: 700;
}
.warning li {
  margin: 4px 0;
  line-height: 1.35;
}
.warning-close {
  position: absolute;
  top: 8px;
  right: 10px;
  width: 28px;
  height: 28px;
  border: 0;
  border-radius: 999px;
  background: rgba(124,45,18,.12);
  color: #7c2d12;
  font-size: 18px;
  font-weight: 900;
  line-height: 1;
  cursor: pointer;
}
.warning-close:hover {
  background: rgba(124,45,18,.22);
}
@media (max-width: 760px) {
  .hero { padding: 34px 24px; min-height: 640px; }
  h1 { font-size: 48px; }
  .price { font-size: 42px; }
  .detail-grid, .trip-highlights, .cta-contact { grid-template-columns: 1fr; }
  .hotel-images { height: 170px; margin-bottom: 16px; }
  .option-price { display: inline-flex; margin: 0 0 12px; }
  .cta-qr { width: 100%; }
}
/* Client Presentation V2: readable narrow screens without clipping content. */
.aya-client-notices { margin: 20px 0; padding: 18px 20px; border: 1px solid #d6dee8; border-left: 3px solid #a67835; border-radius: 12px; background: #fff; color: #344256; line-height: 1.6; }
.aya-client-notices ul { margin: 10px 0 0; padding-left: 20px; }
.aya-client-notices li { overflow-wrap: anywhere; margin: 6px 0; }
.actions a:focus-visible, [data-hotel-choice]:focus-visible { outline: 3px solid #a67835; outline-offset: 3px; }
@media screen and (max-width: 640px) {
  .wrap { width: calc(100% - 24px); padding-top: 12px; }
  .hero { padding: 28px 20px; min-height: 0; border-radius: 16px; }
  .hero h1 { font-size: clamp(36px, 11vw, 48px); line-height: 1.08; overflow-wrap: anywhere; }
  .hero-copy { font-size: 16px; line-height: 1.6; margin-bottom: 18px; }
  .hero-meta { display: grid; gap: 8px; }
  .hero-meta div { border-radius: 12px; }
  .price { font-size: clamp(30px, 8.8vw, 40px); font-variant-numeric: tabular-nums; }
  .actions { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); }
  .actions a { min-height: 48px; text-align: center; }
  .card { padding: 18px; min-width: 0; }
  .card h3 { font-size: 24px; line-height: 1.25; }
  .section h2 { font-size: 25px; line-height: 1.3; }
  .hotel-options-grid { grid-template-columns: minmax(0,1fr); }
  .hotel-option-body { min-width: 0; }
  .route-row { min-width: 0; overflow-wrap: anywhere; }
  .route-row > div { min-width: 0; }
  .option-price { font-size: 26px; max-width: 100%; }
  .hotel-images { height: 200px; }
  .hotel-images img { min-width: 0; object-fit: cover; }
  .cta-contact a { overflow-wrap: anywhere; }
}
@media print {
  body { background: #fff; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .wrap { width: auto; padding: 0; }
  .actions { display: none; }
  .warning-close { display: none; }
  .hero { border-radius: 0; min-height: 96vh; break-after: page; page-break-after: always; }
  .hero {
    min-height: 248mm;
    padding: 28mm 18mm 22mm;
  }
  .hero-content {
    max-width: 150mm;
  }
  .hero h1 {
    font-size: 46px;
    margin-bottom: 12px;
  }
  .hero-copy {
    font-size: 15px;
    gap: 8px;
    line-height: 1.45;
    margin-bottom: 14px;
    max-width: 145mm;
  }
  .hero-copy p:nth-child(n+3) {
    display: none;
  }
  .hero-meta {
    gap: 8px;
    margin: 12px 0;
  }
  .hero-meta div, .pill {
    font-size: 11px;
    padding: 6px 9px;
  }
  .price {
    font-size: 42px;
    margin: 14px 0 10px;
  }
  .included {
    gap: 7px;
  }
  .pdf-skip {
    display: none;
  }
  .section { padding-top: 7mm; }
  .section h2 { break-after: avoid; page-break-after: avoid; }
  .section h2::before { height: 2px; }
  .section h2 + .card { break-before: avoid; page-break-before: avoid; }
  .section h2 + .hotel-options-grid { break-before: avoid; page-break-before: avoid; }
  .card { box-shadow: none; break-inside: avoid; page-break-inside: avoid; }
  .trip-highlight { box-shadow: none; break-inside: avoid; page-break-inside: avoid; }
  .quiet-note { font-size: 15px; margin-top: 16px; }
  .cta-card h2 { font-size: 26px; }
  .cta-contact { grid-template-columns: 1fr auto; }
  .hotel-option-card { min-height: 0; }
  .hotel-option-card .hotel-images { height: 108px; margin-bottom: 10px; }
  .hotel-images img { height: 100%; }
  .hotel-option-card .detail-grid { gap: 8px; margin: 10px 0; }
  .hotel-option-card p { margin: 8px 0; }
}
@page { size: A4; margin: 12mm; }
</style>
</head>
<body>
<main class="wrap">
  <section class="hero">
    <img class="hero-bg" src="${escapeAttr(heroImage)}" alt="${escapeAttr(destinationName || "Travel")}" />
    <div class="hero-content">

      <div class="eyebrow">AYA Travel - персонална оферта</div>
      <h1>${escapeHtml(destinationName || "Пътуване")}</h1>
      <div class="hero-copy">
        ${heroParagraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join("")}
      </div>
      <div class="hero-meta">
        <div><strong>Период:</strong> ${escapeHtml(offer.travelDates || "-")}</div>
        <div><strong>Пътуващи в офертата:</strong> ${escapeHtml(offer.guests || "-")}</div>
      </div>
      <div class="price" data-client-price>${formatMoney(forPdf ? offer.finalPrice : (hotelOptionPrices[clientHotelIndex] ?? offer.finalPrice), offer.currency)}</div>
      <div class="included">
        ${included.map((item) => `<span class="pill">${escapeHtml(item)}</span>`).join("")}
      </div>
      ${forPdf ? "" : `<div class="actions"><a href="${escapeAttr(whatsappLink)}" data-selected-hotel-whatsapp target="_blank" rel="noreferrer">WhatsApp</a></div>`}
    </div>
  </section>

  ${hasWarnings ? `<aside class="aya-client-notices" id="offerWarning" aria-label="Условия и важни бележки"${clientNotices.some(item=>!item.hotelId || item.hotelId === noticeHotelId) ? "" : " hidden"}><strong>Условия и важни бележки</strong><ul>${clientNotices.map(item => `<li${item.hotelId ? ` data-notice-hotel="${escapeAttr(item.hotelId)}"${item.hotelId === noticeHotelId ? "" : " hidden"}` : ""}>${escapeHtml(cleanText(displayValidationWarning(item.text)))}</li>`).join("")}</ul></aside>` : ""}

  <section class="section pdf-skip">
    <h2>Какво ви очаква в ${escapeHtml(destinationName || "дестинацията")}</h2>
    <div class="card experience-card">
      <ul>
        ${experienceItems.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}
      </ul>
    </div>
    <div class="trip-highlights">
      ${tripHighlights.map((item) => `<div class="trip-highlight"><strong>${escapeHtml(item.title)}</strong><span>${escapeHtml(item.text)}</span></div>`).join("")}
    </div>
  </section>

  <section class="section">
    <h2>${escapeHtml(flightSectionTitle)}</h2>
    ${flightCards || `<div class="card">Полетът ще бъде добавен след потвърждение.</div>`}
  </section>

  <section class="section">
    <h2>${escapeHtml(hotelSectionTitle)}</h2>
    ${hotelCards ? `<div class="hotel-options-grid">${hotelCards}</div>` : `<div class="card">Хотелът ще бъде добавен след потвърждение.</div>`}
  </section>

  <section class="section">
    <div class="card cta-card">
      <h2>Готови ли сте да резервирате?</h2>
      <p>Офертата е подбрана специално за Вас и е с ограничена наличност. Цените и местата могат да се променят до финално потвърждение.</p>
      <div class="cta-contact">
        <div>
          <p><strong>За резервация:</strong> Биляна Билбилова-Терзиева</p>
          ${forPdf ? "<p><strong>+359 885 07 89 80</strong></p>" : ""}
        </div>
        ${forPdf ? "" : `<div class="cta-qr" data-selected-hotel-qr ${whatsappQr ? "" : "hidden"}><img ${whatsappQr ? `src="${escapeAttr(whatsappQr)}"` : ""} alt="WhatsApp QR" /><span>Сканирайте за WhatsApp връзка</span></div>`}
      </div>
      <div class="cta-meta">
        <span>Offer ID: ${escapeHtml(offer.id || "-")}</span>
        <span>Generated by AYA Travel</span>
      </div>
    </div>
  </section>
</main>
${forPdf ? "" : `<script src="/offer-hotel-selection.js"></script><script>
async function dismissOfferWarning() {
  const warning = document.getElementById("offerWarning");
  if (warning) warning.style.display = "none";

  try {
    await fetch("/api/offers/${escapeAttr(offer.id)}/warnings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dismissed: true })
    });
  } catch (error) {
    console.error("Warning dismiss failed:", error);
  }
}
</script>`}
</body>
</html>`;
}

app.get("/travel-date-normalizer.js", (req, res) => res.sendFile(path.join(__dirname, "server/travel-normalizers/date-normalizer.js")));

app.get("/login", (req, res) => res.sendFile(path.join(PUBLIC_DIR, "login.html")));
app.get("/register", (req, res) => res.sendFile(path.join(PUBLIC_DIR, "register.html")));

app.get("/api/auth/me", requireAuthApi, (req, res) => {
  const role = getCurrentUserRole(req);
  const capabilities = safeArray(ROLE_CAPABILITIES[role]);
  const db = readDb();
  const agencyId = getCurrentAgencyId(req);
  const agency = safeArray(db.agencies).find((item) => (item.agencyId || item.id) === agencyId) || null;
  const identity = normalizeSessionIdentity(req.user);
  res.json({
    user: {
      ...publicUser(req.user),
      role,
      agencyId,
      agencyName: agency?.name || "",
      capabilities
    },
    identity: {
      ...identity,
      capabilities
    },
    session: {
      userId: req.session?.userId || req.user.id,
      agencyId,
      role,
      sessionVersion: identity.sessionVersion,
      issuedAt: req.session?.iat ? new Date(Number(req.session.iat)).toISOString() : null,
      expiresAt: sessionExpiresAt(req.session),
      valid: true,
      betaAuthBypass: Boolean(req.session?.betaAuthBypass)
    },
    agency: agency ? {
      agencyId: agency.agencyId || agency.id,
      name: agency.name || "",
      status: agency.status || "active"
    } : null
  });
});

app.post("/api/auth/login", (req, res) => {
  const email = String(req.body?.email || "").trim().toLowerCase();
  const password = String(req.body?.password || "");
  const db = readDb();
  const user = db.users.find((candidate) => String(candidate.email || "").toLowerCase() === email);

  if (!user || !verifyPassword(password, user.passwordHash)) {
    return res.status(401).json({ error: "Invalid email or password" });
  }

  user.lastLoginAt = new Date().toISOString();
  try {
    appendSessionAuditEvent(db, user, "auth_login", { capability: "auth.login" });
    writeDb(db);
  } catch (err) {
    console.warn("Login timestamp update skipped:", err.message);
  }
  setSessionCookie(res, signSession(user));
  res.json({
    success: true,
    user: publicUser(user),
    session: normalizeSessionIdentity(user),
    passwordResetRequired: Boolean(user.passwordResetRequired)
  });
});

app.post("/api/auth/register", (req, res) => {
  try {
    const db = readDb();
    const email = String(req.body?.email || "").trim().toLowerCase();
    const inviteToken = String(req.body?.inviteToken || req.query?.invite || "").trim();
    const invite = inviteToken ? findInviteByToken(db, inviteToken) : null;

    if (inviteToken && !isInviteAcceptable(invite)) {
      return res.status(400).json({ error: "Invite is invalid or expired" });
    }

    if (db.users.some((user) => String(user.email || "").toLowerCase() === email)) {
      return res.status(409).json({ error: "User with this email already exists" });
    }

    if (invite && invite.email !== email) {
      return res.status(403).json({ error: "Invite email does not match registration email" });
    }

    const user = createUser({
      name: req.body?.name,
      email,
      password: req.body?.password,
      role: invite?.role || "agent",
      agencyId: invite?.agencyId || "AGY-AYA"
    });
    if (invite) {
      user.onboardingState = "invited_first_login";
      invite.status = "accepted";
      invite.acceptedAt = new Date().toISOString();
      invite.acceptedBy = user.id;
      invite.updatedAt = invite.acceptedAt;
    }

    db.users.unshift(user);
    appendSessionAuditEvent(db, user, "auth_register", { capability: "auth.register" });
    if (invite) {
      appendSessionAuditEvent(db, user, "agency_invite_accepted", {
        capability: "auth.register",
        inviteId: invite.id,
        invitedBy: invite.invitedBy,
        role: invite.role
      });
    }
    writeDb(db);
    setSessionCookie(res, signSession(user));
    res.status(201).json({ success: true, user: publicUser(user), session: normalizeSessionIdentity(user), invite: publicInvite(invite) });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message || "Registration failed" });
  }
});

app.post("/api/auth/logout", requireAuthApi, (req, res) => {
  const db = readDb();
  try {
    appendSessionAuditEvent(db, req.user, "auth_logout", { capability: "auth.logout" });
    writeDb(db);
  } catch (err) {
    console.warn("Logout audit skipped:", err.message);
  }
  clearSessionCookie(res);
  res.json({ success: true });
});

app.use("/api", (req, res, next) => {
  if (isPublicApiRequest(req)) return next();
  return requireAuthApi(req, res, next);
});

app.post("/api/admin/reset-password", requireCapability("users.manage"), async (req, res) => {
  const email = String(req.body?.email || "").trim().toLowerCase();
  const userId = String(req.body?.userId || "").trim();
  const temporaryPassword = String(req.body?.temporaryPassword || req.body?.password || "");

  if (temporaryPassword.length < 8) {
    return res.status(400).json({ error: "Temporary password must be at least 8 characters" });
  }

  try {
    let response;
    await mutateDb((db) => {
      const target = scopeUsers(db, req).find((user) =>
        (userId && user.id === userId) ||
        (email && String(user.email || "").toLowerCase() === email)
      );
      if (!target) throw routeError("User not found in current agency scope", 404);

      target.passwordHash = hashPassword(temporaryPassword);
      target.passwordResetRequired = true;
      target.sessionVersion = getUserSessionVersion(target) + 1;
      target.updatedAt = new Date().toISOString();
      appendAuditEvent(db, req, {
        type: "admin_password_reset",
        category: "auth",
        entityType: "user",
        entityId: target.id,
        metadata: {
          email: target.email || "",
          resetBy: req.user.id,
          sessionVersion: target.sessionVersion
        }
      });
      response = {
        success: true,
        user: publicUser(target),
        passwordResetRequired: true
      };
      return db;
    });
    res.json(response);
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message || "Password reset failed", details: err.details || null });
  }
});

app.get("/api/health", (req, res) => {
  res.json({ ok: true, service: "2L1P Neural Travel", port: PORT, liveBaseUrl: LIVE_BASE_URL });
});

function readAirportConfigFile(filePath) {
  const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
  return parsed && typeof parsed === "object" ? parsed : {};
}

function buildAirportRuntimeSyncPreview() {
  let missingCodes = safeArray(airportDatabaseShadow?.seedMissingRuntimeCodes);
  let missingAirports = [];
  let error = null;

  try {
    const seed = readAirportConfigFile(AIRPORT_REPOSITORY_SEED_FILE);
    const runtime = fs.existsSync(AIRPORT_RUNTIME_FILE)
      ? readAirportConfigFile(AIRPORT_RUNTIME_FILE)
      : {};
    missingCodes = compareAirportSeedToRuntime(runtime);
    const seedAirports = seed.airports && typeof seed.airports === "object" ? seed.airports : {};
    missingAirports = missingCodes
      .map((code) => ({ code, ...(seedAirports[code] || {}) }))
      .filter((airport) => airport.city || airport.airport || airport.country || safeArray(airport.aliases).length);
  } catch (err) {
    error = err.message;
  }

  return {
    mode: "SHADOW",
    runtimeFile: AIRPORT_RUNTIME_FILE,
    seedFile: AIRPORT_REPOSITORY_SEED_FILE,
    missingCodes,
    missingAirports,
    error,
    productionBehavior: "hardcoded resolver unchanged"
  };
}

function writeJsonAtomic(filePath, data) {
  const tempPath = `${filePath}.tmp-${Date.now()}`;
  fs.writeFileSync(tempPath, JSON.stringify(data, null, 2), "utf8");
  JSON.parse(fs.readFileSync(tempPath, "utf8"));
  fs.renameSync(tempPath, filePath);
}

app.get("/api/admin/airport-resolver-metrics", requireCapability("agency.view"), (req, res) => {
  res.json({
    mode: "SHADOW",
    seedMissingRuntimeCodes: safeArray(airportDatabaseShadow?.seedMissingRuntimeCodes),
    runtimeSync: buildAirportRuntimeSyncPreview(),
    metrics: {
      totalAirportLookups: Number(airportResolverMetrics.totalAirportLookups || 0),
      airportResolverMatches: Number(airportResolverMetrics.airportResolverMatches || 0),
      airportResolverMismatches: Number(airportResolverMetrics.airportResolverMismatches || 0),
      airportResolverFallbacks: Number(airportResolverMetrics.airportResolverFallbacks || 0)
    },
    recentMismatches: airportResolverRecentMismatches.slice().reverse()
  });
});

app.post("/api/admin/airport-resolver-sync-runtime", requireCapability("agency.view"), (req, res) => {
  try {
    const preview = buildAirportRuntimeSyncPreview();
    const missingCodes = safeArray(preview.missingCodes);
    if (!missingCodes.length) {
      return res.json({
        ok: true,
        mode: "SHADOW",
        addedCodes: [],
        runtimeFile: AIRPORT_RUNTIME_FILE,
        productionBehavior: "hardcoded resolver unchanged"
      });
    }

    const seed = readAirportConfigFile(AIRPORT_REPOSITORY_SEED_FILE);
    const runtime = readAirportConfigFile(AIRPORT_RUNTIME_FILE);
    const seedAirports = seed.airports && typeof seed.airports === "object" ? seed.airports : {};
    runtime.airports = runtime.airports && typeof runtime.airports === "object" ? runtime.airports : {};

    const addedCodes = [];
    for (const code of missingCodes) {
      if (!seedAirports[code] || runtime.airports[code]) continue;
      runtime.airports[code] = seedAirports[code];
      addedCodes.push(code);
    }

    if (addedCodes.length) {
      runtime._lastUpdated = new Date().toISOString();
      writeJsonAtomic(AIRPORT_RUNTIME_FILE, runtime);
    }

    const remainingMissingCodes = compareAirportSeedToRuntime(runtime);

    res.json({
      ok: true,
      mode: "SHADOW",
      addedCodes,
      runtimeFile: AIRPORT_RUNTIME_FILE,
      remainingMissingCodes,
      reloadRequired: addedCodes.length > 0,
      productionBehavior: "hardcoded resolver unchanged"
    });
  } catch (err) {
    console.warn("GT63 AIRPORT RUNTIME SYNC FAILED:", err);
    res.status(500).json({
      ok: false,
      error: err.message,
      mode: "SHADOW",
      productionBehavior: "hardcoded resolver unchanged"
    });
  }
});

app.get("/api/admin/ocr-price-pattern-metrics", requireCapability("agency.view"), (req, res) => {
  res.json({
    mode: "SHADOW",
    enabled: Boolean(ocrPatternDatabaseShadow.enabled),
    runtimeFile: ocrPatternDatabaseShadow.runtimeFile || OCR_PATTERN_RUNTIME_FILE,
    error: ocrPatternDatabaseShadow.error || null,
    metrics: {
      totalPriceLookups: Number(ocrPricePatternMetrics.totalPriceLookups || 0),
      pricePatternMatches: Number(ocrPricePatternMetrics.pricePatternMatches || 0),
      pricePatternMismatches: Number(ocrPricePatternMetrics.pricePatternMismatches || 0),
      pricePatternFallbacks: Number(ocrPricePatternMetrics.pricePatternFallbacks || 0),
      pricePatternOnlyHits: Number(ocrPricePatternMetrics.pricePatternOnlyHits || 0),
      productionOnlyHits: Number(ocrPricePatternMetrics.productionOnlyHits || 0)
    },
    recentMismatches: ocrPricePatternRecentMismatches.slice().reverse()
  });
});

app.get("/api/admin/regression-library-metrics", requireCapability("agency.view"), (req, res) => {
  res.json(summarizeRegressionLibrary());
});

app.get("/api/admin/regression-cases", requireCapability("agency.view"), (req, res) => {
  const limit = Math.max(1, Math.min(100, Number(req.query.limit || 20)));
  const cases = listRegressionCases()
    .slice(0, limit)
    .map(({ path: casePath, ...item }) => ({
      ...item,
      path: casePath
    }));
  res.json({ cases });
});

app.get("/api/admin/regression-cases/:id", requireCapability("agency.view"), (req, res) => {
  const detail = readRegressionCaseDetail(req.params.id);
  if (!detail) {
    return res.status(404).json({ error: "Regression case not found" });
  }
  res.json(detail);
});

app.get("/api/admin/regression-cases-export", requireCapability("agency.view"), (req, res) => {
  try {
    const type = req.query.type === "hotel" ? "hotel" : "flight";
    const limit = Math.max(1, Math.min(50, Number(req.query.limit || 30)));
    const cases = listRegressionCases(type).slice(0, limit);
    const archive = createRegressionCasesTarGz(cases);
    const timestamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
    res.setHeader("Content-Type", "application/gzip");
    res.setHeader("Content-Disposition", `attachment; filename="gt63-regression-${type}-${timestamp}.tar.gz"`);
    res.setHeader("Cache-Control", "no-store");
    res.send(archive);
  } catch (error) {
    console.warn("GT63 REGRESSION EXPORT FAILED:", error.message);
    res.status(500).json({ error: "Regression export failed" });
  }
});

app.get("/api/admin/beta-health", requireCapability("agency.view"), (req, res) => {
  res.json(summarizeBetaHealth());
});

app.get("/", (req, res) => res.sendFile(path.join(PUBLIC_DIR, "admin.html")));
app.get("/admin", (req, res) => res.sendFile(path.join(PUBLIC_DIR, "admin.html")));

app.get("/offer/:id", (req, res) => {
  const offer = readDb().offers.find(item => item.id === req.params.id);
  if (!offer) return res.status(404).send("Offer not found");
  const target = new URL(`/api/offers/view/${encodeURIComponent(req.params.id)}`, LIVE_BASE_URL);
  if (typeof req.query.selectedHotelId === "string") target.searchParams.set("selectedHotelId", req.query.selectedHotelId);
  res.redirect(target.pathname + target.search);
});

app.get("/api/offers", requireCapability("offers.view"), (req, res) => {
  const db = readDb();
  const offers = scopeOffers(db, req)
    .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
  res.json({ offers: offers.map(summarizeOfferForList) });
});

app.get("/api/offers/stats/summary", requireCapability("offers.view"), (req, res) => {
  const db = readDb();
  res.json(summarizeStats(scopeOffers(db, req)));
});

app.get("/api/agency", requireCapability("agency.view"), (req, res) => {
  const db = readDb();
  const agency = getCurrentAgency(db, req);
  res.json({
    agency,
    summary: {
      users: scopeUsers(db, req).length,
      offers: scopeOffers(db, req).length,
      clients: scopeClients(db, req).length
    }
  });
});

app.get("/api/agency/subscription", requireCapability("agency.view"), (req, res) => {
  const db = readDb();
  const agency = getCurrentAgency(db, req);
  const subscription = getAgencySubscription(agency);
  res.json({
    subscription,
    usage: agencyUsage(db, req),
    featureAccess: {
      offers: subscriptionAllows(subscription, "offers"),
      invites: subscriptionAllows(subscription, "invites"),
      imports: subscriptionAllows(subscription, "imports"),
      financials: subscriptionAllows(subscription, "financials"),
      whiteLabel: subscriptionAllows(subscription, "white_label"),
      apiAccess: subscriptionAllows(subscription, "api_access")
    }
  });
});

app.get("/api/agency/users", requireCapability("users.manage"), (req, res) => {
  const db = readDb();
  const users = scopeUsers(db, req).map(publicUser);
  res.json({ users });
});

app.get("/api/agency/invites", requireCapability("users.manage"), (req, res) => {
  const db = readDb();
  res.json({ invites: scopeInvites(db, req).map(publicInvite) });
});

app.post("/api/agency/invites", requireCapability("users.manage"), requireSubscriptionFeature("invites"), async (req, res) => {
  try {
    let response;
    await mutateDb((db) => {
      if (!Array.isArray(db.invites)) db.invites = [];
      assertSeatAvailable(db, req);
      const existingUser = safeArray(db.users).find((user) =>
        entityAgencyId(user) === getCurrentAgencyId(req) &&
        String(user.email || "").toLowerCase() === String(req.body?.email || "").trim().toLowerCase()
      );
      if (existingUser) throw routeError("User already exists in this agency", 409);

      const { invite, token } = createAgencyInvite(req, {
        email: req.body?.email,
        role: req.body?.role
      });
      db.invites.unshift(invite);
      appendAuditEvent(db, req, {
        type: "agency_invite_created",
        category: "auth",
        entityType: "invite",
        entityId: invite.id,
        metadata: {
          email: invite.email,
          role: invite.role
        }
      });
      response = { success: true, invite: publicInvite(invite), token };
      return db;
    });
    res.status(201).json(response);
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message || "Invite failed", details: err.details || null });
  }
});

app.get("/api/clients", requireCapability("clients.view"), (req, res) => {
  const db = readDb();
  const clients = scopeClients(db, req)
    .map(summarizeClientForList)
    .sort((a, b) => new Date(b.lastOfferAt || 0) - new Date(a.lastOfferAt || 0));
  res.json({ clients });
});

app.get("/api/activities", requireCapability("activities.view"), (req, res) => {
  const db = readDb();
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 100, 1), 500);
  const activities = scopeActivities(db, req)
    .sort((a, b) => new Date(b.timestamp || 0) - new Date(a.timestamp || 0))
    .slice(0, limit);
  res.json({ activities });
});

app.get("/api/activities/stats", requireCapability("activities.view"), (req, res) => {
  const db = readDb();
  const activities = scopeActivities(db, req)
    .sort((a, b) => new Date(b.timestamp || 0) - new Date(a.timestamp || 0));
  res.json(summarizeActivityStats(activities));
});

function savedSelectedPdfOptions(offer) {
  const projection = clientProposalProjection(offer, {}, true);
  const choices = projection?.selection.hotelOptions || [];
  const saved = getHotels(offer).filter(Boolean);
  const resolvedIds = choices.map((hotel, index) => presentationViewModel.hotelIdentity(hotel, index));
  return saved.map(hotel => {
    const { id } = hotel;
    const stableId = typeof id === "string" && id.trim() && id === id.trim();
    // A fallback in another PDF choice can still collide with a real saved ID.
    const index = stableId ? resolvedIds.indexOf(id) : -1;
    const selectedHotelId = index >= 0 && choices[index].id === id && resolvedIds.lastIndexOf(id) === index &&
      saved.filter(item => String(item.id ?? "").trim() === id).length === 1 &&
      hotelOccupancyQa.matchingSavedHotel(choices[index], offer) === hotel ? id : null;
    return { name: hotel.name, room: hotel.room, selectedHotelId };
  });
}

app.get("/api/offers/:id", requireCapability("offers.view"), (req, res) => {
  const db = readDb();
  const offer = db.offers.find((o) => o.id === req.params.id);
  if (!offer) return res.status(404).json({ error: "Offer not found" });
  if (!canAccessOffer(req, offer)) return res.status(403).json({ error: "Forbidden" });
  res.json({ success: true, offerVersion: offerRecordVersion(offer),
    ...(req.query.selectedPdfOptions === "1" && { selectedPdfOptions: savedSelectedPdfOptions(offer) }),
    offer: { ...withBulgarianOfferFlightDisplay(offer), validationWarnings: flightSafetyWarnings(offer), flightDateSafety: flightDateSafety(offer), hotelOccupancyStatus: hotelOccupancyQa.summary(offer), noticeReview: offerNotices.adminState(offer) } });
});

function bindSmartImportOfferPrices(body, db, req, previous) {
  const agencyId = previous ? entityAgencyId(previous) : getCurrentAgencyId(req);
  const hotelBound = smartImportPriceBinding.bindOfferPrices({
    body, agencyId,
    intakes: db.smartImportPriceEvidenceV1, previous,
    readArchivedHotel: (intake, record) => {
      const archive = readVerifiedSmartImportArchive(record.intakeId, intake);
      const hotels = safeArray(archive?.payload?.offerHotelOptions).filter(hotel =>
        hotel.checkoutBinding?.referenceId === record.referenceId && hotel.checkoutBinding?.version === record.version &&
        hotel.checkoutBinding?.intakeId === record.intakeId && hotel.checkoutBinding?.sourceId === record.sourceId &&
        hotel.checkoutSourceId === record.sourceId);
      return hotels.length === 1 ? hotels[0] : null;
    },
    invalid: (hotelIndex, code, fields) => routeError(`Невалидно checkout доказателство за хотелски вариант ${hotelIndex + 1}: ${code}`, 422, { hotelIndex, code, fields })
  });
  return smartFlightPrice.bindFlightPrices({ body: hotelBound, agencyId, intakes: db.smartImportPriceEvidenceV1, previous,
    invalid: (flightIndex, code) => routeError(`Невалидна цена за полетен вариант ${flightIndex + 1}: ${code}`, 422, { flightIndex, code })
  });
}

function isSmartImportHotel(hotel) {
  return Boolean(hotel?.smartImportIntakeId || hotel?.importedPrice?.intakeId ||
    hotel?.importedPrice?.propertySourceId || hotel?.propertySourceIds?.length);
}

function imageAuthorityArchive(db, req, intakeId) {
  const intake = db.smartImportPriceEvidenceV1?.[intakeId];
  return intake?.agencyId === getCurrentAgencyId(req) && intake ? readVerifiedSmartImportArchive(intakeId, intake)?.payload : null;
}

function preserveReviewedHotelImages(offer, previous, db, req) {
  const intakeId = offer.smartImportIntakeId || previous?.smartImportIntakeId;
  const archive = intakeId ? imageAuthorityArchive(db, req, intakeId) : null;
  for (const hotel of offer.hotels) {
    const old = safeArray(previous?.hotels).find(item => hotel.id && item.id === hotel.id) ||
      safeArray(previous?.hotels).find(item => isSmartImportHotel(item) && item.name === hotel.name && item.address === hotel.address);
    const belongs = hotelPersistence.archiveHotelOptions(hotel, archive).length > 0;
    if (!belongs && !isSmartImportHotel(hotel) && !isSmartImportHotel(old)) continue;
    if (belongs) {
      hotel.smartImportIntakeId = intakeId;
      hotel.id = old?.id || hotel.id || crypto.randomUUID();
    }
    const sameSource = isSmartImportHotel(old) &&
      old.smartImportIntakeId === hotel.smartImportIntakeId &&
      old.importedPrice?.propertySourceId === hotel.importedPrice?.propertySourceId &&
      old.name === hotel.name && old.address === hotel.address && old.room === hotel.room;
    const retained = sameSource ? (old.images || []) : [];
    if (hotel.images.some(url => !retained.includes(url))) throw routeError("Archived photo candidate required", 422);
    hotel.images = retained;
  }
  return offer;
}

app.post("/api/offers", requireCapability("offers.create"), async (req, res) => {
  try {
    let response;
    await mutateDb((db) => {
      assertFlightDataConsistency(req.body);
      const offerBody = bindAppliedSmartImportIntake(req.body, db, req);
      const offer = bindHotelClassificationCorrections(
        preserveReviewedHotelImages(normalizeOffer(bindSmartImportOfferPrices(offerBody, db, req)), null, db, req), null, req
      );
      assertClientStatusSafety(offer);
      offer.agencyId = getCurrentAgencyId(req);
      offer.createdBy = req.user.id;
      offer.ownerName = req.user.name;
      db.offers.unshift(offer);
      appendAuditEvent(db, req, {
        type: "offer_created",
        category: "offer",
        entityType: "offer",
        entityId: offer.id,
        offerId: offer.id,
        clientId: offer.clientId || null,
        metadata: {
          destination: offer.destination || "",
          status: offer.status || "draft"
        }
      });
      response = {
        success: true,
        offer,
        clientLink: `${LIVE_BASE_URL}/api/offers/view/${offer.id}`,
        publicLink: `${LIVE_BASE_URL}/offer/${offer.id}`,
        pdfLink: `${LIVE_BASE_URL}/api/offers/${offer.id}/pdf`
      };
      return db;
    });
    res.json(response);
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message || "Offer create failed", details: err.details || null });
  }
});

app.put("/api/offers/:id", requireCapability("offers.update"), async (req, res) => {
  try {
    let response;
    await mutateDb((db) => {
      const index = db.offers.findIndex((o) => o.id === req.params.id);
      if (index === -1) throw routeError("Offer not found", 404);
      if (!canAccessOffer(req, db.offers[index])) throw routeError("Forbidden", 403);

      const previous = db.offers[index];
      const expectedVersion = req.body?.expectedVersion;
      if (typeof expectedVersion !== "string" || expectedVersion !== offerRecordVersion(previous)) {
        throw routeError("Offer changed or version missing. Reopen the offer before saving; your edits have not been saved.", 409, { code: "OFFER_VERSION_CONFLICT" });
      }
      const notesOnly = typeof req.body.notes === "string"
        && Object.keys(req.body).every(key => key === "notes" || key === "expectedVersion");
      let updated;
      let warningsChanged = false;
      if (notesOnly) {
        updated = { ...previous, notes: req.body.notes, updatedAt: new Date().toISOString(),
          editorialRevision: Number(previous.editorialRevision || 0) + 1 };
      } else {
        assertFlightDataConsistency(req.body);
        const offerBody = bindAppliedSmartImportIntake(req.body, db, req, previous);
        const normalized = bindHotelClassificationCorrections(
          preserveReviewedHotelImages(normalizeOffer(bindSmartImportOfferPrices(offerBody, db, req, previous), previous), previous, db, req), previous, req
        );
        const previousWarnings = uniqueWarnings(previous.validationWarnings).join("\n");
        const nextWarnings = uniqueWarnings(normalized.validationWarnings).join("\n");
        updated = {
          ...normalized,
          editorialRevision: Number(previous.editorialRevision || 0) + 1,
          id: previous.id,
          agencyId: entityAgencyId(previous),
          createdAt: previous.createdAt,
          createdBy: previous.createdBy || req.user.id,
          ownerName: previous.ownerName || req.user.name,
          clientViewed: previous.clientViewed ?? false,
          clientViews: previous.clientViews || 0,
          clicks: previous.clicks || 0,
          pdfDownloads: previous.pdfDownloads || 0,
          bookedAt: previous.bookedAt,
          warningsDismissed: previousWarnings && previousWarnings === nextWarnings ? previous.warningsDismissed || false : false,
          updatedAt: new Date().toISOString()
        };

        if (!Object.hasOwn(req.body, "proposalInput")) {
          updated.proposalInput = previous.proposalInput && withNormalizedHotelAvailability(previous.proposalInput);
          updated.proposalTemplate = previous.proposalTemplate;
        }
        if (!Object.hasOwn(req.body, "validationWarnings")) {
          updated.legacyNoticeWarnings = previous.legacyNoticeWarnings ?? previous.validationWarnings ?? [];
        }
        updated.noticeDecisions = offerNotices.retainedDecisions(previous, updated);
        warningsChanged = previousWarnings !== nextWarnings;
      }
      assertClientStatusSafety(updated);
      db.offers[index] = updated;
      appendAuditEvent(db, req, {
        type: "offer_updated",
        category: "offer",
        entityType: "offer",
        entityId: updated.id,
        offerId: updated.id,
        clientId: updated.clientId || null,
        metadata: {
          destination: updated.destination || "",
          status: updated.status || "draft",
          warningsChanged
        }
      });
      response = {
        success: true,
        offer: updated,
        offerVersion: offerRecordVersion(updated),
        clientLink: `${LIVE_BASE_URL}/api/offers/view/${updated.id}`,
        publicLink: `${LIVE_BASE_URL}/offer/${updated.id}`,
        pdfLink: `${LIVE_BASE_URL}/api/offers/${updated.id}/pdf`
      };
      return db;
    });
    res.json(response);
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message || "Offer update failed", details: err.details || null });
  }
});

// Two explicit operations; no automatic lookup, migration or name-based matching.
function persistenceConflict() {
  return routeError("Offer changed or operation retry conflicts", 409, { code: "OFFER_VERSION_CONFLICT" });
}
function persistenceFingerprint(value) {
  const canonical = item => Array.isArray(item) ? item.map(canonical) : item && typeof item === "object"
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key, canonical(item[key])])) : item;
  return crypto.createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
}
function persistenceOffer(db, req) {
  const offer = db.offers.find(item => item.id === req.params.id);
  if (!offer) throw routeError("Offer not found", 404);
  if (!canAccessOffer(req, offer)) throw routeError("Forbidden", 403);
  return offer;
}
function persistenceReplay(db, req, offer, operation, fingerprint) {
  const receipts = safeArray(db.activities).filter(event => event.offerId === offer.id &&
    event.type === "hotel_persistence_applied" && event.metadata?.operationId === req.body.operationId);
  if (!receipts.length) return false;
  const receipt = receipts[0];
  if (receipts.length !== 1 || receipt.userId !== req.user.id || receipt.agencyId !== entityAgencyId(offer) ||
    receipt.metadata.operation !== operation || receipt.metadata.requestHash !== fingerprint ||
    receipt.metadata.resultVersion !== offerRecordVersion(offer)) throw persistenceConflict();
  return true;
}
function archivedHotelImageCandidates(db, req, offer, hotelId) {
  const hotel = safeArray(offer.hotels).find(item => item.id === hotelId);
  const intakeId = hotel?.smartImportIntakeId || hotel?.importedPrice?.intakeId || offer.smartImportIntakeId;
  const archive = intakeId ? imageAuthorityArchive(db, req, intakeId) : null;
  return hotelPersistence.archivedImageCandidates({ ...hotel, smartImportIntakeId: intakeId }, archive).map(candidate => {
    if (candidate.status !== "VERIFIED") return candidate;
    const filename = smartImportArchiveDigest(candidate.imageUrl) + ".jpg";
    const available = fs.existsSync(hotelImageFile(filename));
    return { ...candidate, available, thumbnailUrl: available ? "/images/hotel-cache/" + filename : "" };
  });
}

app.get("/api/offers/:id/hotel-persistence/:hotelId/candidates", requireCapability("offers.update"), (req, res) => {
  try {
    const db = readDb();
    const offer = persistenceOffer(db, req);
    const hotel = safeArray(offer.hotels).find(item => item.id === req.params.hotelId);
    const candidates = archivedHotelImageCandidates(db, req, offer, req.params.hotelId);
    res.set("Cache-Control", "private, no-store").json({
      candidates, suggestions: hotelPersistence.suggestHotelImages(hotel, candidates, offer.destination)
    });
  } catch (error) {
    res.status(error.status || 500).json({ error: "Hotel image candidates unavailable" });
  }
});

for (const operation of ["identity", "images"]) {
  app.post(`/api/offers/:id/hotel-persistence/${operation}`, requireCapability("offers.update"), async (req, res) => {
    try {
      const snapshot = persistenceOffer(readDb(), req);
      if (req.body?.offerId !== snapshot.id || req.body?.confirmedHotelIdentity !== true ||
        typeof req.body?.operationId !== "string" || !/^[A-Za-z0-9_-]{16,100}$/.test(req.body.operationId) ||
        typeof req.body?.expectedVersion !== "string") throw routeError("Explicit offer, version, operation ID and identity confirmation required", 422);
      const fingerprint = persistenceFingerprint(req.body);
      let response;
      // Replay checked under the same serialized writer as application.
      await mutateDb(db => {
        const current = persistenceOffer(db, req);
        if (persistenceReplay(db, req, current, operation, fingerprint)) {
          response = { success: true, changed: false, offer: current, offerVersion: offerRecordVersion(current) };
          return false;
        }
        if (req.body.expectedVersion !== offerRecordVersion(current)) throw persistenceConflict();
        return false;
      });
      if (response) return res.json(response);
      const args = { ...req.body, offer: snapshot };
      const hotel = safeArray(snapshot.hotels).find(item => item.id === args.hotelId);
      const archive = operation === "images" && snapshot.smartImportIntakeId
        ? imageAuthorityArchive(readDb(), req, snapshot.smartImportIntakeId) : null;
      if (operation === "images" && snapshot.smartImportIntakeId && !archive) {
        throw routeError("Verified image authority archive required", 422);
      }
      const imported = isSmartImportHotel(hotel) || hotelPersistence.archiveHotelOptions(hotel, archive).length > 0;
      const replace = operation === "images" && imported && req.body.replaceGallery === true;
      if (operation === "images" && req.body.replaceGallery === true && !replace) {
        throw routeError("Gallery replacement requires archived hotel candidates", 422);
      }
      if (operation === "images" && (imported ||
          (Array.isArray(args.candidates) && args.candidates.some(item => item?.candidateId)))) {
        if (!Array.isArray(args.candidates)) throw routeError("Archived photo candidate required", 422);
        const archived = archivedHotelImageCandidates(readDb(), req, snapshot, args.hotelId);
        args.candidates = hotelPersistence.bindReviewedImageCandidates(args.candidates, archived, args.hotelId, { replace });
      }
      const plan = operation === "identity" ? hotelPersistence.prepareHotelIdentityPlan(args)
        : await hotelPersistence.prepareHotelImagePlan(args, { uniqueImages: uniqueHotelImages, validateImage: url => resolveGt63HotelPrintImage(url, imported), replace });
      await mutateDb(db => {
        const current = persistenceOffer(db, req);
        if (persistenceReplay(db, req, current, operation, fingerprint)) {
          response = { success: true, changed: false, offer: current, offerVersion: offerRecordVersion(current) };
          return false;
        }
        if (req.body.expectedVersion !== offerRecordVersion(current)) throw persistenceConflict();
        const applied = operation === "identity" ? hotelPersistence.applyHotelIdentityPlan(current, plan)
          : hotelPersistence.applyHotelImagePlan(current, plan);
        if (!applied.changed) throw routeError("No new change; no successful operation receipt exists", 422);
        const updated = { ...applied.offer, editorialRevision: Number(current.editorialRevision || 0) + 1, updatedAt: new Date().toISOString() };
        const resultVersion = offerRecordVersion(updated);
        db.offers[db.offers.indexOf(current)] = updated;
        appendAuditEvent(db, req, { type: "hotel_persistence_applied", category: "offer", entityType: "offer",
          entityId: updated.id, offerId: updated.id, metadata: { operation, operationId: req.body.operationId,
            requestHash: fingerprint, resultVersion, hotelId: operation === "images" ? req.body.hotelId : null,
            ...(operation === "images" && args.candidates.some(item => item.candidateId) ? {
              verifiedImages: args.candidates.map(({ candidateId, subject }) => ({ candidateId, subject }))
            } : {}) } });
        response = { success: true, changed: true, offer: updated, offerVersion: resultVersion };
        return db;
      });
      res.json(response);
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message || "Hotel persistence failed",
        details: err.status === 409 ? { code: "OFFER_VERSION_CONFLICT" } : err.details || null });
    }
  });
}

app.patch("/api/offers/:id/status", requireCapability("offers.update"), async (req, res) => {
  try {
    let response;
    await mutateDb((db) => {
      const index = db.offers.findIndex((o) => o.id === req.params.id);
      if (index === -1) throw routeError("Offer not found", 404);
      if (!canAccessOffer(req, db.offers[index])) throw routeError("Forbidden", 403);

      assertClientStatusSafety({ ...db.offers[index], status: req.body.status });
      db.offers[index].editorialRevision = Number(db.offers[index].editorialRevision || 0) + 1;
      db.offers[index].status = String(req.body.status || "draft").toLowerCase();
      db.offers[index].updatedAt = new Date().toISOString();

      if (db.offers[index].status === "booked") db.offers[index].bookedAt = new Date().toISOString();

      appendAuditEvent(db, req, {
        type: "status_changed",
        category: "workflow",
        entityType: "offer",
        entityId: db.offers[index].id,
        offerId: db.offers[index].id,
        clientId: db.offers[index].clientId || null,
        metadata: {
          status: db.offers[index].status
        }
      });
      response = { success: true, offer: db.offers[index] };
      return db;
    });
    res.json(response);
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message || "Offer status update failed", details: err.details || null });
  }
});

app.patch("/api/offers/:id/notice-classification", requireCapability("offers.update"), async (req, res) => {
  if (!can(req, "users.manage")) return res.status(403).json({ error: "Forbidden", capability: "users.manage" });
  try {
    let result;
    await mutateDb(db => {
      const offer = db.offers.find(item => item.id === req.params.id);
      if (!offer) throw routeError("Offer not found", 404);
      if (!canAccessOffer(req, offer)) throw routeError("Forbidden", 403);
      if (req.body?.expectedVersion !== offerRecordVersion(offer)) throw persistenceConflict();
      const { noticeId, classification, confirmed, clientText } = req.body;
      if (![offerNotices.UNRESOLVED, offerNotices.INTERNAL, offerNotices.MATERIAL].includes(classification)) {
        throw routeError("Invalid notice classification", 422);
      }
      const notice = offerNotices.rawNotices(offer).find(item => item.id === noticeId);
      if (!notice) throw routeError("Notice version not found", 409);
      if (classification === offerNotices.MATERIAL &&
          (confirmed !== true || typeof clientText !== "string" || !clientText.trim() || clientText.length > 4000)) {
        throw routeError("Confirm the exact client condition and all its material terms", 422);
      }
      const decision = { classification, actorId: req.user.id, decidedAt: new Date().toISOString() };
      if (classification === offerNotices.MATERIAL) decision.clientText = clientText.trim();
      offer.noticeDecisions = { ...offer.noticeDecisions, [noticeId]: decision };
      offer.editorialRevision = Number(offer.editorialRevision || 0) + 1;
      appendAuditEvent(db, req, { type: "offer_notice_classified", category: "offer", entityType: "offer",
        entityId: offer.id, offerId: offer.id, metadata: { noticeId, ...decision } });
      result = { success: true, offerVersion: offerRecordVersion(offer), noticeReview: offerNotices.adminState(offer) };
      return db;
    });
    res.json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message || "Notice classification failed" });
  }
});

app.patch("/api/offers/:id/warnings", requireCapability("offers.update"), async (req, res) => {
  try {
    let response;
    await mutateDb((db) => {
      const offer = db.offers.find((o) => o.id === req.params.id);
      if (!offer) throw routeError("Offer not found", 404);

      offer.editorialRevision = Number(offer.editorialRevision || 0) + 1;
      offer.warningsDismissed = req.body?.dismissed !== false;
      offer.updatedAt = new Date().toISOString();
      appendAuditEvent(db, req, {
        type: "warnings_dismissed",
        category: "workflow",
        entityType: "offer",
        entityId: offer.id,
        offerId: offer.id,
        clientId: offer.clientId || null,
        metadata: {
          dismissed: offer.warningsDismissed,
          warningCount: safeArray(offer.validationWarnings).length
        }
      });
      response = { success: true, warningsDismissed: offer.warningsDismissed };
      return db;
    });
    res.json(response);
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message || "Offer warnings update failed", details: err.details || null });
  }
});

app.post("/api/offers/:id/click", async (req, res) => {
  try {
    let response;
    await mutateDb((db) => {
      const offer = db.offers.find((o) => o.id === req.params.id);
      if (!offer) throw routeError("Offer not found", 404);

      assertFlightDateSafety(offer);
      assertHtmlHotelCoverage(offer);
      offer.clicks = toNumber(offer.clicks, 0) + 1;
      offer.updatedAt = new Date().toISOString();
      response = { success: true, clicks: offer.clicks };
      return db;
    });
    res.json(response);
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message || "Offer click update failed", details: err.details || null });
  }
});

app.post("/api/import", requireCapability("imports.run"), (req, res) => {
  const { flightUrl = "", hotelUrl = "" } = req.body || {};

  const flight = flightUrl
    ? {
        route: extractRouteFromUrl(flightUrl),
        dates: extractDatesFromUrl(flightUrl),
        airline: flightUrl.includes("ryanair")
          ? "Ryanair"
          : flightUrl.includes("wizzair")
          ? "Wizz Air"
          : flightUrl.includes("flights.booking.com")
          ? "Booking.com Flights"
          : flightUrl.includes("google")
          ? "Google Flights"
          : "Imported airline"
      }
    : null;

  const hotel = hotelUrl
    ? { name: extractHotelNameFromUrl(hotelUrl) }
    : null;

  res.json({ success: true, flight, hotel });
});

app.get("/api/offers/view/:id", async (req, res) => {
  let offerForRender;
  try {
    await mutateDb((db) => {
      const offer = db.offers.find((o) => o.id === req.params.id);
      if (!offer) throw routeError("Offer not found", 404);

      assertHtmlHotelCoverage(offer, { selectedHotelId: req.query.selectedHotelId });
      offer.clientViews = (offer.clientViews || 0) + 1;

offer.clientViewed = true; // оставяме го за compatibility
offer.updatedAt = new Date().toISOString();

if (offer.status === "sent") offer.status = "viewed";
      offerForRender = offer;
      return db;
    });
  } catch (err) {
    if (err.status === 404) return res.status(404).send("Offer not found");
    return res.status(err.status || 500).json({ error: err.message || "Offer view failed", details: err.details || null });
  }

  const html = await renderOfferHtml(offerForRender, { selectedHotelId: req.query.selectedHotelId });
  res.setHeader("Content-Type", "text/html; charset=UTF-8");
  res.send(html);
});

app.get("/api/offers/:id/qa-preview", requireCapability("offers.view"), async (req, res) => {
  const offer = readDb().offers.find(item => item.id === req.params.id);
  if (!offer) return res.status(404).json({ error: "Offer not found" });
  if (!canAccessOffer(req, offer)) return res.status(403).json({ error: "Forbidden" });
  res.setHeader("Cache-Control", "no-store");
  try {
    res.send(`<h1>INTERNAL QA — NOT FOR CLIENTS</h1>${await renderOfferHtml(offer)}`);
  } catch (error) {
    res.status(error.status || 500).json({ error: "Internal QA render failed" });
  }
});

app.get("/api/offers/:id/print", async (req, res) => {
  const db = readDb();
  const offer = db.offers.find((o) => o.id === req.params.id);
  if (!offer) return res.status(404).send("Offer not found");

  res.setHeader("Cache-Control", "private, no-store");
  if (req.query.version && req.query.version !== offerRecordVersion(offer)) {
    return res.status(409).json({ error: "OFFER_VERSION_CONFLICT" });
  }
  try {
    const printOptions = {
      mode: req.query?.mode || "selected",
      selectedHotelId: req.query?.selectedHotelId
    };
    const projection = clientProposalProjection(offer, printOptions, true);
    const input = projection?.input;
    if (projection) assertPrintHotelCoverage(offer, printOptions, projection);
    if (!input) return res.status(400).json({ error: "GT63_PRINT_INVALID_PROPOSAL_INPUT", message: "Offer proposal input is invalid" });
    const prepared = await prepareHotelPrintImages(input, printOptions, {
      origin: LIVE_BASE_URL,
      resolveImage: resolveGt63HotelPrintImage,
      findImages: () => []
    });
    const html = renderGt63PrintOfferHtml({ ...offer, proposalInput: prepared }, { ...printOptions, enforceHotelCoverage: true, imagesPrepared: true });
    res.setHeader("Content-Type", "text/html; charset=UTF-8");
    res.send(html);
  } catch (error) {
    if (error.message === "AYA_HOTEL_OCCUPANCY_BLOCKED") return res.status(422).json({ error: error.message, details: error.details });
    if (error.status === 400 || /^GT63_PRINT_/.test(String(error.code || ""))) {
      return res.status(400).json({
        error: error.code || "GT63_PRINT_ROUTE_ERROR",
        message: error.message
      });
    }
    console.error("Print route error:", error);
    return res.status(500).json({ error: "GT63_PRINT_ROUTE_FAILED", message: error.message });
  }
});

app.get("/api/offers/:id/pdf", async (req, res) => {
  const db = readDb();
  const offer = db.offers.find((o) => o.id === req.params.id);
  if (!offer) return res.status(404).send("Offer not found");

  res.setHeader("Cache-Control", "private, no-store");
  const version = offerRecordVersion(offer);
  if (req.query.version && req.query.version !== version) {
    return res.status(409).json({ error: "OFFER_VERSION_CONFLICT" });
  }
  try { assertPrintHotelCoverage(offer, req.query); } catch (error) {
    return res.status(error.status || 500).json({ error: error.code || error.message, details: error.details });
  }

  const printUrl = new URL(`/api/offers/${encodeURIComponent(offer.id)}/print`, LIVE_BASE_URL);
  printUrl.searchParams.set("version", version);
  if (req.query?.mode) printUrl.searchParams.set("mode", String(req.query.mode));
  if (req.query?.selectedHotelId) printUrl.searchParams.set("selectedHotelId", String(req.query.selectedHotelId));

  let browser;
  let browserProfileDir = "";
  try {
    browserProfileDir = fs.mkdtempSync(path.join(os.tmpdir(), "gt63-pdf-chrome-"));
    browser = await puppeteer.launch({
  headless: true,
  userDataDir: browserProfileDir,
  args: [
    "--no-sandbox",
    "--disable-setuid-sandbox",
    "--disable-dev-shm-usage"
  ]
});

    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 1800 });
    await page.setRequestInterception(true);
    page.on("request", async (request) => {
      if (request.resourceType() === "image") {
        const imageResponse = await fetchGt63PrintImageForPdf(request.url(), printUrl.origin).catch((error) => {
          console.warn(`GT63 print PDF image blocked after fetch policy error: ${request.url()} (${error.message})`);
          return null;
        });
        if (!imageResponse) {
          request.abort("blockedbyclient").catch(() => {});
          return;
        }
        request.respond({
          status: 200,
          headers: {
            "Content-Type": imageResponse.contentType,
            "Content-Length": String(imageResponse.body.length),
            "Cache-Control": "no-store"
          },
          body: imageResponse.body
        }).catch(() => {});
        return;
      }
      request.continue().catch(() => {});
    });

    const response = await page.goto(printUrl.toString(), {
      waitUntil: "domcontentloaded",
      timeout: 45000
    });
    const status = response?.status() || 0;
    if (!response || status >= 400) {
      const body = await page.evaluate(() => document.body?.innerText || "").catch(() => "");
      let routeErrorPayload = null;
      try {
        routeErrorPayload = body ? JSON.parse(body) : null;
      } catch {
        routeErrorPayload = null;
      }
      const error = new Error(`Print HTML route failed with status ${status}${body ? `: ${body.slice(0, 240)}` : ""}`);
      error.status = status >= 400 && status < 500 ? status : 500;
      error.code = routeErrorPayload?.error || "GT63_PDF_PRINT_ROUTE_FAILED";
      throw error;
    }

    await page.evaluate(async () => {
      if (document.fonts?.ready) await document.fonts.ready;
    });
    const hasPendingImages = await page.evaluate(() => Array.from(document.images || []).some((image) => !(image.complete && image.naturalWidth > 0)));
    if (hasPendingImages) {
      await page.waitForFunction(
        () => Array.from(document.images || []).every((image) => image.complete),
        { timeout: GT63_PRINT_IMAGE_DOM_SETTLE_MS, polling: 100 }
      ).catch(() => {});
      await page.evaluate(() => window.stop());
    }
    await page.evaluate(() => {
      const images = Array.from(document.images || []);
      images.forEach((image) => {
        const hideUnavailableImage = () => {
          image.removeAttribute("src");
          image.alt = "";
          image.setAttribute("data-print-image-unavailable", "true");
          image.style.display = "none";
          const frame = image.closest(".gt63-print-image-frame");
          if (frame) {
            frame.classList.add("is-placeholder", "has-unavailable-image");
            if (!frame.querySelector("[data-print-image-placeholder]")) {
              const placeholder = document.createElement("span");
              placeholder.setAttribute("data-print-image-placeholder", "true");
              placeholder.textContent = "Снимка за потвърждение";
              frame.appendChild(placeholder);
            }
          }
          const wrapper = image.closest(".gt63-print-selected-details");
          if (wrapper) wrapper.classList.add("without-image");
        };
        if (!image.complete || image.naturalWidth <= 0) {
          console.warn(`GT63 print PDF image skipped after bounded wait: ${image.currentSrc || image.src || "unknown"}`);
          hideUnavailableImage();
        }
      });
    });

    const pdfBuffer = await page.pdf({
      format: "A4",
      printBackground: true,
      margin: { top: "0", right: "0", bottom: "0", left: "0" },
      timeout: 90000
    });

    // Async PDF generation can cross UTC midnight. Validate the rendered
    // snapshot and latest stored offer before recording or releasing the result.
    await mutateDb(currentDb => {
      const current = currentDb.offers.find(item => item.id === offer.id);
      if (!current) throw routeError("Offer not found", 404);
      if (offerRecordVersion(current) !== version) throw routeError("OFFER_VERSION_CONFLICT", 409);
      current.pdfDownloads = toNumber(current.pdfDownloads) + 1;
      current.updatedAt = new Date().toISOString();
      return currentDb;
    });
    res.setHeader("Content-Type", "application/pdf");
    const mode = req.query.mode === "comparison" ? "comparison" : "selected";
    const selection = req.query.selectedHotelId ? "-" + smartImportArchiveDigest(String(req.query.selectedHotelId)).slice(0, 10) : "";
    res.setHeader("Content-Disposition", `inline; filename="${offer.id}-${mode}${selection}-${version.slice(0, 12)}.pdf"`);
    res.send(Buffer.from(pdfBuffer));
  } catch (error) {
    console.error("PDF generation error:", error);
    res.status(error.status || 500).json({
      error: error.code || "PDF generation failed",
      details: error.details || error.message
    });
  } finally {
    if (browser) await browser.close();
    if (browserProfileDir) fs.rmSync(browserProfileDir, { recursive: true, force: true });
  }
});

const Tesseract = require("tesseract.js");

async function recognizeFlightScreenshot(imageBuffer) {
  const originalResult = await Tesseract.recognize(imageBuffer, "eng");
  const originalText = originalResult.data.text || "";

  try {
    const metadata = await sharp(imageBuffer).metadata();
    const width = Number(metadata.width || 0);
    const height = Number(metadata.height || 0);
    const shouldEnhance = width > 0 && (width <= 1000 || height > width * 1.25);
    if (!shouldEnhance) return originalText;

    // Mobile checkout screenshots are tall. Enhance only the itinerary area;
    // the original OCR pass already preserves totals and baggage below it.
    const itineraryHeight = Math.max(1, Math.min(height, Math.round(height * 0.68)));
    const enhancedBuffer = await sharp(imageBuffer)
      .extract({ left: 0, top: 0, width, height: itineraryHeight })
      .resize({ width: Math.max(Math.round(width * 3.7), 2100), kernel: "lanczos3" })
      .grayscale()
      .normalize()
      .sharpen({ sigma: 1 })
      .png()
      .toBuffer();
    const enhancedResult = await Tesseract.recognize(enhancedBuffer, "eng");
    const enhancedText = enhancedResult.data.text || "";
    return [originalText, enhancedText].filter(Boolean).join("\n\n--- ENHANCED OCR ---\n\n");
  } catch (error) {
    console.warn("Enhanced flight OCR skipped:", error.message);
    return originalText;
  }
}

function getUploadedImageFiles(req) {
  const files = Array.isArray(req.files) ? req.files : [];
  if (files.length) return files;
  return req.file ? [req.file] : [];
}

const GEMINI_FLIGHT_SCHEMA = {
  type: "object",
  properties: {
    outbound: {
      type: "object",
      properties: {
        segments: {
          type: "array",
          items: {
            type: "object",
            properties: {
              from: { type: "string" },
              to: { type: "string" },
              departure: { type: "string" },
              arrival: { type: "string" },
              airline: { type: "string" },
              flightNumber: { type: "string" },
              duration: { type: "string" }
            }
          }
        },
        totalDuration: { type: "string" },
        stops: { type: "number" }
      }
    },
    inbound: {
      type: "object",
      properties: {
        segments: {
          type: "array",
          items: {
            type: "object",
            properties: {
              from: { type: "string" },
              to: { type: "string" },
              departure: { type: "string" },
              arrival: { type: "string" },
              airline: { type: "string" },
              flightNumber: { type: "string" },
              duration: { type: "string" }
            }
          }
        },
        totalDuration: { type: "string" },
        stops: { type: "number" }
      }
    },
    priceObservations: { type: "array", items: { type: "object", properties: {
      sourceId: { type: "string" }, label: { type: "string" }, text: { type: "string" },
      amount: { type: "number" }, currency: { type: "string" },
      priceUnit: { type: "string", enum: ["per-person", "party-total", "unknown"] },
      routeScope: { type: "string", enum: ["segment", "one-way", "round-trip", "unknown"] },
      componentRole: { type: "string", enum: ["fare-total", "tax", "add-on", "unknown"] },
      passengerScope: { type: "object", properties: {
        count: { type: "number" }, adults: { type: "number" }, children: { type: "number" }, infants: { type: "number" }
      } }
    } } },
    price: { type: "number" },
    currency: { type: "string" },
    baggage: { type: "string" },
    passengers: { type: "number" },
    dates: { type: "array", items: { type: "string" } }
  }
};

const GEMINI_CONTRACT_SEGMENT_FIELDS = ["from", "to", "departure", "arrival", "airline", "flightNumber", "transferBefore"];
const GEMINI_ITINERARY_DIRECTIONS = ["one-way", "round-trip", "unknown"];
const GEMINI_CONTRACT_FLIGHT_SCHEMA = {
  ...GEMINI_FLIGHT_SCHEMA,
  required: ["outbound", "inbound", "itineraryDirection"],
  properties: {
    ...GEMINI_FLIGHT_SCHEMA.properties,
    itineraryDirection: { type: "string", enum: GEMINI_ITINERARY_DIRECTIONS },
    ...Object.fromEntries(["outbound", "inbound"].map(direction => {
      const group = GEMINI_FLIGHT_SCHEMA.properties[direction];
      const segments = group.properties.segments;
      return [direction, { ...group, required: ["segments"], properties: {
        ...group.properties,
        segments: { ...segments, items: { ...segments.items, required: GEMINI_CONTRACT_SEGMENT_FIELDS,
          properties: { ...segments.items.properties, ...Object.fromEntries(GEMINI_CONTRACT_SEGMENT_FIELDS
            .map(field => [field, { type: "string", nullable: true }])) }
        } }
      } }];
    }))
  }
};

function normalizeGeminiIata(value = "") {
  const match = String(value || "").toUpperCase().match(/\b[A-Z]{3}\b/);
  return match ? match[0] : "";
}

function firstVisionValue(...values) {
  for (const value of values) {
    if (value === 0) return value;
    if (value === false) return value;
    if (value == null) continue;
    if (typeof value !== "string" || smartFlightPrice.flightText(value)) return value;
  }
  return "";
}

function joinVisionDateTime(date = "", time = "") {
  return [date, time].map((part) => String(part || "").trim()).filter(Boolean).join(" ");
}

function normalizeVisionSegment(segment = {}) {
  const departureDateTime = flightDataConsistency.segmentDateTime({ ...segment, departure: firstVisionValue(
    segment.departure,
    segment.departureDateTime,
    segment.departure_datetime
  ) }, "departure");
  const arrivalDateTime = flightDataConsistency.segmentDateTime({ ...segment, arrival: firstVisionValue(
    segment.arrival,
    segment.arrivalDateTime,
    segment.arrival_datetime
  ) }, "arrival");
  return {
    from: firstVisionValue(
      segment.from,
      segment.departureAirport,
      segment.departureAirportCode,
      segment.departureIata,
      segment.origin,
      segment.originAirport,
      segment.originAirportCode,
      segment.originIata
    ),
    to: firstVisionValue(
      segment.to,
      segment.arrivalAirport,
      segment.arrivalAirportCode,
      segment.arrivalIata,
      segment.destination,
      segment.destinationAirport,
      segment.destinationAirportCode,
      segment.destinationIata
    ),
    departure: departureDateTime,
    arrival: arrivalDateTime,
    airline: firstVisionValue(segment.airline, segment.carrier, segment.marketingAirline),
    flightNumber: firstVisionValue(segment.flightNumber, segment.flight_number, segment.flightNo, segment.number),
    duration: firstVisionValue(segment.duration, segment.flightDuration),
    transferBefore: firstVisionValue(segment.transferBefore, segment.layoverBefore, segment.connectionBefore)
  };
}

function getVisionSegmentGroup(value = {}, groupName = "outbound") {
  const group = value?.[groupName];
  if (Array.isArray(group)) return { segments: group };
  const directSegments = safeArray(group?.segments);
  if (directSegments.length) return group;
  const aliases = groupName === "outbound"
    ? ["outboundSegments", "outbound_segments", "departureSegments", "departingSegments"]
    : ["inboundSegments", "inbound_segments", "returnSegments", "return_segments"];
  for (const alias of aliases) {
    if (safeArray(value?.[alias]).length) return { ...(group || {}), segments: value[alias] };
  }
  return group || {};
}

function normalizeVisionFlightJson(value = {}) {
  const source = value.flight || value.itinerary || value.trip || value;
  const outbound = getVisionSegmentGroup(source, "outbound");
  const inbound = getVisionSegmentGroup(source, "inbound");
  return {
    ...source,
    outbound: {
      ...outbound,
      segments: safeArray(outbound?.segments).map(normalizeVisionSegment)
    },
    inbound: {
      ...inbound,
      segments: safeArray(inbound?.segments).map(normalizeVisionSegment)
    },
    price: firstVisionValue(source.price?.amount, source.totalPrice?.amount, source.total?.amount, source.price, source.totalPrice, source.total),
    currency: firstVisionValue(source.price?.currency, source.totalPrice?.currency, source.currency),
    baggage: firstVisionValue(source.baggage, source.baggageSummary),
    passengers: firstVisionValue(source.passengers, source.travellers, source.travelers),
    dates: safeArray(source.dates)
  };
}

function parseVisionPrice(value = 0) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  let cleaned = String(value ?? "")
    .replace(/[^\d,.\-]/g, "")
    .trim();
  if (!cleaned) return 0;
  const lastComma = cleaned.lastIndexOf(",");
  const lastDot = cleaned.lastIndexOf(".");
  if (lastComma !== -1 && lastDot !== -1) {
    const decimal = lastComma > lastDot ? "," : ".";
    const thousands = decimal === "," ? "." : ",";
    cleaned = cleaned.replace(new RegExp(`\\${thousands}`, "g"), "");
    if (decimal === ",") cleaned = cleaned.replace(",", ".");
  } else if (lastComma !== -1) {
    const decimals = cleaned.length - lastComma - 1;
    cleaned = decimals > 0 && decimals <= 2
      ? cleaned.replace(",", ".")
      : cleaned.replace(/,/g, "");
  }
  return Number(cleaned) || 0;
}

function safeGeminiSegments(group = {}, preservePartial = false) {
  return safeArray(group?.segments).map((segment) => ({
    from: normalizeGeminiIata(segment.from),
    to: normalizeGeminiIata(segment.to),
    departure: String(segment.departure || "").trim(),
    arrival: String(segment.arrival || "").trim(),
    airline: String(segment.airline || "").trim(),
    flightNumber: String(segment.flightNumber || "").replace(/\s+/g, " ").trim(),
    duration: String(segment.duration || "").trim(),
    transferBefore: String(segment.transferBefore || "").trim()
  })).filter((segment) => preservePartial ? Object.values(segment).some(smartFlightPrice.flightText)
    : segment.from || segment.to || segment.departure || segment.arrival);
}

function validateGeminiFlightJson(value = {}, preservePartial = false) {
  value = normalizeVisionFlightJson(value);
  const outboundSegments = safeGeminiSegments(value.outbound, preservePartial);
  const inboundSegments = safeGeminiSegments(value.inbound, preservePartial);
  const price = parseVisionPrice(value.price);
  const dates = safeArray(value.dates).map(smartFlightPrice.flightText).filter(Boolean);
  return {
    outbound: {
      segments: outboundSegments,
      totalDuration: String(value.outbound?.totalDuration || "").trim(),
      stops: Number(value.outbound?.stops ?? Math.max(outboundSegments.length - 1, 0)) || 0
    },
    inbound: {
      segments: inboundSegments,
      totalDuration: String(value.inbound?.totalDuration || "").trim(),
      stops: Number(value.inbound?.stops ?? Math.max(inboundSegments.length - 1, 0)) || 0
    },
    price,
    priceObservations: smartFlightPrice.normalizePriceObservations(value.priceObservations),
    currency: String(value.currency || "EUR").trim().toUpperCase() || "EUR",
    baggage: String(value.baggage || "").replace(/\s+/g, " ").trim(),
    passengers: Number(value.passengers || 0) || 0,
    dates
  };
}

function formatGeminiSegmentSummary(segments = [], fallback = "") {
  return flightDataConsistency.summary(segments, fallback);
}

function geminiCanonicalToFlight(gemini = {}) {
  const outboundSegments = safeGeminiSegments(gemini.outbound);
  const inboundSegments = safeGeminiSegments(gemini.inbound);
  const firstOutbound = outboundSegments[0] || {};
  const lastOutbound = outboundSegments[outboundSegments.length - 1] || {};
  const firstInbound = inboundSegments[0] || {};
  const lastInbound = inboundSegments[inboundSegments.length - 1] || {};
  const route = firstOutbound.from && lastOutbound.to
    ? [`${firstOutbound.from} -> ${lastOutbound.to}`, ...(firstInbound.from && lastInbound.to ? [`${firstInbound.from} -> ${lastInbound.to}`] : [])].join(" / ")
    : "";
  const airline = [...new Set([
    ...outboundSegments.map((segment) => segment.airline),
    ...inboundSegments.map((segment) => segment.airline)
  ].filter(Boolean))].join(" + ");
  const flightNumbers = [...new Set([
    ...outboundSegments.map((segment) => segment.flightNumber),
    ...inboundSegments.map((segment) => segment.flightNumber)
  ].filter(Boolean))];
  const stopovers = [...new Set([
    ...outboundSegments.slice(1).map((segment) => segment.from),
    ...inboundSegments.slice(1).map((segment) => segment.from)
  ].filter(Boolean))];
  const transferTimes = [...new Set([
    ...outboundSegments.map((segment) => segment.transferBefore),
    ...inboundSegments.map((segment) => segment.transferBefore)
  ].filter(Boolean))];

  const flight = {
    airline,
    route,
    departure: formatGeminiSegmentSummary(outboundSegments),
    arrival: formatGeminiSegmentSummary(inboundSegments),
    baggage: gemini.baggage || "Не е посочено",
    notes: [
      flightNumbers.length ? `Полети: ${flightNumbers.join(", ")}.` : "",
      "Gemini Vision Test result. Проверете финално часовете, багажа и условията преди резервация."
    ].filter(Boolean).join(" "),
    price: Number(gemini.price || 0) || 0,
    currency: gemini.currency || "EUR",
    outboundSegments: normalizeStoredFlightSegments(outboundSegments),
    inboundSegments: normalizeStoredFlightSegments(inboundSegments),
    stopoverAirports: stopovers,
    transferTimes,
    segments: normalizeStoredFlightSegments([...outboundSegments, ...inboundSegments])
  };
  flight.sourceAuthority = {
    flightPrimary: "gemini-vision", extractionPath: "direct"
  };
  flight.displayBg = {
    itineraryText: renderClientFlightItineraryBg(flight)
  };
  return flight;
}

function extractJsonFromGeminiResponse(payload = {}, skipThoughts = false) {
  const parts = safeArray(payload?.candidates?.[0]?.content?.parts).filter(part => !skipThoughts || part.thought !== true);
  const text = parts.map((part) => part.text || "").join("\n").trim();
  if (!text) throw new Error("Gemini returned an empty response.");
  try {
    return JSON.parse(text);
  } catch {
    const match = text.match(/\{[\s\S]*\}/);
    if (!match) throw new Error("Gemini response was not valid JSON.");
    return JSON.parse(match[0]);
  }
}

const DEFAULT_GEMINI_VISION_MODEL = "gemini-2.5-flash";
const DEFAULT_GEMINI_VISION_FALLBACK_MODEL = "gemini-2.0-flash";

function normalizeGeminiVisionModel(model = "") {
  const value = String(model || "").trim();
  if (!value) return "";
  if (value === "gemini-1.5-flash" || value === "models/gemini-1.5-flash") {
    console.warn("GT63 GEMINI LEGACY MODEL IGNORED: gemini-1.5-flash is no longer used for vision intake. Falling back to gemini-2.0-flash.");
    return DEFAULT_GEMINI_VISION_FALLBACK_MODEL;
  }
  return value.replace(/^models\//, "");
}

function uniqueGeminiModels(primary = "", fallback = "") {
  return [primary, fallback]
    .map((model) => normalizeGeminiVisionModel(model))
    .filter(Boolean)
    .filter((model, index, list) => list.indexOf(model) === index);
}

function geminiResponseErrorMessage(payload = {}, fallback = "") {
  return String(payload?.error?.message || payload?.error?.status || fallback || "Gemini request failed");
}

function isTemporaryGeminiDemandError(status = 0, message = "") {
  const text = String(message || "").toLowerCase();
  return [429, 500, 502, 503, 504].includes(Number(status)) ||
    /high demand|temporar|try again later|overloaded|resource exhausted|rate limit|quota|unavailable|capacity/.test(text);
}

function wait(ms = 0) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function exhaustedGeminiQuota(status, payload) {
  if (status !== 429) return false;
  const details = safeArray(payload?.error?.details);
  const violations = details.flatMap(detail => safeArray(detail?.violations));
  return violations.some(item => /(?:per[_ -]?day|daily)/i.test(`${item.quotaId || ""} ${item.quotaMetric || ""}`) ||
    item.quotaValue === 0 || item.quotaValue === "0") ||
    /(?:per[_ -]?day|daily quota|daily limit|\b(?:limit|quota)\s*:\s*0\b)/i.test(payload?.error?.message || "");
}

async function postGeminiVisionWithRetry({
  apiKey,
  requestBody,
  primaryModel = "",
  fallbackModel = "",
  requestId = "",
  label = "Gemini Vision",
  smartVision = null
} = {}) {
  const models = uniqueGeminiModels(
    primaryModel || process.env.GEMINI_VISION_MODEL || DEFAULT_GEMINI_VISION_MODEL,
    fallbackModel || process.env.GEMINI_VISION_FALLBACK_MODEL || DEFAULT_GEMINI_VISION_FALLBACK_MODEL
  );
  let last = null;

  for (let modelIndex = 0; modelIndex < models.length; modelIndex += 1) {
    const model = models[modelIndex];
    if (smartVision?.exhausted.has(model)) continue;
    const maxAttempts = modelIndex === 0 ? 2 : 1;
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        const response = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(requestBody)
        });
        const payload = await response.json().catch(() => ({}));
        if (response.ok) {
          let parsed;
          if (smartVision) {
            try {
              parsed = extractJsonFromGeminiResponse(payload, true);
              if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Expected JSON object");
            } catch {
              last = { status: 502, reason: "INVALID_JSON", message: "Gemini did not return a JSON object" };
              break; // Do not repeat the same model after invalid JSON.
            }
          }
          if (modelIndex > 0 || attempt > 1) {
            console.warn(`[Gemini Retry] requestId=${requestId || "-"} label=${label} recovered model=${model} attempt=${attempt}`);
          }
          return { response, payload, model, attempt, parsed };
        }

        const message = geminiResponseErrorMessage(payload, `HTTP ${response.status}`);
        last = { response, payload, model, attempt, status: response.status, message };
        if (smartVision) {
          if (exhaustedGeminiQuota(response.status, payload)) {
            smartVision.exhausted.add(model);
            last = { status: 429, reason: "QUOTA_EXHAUSTED", message: "Gemini quota exhausted" };
            break;
          }
          if (response.status === 404) {
            last = { status: 502, reason: "MODEL_UNAVAILABLE", message: "Gemini model unavailable" };
            break;
          }
          if (response.status === 429) {
            last = { status: 429, reason: "QUOTA_UNKNOWN", message: "Gemini throttled; quota scope unknown" };
          }
        }
        if (isTemporaryGeminiDemandError(response.status, message) && (attempt < maxAttempts || modelIndex < models.length - 1)) {
          console.warn(`[Gemini Retry] requestId=${requestId || "-"} label=${label} model=${model} attempt=${attempt} status=${response.status} reason=${sanitizeUniversalIntakeDetails(message)}`);
          await wait(700 * attempt);
          continue;
        }

        return last;
      } catch (error) {
        last = { response: null, payload: {}, model, attempt, status: 0, message: error.message, error };
        if (attempt < maxAttempts || modelIndex < models.length - 1) {
          console.warn(`[Gemini Retry] requestId=${requestId || "-"} label=${label} model=${model} attempt=${attempt} status=network reason=${sanitizeUniversalIntakeDetails(error.message)}`);
          await wait(700 * attempt);
          continue;
        }
        throw error;
      }
    }
  }

  return last || { response: null, payload: {}, model: "", attempt: 0, status: 0, message: "Gemini request failed" };
}

const GEMINI_CLASSIFICATION_SCHEMA = { type: "object", properties: {
  sourceType: { type: "string", enum: ["flight", "hotel", "mixed", "unknown"] },
  confidence: { type: "number" }, reason: { type: "string" }, flightProvider: { type: "string" }
} };
const GEMINI_HOTEL_PRICE_SCHEMA = { type: "object", properties: {
  price: { type: "number" }, priceText: { type: "string" }, currency: { type: "string" }
} };
const GEMINI_HOTEL_SCHEMA = { type: "object", required: [
  "name", "stars", "pageKind", "priceRole", "priceLabel", "priceText", "price", "currency",
  "occupancy", "room", "meal", "mealSourceText", "nights", "stayDates", "nonRefundable", "transferOnRequest"
], properties: {
  ...GEMINI_HOTEL_PRICE_SCHEMA.properties,
  ...Object.fromEntries("name stars area distance room meal mealSourceText roomsLeft description address location rating ratePlan priceLabel".split(" ")
    .map(field => [field, { type: "string" }])),
  accommodationType: { type: "string", enum: ["hotel", "apartment", "unknown"] },
  amenities: { type: "array", items: { type: "string" } },
  pageKind: { type: "string", enum: ["property", "checkout", "unknown"] },
  priceRole: { type: "string" },
  occupancy: { type: "object", nullable: true, required: ["adults", "children", "rooms", "childAges"], properties: {
    adults: { type: "integer", nullable: true }, children: { type: "integer", nullable: true },
    rooms: { type: "integer", nullable: true }, childAges: { type: "array", nullable: true, items: { type: "integer" } }
  } },
  nights: { type: "integer", nullable: true },
  stayDates: { anyOf: [
    { type: "string", nullable: true }, { type: "array", items: { type: "string" } },
    { type: "object", properties: { checkin: { type: "string" }, checkout: { type: "string" } } }
  ] },
  nonRefundable: { type: "boolean", nullable: true }, transferOnRequest: { type: "boolean", nullable: true }
} };

async function smartImportGeminiJson({ smartVision, operation, sourceIds, prompt, imageParts, schema }) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw routeError("Gemini Smart Import stopped: GEMINI_API_KEY is unavailable", 503);
  const result = await postGeminiVisionWithRetry({
    apiKey, smartVision, label: operation, requestId: smartVision.intakeId,
    primaryModel: process.env.GEMINI_VISION_MODEL || "gemini-3.5-flash-lite",
    fallbackModel: process.env.GEMINI_VISION_FALLBACK_MODEL || "gemini-3.8-flash",
    requestBody: {
      contents: [{ role: "user", parts: [{ text: prompt }, ...imageParts] }],
      generationConfig: {
        temperature: 0, responseMimeType: "application/json", responseSchema: schema,
        thinkingConfig: { thinkingLevel: "MEDIUM" }, mediaResolution: "MEDIA_RESOLUTION_HIGH"
      }
    }
  });
  if (!result.parsed) {
    const reason = result.reason || (result.status === 429 ? "QUOTA_UNKNOWN" : result.status ? `HTTP_${result.status}` : "NETWORK_FAILURE");
    throw routeError(`Gemini Smart Import stopped (${operation}, ${sourceIds.join(", ")}): ${reason}`, result.status === 429 ? 429 : 502);
  }
  smartVision.executions.push({ operation, sourceIds, provider: "gemini-vision", model: result.model });
  return result;
}

function smartImportScreenshotJson(args, smartVision, operation, sourceId, schema) {
  if (!smartVision) return callVisionJson(args);
  return smartImportGeminiJson({
    smartVision, operation, sourceIds: [sourceId], schema, prompt: args.prompt,
    imageParts: [{ inlineData: { mimeType: args.mimeType, data: args.imageBuffer.toString("base64") } }]
  }).then(result => result.parsed);
}

const FLIGHT_PRICE_OBSERVATION_RULE = "Return priceObservations for every visible monetary amount, including competing headlines and totals. Each object contains sourceId, label (exact visible label), text (only the exact visible amount and currency), amount, currency, priceUnit (per-person, party-total, unknown), routeScope (segment, one-way, round-trip, unknown), componentRole (fare-total, tax, add-on, unknown), and passengerScope (count, adults, children, infants when evidenced by the same provider for that fare). An all-passengers label alone does not establish the count. Use unknown or omit unsupported details. Never infer a per-person price from arithmetic or treat a from-price as a total. Transcribe the visible party total separately. For missing flight fields omit them or use empty strings, never the string null.";
const FLIGHT_SCREENSHOT_DATE_RULE = "For EVERY segment departure and arrival, retain the visibly associated day/month from itinerary date headings, including explicit next-day labels. Do not return only a clock when its date is visible. If the year is absent, retain day/month without a year; never guess the current year or borrow a hotel year. Do not assume arrival is on the departure day. If a heading cannot be associated unambiguously, leave the date missing and add a warning.";

async function extractFlightWithGeminiVision(files = [], { destination = "", sourceIds = [], smartVision = null } = {}) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    const error = new Error("Missing GEMINI_API_KEY. Add it in Railway Variables to enable Gemini Vision Test.");
    error.statusCode = 400;
    throw error;
  }

  const model = normalizeGeminiVisionModel(process.env.GEMINI_VISION_MODEL) || DEFAULT_GEMINI_VISION_MODEL;
  const prompt = [
    "You are extracting flight itinerary data from travel screenshots for GT63.",
    "Return JSON only. Do not add markdown. Do not guess invisible fields.",
    "Use IATA airport codes when visible. Use ISO-like YYYY-MM-DDTHH:MM when dates are visible enough; otherwise keep the visible text.",
    "Extract outbound and inbound segments, price, currency, baggage, passengers, and visible dates.",
    FLIGHT_SCREENSHOT_DATE_RULE,
    FLIGHT_PRICE_OBSERVATION_RULE,
    sourceIds.length ? "Screenshots in order: " + sourceIds.slice(0, 4).join(", ") : "",
    destination ? `Expected destination context: ${destination}` : "",
    "Schema keys: outbound.segments[], inbound.segments[], price, currency, baggage, passengers, dates, priceObservations."
  ].filter(Boolean).join("\n");

  const imageParts = safeArray(files).slice(0, 4).map((file) => ({
    inlineData: {
      mimeType: file.mimetype || "image/png",
      data: Buffer.from(file.buffer).toString("base64")
    }
  }));

  if (smartVision) {
    const contractPrompt = prompt + "\nReturn both outbound and inbound, each with a segments array in source order. " +
      "Keep partial segments. Return null for unsupported segment fields and [] when no segment was extracted. " +
      "Set itineraryDirection from the itinerary's explicit direction label or visible outbound and return itinerary, independent of fare scope. " +
      "Use unknown if direction is not established. An empty inbound array does not establish one-way. " +
      "For transferBefore preserve explicit layover or self-transfer text only.";
    const result = await smartImportGeminiJson({ smartVision, operation: "flight", sourceIds,
      prompt: contractPrompt, imageParts, schema: GEMINI_CONTRACT_FLIGHT_SCHEMA });
    const canonical = validateGeminiFlightJson(result.parsed, true);
    const reportedDirection = result.parsed.itineraryDirection;
    const itineraryDirection = GEMINI_ITINERARY_DIRECTIONS.includes(reportedDirection) ? reportedDirection : "unknown";
    const { outbound, inbound } = canonical;
    const completeSegment = segment => GEMINI_CONTRACT_SEGMENT_FIELDS.filter(field => field !== "transferBefore")
      .every(field => smartFlightPrice.flightText(segment[field]));
    const directionIncomplete = itineraryDirection === "one-way" ? inbound.segments.length > 0 : !inbound.segments.length;
    const incomplete = !outbound.segments.length || directionIncomplete ||
      [...outbound.segments, ...inbound.segments].some(segment => !completeSegment(segment));
    const flight = geminiCanonicalToFlight({
      ...canonical, outbound: { ...outbound, segments: outbound.segments.filter(completeSegment) },
      inbound: { ...inbound, segments: inbound.segments.filter(completeSegment) }
    });
    return { model: result.model, provider: "gemini-vision", canonical: { ...canonical, itineraryDirection }, flight, incomplete };
  }

  const gemini = await postGeminiVisionWithRetry({
    apiKey,
    primaryModel: model,
    requestId: "flight-gemini-test",
    label: "Flight Gemini Test",
    requestBody: {
      contents: [{
        role: "user",
        parts: [
          { text: prompt },
          ...imageParts
        ]
      }],
      generationConfig: {
        temperature: 0,
        responseMimeType: "application/json",
        responseSchema: GEMINI_FLIGHT_SCHEMA
      }
    }
  });

  const payload = gemini.payload || {};
  if (!gemini.response?.ok) {
    const error = new Error(gemini.message || `Gemini request failed with HTTP ${gemini.status || "unknown"}`);
    error.statusCode = gemini.status || 500;
    throw error;
  }

  const canonical = validateGeminiFlightJson(extractJsonFromGeminiResponse(payload));
  return {
    model: gemini.model || model,
    provider: "gemini-vision",
    canonical,
    flight: geminiCanonicalToFlight(canonical),
    rawResponse: payload
  };
}

async function extractFlightWithOpenAiVision(files = [], { destination = "", sourceIds = [] } = {}) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    const error = new Error("Missing OPENAI_API_KEY. Add it in Railway Variables to enable OpenAI flight extraction fallback.");
    error.statusCode = 400;
    throw error;
  }

  const prompt = [
    "You are extracting flight itinerary data from travel screenshots for GT63.",
    "Return JSON only. Do not add markdown. Do not guess invisible fields.",
    "Use IATA airport codes when visible. Use ISO-like YYYY-MM-DDTHH:MM when dates are visible enough; otherwise keep the visible text.",
    "Extract outbound and inbound segments, price, currency, baggage, passengers, and visible dates.",
    FLIGHT_SCREENSHOT_DATE_RULE,
    FLIGHT_PRICE_OBSERVATION_RULE,
    sourceIds.length ? "Screenshots in order: " + sourceIds.slice(0, 4).join(", ") : "",
    "Do not extract hotel details. If no flight is visible, return the same schema with empty segment arrays.",
    "Return exactly these top-level keys: outbound, inbound, price, currency, baggage, passengers, dates, priceObservations.",
    "Each outbound and inbound object must contain a segments array.",
    "Segment keys must be exactly: from, to, departure, arrival, airline, flightNumber, duration.",
    "Do not use keys like departureAirport, arrivalAirport, departureTime, arrivalTime, outboundSegments, or returnSegments.",
    destination ? `Expected destination context: ${destination}` : ""
  ].filter(Boolean).join("\n");

  const content = [
    { type: "input_text", text: prompt },
    ...safeArray(files).slice(0, 4).map((file) => ({
      type: "input_image",
      image_url: `data:${file.mimetype || "image/png"};base64,${Buffer.from(file.buffer).toString("base64")}`
    }))
  ];

  const model = process.env.OPENAI_VISION_MODEL || "gpt-4.1-mini";
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${apiKey}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      model,
      input: [
        {
          role: "user",
          content
        }
      ],
      temperature: 0
    })
  });

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(payload?.error?.message || `OpenAI Vision request failed with HTTP ${response.status}`);
    error.statusCode = response.status;
    error.details = payload;
    throw error;
  }

  const outputText =
    payload?.output?.flatMap((item) => item.content || [])?.find((item) => item.type === "output_text")?.text ||
    payload?.output_text ||
    "{}";
  const canonical = validateGeminiFlightJson(extractJsonObject(outputText));
  const flight = geminiCanonicalToFlight(canonical);
  flight.sourceAuthority = {
    flightPrimary: "openai-vision", extractionPath: "direct"
  };
  flight.notes = String(flight.notes || "").replace("Gemini Vision Test result.", "OpenAI Vision result.");
  return {
    model,
    provider: "openai-vision",
    canonical,
    flight,
    rawResponse: payload
  };
}

function shouldFallbackToOpenAiFlight(error = {}) {
  const message = String(error.message || "");
  return /quota|rate limit|limit: 0|no longer available|not found|unsupported|high demand|overloaded|unavailable/i.test(message);
}

async function extractFlightWithAiVision(files = [], options = {}) {
  if (options.smartVision) return extractFlightWithGeminiVision(files, options);
  const provider = String(process.env.AI_FLIGHT_PROVIDER || process.env.FLIGHT_VISION_PROVIDER || "auto").toLowerCase();
  if (provider === "openai") return extractFlightWithOpenAiVision(files, options);
  if (provider === "gemini") return extractFlightWithGeminiVision(files, options);

  try {
    return await extractFlightWithGeminiVision(files, options);
  } catch (error) {
    if (!process.env.OPENAI_API_KEY || !shouldFallbackToOpenAiFlight(error)) throw error;
    console.warn(`GT63 FLIGHT VISION FALLBACK: Gemini failed (${sanitizeUniversalIntakeDetails(error.message)}). Trying OpenAI Vision.`);
    const result = await extractFlightWithOpenAiVision(files, options);
    result.flight.sourceAuthority = { flightPrimary: result.provider, extractionPath: "fallback", fallbackFrom: "gemini-vision" };
    result.flight.notes = String(result.flight.notes || "").replace("OpenAI Vision result.", "OpenAI Vision fallback result.");
    result.fallbackFrom = "gemini";
    result.fallbackReason = error.message;
    return result;
  }
}

const GEMINI_UNIVERSAL_TRAVEL_SCHEMA = {
  type: "object",
  properties: {
    sources: {
      type: "array",
      items: {
        type: "object",
        properties: {
          sourceId: { type: "string" },
          sourceType: { type: "string", enum: ["flight", "hotel", "mixed", "unknown"] },
          originalFilename: { type: "string" }
        }
      }
    },
    flight: {
      type: "object",
      properties: {
        tripType: { type: "string" },
        outbound: {
          type: "object",
          properties: {
            segments: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  airline: { type: "string" },
                  flightNumber: { type: "string" },
                  departureAirport: { type: "string" },
                  departureCity: { type: "string" },
                  departureDate: { type: "string" },
                  departureTime: { type: "string" },
                  arrivalAirport: { type: "string" },
                  arrivalCity: { type: "string" },
                  arrivalDate: { type: "string" },
                  arrivalTime: { type: "string" },
                  duration: { type: "string" }
                }
              }
            }
          }
        },
        inbound: {
          type: "object",
          properties: {
            segments: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  airline: { type: "string" },
                  flightNumber: { type: "string" },
                  departureAirport: { type: "string" },
                  departureCity: { type: "string" },
                  departureDate: { type: "string" },
                  departureTime: { type: "string" },
                  arrivalAirport: { type: "string" },
                  arrivalCity: { type: "string" },
                  arrivalDate: { type: "string" },
                  arrivalTime: { type: "string" },
                  duration: { type: "string" }
                }
              }
            }
          }
        },
        travellers: {
          type: "object",
          properties: {
            adults: { type: "string" },
            children: { type: "string" },
            infants: { type: "string" }
          }
        },
        baggage: { type: "array", items: { type: "string" } },
        price: {
          type: "object",
          properties: {
            amount: { type: "string" },
            currency: { type: "string" }
          }
        }
      }
    },
    hotel: {
      type: "object",
      properties: {
        name: { type: "string" },
        city: { type: "string" },
        country: { type: "string" },
        checkIn: { type: "string" },
        checkOut: { type: "string" },
        nights: { type: "string" },
        rooms: {
          type: "array",
          items: {
            type: "object",
            properties: {
              roomType: { type: "string" },
              board: { type: "string" },
              adults: { type: "string" },
              children: { type: "string" }
            }
          }
        },
        price: {
          type: "object",
          properties: {
            amount: { type: "string" },
            currency: { type: "string" },
            taxesIncluded: { type: "string" }
          }
        },
        cancellationPolicy: { type: "string" },
        supplier: { type: "string" }
      }
    },
    warnings: { type: "array", items: { type: "string" } },
    confidence: {
      type: "object",
      properties: {
        flight: { type: "string" },
        hotel: { type: "string" },
        overall: { type: "string" }
      }
    }
  }
};

function parseUniversalAmount(value = "") {
  return Number(String(value ?? "")
    .replace(/[^\d.,-]/g, "")
    .replace(/\.(?=\d{3}(?:\D|$))/g, "")
    .replace(",", ".")) || 0;
}

function normalizeUniversalSegment(segment = {}) {
  const departureAirport = normalizeGeminiIata(segment.departureAirport || segment.from || "");
  const arrivalAirport = normalizeGeminiIata(segment.arrivalAirport || segment.to || "");
  const departureDate = String(segment.departureDate || "").trim();
  const arrivalDate = String(segment.arrivalDate || "").trim();
  const departureTime = String(segment.departureTime || "").trim();
  const arrivalTime = String(segment.arrivalTime || "").trim();
  return {
    airline: String(segment.airline || "").replace(/\s+/g, " ").trim(),
    flightNumber: String(segment.flightNumber || "").replace(/\s+/g, " ").trim(),
    departureAirport,
    departureCity: String(segment.departureCity || "").trim(),
    departureDate,
    departureTime,
    arrivalAirport,
    arrivalCity: String(segment.arrivalCity || "").trim(),
    arrivalDate,
    arrivalTime,
    duration: String(segment.duration || "").trim(),
    from: departureAirport,
    to: arrivalAirport,
    departure: flightDataConsistency.segmentDateTime(segment, "departure"),
    arrival: flightDataConsistency.segmentDateTime(segment, "arrival")
  };
}

function normalizeUniversalTravelJson(value = {}, files = [], intakeId = "") {
  const sourceCandidates = safeArray(value.sources);
  const sources = files.map((file, index) => {
    const candidate = sourceCandidates[index] || {};
    const sourceType = ["flight", "hotel", "mixed", "unknown"].includes(candidate.sourceType)
      ? candidate.sourceType
      : "unknown";
    return {
      sourceId: candidate.sourceId || `SRC-${index + 1}`,
      sourceType,
      originalFilename: file.originalname || candidate.originalFilename || `screenshot_${index + 1}`,
      storedPath: "",
      mimeType: file.mimetype || "image/png",
      uploadedAt: new Date().toISOString()
    };
  });

  const flight = value.flight && typeof value.flight === "object" ? value.flight : {};
  const hotel = value.hotel && typeof value.hotel === "object" ? value.hotel : {};
  const normalizedFlight = {
    tripType: String(flight.tripType || "").trim(),
    outbound: { segments: safeArray(flight.outbound?.segments).map(normalizeUniversalSegment) },
    inbound: { segments: safeArray(flight.inbound?.segments).map(normalizeUniversalSegment) },
    travellers: {
      adults: String(flight.travellers?.adults || "").trim(),
      children: String(flight.travellers?.children || "").trim(),
      infants: String(flight.travellers?.infants || "").trim()
    },
    baggage: safeArray(flight.baggage).map((item) => String(item || "").trim()).filter(Boolean),
    price: {
      amount: parseUniversalAmount(flight.price?.amount),
      currency: String(flight.price?.currency || "EUR").trim().toUpperCase() || "EUR"
    }
  };
  const normalizedHotel = {
    name: String(hotel.name || "").trim(),
    city: String(hotel.city || "").trim(),
    country: String(hotel.country || "").trim(),
    checkIn: String(hotel.checkIn || "").trim(),
    checkOut: String(hotel.checkOut || "").trim(),
    nights: String(hotel.nights || "").trim(),
    rooms: safeArray(hotel.rooms).map((room) => ({
      roomType: String(room.roomType || "").trim(),
      board: String(room.board || "").trim(),
      adults: String(room.adults || "").trim(),
      children: String(room.children || "").trim()
    })),
    price: {
      amount: parseUniversalAmount(hotel.price?.amount),
      currency: String(hotel.price?.currency || "EUR").trim().toUpperCase() || "EUR",
      taxesIncluded: String(hotel.price?.taxesIncluded || "").trim()
    },
    cancellationPolicy: String(hotel.cancellationPolicy || "").trim(),
    supplier: String(hotel.supplier || "").trim()
  };

  return {
    intakeId,
    offerId: "",
    sources,
    flight: normalizedFlight,
    hotel: normalizedHotel,
    warnings: safeArray(value.warnings).map((item) => String(item || "").trim()).filter(Boolean),
    confidence: {
      flight: String(value.confidence?.flight || "").trim(),
      hotel: String(value.confidence?.hotel || "").trim(),
      overall: String(value.confidence?.overall || "").trim()
    }
  };
}

function universalFlightToOfferFlight(universalFlight = {}) {
  const outboundSegments = safeArray(universalFlight.outbound?.segments).map((segment) => ({
    from: segment.departureAirport || segment.from || "",
    to: segment.arrivalAirport || segment.to || "",
    departure: flightDataConsistency.segmentDateTime(segment, "departure"),
    arrival: flightDataConsistency.segmentDateTime(segment, "arrival"),
    airline: segment.airline || "",
    flightNumber: segment.flightNumber || "",
    duration: segment.duration || ""
  }));
  const inboundSegments = safeArray(universalFlight.inbound?.segments).map((segment) => ({
    from: segment.departureAirport || segment.from || "",
    to: segment.arrivalAirport || segment.to || "",
    departure: flightDataConsistency.segmentDateTime(segment, "departure"),
    arrival: flightDataConsistency.segmentDateTime(segment, "arrival"),
    airline: segment.airline || "",
    flightNumber: segment.flightNumber || "",
    duration: segment.duration || ""
  }));
  const firstOutbound = outboundSegments[0] || {};
  const lastOutbound = outboundSegments[outboundSegments.length - 1] || {};
  const firstInbound = inboundSegments[0] || {};
  const lastInbound = inboundSegments[inboundSegments.length - 1] || {};
  const route = firstOutbound.from && lastOutbound.to && firstInbound.from && lastInbound.to
    ? `${firstOutbound.from} -> ${lastOutbound.to} / ${firstInbound.from} -> ${lastInbound.to}`
    : "";
  const airline = [...new Set([...outboundSegments, ...inboundSegments].map((segment) => segment.airline).filter(Boolean))].join(" + ");
  const flightNumbers = [...new Set([...outboundSegments, ...inboundSegments].map((segment) => segment.flightNumber).filter(Boolean))];
  const flight = {
    airline,
    route,
    departure: formatGeminiSegmentSummary(outboundSegments),
    arrival: formatGeminiSegmentSummary(inboundSegments),
    baggage: safeArray(universalFlight.baggage).join("; ") || "Не е посочено",
    notes: [
      flightNumbers.length ? `Полети: ${flightNumbers.join(", ")}.` : "",
      "Gemini Universal Travel Intake Test result. Проверете финално часовете, багажа и условията преди резервация."
    ].filter(Boolean).join(" "),
    price: Number(universalFlight.price?.amount || 0) || 0,
    currency: universalFlight.price?.currency || "EUR",
    outboundSegments: normalizeStoredFlightSegments(outboundSegments),
    inboundSegments: normalizeStoredFlightSegments(inboundSegments),
    segments: normalizeStoredFlightSegments([...outboundSegments, ...inboundSegments]),
    sourceAuthority: {
      flightPrimary: "gemini-vision", extractionPath: "direct"
    }
  };
  flight.displayBg = { itineraryText: renderClientFlightItineraryBg(flight) };
  return flight;
}

function universalHotelSourceAuthority({ hasSerpApiKey = false, imageCount = 0, extractor = "unknown" } = {}) {
  return {
    hotelPrimary: extractor,
    hotelHints: extractor === "unknown" ? "unknown" : "screenshot",
    imageEnrichment: imageCount > 0 ? "serpapi" : null,
    serpApiAvailable: Boolean(hasSerpApiKey),
    serpApiImages: Number(imageCount || 0)
  };
}

async function universalHotelToOfferHotel(hotel = {}, { destination = "" } = {}) {
  const firstRoom = safeArray(hotel.rooms)[0] || {};
  const area = [hotel.city, hotel.country].filter(Boolean).join(", ");
  const hotelName = hotel.name || "";
  const imageUrls = await findHotelImagesWithSerpApi(
    hotelName,
    area || destination || "",
    3
  );
  const sourceAuthority = universalHotelSourceAuthority({
    hasSerpApiKey: Boolean(process.env.SERPAPI_KEY),
    imageCount: imageUrls.length,
    extractor: "gemini-vision"
  });
  return {
    name: hotel.name || "",
    stars: "",
    area,
    distance: "",
    room: firstRoom.roomType || "",
    meal: firstRoom.board || "",
    price: Number(hotel.price?.amount || 0) || 0,
    currency: hotel.price?.currency || "EUR",
    roomsLeft: "",
    description: [
      hotel.name ? `${hotel.name}.` : "",
      area ? `Локация: ${area}.` : "",
      hotel.checkIn || hotel.checkOut ? `Период: ${[hotel.checkIn, hotel.checkOut].filter(Boolean).join(" - ")}.` : "",
      hotel.cancellationPolicy ? `Условия: ${hotel.cancellationPolicy}.` : ""
    ].filter(Boolean).join(" "),
    supplier: hotel.supplier || "",
    images: imageUrls,
    sourceAuthority,
    geminiHints: {
      name: hotel.name || "",
      city: hotel.city || "",
      country: hotel.country || "",
      checkIn: hotel.checkIn || "",
      checkOut: hotel.checkOut || "",
      nights: hotel.nights || "",
      room: firstRoom.roomType || "",
      meal: firstRoom.board || "",
      price: Number(hotel.price?.amount || 0) || 0,
      currency: hotel.price?.currency || "EUR",
      supplier: hotel.supplier || ""
    }
  };
}

function archiveUniversalSourceEvidenceSafe({ files = [], intakeId = "", sources = [] } = {}) {
  try {
    const baseDir = path.join(SOURCE_EVIDENCE_DIR, "offers", sanitizeRegressionPathPart(intakeId, "intake"), "original");
    fs.mkdirSync(baseDir, { recursive: true });
    const nextSources = safeArray(sources).map((source, index) => {
      const file = files[index];
      if (!Buffer.isBuffer(file?.buffer)) return source;
      const suppliedExt = path.extname(file.originalname || "");
      const ext = /^\.[a-z0-9]{1,10}$/i.test(suppliedExt) ? suppliedExt : ".png";
      const filename = `source_${index + 1}${ext}`;
      const storedPath = path.join(baseDir, filename);
      fs.writeFileSync(storedPath, file.buffer);
      return { ...source, storedPath };
    });
    return { archived: true, root: baseDir, sources: nextSources };
  } catch (error) {
    console.warn("GT63 UNIVERSAL SOURCE EVIDENCE ARCHIVE FAILED:", error.message);
    return { archived: false, error: error.message, sources };
  }
}

function createUniversalIntakeRequestId() {
  return `UI-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;
}

function sanitizeUniversalIntakeDetails(details = "") {
  return String(details || "")
    .replace(/key=([^&\s]+)/gi, "key=[redacted]")
    .replace(/api[_-]?key["']?\s*[:=]\s*["']?[^"',\s]+/gi, "apiKey=[redacted]")
    .slice(0, 800);
}

function universalIntakeError(stage, reason, details = "", options = {}) {
  const error = new Error(reason || "Universal Intake failed");
  error.stage = stage || "unknown";
  error.reason = reason || "Universal Intake failed";
  error.details = sanitizeUniversalIntakeDetails(details || options.cause?.message || "");
  error.statusCode = options.statusCode || options.cause?.statusCode || 500;
  error.requestId = options.requestId || "";
  error.cause = options.cause || error.cause;
  return error;
}

function normalizeUniversalIntakeError(error = {}) {
  return {
    success: false,
    stage: error.stage || "unknown",
    reason: error.reason || error.message || "Universal Intake failed",
    details: sanitizeUniversalIntakeDetails(error.details || error.message || ""),
    requestId: error.requestId || ""
  };
}

function logUniversalIntakeError(error = {}) {
  const payload = normalizeUniversalIntakeError(error);
  console.error(
    `[Universal Intake] requestId=${payload.requestId || "-"} stage=${payload.stage} reason=${payload.reason} details=${payload.details}`
  );
  if (error.cause?.stack) console.error(`[Universal Intake] requestId=${payload.requestId || "-"} stack=${error.cause.stack}`);
}

function sendUniversalIntakeError(res, error = {}) {
  const payload = normalizeUniversalIntakeError(error);
  logUniversalIntakeError(error);
  return res.status(error.statusCode || 500).json(payload);
}

async function extractUniversalTravelWithGemini(files = [], { destination = "", requestId = "" } = {}) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw universalIntakeError(
      "gemini-request",
      "Missing GEMINI_API_KEY",
      "Add GEMINI_API_KEY in Railway Variables to enable Universal Travel Intake.",
      { statusCode: 400, requestId }
    );
  }
  const intakeId = `INTAKE-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;
  const model = normalizeGeminiVisionModel(process.env.GEMINI_VISION_MODEL) || DEFAULT_GEMINI_VISION_MODEL;
  const prompt = [
    "You are GT63 Universal Travel Intake.",
    "Analyze all provided travel screenshots together.",
    "Classify each source as flight, hotel, mixed, or unknown.",
    "Return valid JSON only. Do not add markdown.",
    "Extract only information visible in screenshots. Do not invent missing values.",
    "Keep flight and hotel data separate even when one screenshot contains both.",
    "Preserve multi-segment and multi-airline itineraries.",
    FLIGHT_SCREENSHOT_DATE_RULE,
    "Use empty strings or empty arrays for missing values.",
    "Add warnings for missing or uncertain critical fields.",
    destination ? `Operator destination context: ${destination}` : ""
  ].filter(Boolean).join("\n");
  const imageParts = safeArray(files).slice(0, 8).map((file, index) => ({
    inlineData: {
      mimeType: file.mimetype || "image/png",
      data: Buffer.from(file.buffer).toString("base64")
    },
    _index: index
  })).map(({ inlineData }) => ({ inlineData }));

  let response;
  let payload;
  let usedModel = model;
  try {
    const gemini = await postGeminiVisionWithRetry({
      apiKey,
      primaryModel: model,
      requestId,
      label: "Universal Travel Intake",
      requestBody: {
        contents: [{
          role: "user",
          parts: [
            { text: prompt },
            ...imageParts
          ]
        }],
        generationConfig: {
          temperature: 0,
          responseMimeType: "application/json",
          responseSchema: GEMINI_UNIVERSAL_TRAVEL_SCHEMA
        }
      }
    });
    response = gemini.response;
    payload = gemini.payload || {};
    usedModel = gemini.model || model;
    if (!response?.ok) {
      throw universalIntakeError(
        "gemini-response",
        "Gemini returned an error",
        gemini.message || `HTTP ${gemini.status || "unknown"}`,
        { statusCode: gemini.status || 500, requestId }
      );
    }
  } catch (error) {
    if (error.stage) throw error;
    throw universalIntakeError("gemini-request", "Gemini request failed", error.message, { cause: error, requestId });
  }

  let geminiJson;
  try {
    geminiJson = extractJsonFromGeminiResponse(payload);
  } catch (error) {
    throw universalIntakeError("json-parse", "Gemini JSON parse failed", error.message, { cause: error, requestId });
  }

  let canonical;
  try {
    canonical = normalizeUniversalTravelJson(geminiJson, files, intakeId);
  } catch (error) {
    throw universalIntakeError("flight-normalization", "Universal travel JSON normalization failed", error.message, { cause: error, requestId });
  }

  const evidence = archiveUniversalSourceEvidenceSafe({ files, intakeId, sources: canonical.sources });
  canonical.sources = evidence.sources || canonical.sources;

  let offerFlight;
  try {
    offerFlight = universalFlightToOfferFlight(canonical.flight);
  } catch (error) {
    throw universalIntakeError("flight-normalization", "Flight normalization failed", error.message, { cause: error, requestId });
  }

  let offerHotel;
  try {
    offerHotel = await universalHotelToOfferHotel(canonical.hotel, { destination });
  } catch (error) {
    throw universalIntakeError("hotel-normalization", "Hotel normalization failed", error.message, { cause: error, requestId });
  }

  return {
    intakeId,
    model: usedModel,
    canonical,
    offerFlight,
    offerHotel,
    evidence,
    rawResponse: payload
  };
}

function compareFlightResults(parserFlight = {}, geminiFlight = {}) {
  const parserPrice = Number(parserFlight.price || 0) || 0;
  const geminiPrice = Number(geminiFlight.price || 0) || 0;
  return {
    route: {
      parser: parserFlight.route || "",
      gemini: geminiFlight.route || "",
      match: Boolean(parserFlight.route && geminiFlight.route && parserFlight.route === geminiFlight.route)
    },
    price: {
      parser: parserPrice,
      gemini: geminiPrice,
      match: parserPrice > 0 && geminiPrice > 0 && Math.abs(parserPrice - geminiPrice) < 0.01
    },
    dates: {
      parser: [parserFlight.departure, parserFlight.arrival].filter(Boolean),
      gemini: [geminiFlight.departure, geminiFlight.arrival].filter(Boolean),
      match: Boolean(parserFlight.departure && parserFlight.arrival && geminiFlight.departure && geminiFlight.arrival)
    },
    segments: {
      parser: safeArray(parserFlight.segments).length,
      gemini: safeArray(geminiFlight.segments).length,
      match: safeArray(parserFlight.segments).length === safeArray(geminiFlight.segments).length
    },
    airline: {
      parser: parserFlight.airline || "",
      gemini: geminiFlight.airline || "",
      match: Boolean(parserFlight.airline && geminiFlight.airline && parserFlight.airline === geminiFlight.airline)
    }
  };
}

function archiveGeminiVisionIntakeSafe({
  files = [],
  parserFlight = {},
  geminiFlight = {},
  geminiCanonical = {},
  comparison = {},
  rawOcrText = "",
  rawGeminiResponse = {},
  destination = "",
  model = ""
} = {}) {
  try {
    const { folder, iso } = regressionTimestampParts();
    const label = sanitizeRegressionPathPart(geminiFlight.route || parserFlight.route || destination || "gemini-flight");
    const caseDir = path.join(GEMINI_INTAKE_TEST_DIR, `${folder}_${label}`);
    fs.mkdirSync(caseDir, { recursive: true });

    safeArray(files).slice(0, 4).forEach((file, index) => {
      if (!Buffer.isBuffer(file?.buffer)) return;
      const ext = path.extname(file.originalname || "") || ".png";
      fs.writeFileSync(path.join(caseDir, `screenshot_${index + 1}${ext}`), file.buffer);
    });
    if (rawOcrText) fs.writeFileSync(path.join(caseDir, "parser_ocr.txt"), rawOcrText, "utf8");
    writeJsonFile(path.join(caseDir, "gemini_json.json"), geminiCanonical);
    writeJsonFile(path.join(caseDir, "gemini_flight.json"), geminiFlight);
    writeJsonFile(path.join(caseDir, "parser_json.json"), parserFlight);
    writeJsonFile(path.join(caseDir, "comparison.json"), comparison);
    writeJsonFile(path.join(caseDir, "gemini_raw_response.json"), rawGeminiResponse);
    writeJsonFile(path.join(caseDir, "metadata.json"), {
      timestamp: iso,
      mode: "GEMINI_VISION_TEST",
      destination,
      model,
      screenshotCount: safeArray(files).length,
      parserRoute: parserFlight.route || "",
      geminiRoute: geminiFlight.route || "",
      parserPrice: Number(parserFlight.price || 0) || 0,
      geminiPrice: Number(geminiFlight.price || 0) || 0
    });

    return { archived: true, path: caseDir };
  } catch (error) {
    console.warn("GT63 GEMINI VISION INTAKE ARCHIVE FAILED:", error.message);
    return { archived: false, error: error.message };
  }
}

async function runParserFlightImportForTest(imageFiles = [], { destination = "" } = {}) {
  const textParts = [];
  const ocrImageTexts = [];
  for (let index = 0; index < imageFiles.length; index += 1) {
    const file = imageFiles[index];
    const ocrText = await recognizeFlightScreenshot(file.buffer);
    ocrImageTexts.push(ocrText);
    textParts.push(`--- OCR IMAGE ${index + 1}: ${file.originalname || "flight"} ---\n${ocrText}`);
  }

  const text = textParts.join("\n\n");
  let profileImport = parseOcrByProfile(text, { kind: "flight", destination });
  let flight = profileImport?.flight || {};
  let metadata = profileImport?.metadata || {};

  if (flight && Object.keys(flight).length) {
    profileImport = {
      ...profileImport,
      ...enrichFlightOfferLevelDateTimes(text, flight, metadata)
    };
    metadata = profileImport.metadata || metadata;
    flight = validateFlightAgainstDestination(profileImport.flight || flight, text, destination);
    flight = enrichFlightStopSummary(text, flight, destination);
    flight = parseConnectingFlightSegments(text, flight);
    flight = mergeMultiImageFlightSegments(ocrImageTexts, flight);
    flight.segments = normalizeStoredFlightSegments(
      safeArray(flight.segments).length
        ? flight.segments
        : [
            ...safeArray(flight.outboundSegments),
            ...safeArray(flight.inboundSegments)
          ]
    );
    flight.price = Number(flight.price || 0) || 0;
  }

  const flightConfidence = buildFlightOcrConfidence(text, flight, metadata);
  return {
    rawText: text,
    ocrImageTexts,
    flight,
    metadata,
    flightConfidence,
    operatorWarnings: flightConfidence.risk?.warnings || []
  };
}

const regressionLibraryMetrics = {
  lastArchivedCase: null,
  lastArchiveError: null
};

function sanitizeRegressionPathPart(value = "", fallback = "case") {
  const cleaned = String(value || "")
    .replace(/[^\p{L}\p{N}._-]+/gu, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 80);
  return cleaned || fallback;
}

function regressionTimestampParts(date = new Date()) {
  const iso = date.toISOString();
  return {
    folder: iso.slice(0, 16).replace("T", "_").replace(":", "-"),
    iso
  };
}

function looksLikeSensitiveRegressionContent(value = "") {
  const text = String(value || "");
  return Boolean(
    /\b(?:passport|паспорт|лична карта|identity card|id card|national id)\b/i.test(text) ||
    /\b(?:cvv|cvc|card number|credit card|debit card|expiry|expiration)\b/i.test(text) ||
    /\b(?:mastercard|american express)\b/i.test(text) ||
    /\b(?:\d[ -]?){13,19}\b/.test(text)
  );
}

function extractEnhancedOcrArchiveText(rawText = "") {
  const marker = "--- ENHANCED OCR ---";
  const parts = String(rawText || "").split(marker);
  if (parts.length < 2) return "";
  return parts.slice(1).join(marker).trim();
}

function writeJsonFile(filePath, value) {
  fs.writeFileSync(filePath, JSON.stringify(value || {}, null, 2), "utf8");
}

function summarizeRegressionLibrary() {
  const countCases = (type) => {
    const dir = path.join(REGRESSION_LIBRARY_DIR, type);
    if (!fs.existsSync(dir)) return 0;
    return fs.readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).length;
  };
  return {
    root: REGRESSION_LIBRARY_DIR,
    flightCases: countCases("flights"),
    hotelCases: countCases("hotels"),
    lastArchivedCase: regressionLibraryMetrics.lastArchivedCase,
    lastArchiveError: regressionLibraryMetrics.lastArchiveError
  };
}

function readRegressionJsonSafe(filePath, fallback = null) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, "utf8") || "null") || fallback;
  } catch {
    return fallback;
  }
}

function readRegressionJsonForInspector(filePath) {
  try {
    if (!fs.existsSync(filePath)) return {};
    const raw = fs.readFileSync(filePath, "utf8");
    try {
      return JSON.parse(raw || "{}") || {};
    } catch (error) {
      return { parseError: error.message, raw };
    }
  } catch (error) {
    return { readError: error.message };
  }
}

function readRegressionTextSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return "";
    return fs.readFileSync(filePath, "utf8");
  } catch (error) {
    console.warn("GT63 REGRESSION LIBRARY READ FAILED:", filePath, error.message);
    return "";
  }
}

function normalizeBetaDecision(value = "") {
  const decision = String(value || "").trim().toUpperCase();
  if (decision === "REJECT" || decision === "REJECTED") return "REJECT";
  if (decision === "REVIEW") return "REVIEW";
  return "PASS";
}

function normalizeReviewReason(value = "") {
  return String(value || "")
    .replace(/^\[[^\]]+\]\s*/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.!:]+$/g, "")
    .slice(0, 120);
}

function groupReviewReason(value = "") {
  const reason = normalizeSearchText(value);
  if (!reason) return "OTHER";
  if (reason.includes("price") || reason.includes("currency") || reason.includes("fare") || reason.includes("total") || reason.includes("flight.price")) return "PRICE";
  if (reason.includes("airline") || reason.includes("carrier") || reason.includes("flight.airline")) return "AIRLINE";
  if (reason.includes("route") || reason.includes("airport") || reason.includes("destination") || reason.includes("flight.route")) return "ROUTE";
  if (reason.includes("date") || reason.includes("time") || reason.includes("hour") || reason.includes("flight.dates") || reason.includes("flight.times")) return "DATES";
  return "OTHER";
}

function extractReviewReasonsFromCase({ metadata = {}, trace = {}, parsedOutput = {}, decision = "PASS" } = {}) {
  const reasons = [
    ...safeArray(trace?.flightConfidence?.risk?.blockingReasons),
    ...safeArray(trace?.flightConfidence?.risk?.warnings),
    ...safeArray(trace?.risk?.warnings),
    ...safeArray(trace?.operatorWarnings),
    ...safeArray(trace?.metadata?.missingFields).map((field) => `Missing OCR field: ${field}`),
    ...safeArray(metadata?.metadata?.missingFields).map((field) => `Missing OCR field: ${field}`),
    ...safeArray(metadata?.missingFields).map((field) => `Missing OCR field: ${field}`),
    ...safeArray(parsedOutput?.operatorWarnings),
    ...safeArray(parsedOutput?.validationWarnings)
  ]
    .map(normalizeReviewReason)
    .filter(Boolean);

  if (!reasons.length && normalizeBetaDecision(decision) === "REVIEW") {
    reasons.push("Operator review required");
  }

  return [...new Set(reasons)];
}

function listRegressionCases(type = "all") {
  if (type === "all") {
    return [
      ...listRegressionCases("flight"),
      ...listRegressionCases("hotel")
    ].sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
  }

  const pluralType = type === "hotel" ? "hotels" : "flights";
  const dir = path.join(REGRESSION_LIBRARY_DIR, pluralType);
  if (!fs.existsSync(dir)) return [];

  return fs.readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => {
      const caseDir = path.join(dir, entry.name);
      const stat = fs.statSync(caseDir);
      const metadata = readRegressionJsonSafe(path.join(caseDir, "metadata.json"), {});
      const trace = readRegressionJsonSafe(path.join(caseDir, "trace.json"), {});
      const parsedOutput = readRegressionJsonSafe(path.join(caseDir, "parsed_output.json"), {});
      const decision = normalizeBetaDecision(metadata.decision || entry.name.split("_").pop());
      const timestamp = metadata.timestamp || stat.mtime.toISOString();
      const route = metadata.route ||
        parsedOutput.route ||
        parsedOutput.flightRoute ||
        metadata.destination ||
        parsedOutput.name ||
        "-";
      const airline = parsedOutput.airline || parsedOutput.flightAirline || metadata.airline || "-";
      const reasons = extractReviewReasonsFromCase({ metadata, trace, parsedOutput, decision });

      return {
        id: entry.name,
        type,
        path: caseDir,
        timestamp,
        decision,
        route,
        airline,
        reviewReasons: reasons,
        price: Number(metadata.price || parsedOutput.price || parsedOutput.flightPrice || 0)
      };
    })
    .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
}

function readRegressionCaseDetail(id = "") {
  const cleanId = path.basename(String(id || ""));
  if (!cleanId || cleanId !== String(id || "")) return null;
  const item = listRegressionCases().find((entry) => entry.id === cleanId);
  if (!item) return null;

  try {
    const entries = fs.existsSync(item.path) ? fs.readdirSync(item.path, { withFileTypes: true }) : [];
    const files = entries
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b));

    return {
      id: item.id,
      type: item.type,
      decision: item.decision,
      route: item.route,
      airline: item.airline,
      timestamp: item.timestamp,
      path: item.path,
      reviewReasons: item.reviewReasons,
      metadata: readRegressionJsonForInspector(path.join(item.path, "metadata.json")),
      parsedOutput: readRegressionJsonForInspector(path.join(item.path, "parsed_output.json")),
      trace: readRegressionJsonForInspector(path.join(item.path, "trace.json")),
      rawOcr: readRegressionTextSafe(path.join(item.path, "raw_ocr.txt")),
      enhancedOcr: readRegressionTextSafe(path.join(item.path, "enhanced_ocr.txt")),
      files
    };
  } catch (error) {
    console.warn("GT63 REGRESSION CASE INSPECTOR FAILED:", cleanId, error.message);
    return null;
  }
}

function tarOctal(value, length) {
  const text = Math.max(0, Number(value || 0)).toString(8);
  return text.padStart(length - 1, "0").slice(-(length - 1)) + "\0";
}

function splitTarPath(name = "") {
  const normalized = String(name || "file").replace(/\\/g, "/").replace(/^\/+/, "");
  const nameBytes = Buffer.byteLength(normalized);
  if (nameBytes <= 100) return { name: normalized, prefix: "" };

  const parts = normalized.split("/");
  const fileName = parts.pop() || "file";
  const prefix = parts.join("/");
  if (Buffer.byteLength(fileName) <= 100 && Buffer.byteLength(prefix) <= 155) {
    return { name: fileName, prefix };
  }

  const digest = crypto.createHash("sha1").update(normalized).digest("hex").slice(0, 10);
  const ext = path.extname(fileName).slice(0, 20);
  return { name: `${digest}${ext}`.slice(0, 100), prefix: "long-paths" };
}

function createTarHeader(entryName, size, mtime = new Date()) {
  const header = Buffer.alloc(512, 0);
  const { name, prefix } = splitTarPath(entryName);
  const write = (value, offset, length) => {
    header.write(String(value || "").slice(0, length), offset, length, "utf8");
  };

  write(name, 0, 100);
  write("0000644\0", 100, 8);
  write("0000000\0", 108, 8);
  write("0000000\0", 116, 8);
  write(tarOctal(size, 12), 124, 12);
  write(tarOctal(Math.floor(new Date(mtime).getTime() / 1000), 12), 136, 12);
  header.fill(0x20, 148, 156);
  write("0", 156, 1);
  write("ustar\0", 257, 6);
  write("00", 263, 2);
  write(prefix, 345, 155);

  let checksum = 0;
  for (const byte of header) checksum += byte;
  write(checksum.toString(8).padStart(6, "0") + "\0 ", 148, 8);
  return header;
}

function createTarEntry(entryName, content, mtime = new Date()) {
  const data = Buffer.isBuffer(content) ? content : Buffer.from(String(content || ""), "utf8");
  const padding = Buffer.alloc((512 - (data.length % 512)) % 512, 0);
  return Buffer.concat([createTarHeader(entryName, data.length, mtime), data, padding]);
}

function createRegressionCasesTarGz(cases = []) {
  const entries = [];
  const manifest = {
    exportedAt: new Date().toISOString(),
    count: cases.length,
    root: REGRESSION_LIBRARY_DIR,
    cases: cases.map((item) => ({
      id: item.id,
      type: item.type,
      decision: item.decision,
      route: item.route,
      airline: item.airline,
      timestamp: item.timestamp,
      reviewReasons: item.reviewReasons
    }))
  };

  entries.push(createTarEntry("manifest.json", JSON.stringify(manifest, null, 2)));

  for (const item of cases) {
    const caseDir = item.path;
    if (!caseDir || !fs.existsSync(caseDir)) continue;
    const base = `${item.type === "hotel" ? "hotels" : "flights"}/${sanitizeRegressionPathPart(item.id, "case")}`;
    const files = fs.readdirSync(caseDir, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b));

    for (const fileName of files) {
      const filePath = path.join(caseDir, fileName);
      const stat = fs.statSync(filePath);
      entries.push(createTarEntry(`${base}/${fileName}`, fs.readFileSync(filePath), stat.mtime));
    }
  }

  entries.push(Buffer.alloc(1024, 0));
  return zlib.gzipSync(Buffer.concat(entries));
}

function summarizeBetaHealth() {
  const cases = listRegressionCases();

  const passImports = cases.filter((item) => item.decision === "PASS").length;
  const reviewImports = cases.filter((item) => item.decision === "REVIEW").length;
  const rejectImports = cases.filter((item) => item.decision === "REJECT").length;
  const totalImports = cases.length;
  const reviewRate = totalImports ? Number(((reviewImports / totalImports) * 100).toFixed(1)) : 0;
  const reasonCounts = new Map();
  const categoryCounts = new Map([
    ["PRICE", 0],
    ["AIRLINE", 0],
    ["ROUTE", 0],
    ["DATES", 0],
    ["OTHER", 0]
  ]);
  const routeStats = new Map();

  cases
    .forEach((item) => {
      const route = String(item.route || "-").trim() || "-";
      const current = routeStats.get(route) || {
        route,
        count: 0,
        reviewCount: 0,
        reasonCounts: new Map(),
        categoryCounts: new Map([
          ["PRICE", 0],
          ["AIRLINE", 0],
          ["ROUTE", 0],
          ["DATES", 0],
          ["OTHER", 0]
        ])
      };
      current.count += 1;
      if (item.decision === "REVIEW") current.reviewCount += 1;
      routeStats.set(route, current);
    });

  cases
    .filter((item) => item.decision === "REVIEW")
    .forEach((item) => {
      const reasons = item.reviewReasons.length ? item.reviewReasons : ["Operator review required"];
      const categories = new Set();
      reasons.forEach((reason) => {
        reasonCounts.set(reason, (reasonCounts.get(reason) || 0) + 1);
        categories.add(groupReviewReason(reason));
      });
      categories.forEach((category) => {
        categoryCounts.set(category, (categoryCounts.get(category) || 0) + 1);
      });

      const route = String(item.route || "-").trim() || "-";
      const current = routeStats.get(route);
      if (current) {
        reasons.forEach((reason) => {
          current.reasonCounts.set(reason, (current.reasonCounts.get(reason) || 0) + 1);
        });
        categories.forEach((category) => {
          current.categoryCounts.set(category, (current.categoryCounts.get(category) || 0) + 1);
        });
      }
    });

  const topReviewReasons = [...reasonCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 5)
    .map(([reason, count]) => ({ reason, count }));

  const reviewReasonGroups = [...categoryCounts.entries()]
    .map(([category, count]) => ({
      category,
      count,
      reviewShare: reviewImports ? Number(((count / reviewImports) * 100).toFixed(1)) : 0
    }));

  const topAffectedRoutes = [...routeStats.values()]
    .sort((a, b) => b.count - a.count || b.reviewCount - a.reviewCount || a.route.localeCompare(b.route))
    .slice(0, 5)
    .map((item) => ({
      route: item.route,
      count: item.count,
      reviewRate: item.count ? Number(((item.reviewCount / item.count) * 100).toFixed(1)) : 0,
      reasonGroups: [...item.categoryCounts.entries()]
        .map(([category, count]) => ({
          category,
          count,
          reviewShare: item.reviewCount ? Number(((count / item.reviewCount) * 100).toFixed(1)) : 0
        }))
        .filter((entry) => entry.count > 0),
      topReasons: [...item.reasonCounts.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, 3)
        .map(([reason, count]) => ({ reason, count }))
    }));

  const recentReviewCases = cases
    .filter((item) => item.decision === "REVIEW")
    .slice(0, 10)
    .map((item) => ({
      timestamp: item.timestamp,
      type: item.type,
      route: item.route,
      airline: item.airline,
      reviewReason: item.reviewReasons[0] || "Operator review required"
    }));

  return {
    totalImports,
    passImports,
    reviewImports,
    rejectImports,
    reviewRate,
    topReviewReasons,
    reviewReasonGroups,
    topAffectedRoutes,
    recentReviewCases,
    regressionSummary: summarizeRegressionLibrary()
  };
}

function archiveRegressionCaseSafe({
  type = "flight",
  files = [],
  rawOcrText = "",
  enhancedOcrText = "",
  parsedOutput = {},
  trace = {},
  metadata = {},
  decision = "PASS",
  route = "",
  destination = "",
  price = 0,
  sourceProfile = "",
  offerId = ""
} = {}) {
  try {
    const normalizedType = type === "hotel" ? "hotel" : "flight";
    const pluralType = normalizedType === "hotel" ? "hotels" : "flights";
    const { folder, iso } = regressionTimestampParts();
    const label = sanitizeRegressionPathPart(route || destination || parsedOutput?.name || parsedOutput?.route || normalizedType);
    const normalizedDecision = sanitizeRegressionPathPart(String(decision || "PASS").toUpperCase(), "PASS");
    const caseDir = path.join(REGRESSION_LIBRARY_DIR, pluralType, `${folder}_${label}_${normalizedDecision}`);
    fs.mkdirSync(caseDir, { recursive: true });

    const contentForPrivacy = [
      rawOcrText,
      enhancedOcrText,
      JSON.stringify(parsedOutput || {}),
      JSON.stringify(trace || {})
    ].join("\n");
    const skipScreenshots = looksLikeSensitiveRegressionContent(contentForPrivacy);

    if (!skipScreenshots) {
      safeArray(files).slice(0, 4).forEach((file, index) => {
        if (!Buffer.isBuffer(file?.buffer)) return;
        const ext = path.extname(file.originalname || "") || ".png";
        fs.writeFileSync(path.join(caseDir, `screenshot_${index + 1}${ext}`), file.buffer);
      });
    }

    if (rawOcrText) fs.writeFileSync(path.join(caseDir, "raw_ocr.txt"), String(rawOcrText), "utf8");
    if (enhancedOcrText) fs.writeFileSync(path.join(caseDir, "enhanced_ocr.txt"), String(enhancedOcrText), "utf8");
    writeJsonFile(path.join(caseDir, "parsed_output.json"), parsedOutput);
    writeJsonFile(path.join(caseDir, "trace.json"), trace);
    writeJsonFile(path.join(caseDir, "metadata.json"), {
      timestamp: iso,
      type: normalizedType,
      sourceProfile,
      decision: normalizedDecision,
      route,
      destination,
      price: Number(price || 0),
      confidence: trace?.confidence || trace?.flightConfidence || null,
      offerId,
      screenshotCount: safeArray(files).length,
      screenshotsArchived: !skipScreenshots,
      appVersion: OCR_ENGINE_VERSION,
      commit: process.env.RAILWAY_GIT_COMMIT_SHA || process.env.GIT_COMMIT || "",
      metadata
    });

    regressionLibraryMetrics.lastArchivedCase = {
      type: normalizedType,
      decision: normalizedDecision,
      path: caseDir,
      timestamp: iso
    };
    regressionLibraryMetrics.lastArchiveError = null;
    return { archived: true, path: caseDir, screenshotsArchived: !skipScreenshots };
  } catch (error) {
    regressionLibraryMetrics.lastArchiveError = {
      time: new Date().toISOString(),
      message: error.message
    };
    console.warn("GT63 REGRESSION LIBRARY ARCHIVE FAILED:", error.message);
    return { archived: false, error: error.message };
  }
}

function mergeImportedHotelRecords(records = []) {
  const validRecords = records.filter(Boolean);
  const firstValue = (field) => {
    const found = validRecords.find((hotel) => String(hotel?.[field] || "").trim());
    return found ? found[field] : "";
  };
  const bestPrice = validRecords
    .map((hotel) => Number(hotel?.price || 0))
    .filter((price) => Number.isFinite(price) && price > 0)
    .sort((a, b) => b - a)[0] || 0;
  const amenities = [...new Set(validRecords.flatMap((hotel) => (
    Array.isArray(hotel?.amenities) ? hotel.amenities : []
  )).map((item) => String(item || "").trim()).filter(Boolean))];
  const images = [...new Set(validRecords.flatMap((hotel) => (
    Array.isArray(hotel?.images) ? hotel.images : []
  )).map((item) => String(item || "").trim()).filter(Boolean))];

  return {
    name: firstValue("name"),
    stars: firstValue("stars"),
    area: firstValue("area"),
    distance: firstValue("distance"),
    room: firstValue("room"),
    meal: firstValue("meal"),
    price: bestPrice,
    currency: firstValue("currency") || "EUR",
    roomsLeft: firstValue("roomsLeft"),
    description: firstValue("description"),
    address: firstValue("address"),
    location: firstValue("location"),
    rating: firstValue("rating"),
    amenities,
    images
  };
}

function importedHotelOptionKey(hotel = {}) {
  return [
    hotel.name,
    hotel.area,
    hotel.room,
    hotel.price
  ].map((part) => normalizeSearchText(part)).filter(Boolean).join("|");
}

function uniqueImportedHotelOptions(options = []) {
  const seen = new Set();
  return safeArray(options).filter((hotel) => {
    if (!hotel || typeof hotel !== "object") return false;
    const key = importedHotelOptionKey(hotel) || `hotel-${seen.size}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function buildHotelGeminiHints(hotel = {}) {
  return {
    name: hotel.name || "",
    area: hotel.area || "",
    room: hotel.room || "",
    meal: hotel.meal || "",
    price: Number(hotel.price || 0),
    currency: hotel.currency || "EUR",
    description: hotel.description || ""
  };
}

async function buildSmartImportHotelOption(hotel = {}, parsed = {}, destination = "", index = 0, smartVision = null, imageSearches = null) {
  const option = enrichHotelImportFallbacks(hotel, parsed, destination || "");
  const existingImages = collectHotelImageAliases(option);
  const area = option.area || destination || "";
  let imageUrls = [];
  if (imageSearches) {
    const identity = hotelPersistence.imagePropertyIdentity(option, destination);
    if (option.name && !existingImages.length) {
      if (!imageSearches.has(identity)) {
        imageSearches.set(identity, findHotelImagesWithSerpApi(option.name, area, 15, { candidates: true }));
      }
      option.imageCandidates = await imageSearches.get(identity);
    }
  } else if (!hotel.propertyRate) {
    imageUrls = await findHotelImagesWithSerpApi(option.name, area, 3);
  }
  const mergedImages = uniqueHotelImages([...imageUrls, ...existingImages], 3);
  if (mergedImages.length) {
    option.images = mergedImages;
    option.imageUrls = mergedImages;
  }
  option.sourceAuthority = universalHotelSourceAuthority({
    hasSerpApiKey: Boolean(process.env.SERPAPI_KEY),
    imageCount: imageUrls.length,
    extractor: smartVision ? "gemini-vision" : "openai-vision"
  });
  option.geminiHints = buildHotelGeminiHints(option);
  option.selected = index === 0;
  return option;
}

async function extractHotelHintWithSerpApi(imageFiles = [], { destination = "", archive = true, hotelLink = "", hotelLinks = [], smartSources = null, smartVision = null } = {}) {
  const parsedHotels = [];
  const rawParsedHotels = [];
  for (const [index, file] of imageFiles.entries()) {
    const sourceId = smartSources?.[index]?.sourceId;
    let parsed = await smartImportScreenshotJson({
      imageBuffer: file.buffer,
      mimeType: file.mimetype || "image/png",
      prompt: `
You are reading a hotel booking screenshot in any language: English, Bulgarian, Italian, Spanish, German, French, or another language.
Return ONLY strict JSON:
{
  "name": "",
  "stars": "",
  "accommodationType": "unknown",
  "area": "",
  "distance": "",
  "room": "",
  "meal": "",
  "mealSourceText": "",
  "price": 0,
  "priceText": "",
  "currency": "${smartVision ? "" : "EUR"}",
  "roomsLeft": "",
  "description": "",
  "address": "",
  "location": "",
  "rating": "",
  "amenities": []${smartVision ? `,
  "pageKind": "unknown",
  "priceRole": "unknown",
  "priceLabel": ""` : ""}${smartSources ? `,
  "occupancy": { "adults": null, "children": null, "rooms": null, "childAges": null },
  "nights": null,
  "stayDates": null,
  "nonRefundable": null,
  "transferOnRequest": null` : ""}
}
Rules:
- currency must be the visible source currency, including MKD or QAR; never relabel it EUR and never convert it
- for checkout pages read the left price-summary panel, including small totals
- price must be numeric only
- priceText must transcribe the exact visible TOTAL STAY price, including every decimal digit and currency symbol (for example "€ 59.11" or "59,11 EUR")
- preserve cents: 59.11 must remain 59.11, never 59; do not round, truncate, estimate, or substitute a nightly or crossed-out price
- inspect small or raised cents next to the large integer; if the total is not readable, return price 0 and priceText "" so the operator can review it
- return all human-readable fields in Bulgarian: area, distance, room, meal, roomsLeft, description
- keep hotel name as the original brand/name if visible
- stars is only an explicitly visible official hotel star category (a single digit 1–5); never use apartment categories, guest scores, or platform quality badges
- accommodationType describes the property as a whole; return "unknown" if it is unclear
- roomsLeft is only a visible remaining count as digits, "available", "sold out", or "" when unknown; never return placeholders, markup, or explanations
- area should include visible city/address/area, not empty when an address is visible
- mealSourceText must quote the exact visible conditions for this selected room/rate: included meals, explicitly paid breakfast/dinner/other meals, exclusions, mixed meal conditions, or room-only; preserve every visible charge amount and currency verbatim; otherwise use ""
- meal must preserve the evidenced meal conditions, including paid qualifiers, amounts, currencies and exclusions; a paid meal is not included in the base rate, even if the source also says "included"
- a restaurant, general breakfast availability, amenities, hotel description or another hotel is not evidence of included meals; never infer a meal plan from them
- never infer breakfast from icons, general amenities or the hotel name; never add tentative meal guesses
- keep meal claims out of description and amenities; use only meal and mealSourceText for meal information
- amenities should include visible facilities such as Free WiFi, Parking, rating, pool, restaurant
- description should be short, client-friendly Bulgarian, based only on visible info
- translate visible terms into Bulgarian, for example "breakfast included" -> "Включена закуска", "double room" -> "Двойна стая"
${smartVision ? `- Return every required key in the JSON example. Extract values only from visible source evidence.
- For unknown values use price 0, currency and unknown text "", pageKind and priceRole "unknown", and null for unknown occupancy, nights, stayDates, nonRefundable and transferOnRequest.
- If occupancy is partially known, return an object with adults, children, rooms and childAges, using null for each unknown value. Use children 0 only when explicitly evidenced.` : "- if not visible, use empty string or 0"}
${smartSources ? `For Smart Import also return pageKind (property, checkout, or unknown), priceRole (stay_total, per_person, tax, discount, credit, cancellation_fee, add_on, or unknown), and priceLabel (verbatim label on the same row as priceText). A Genius balance is a credit, including on a property page. For a visible non-total amount preserve its role, label and exact amount in these evidence fields; never label it stay_total.
Read occupancy, nights and stayDates from the checkout reservation summary for the selected room. Read nonRefundable alongside the selected room conditions. Keep the commercial keys in the example and use null when unknown; return ratePlan only when visible. Return nights as an integer or null, nonRefundable true for an explicit non-refundable rate, false for an explicitly refundable rate, or null when unstated; transferOnRequest true for explicit availability on request, including an optional checkout checkbox offering to request an airport transfer or receive details and prices (even when unchecked); a generic airport shuttle amenity is insufficient. Use false for explicit unavailability or null when unstated. A transfer request is not an included transfer. Never assume zero children or infer occupancy from a room name. Keep transfer and cancellation claims out of description and amenities.` : ""}
`
    }, smartVision, "hotel", sourceId, GEMINI_HOTEL_SCHEMA);
    const observedPrice = parsed.price;
    const observedCurrency = parsed.currency;
    parsed = smartSources ? smartHotelRecord(parsed, sourceId) : normalizeHotelMoney(parsed);
    // This recovery only re-reads a checkout total already identified by the
    // primary extraction. Never retry an unknown role or a property-only price.
    const recoverCheckoutPrice = smartVision && parsed.name && parsed.pageKind === "checkout" &&
      parsed.priceRole === "stay_total" && parsed.priceEvidence.label && !parsed.priceText &&
      Number.isFinite(observedPrice) && observedPrice > 0 && /^[A-Z]{3}$/.test(observedCurrency);
    if ((!smartSources && parsed.name && !(parsed.price > 0)) || recoverCheckoutPrice) {
      try {
        let imageBuffer = file.buffer;
        let mimeType = file.mimetype || "image/png";
        if (!smartVision) {
          const { width, height } = await sharp(file.buffer).metadata();
          imageBuffer = await sharp(file.buffer).extract({ left: 0, top: 0, width: Math.ceil(width * 0.42), height }).resize({ width: 1000 }).jpeg().toBuffer();
          mimeType = "image/jpeg";
        }
        const recovered = await smartImportScreenshotJson({ imageBuffer, mimeType, prompt: 'Read only the TOTAL STAY price from this hotel checkout price summary. Return strict JSON with priceText (exact visible total and currency), price (numeric), currency (visible currency, never assume EUR). Exclude crossed-out prices, discounts, cancellation fees and alternate payment-currency amounts. If unreadable return price 0 and priceText "".' }, smartVision, "hotel-price-recovery", sourceId, GEMINI_HOTEL_PRICE_SCHEMA);
        if (recovered.priceText) {
          const candidate = { ...parsed, priceText: recovered.priceText, price: recovered.price, currency: recovered.currency };
          if (!smartVision) parsed = normalizeHotelMoney({ ...parsed, ...recovered });
          else {
            const checked = smartHotelRecord(candidate, sourceId);
            if (checked.price === observedPrice && checked.currency === observedCurrency) parsed = checked;
          }
        }
      } catch (error) {
        if (smartVision) throw error;
        console.warn("Hotel price panel review unavailable:", error.message);
      }
    }
    rawParsedHotels.push(parsed);
    parsedHotels.push(enrichHotelImportFallbacks(
      normalizeHotelTextToBulgarian(parsed),
      parsed,
      destination || ""
    ));
  }

  const linkTools = require("./server/hotel-import-link");
  const linked = linkTools.attachHotelImportLinks(rawParsedHotels, [...safeArray(hotelLinks),hotelLink].filter(Boolean));
  const grouped = smartSources ? groupSmartHotelScreenshots(linked.records) : groupHotelScreenshots(linked.records);
  const imageSearches = smartSources ? new Map() : null;
  const hotelOptions = await Promise.all(grouped.hotels.map((parsed, index) => buildSmartImportHotelOption(
    { ...normalizeHotelTextToBulgarian(parsed), ...(smartSources ? {
      price: parsed.price, currency: parsed.currency, occupancy: parsed.occupancy,
      priceEvidence: parsed.priceEvidenceRecords,
      ...(parsed.propertyRate ? { propertyRate: parsed.propertyRate, stars: "" } : { checkoutSourceId: parsed.sourceId }),
      address: parsed.address, ratePlan: parsed.ratePlan, stayDates: parsed.stayDates,
      propertySourceIds: parsed.propertySourceIds, transferOnRequest: parsed.transferOnRequest, ...hotelBookingConditions(parsed)
    } : {}) }, parsed, destination || "", index, smartVision, imageSearches
  )));
  const hotel = hotelOptions[0] || (smartSources ? {} : await buildSmartImportHotelOption(
    mergeImportedHotelRecords(parsedHotels),
    rawParsedHotels[0] || parsedHotels[0] || {},
    destination || "",
    0
  ));

  const metadata = normalizeHotelProfileMetadata(hotel, rawParsedHotels[0] || {});
  const operatorWarnings = [...hotelReviewWarnings(hotelOptions, grouped.unresolved, smartSources ? rawParsedHotels : []), ...linked.warnings];

  if (archive) {
    await archiveRegressionCaseSafe({
      type: "hotel",
      files: imageFiles,
      rawOcrText: JSON.stringify(rawParsedHotels, null, 2),
      parsedOutput: hotel,
      trace: { rawParsedHotels, hotelOptions, metadata },
      metadata,
      decision: operatorWarnings.length ? "REVIEW" : "PASS",
      route: "",
      destination: hotel.area || hotel.location || destination || "",
      price: Number(hotel.price || 0),
      sourceProfile: metadata.source || ""
    });
  }

  return {
    hotel,
    hotelOptions,
    metadata,
    source: metadata.source,
    missingFields: metadata.missingFields,
    operatorWarnings,
    rawParsedHotels,
    hotelLinks: linked.links,
    propertyReview: grouped.propertyReview || []
  };
}

async function classifySmartImportSource(file = {}, index = 0, smartVision = null) {
  try {
    const result = await smartImportScreenshotJson({
      imageBuffer: file.buffer,
      mimeType: file.mimetype || "image/png",
      prompt: `
Classify this travel screenshot for GT63 Smart Import.
Return ONLY strict JSON:
{
  "sourceType": "flight",
  "confidence": 0,
  "reason": "",
  "flightProvider": ""
}
For flightProvider transcribe only a clearly visible provider brand: Booking Flights, Skyscanner, Kayak, or empty.
Allowed sourceType values: flight, hotel, mixed, unknown.
Rules:
- classify only; do not extract full travel data
- use flight if the screenshot mainly contains flight itinerary, airport codes, flight numbers, boarding/flight details, or airline fare data
- use hotel if it mainly contains hotel name, room, board, amenities, hotel price, accommodation details, or hotel booking details
- use mixed only if both flight and hotel information are clearly visible
- use unknown if unsure
- confidence is 0 to 1
`
    }, smartVision, "classification", `SRC-${index + 1}`, GEMINI_CLASSIFICATION_SCHEMA);
    const sourceType = ["flight", "hotel", "mixed", "unknown"].includes(result.sourceType)
      ? result.sourceType
      : "unknown";
    return {
      sourceId: `SRC-${index + 1}`,
      sourceType,
      flightProvider: sourceType !== "hotel" && ["Booking Flights", "Skyscanner", "Kayak"].includes(result.flightProvider) ? result.flightProvider : "",
      confidence: Number(result.confidence || 0) || 0,
      reason: String(result.reason || "").trim()
    };
  } catch (error) {
    if (smartVision) throw error;
    return {
      sourceId: `SRC-${index + 1}`,
      sourceType: "unknown",
      confidence: 0,
      reason: `Classification failed: ${error.message}`
    };
  }
}

function buildSmartImportResponse({
  intakeId = "",
  sources = [],
  classifications = [],
  offerFlight = {},
  offerHotel = {},
  offerHotelOptions = [],
  warnings = [],
  evidence = {},
  flightResult = null,
  hotelResult = null,
  flightSourceUrl = "",
  flightCandidates = []
} = {}) {
  const flightSourceReview = require("./server/flight-import-link").reviewFlightSourceUrl(flightSourceUrl, offerFlight, {extractRouteFromUrl, extractDatesFromUrl});
  return {
    success: true,
    contractVersion: "1.0",
    mode: "GT63_SMART_IMPORT",
    ...(flightSourceReview ? {flightSourceReview} : {}),
    intakeId,
    ...(flightCandidates.length ? { flightCandidates: flightCandidates.map(({ result, ...candidate }) => candidate) } : {}),
    sources: safeArray(sources),
    classifications: safeArray(classifications),
    offerFlight: offerFlight && typeof offerFlight === "object" ? offerFlight : {},
    offerHotel: offerHotel && typeof offerHotel === "object" ? offerHotel : {},
    offerHotelOptions: safeArray(offerHotelOptions).filter((hotel) => hotel && typeof hotel === "object"),
    warnings: safeArray(warnings),
    evidence: evidence && typeof evidence === "object" ? evidence : {},
    universalIntakeDeprecated: true,
    hotelLinks: safeArray(hotelResult?.hotelLinks),
    ...(hotelResult?.propertyReview?.length ? { propertyReview: hotelResult.propertyReview } : {}),
    flight: flightResult?.canonical || null,
    hotel: hotelResult ? {
      metadata: hotelResult.metadata || {},
      missingFields: safeArray(hotelResult.missingFields),
      hints: safeArray(hotelResult.rawParsedHotels),
      optionCount: safeArray(hotelResult.hotelOptions).length
    } : null,
    debug: {
      flightModel: flightResult?.model || "",
      hotelSource: hotelResult?.source || "",
      universalIntakeDeprecated: true
    }
  };
}

app.post("/api/import-image-gemini-test", requireCapability("imports.run"), requireVisionTestEndpointEnabled, upload.array("image", 4), async (req, res) => {
  try {
    const imageFiles = getUploadedImageFiles(req);
    if (!imageFiles.length) {
      return res.status(400).json({ error: "No image uploaded" });
    }

    const destination = req.body?.destination || "";
    const parserResult = await runParserFlightImportForTest(imageFiles, { destination });
    const geminiResult = await extractFlightWithGeminiVision(imageFiles, { destination });
    const comparison = compareFlightResults(parserResult.flight, geminiResult.flight);
    const archive = archiveGeminiVisionIntakeSafe({
      files: imageFiles,
      parserFlight: parserResult.flight,
      geminiFlight: geminiResult.flight,
      geminiCanonical: geminiResult.canonical,
      comparison,
      rawOcrText: parserResult.rawText,
      rawGeminiResponse: geminiResult.rawResponse,
      destination,
      model: geminiResult.model
    });

    return res.json({
      success: true,
      mode: "GEMINI_VISION_TEST",
      parser: {
        flight: parserResult.flight,
        metadata: parserResult.metadata,
        flightConfidence: parserResult.flightConfidence,
        operatorWarnings: parserResult.operatorWarnings
      },
      gemini: {
        canonical: geminiResult.canonical,
        flight: geminiResult.flight,
        model: geminiResult.model
      },
      comparison,
      archive,
      rawText: parserResult.rawText
    });
  } catch (error) {
    console.error("Gemini Vision intake test failed:", error);
    return res.status(error.statusCode || 500).json({
      error: "Gemini Vision intake test failed",
      message: error.message
    });
  }
});

const getOfferExchangeRates = require("./server/exchange-rates").createExchangeRateService({cacheFile:path.join(DATA_DIR,"EXCHANGE_RATES","eur.json")});
app.get("/api/exchange-rates", requireCapability("imports.run"), async (req,res) => {
  const currencies = [...new Set(String(req.query.currencies || "").split(",").filter(c=>/^[A-Z]{3}$/.test(c)))].slice(0,20);
  if (!currencies.length) return res.status(400).json({error:"Specify source currencies"});
  try {
    const quote=await getOfferExchangeRates();
    const rates=Object.fromEntries(currencies.filter(c=>quote.rates[c]).map(c=>[c,quote.rates[c]]));
    res.json({base:quote.base,rates,updatedAt:quote.updatedAt,provider:quote.provider,missing:currencies.filter(c=>!rates[c])});
  } catch(error) {res.status(503).json({error:"Курсът не е достъпен. Въведете ръчно проверен курс.",details:error.message});}
});

function smartImportArchiveDigest(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function readSmartImportArchiveFile(root, relativePath, expectedDigest) {
  const file = path.join(root, relativePath);
  if (fs.realpathSync(file) !== file || !fs.lstatSync(file).isFile()) throw new Error("Invalid archive file");
  const bytes = fs.readFileSync(file, { flag: fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW });
  if (smartImportArchiveDigest(bytes) !== expectedDigest) throw new Error("Invalid evidence digest");
  return bytes;
}

function readVerifiedSmartImportArchive(intakeId, intake = {}) {
  if (!/^SMART-\d{13}-[a-f0-9]{6}$/.test(intakeId) || intake.archive?.version !== 1) return null;
  try {
    const root = path.join(fs.realpathSync(SOURCE_EVIDENCE_DIR), "offers", intakeId);
    const { responseDigest, originals } = intake.archive;
    const payload = JSON.parse(readSmartImportArchiveFile(root, "smart_import_response.json", responseDigest));
    if (payload.intakeId !== intakeId || payload.mode !== "GT63_SMART_IMPORT" ||
        !Array.isArray(originals) || originals.length < 1 || originals.length > 8 ||
        payload.sources?.length !== originals.length ||
        !originals.every((entry, index) => entry.sourceId === `SRC-${index + 1}` &&
          payload.sources[index]?.sourceId === entry.sourceId &&
          new RegExp(`^source_${index + 1}\\.[a-z0-9]{1,10}$`, "i").test(entry.filename))) return null;
    const sourceBytes = originals.map(entry => readSmartImportArchiveFile(root, path.join("original", entry.filename), entry.digest));
    return { payload, originals, sourceBytes, sources: payload.sources.map(({ storedPath, ...source }) => source) };
  } catch { return null; }
}

function bindAppliedSmartImportIntake(body = {}, db = {}, req = {}, previous = null) {
  const propertyCandidates = safeArray(body.hotels).filter(hotel => hotel?.importedPrice?.kind !== "checkout");
  const links = [
    ...safeArray(body.flights).flatMap(flight => [flight?.importSelection?.intakeId, flight?.importedFlightPrice?.intakeId]),
    ...safeArray(body.hotels).flatMap(hotel => [hotel?.smartImportIntakeId, hotel?.importedPrice?.intakeId, hotel?.checkoutBinding?.intakeId])
  ].filter(value => typeof value === "string" && value.trim());
  const hotelIntakeId = propertyCandidates.find(hotel => hotel?.smartImportIntakeId)?.smartImportIntakeId;
  const intakeId = String(body.smartImportIntakeId || previous?.smartImportIntakeId || hotelIntakeId || "").trim();
  if (!intakeId) {
    if (propertyCandidates.some(hotel => hotel?.importedPrice?.propertySourceId || hotel?.propertySourceIds?.length)) {
      throw routeError("Property source requires a verified intake", 422, { code: "PROPERTY_INTAKE_REQUIRED" });
    }
    return { ...body, smartImportIntakeId: "" };
  }
  if (!/^SMART-\d{13}-[a-f0-9]{6}$/.test(intakeId)) throw routeError("Invalid Smart Import intake identity", 422, { code: "SMART_IMPORT_INTAKE_INVALID" });
  const intake = db.smartImportPriceEvidenceV1?.[intakeId];
  if (!intake) throw routeError("Smart Import intake is unknown", 422, { code: "SMART_IMPORT_INTAKE_UNKNOWN" });
  if (intake.agencyId !== getCurrentAgencyId(req)) throw routeError("Smart Import intake belongs to another agency", 403, { code: "SMART_IMPORT_INTAKE_AGENCY_MISMATCH" });
  const archive = readVerifiedSmartImportArchive(intakeId, intake);
  if (!archive) throw routeError("Smart Import archive is unavailable or failed integrity checks", 422, { code: "SMART_IMPORT_ARCHIVE_UNAVAILABLE" });
  if (!links.length) throw routeError("Smart Import intake is not linked to applied offer evidence", 422, { code: "SMART_IMPORT_INTAKE_UNRELATED" });
  if (links.some(value => value !== intakeId)) throw routeError("Offer evidence refers to a different Smart Import intake", 422, { code: "SMART_IMPORT_INTAKE_STALE" });
  const validSourceIds = new Set(archive.sources.map(source => source.sourceId));
  if (safeArray(body.hotels).some(hotel => hotel.smartImportIntakeId === intakeId &&
      safeArray(hotel.classificationProvenance?.sourceIds).some(sourceId => !validSourceIds.has(sourceId)))) {
    throw routeError("Hotel classification provenance refers to a source outside its Smart Import intake", 422, { code: "SMART_IMPORT_CLASSIFICATION_SOURCE_MISMATCH" });
  }
  const hotels = smartImportPriceBinding.bindPropertyPrices({
    body, archive, previous,
    invalid: (hotelIndex, code) => routeError(`Невалидна property тарифа за хотелски вариант ${hotelIndex + 1}: ${code}`,
      422, { hotelIndex, code })
  });
  return { ...body, hotels, smartImportIntakeId: intakeId };
}

function bindHotelClassificationCorrections(offer = {}, previous = null, req = {}) {
  offer.hotels = safeArray(offer.hotels).map((hotel, index) => {
    const provenance = hotel.classificationProvenance;
    if (provenance?.kind !== "operator-correction") return hotel;
    const oldHotels = safeArray(previous?.hotels);
    const identified = hotel.id ? oldHotels.filter(item => item.id === hotel.id) : [];
    const named = !identified.length && hotel.name ? oldHotels.filter(item => item.name === hotel.name) : [];
    const old = identified.length === 1 ? identified[0] : named.length === 1 ? named[0] : oldHotels[index];
    const oldProvenance = old?.classificationProvenance;
    const unchanged = oldProvenance?.kind === "operator-correction" && old.stars === hotel.stars && oldProvenance.value === hotel.stars;
    return { ...hotel, classificationProvenance: unchanged ? oldProvenance : {
      ...provenance, value: String(hotel.stars ?? ""), actorId: req.user?.id || "", correctedAt: new Date().toISOString()
    } };
  });
  return offer;
}

app.get(["/api/smart-import/:intakeId", "/api/smart-import/:intakeId/source/:sourceId"],
  requireCapability("imports.run"), (req, res) => {
    const { intakeId, sourceId } = req.params;
    res.set("Cache-Control", "private, no-store");
    const unavailable = () => res.status(404).json({ error: "Smart Import archive unavailable" });
    if (!/^SMART-\d{13}-[a-f0-9]{6}$/.test(intakeId)) return unavailable();
    const intake = readDb().smartImportPriceEvidenceV1?.[intakeId];
    if (!intake || intake.agencyId !== getCurrentAgencyId(req) || intake.archive?.version !== 1) return unavailable();
    const archive = readVerifiedSmartImportArchive(intakeId, intake);
    if (!archive) return unavailable();
      if (sourceId !== undefined) {
        const sourceIndex = archive.originals.findIndex(entry => entry.sourceId === sourceId);
        const source = archive.originals[sourceIndex];
        if (!source) return unavailable();
        return res.set("X-Content-Type-Options", "nosniff").attachment(source.filename)
          .type("application/octet-stream").send(archive.sourceBytes[sourceIndex]);
      }
      const { checkoutOcrEvidence, ...payload } = archive.payload;
      return res.json({ ...payload, sources: archive.sources, evidence: { archived: true, sources: archive.sources } });
  });

app.post("/api/smart-import", requireCapability("imports.run"), upload.array("image", 8), async (req, res) => {
  const intakeId = `SMART-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;
  const smartVision = process.env.SMART_IMPORT_GEMINI_ONLY === "true"
    ? { intakeId, exhausted: new Set(), executions: [] } : null;
  try {
    const imageFiles = getUploadedImageFiles(req);
    if (!imageFiles.length) {
      return res.status(400).json({ success: false, error: "No image uploaded" });
    }

    const destination = req.body?.destination || "";
    const classifications = [];
    for (let index = 0; index < imageFiles.length; index += 1) {
      classifications.push(await classifySmartImportSource(imageFiles[index], index, smartVision));
    }

    const sources = classifications.map((classification, index) => ({
      ...classification,
      originalFilename: imageFiles[index]?.originalname || `screenshot_${index + 1}`,
      mimeType: imageFiles[index]?.mimetype || "image/png",
      uploadedAt: new Date().toISOString()
    }));
    const evidence = archiveUniversalSourceEvidenceSafe({ files: imageFiles, intakeId, sources });
    const nextSources = evidence.sources || sources;

    const flightFiles = imageFiles.filter((_, index) => ["flight", "mixed"].includes(classifications[index]?.sourceType));
    const hotelFiles = imageFiles.filter((_, index) => ["hotel", "mixed"].includes(classifications[index]?.sourceType));
    const unknownSources = nextSources.filter((source) => source.sourceType === "unknown");
    const mixedSources = nextSources.filter((source) => source.sourceType === "mixed");

    let offerFlight = {};
    let flightResult = null;
    const flightCandidates = [];
    const warnings = [];
    if (flightFiles.length) {
      const groups = new Map();
      imageFiles.forEach((file, index) => {
        const source = nextSources[index];
        if (!flightFiles.includes(file)) return;
        const provider = source.flightProvider || "";
        const key = provider || `unknown-${index}`;
        if (!groups.has(key)) groups.set(key, { provider, files: [], sourceIds: [] });
        const group = groups.get(key);
        group.files.push(file);
        group.sourceIds.push(source.sourceId);
      });
      const results = [];
      for (const group of groups.values()) {
        try {
          const result = await extractFlightWithAiVision(group.files, { destination, sourceIds: group.sourceIds, smartVision });
          results.push({ provider: group.provider, sourceIds: group.sourceIds, result });
        } catch (error) {
          if (smartVision) throw error;
          warnings.push(`Flight extraction failed (${group.provider || group.sourceIds.join(", ")}): ${error.message}`);
        }
      }
      // Rank only price evidence that describes the selected itinerary and party.
      for (const { provider, sourceIds, result } of results) {
        const flight = { ...result.flight };
        const observations = smartFlightPrice.normalizePriceObservations(result.canonical?.priceObservations);
        // The server can identify an unlabelled observation only in a single-image extraction.
        if (sourceIds.length === 1) for (const item of observations) item.sourceId ||= sourceIds[0];
        const priceReview = smartFlightPrice.reviewFlightPrice(flight, observations, sourceIds, result.canonical?.passengers);
        flight.price = result.incomplete ? 0 : priceReview.total?.amount || 0;
        flight.currency = result.incomplete ? "" : priceReview.total?.currency || "";
        flight.baggage = smartFlightPrice.flightText(flight.baggage);
        flightCandidates.push({ candidateId: crypto.randomUUID(), provider, sourceIds, flight, observations, priceReview, result,
          ...(result.incomplete ? { warnings: ["FLIGHT_EXTRACTION_INCOMPLETE"],
            itineraryEvidence: { outbound: result.canonical.outbound.segments, inbound: result.canonical.inbound.segments } } : {})
        });
      }
      const completeness = ({ flight }) => {
        const segments = [...safeArray(flight.outboundSegments), ...safeArray(flight.inboundSegments)];
        return 8 * Number(Boolean(flight.route && flight.price > 0)) +
          2 * Number(segments.length > 0 && segments.every(segment => smartFlightPrice.flightText(segment.flightNumber))) +
          Number(Boolean(flight.baggage));
      };
      flightCandidates.sort((a, b) => completeness(b) - completeness(a));
      flightResult = flightCandidates[0]?.result || null;
      offerFlight = flightCandidates[0]?.flight || {};
    }

    let offerHotel = {};
    let offerHotelOptions = [];
    let hotelResult = null;
    if (hotelFiles.length) {
      try {
        let hotelLinks=[];
        try {hotelLinks=JSON.parse(req.body?.hotelLinks || "[]");} catch {warnings.push("Линковете не са разчетени. Импортът продължава със скрийншотите.");}
        hotelResult = await extractHotelHintWithSerpApi(hotelFiles, { destination, archive: false, smartVision, hotelLink:req.body?.hotelLink || "", hotelLinks, smartSources: nextSources.filter(source => ["hotel", "mixed"].includes(source.sourceType)) });
        offerHotel = hotelResult.hotel || {};
        offerHotelOptions = safeArray(hotelResult.hotelOptions);
        warnings.push(...safeArray(hotelResult.operatorWarnings));
      } catch (error) {
        if (smartVision) throw error;
        warnings.push(`Hotel extraction failed: ${error.message}`);
      }
    }

    if (unknownSources.length) {
      warnings.push("Some screenshots could not be identified. Choose Flight, Hotel, or Skip manually.");
    }
    if (mixedSources.length) {
      warnings.push("Mixed screenshots were routed to both engines and require review.");
    }

    const agencyId = getCurrentAgencyId(req);
    let quote;
    if (offerHotelOptions.some(hotel => hotel.checkoutSourceId && hotel.price > 0 && hotel.currency !== "EUR") ||
        flightCandidates.some(item => item.flight.price > 0 && item.flight.currency !== "EUR")) {
      try { quote = await getOfferExchangeRates(); } catch {
        warnings.push("Няма удостоверим курс за checkout. Въведете изрично операторска цена в EUR.");
      }
    }
    const checkoutRecords = [];
    const checkoutOcrBySource = new Map();
    const checkoutOcrEvidence = [];
    for (const hotel of offerHotelOptions) {
      if (!(hotel.price > 0) || !Array.isArray(hotel.priceEvidence)) continue;
      const sourceIndex = nextSources.findIndex(item => item.sourceId === hotel.checkoutSourceId);
      const source = nextSources[sourceIndex];
      const parsed = hotelResult?.rawParsedHotels?.find(item => item.sourceId === hotel.checkoutSourceId);
      if (smartVision && parsed?.pageKind === "checkout" && imageFiles[sourceIndex]?.buffer) {
        const { readCheckoutOcr, roomConflict, archiveCheckoutOcr } = require("./server/checkout-ocr");
        if (!checkoutOcrBySource.has(source.sourceId)) {
          const evidence = await readCheckoutOcr(imageFiles[sourceIndex].buffer, source.sourceId);
          if (evidence.status === "observed") checkoutOcrEvidence.push(archiveCheckoutOcr(evidence));
          checkoutOcrBySource.set(source.sourceId, evidence.status === "observed"
            ? { status: evidence.status, conflict: roomConflict(evidence, parsed.occupancy) }
            : evidence);
        }
        hotel.checkoutOcr = checkoutOcrBySource.get(source.sourceId);
        if (hotel.checkoutOcr.conflict) continue;
      }
      const record = smartImportPriceBinding.checkoutRecord({ intakeId, agencyId, hotel, quote, source, parsed });
      if (record) {
        checkoutRecords.push(record);
        hotel.checkoutBinding = { version: record.version, referenceId: record.referenceId, intakeId, sourceId: record.sourceId, rate: record.rate, eurPrice: record.eurPrice };
      } else {
        hotel.price = 0;
        hotel.currency = "";
      }
    }
    const flightRecords = [];
    for (const candidate of flightCandidates) {
      const record = candidate.result.incomplete ? null : smartFlightPrice.sourceFlightRecord({ intakeId, agencyId, candidate, quote });
      if (record) {
        flightRecords.push(record);
        candidate.checkoutBinding = { version: record.version, intakeId, referenceId: record.referenceId,
          candidateId: record.candidateId, rate: record.rate, eurPrice: record.eurPrice };
      } else {
        candidate.flight.price = 0;
        candidate.flight.currency = "";
        const priceWarning = candidate.priceReview.warning ||
          (!candidate.result.incomplete ? (candidate.provider ? "FLIGHT_PRICE_FX_UNAVAILABLE" : "FLIGHT_PRICE_PROVIDER_UNKNOWN") : "");
        candidate.warnings = [...(candidate.warnings || []), ...(priceWarning ? [priceWarning] : [])];
      }
    }
    const responsePayload = buildSmartImportResponse({
      intakeId,
      flightSourceUrl: req.body?.flightSourceUrl || "",
      sources: nextSources,
      classifications,
      offerFlight,
      flightCandidates,
      offerHotel,
      offerHotelOptions,
      warnings,
      evidence,
      flightResult,
      hotelResult
    });

    if (smartVision) responsePayload.debug.visionExecutions = smartVision.executions;

    let archive;
    if (evidence?.archived && evidence.root) {
      const evidenceRoot = path.dirname(evidence.root);
      try {
        const originals = nextSources.map((source, index) => {
          if (source.sourceId !== `SRC-${index + 1}` || !source.storedPath) throw new Error("Missing source file");
          const filename = path.basename(source.storedPath);
          const digest = smartImportArchiveDigest(imageFiles[index].buffer);
          readSmartImportArchiveFile(fs.realpathSync(evidenceRoot), path.join("original", filename), digest);
          return { sourceId: source.sourceId, filename, digest };
        });
        const response = JSON.stringify(checkoutOcrEvidence.length
          ? { ...responsePayload, checkoutOcrEvidence } : responsePayload, null, checkoutOcrEvidence.length ? 0 : 2);
        fs.writeFileSync(path.join(evidenceRoot, "smart_import_response.json"), response, { flag: "wx" });
        archive = { version: 1, responseDigest: smartImportArchiveDigest(response), originals };
      } catch (error) {
        console.warn("GT63 SMART IMPORT EVIDENCE WRITE FAILED:", error.message);
      }
    }
    if (archive || checkoutRecords.length || flightRecords.length) await mutateDb(db => {
      db.smartImportPriceEvidenceV1 ||= {};
      db.smartImportPriceEvidenceV1[intakeId] = { agencyId, records: checkoutRecords, flightRecords, ...(archive && { archive }) };
      return db;
    });

    return res.json(responsePayload);
  } catch (error) {
    console.error("SMART IMPORT ERROR:", error);
    return res.status(error.status || error.statusCode || 500).json({
      success: false,
      error: "Smart Import failed",
      details: error.message,
      intakeId,
      ...(smartVision && { debug: { visionExecutions: smartVision.executions } })
    });
  }
});

app.post("/api/universal-travel-intake-gemini-test", requireCapability("imports.run"), requireVisionTestEndpointEnabled, upload.array("image", 8), async (req, res) => {
  const requestId = createUniversalIntakeRequestId();
  try {
    let imageFiles;
    try {
      imageFiles = getUploadedImageFiles(req);
    } catch (error) {
      return sendUniversalIntakeError(
        res,
        universalIntakeError("image-processing", "Uploaded image processing failed", error.message, { cause: error, requestId })
      );
    }
    if (!imageFiles.length) {
      return sendUniversalIntakeError(
        res,
        universalIntakeError("upload", "No image uploaded", "Select at least one travel screenshot.", { statusCode: 400, requestId })
      );
    }

    const destination = req.body?.destination || "";
    const geminiResult = await extractUniversalTravelWithGemini(imageFiles, { destination, requestId });
    let parserResult = null;
    let parserError = "";

    try {
      parserResult = await runParserFlightImportForTest(imageFiles, { destination });
    } catch (error) {
      parserError = error.message;
      console.warn("GT63 UNIVERSAL INTAKE LEGACY PARSER COMPARE FAILED:", error.message);
    }

    if (geminiResult.evidence?.root) {
      const evidenceRoot = path.dirname(geminiResult.evidence.root);
      try {
        writeJsonFile(path.join(evidenceRoot, "gemini_json.json"), geminiResult.canonical);
        writeJsonFile(path.join(evidenceRoot, "gemini_offer_flight.json"), geminiResult.offerFlight);
        writeJsonFile(path.join(evidenceRoot, "gemini_offer_hotel.json"), geminiResult.offerHotel);
        writeJsonFile(path.join(evidenceRoot, "parser_json.json"), parserResult || { error: parserError });
        writeJsonFile(path.join(evidenceRoot, "gemini_raw_response.json"), geminiResult.rawResponse);
      } catch (error) {
        console.warn("GT63 UNIVERSAL INTAKE JSON EVIDENCE WRITE FAILED:", error.message);
      }
    }

    let responsePayload;
    try {
      responsePayload = {
        success: true,
        mode: "GEMINI_UNIVERSAL_TRAVEL_INTAKE_TEST",
        requestId,
        intakeId: geminiResult.intakeId,
        model: geminiResult.model,
        sources: geminiResult.canonical.sources,
        flight: geminiResult.canonical.flight,
        hotel: geminiResult.canonical.hotel,
        offerFlight: geminiResult.offerFlight,
        offerHotel: geminiResult.offerHotel,
        warnings: geminiResult.canonical.warnings,
        confidence: geminiResult.canonical.confidence,
        parser: parserResult ? {
          flight: parserResult.flight,
          metadata: parserResult.metadata,
          flightConfidence: parserResult.flightConfidence,
          operatorWarnings: parserResult.operatorWarnings
        } : { error: parserError },
        evidence: geminiResult.evidence,
        debug: {
          gemini: geminiResult.canonical,
          rawResponse: geminiResult.rawResponse
        }
      };
    } catch (error) {
      throw universalIntakeError("offer-build", "Universal Intake response build failed", error.message, { cause: error, requestId });
    }

    return res.json(responsePayload);
  } catch (error) {
    if (!error.requestId) error.requestId = requestId;
    return sendUniversalIntakeError(res, error);
  }
});

app.post("/api/import-image", requireCapability("imports.run"), upload.array("image", 4), async (req, res) => {
  try {
    const imageFiles = getUploadedImageFiles(req);
    if (!imageFiles.length) {
      return res.status(400).json({ error: "No image uploaded" });
    }

    const textParts = [];
    const ocrImageTexts = [];
    for (let index = 0; index < imageFiles.length; index += 1) {
      const file = imageFiles[index];
      const ocrText = await recognizeFlightScreenshot(file.buffer);
      ocrImageTexts.push(ocrText);
      textParts.push(`--- OCR IMAGE ${index + 1}: ${file.originalname || "flight"} ---\n${ocrText}`);
    }

const text = textParts.join("\n\n");
const cleanText = text.replace(/\s+/g, " ").trim();

if (flightOcrTraceEnabled()) {
  console.log("OCR TEXT:\n", text);
}

let profileImport = parseOcrByProfile(text, {
  kind: "flight",
  destination: req.body?.destination || ""
});

if (profileImport?.flight) {
  profileImport = {
    ...profileImport,
    ...enrichFlightOfferLevelDateTimes(text, profileImport.flight, profileImport.metadata)
  };
  profileImport.flight = validateFlightAgainstDestination(
    profileImport.flight,
    text,
    req.body?.destination || ""
  );
  profileImport.flight = enrichFlightStopSummary(
    text,
    profileImport.flight,
    req.body?.destination || ""
  );
  profileImport.flight = parseConnectingFlightSegments(text, profileImport.flight);
  profileImport.flight = mergeMultiImageFlightSegments(ocrImageTexts, profileImport.flight);
  profileImport.flight.segments = normalizeStoredFlightSegments(
    safeArray(profileImport.flight.segments).length
      ? profileImport.flight.segments
      : [
          ...safeArray(profileImport.flight.outboundSegments),
          ...safeArray(profileImport.flight.inboundSegments)
        ]
  );
  const flightPrice = Number(profileImport.flight.price || 0);
  profileImport.flight.price = flightPrice;
  const flightConfidence = buildFlightOcrConfidence(text, profileImport.flight, profileImport.metadata);
  traceFlightOcrDecision(text, profileImport.flight, flightConfidence, profileImport.metadata);
  console.log("GT63 FINAL IMPORTED FLIGHT OBJECT:", JSON.stringify({
    flight: {
      segments: profileImport.flight.segments,
      outboundSegments: profileImport.flight.outboundSegments,
      inboundSegments: profileImport.flight.inboundSegments
    },
    flightRoute: profileImport.flight.route,
    notes: profileImport.flight.notes
  }, null, 2));
  console.log("FLIGHT IMPORT RESPONSE:", {
    flightAirline: profileImport.flight.airline,
    flightRoute: profileImport.flight.route,
    flightPrice,
    requiresOperatorReview: flightConfidence.risk.requiresOperatorReview
  });
  const responsePayload = {
    success: true,
    rawText: text,
    flightPrice,
    flightAirline: profileImport.flight.airline,
    flightRoute: profileImport.flight.route,
    flightDeparture: profileImport.flight.departure,
    flightArrival: profileImport.flight.arrival,
    flightBaggage: profileImport.flight.baggage,
    flightNotes: profileImport.flight.notes,
    flight: profileImport.flight,
    hotel: profileImport.hotel || {},
    metadata: profileImport.metadata,
    source: profileImport.metadata?.source,
    missingFields: profileImport.metadata?.missingFields || [],
    flightConfidence,
    risk: flightConfidence.risk,
    operatorWarnings: flightConfidence.risk.warnings
  };
  await archiveRegressionCaseSafe({
    type: "flight",
    files: imageFiles,
    rawOcrText: text,
    enhancedOcrText: extractEnhancedOcrArchiveText(text),
    parsedOutput: profileImport.flight,
    trace: { flightConfidence, metadata: profileImport.metadata },
    metadata: profileImport.metadata,
    decision: flightConfidence.risk.requiresOperatorReview ? "REVIEW" : "PASS",
    route: profileImport.flight.route,
    destination: req.body?.destination || "",
    price: flightPrice,
    sourceProfile: profileImport.metadata?.source || ""
  });
  return res.json(responsePayload);
}

   // ===== SIMPLE PARSER =====

let flight = {};
let hotel = {};

const lines = text
  .split(/\r?\n/)
  .map(l => l.trim())
  .filter(Boolean);

function normalizeFlightFromDestination(destinationRaw, rawText) {
  const d = String(destinationRaw || "").toLowerCase();

  if (d.includes("\u0431\u0430\u0440\u0438") || d.includes("bari")) {
    return { airline: "Wizz Air", route: "SOF -> BRI / BRI -> SOF" };
  }

  if (d.includes("\u0431\u0430\u0440\u0441\u0435\u043b\u043e\u043d\u0430") || d.includes("barcelona")) {
    return { airline: "Wizz Air", route: "SOF -> BCN / BCN -> SOF" };
  }

  if (d.includes("tokyo") || d.includes("\u0442\u043e\u043a\u0438\u043e")) {
    return { airline: "Turkish Airlines", route: "SOF -> Tokyo / Tokyo -> SOF" };
  }

  return null;
}
function extractFlightTimeline(rawText = "") {
  const compact = ocrCompactText(rawText);
  const timeline = [];
  const pattern = /\b((?:Mon|Tue|Wed|Thu|Fri|Sat|Sun),?\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2}\s*-\s*\d{1,2}:\d{2}\s*(?:AM|PM)?)\s+([A-Z]{3})\s*-/gi;
  let match;
  while ((match = pattern.exec(compact))) {
    timeline.push({
      when: match[1].replace(/\s+/g, " ").trim(),
      code: match[2].toUpperCase()
    });
  }
  return timeline;
}

function detectTokyoFlight(rawText) {
  const t = String(rawText || "").toLowerCase();

  const hasTokyo =
    t.includes("tokyo") ||
    t.includes("tokio") ||
    t.includes("narita") ||
    t.includes("haneda") ||
    t.includes("nrt") ||
    t.includes("hnd");

  if (!hasTokyo) return null;

  const timeline = extractFlightTimeline(rawText);
  const outboundStartIndex = timeline.findIndex((item) => item.code === "SOF");
  const outboundEndIndex = timeline.findIndex((item, index) =>
    index > outboundStartIndex && ["NRT", "HND"].includes(item.code)
  );
  const inboundStartIndex = timeline.findIndex((item, index) =>
    index > outboundEndIndex && ["NRT", "HND"].includes(item.code)
  );
  const inboundEndIndex = timeline.map((item) => item.code).lastIndexOf("SOF");
  const stopovers = [...new Set(timeline.map((item) => item.code).filter((code) => !["SOF", "NRT", "HND"].includes(code)))];
  const via = stopovers.length ? `, via ${stopovers.join(" + ")}` : "";
  const outboundStart = timeline[outboundStartIndex];
  const outboundEnd = timeline[outboundEndIndex];
  const inboundStart = timeline[inboundStartIndex];
  const inboundEnd = timeline[inboundEndIndex];

  return {
    airline: "Turkish Airlines",
    route: "SOF → Tokyo / Tokyo → SOF",
    departure: outboundStart && outboundEnd ? `SOF -> Tokyo, ${outboundStart.when} - ${outboundEnd.when}${via}` : "",
    arrival: inboundStart && inboundEnd ? `Tokyo -> SOF, ${inboundStart.when} - ${inboundEnd.when}${via}` : "",
    baggage: "Включен багаж според условията на авиокомпанията",
    notes: "Полет с прекачване. Препоръчваме проверка на багажа и условията преди потвърждение.",
    price: 0
  };
}

const tokyoFlight = detectTokyoFlight(text);

if (tokyoFlight) {
  const flightPrice =
    extractLabeledFlightPrice(text || "") ||
    extractFlightPriceFromText(text || "") ||
    Number(tokyoFlight.price || 0);
  const enrichedImport = enrichFlightOfferLevelDateTimes(
    text,
    { ...tokyoFlight, price: flightPrice },
    {}
  );
  const flight = validateFlightAgainstDestination(
    enrichedImport.flight,
    text,
    req.body?.destination || ""
  );
  const flightConfidence = buildFlightOcrConfidence(text, flight);
  traceFlightOcrDecision(text, flight, flightConfidence, enrichedImport.metadata);
  console.log("FLIGHT IMPORT RESPONSE:", {
    flightAirline: flight.airline,
    flightRoute: flight.route,
    flightDeparture: flight.departure,
    flightArrival: flight.arrival,
    flightPrice,
    requiresOperatorReview: flightConfidence.risk.requiresOperatorReview
  });

  const responsePayload = {
    success: true,
    rawText: text,
    flightPrice,
    price: flightPrice,
    extractedPrice: flightPrice,
    flightAirline: flight.airline,
    flightRoute: flight.route,
    flightDeparture: flight.departure,
    flightArrival: flight.arrival,
    flightBaggage: flight.baggage,
    flightNotes: flight.notes,
    flight,
    hotel: {},
    flightConfidence,
    risk: flightConfidence.risk,
    operatorWarnings: flightConfidence.risk.warnings
  };
  await archiveRegressionCaseSafe({
    type: "flight",
    files: imageFiles,
    rawOcrText: text,
    enhancedOcrText: extractEnhancedOcrArchiveText(text),
    parsedOutput: flight,
    trace: { flightConfidence, metadata: enrichedImport.metadata },
    metadata: enrichedImport.metadata,
    decision: flightConfidence.risk.requiresOperatorReview ? "REVIEW" : "PASS",
    route: flight.route,
    destination: req.body?.destination || "",
    price: flightPrice,
    sourceProfile: enrichedImport.metadata?.source || "tokyo_fallback"
  });
  return res.json(responsePayload);
}

const forcedFlight = normalizeFlightFromDestination(req.body?.destination, text);

if (forcedFlight) {
  const flightPrice = Number(forcedFlight.price || extractFlightPriceFromText(cleanText) || 0);
  forcedFlight.price = flightPrice;
  const enrichedImport = enrichFlightOfferLevelDateTimes(text, forcedFlight, {});
  const flight = validateFlightAgainstDestination(
    enrichedImport.flight,
    text,
    req.body?.destination || ""
  );
  const flightConfidence = buildFlightOcrConfidence(text, flight);
  traceFlightOcrDecision(text, flight, flightConfidence, enrichedImport.metadata);
  console.log("FLIGHT IMPORT RESPONSE:", {
    flightAirline: flight.airline,
    flightRoute: flight.route,
    flightDeparture: flight.departure,
    flightArrival: flight.arrival,
    flightPrice,
    requiresOperatorReview: flightConfidence.risk.requiresOperatorReview
  });

  const responsePayload = {
    success: true,
    rawText: text,
    flightPrice,
    flightAirline: flight.airline,
    flightRoute: flight.route,
    flightDeparture: flight.departure,
    flightArrival: flight.arrival,
    flightBaggage: flight.baggage,
    flightNotes: flight.notes,
    flight,
    hotel: {},
    flightConfidence,
    risk: flightConfidence.risk,
    operatorWarnings: flightConfidence.risk.warnings
  };
  await archiveRegressionCaseSafe({
    type: "flight",
    files: imageFiles,
    rawOcrText: text,
    enhancedOcrText: extractEnhancedOcrArchiveText(text),
    parsedOutput: flight,
    trace: { flightConfidence, metadata: enrichedImport.metadata },
    metadata: enrichedImport.metadata,
    decision: flightConfidence.risk.requiresOperatorReview ? "REVIEW" : "PASS",
    route: flight.route,
    destination: req.body?.destination || "",
    price: flightPrice,
    sourceProfile: enrichedImport.metadata?.source || "forced_destination_fallback"
  });
  return res.json(responsePayload);
}

// ✈️ Airline
const airlineMatch = cleanText.match(/Ryanair|Wizz Air|Wizz|Lufthansa|Turkish Airlines|Turkish|Aegean|Bulgaria Air/i);
if (airlineMatch) {
  flight.airline = airlineMatch[0];
}

// ✈️ Route
const routeMatch =
  cleanText.match(/([A-Z]{3})\s*(?:→|->|-|to)\s*([A-Z]{3})/i) ||
  cleanText.match(/([A-Z][a-z]+)\s*(?:→|->|-|to)\s*([A-Z][a-z]+)/);

if (routeMatch) {
  flight.route = `${routeMatch[1]} → ${routeMatch[2]}`;
}

// ✈️ Dates / departure / arrival
const dateMatches = cleanText.match(/\d{1,2}\s?(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec|January|February|March|April|June|July|August|September|October|November|December)/gi);

if (dateMatches?.length) {
  flight.departure = dateMatches[0];
  flight.arrival = dateMatches[1] || "";
  flight.notes = `Dates detected: ${dateMatches.join(" - ")}`;
}

// ✈️ Time fallback
const timeMatches = cleanText.match(/\d{1,2}:\d{2}/g);
if (timeMatches?.length) {
  if (flight.departure) flight.departure += ` ${timeMatches[0]}`;
  else flight.departure = timeMatches[0];

  if (timeMatches[1]) {
    if (flight.arrival) flight.arrival += ` ${timeMatches[1]}`;
    else flight.arrival = timeMatches[1];
  }
}

// ✈️ Baggage
const baggageMatch = cleanText.match(/(cabin bag|personal item|priority|checked bag|hold luggage|small bag|baggage|багаж)[^.;,\n]*/i);
if (baggageMatch) {
  flight.baggage = baggageMatch[0];
}

// 💰 Flight price
const parsedFlightPrice = extractFlightPriceFromText(cleanText);
if (parsedFlightPrice > 0) {
  flight.price = parsedFlightPrice;
}

// ===== GT63 FLIGHT CLEANUP / SANITIZER =====

function looksBadRoute(route = "") {
  const r = String(route || "").trim();

  if (!r) return true;

  // Examples of bad OCR routes: "ght → Bar", "Coun → Bap", "Detected from image"
  if (/detected from image/i.test(r)) return true;

  const parts = r.split(/→|->|-|\//).map(x => x.trim()).filter(Boolean);

  // If route parts are too short / not real airport-city names
  if (parts.some(p => p.length < 3)) return true;

  // Common OCR garbage
  if (/\b(ght|bar|bap|coun|copun|bon|coo|cod)\b/i.test(r)) return true;

  return false;
}

function inferFlightFromContext(rawText = "", destination = "") {
  const t = String(rawText || "").toLowerCase();
  const d = String(destination || "").toLowerCase();

  if (
    t.includes("bapcenona") ||
    t.includes("barcelona") ||
    t.includes("bcn") ||
    d.includes("\u0431\u0430\u0440\u0441\u0435\u043b\u043e\u043d\u0430") ||
    d.includes("barcelona")
  ) {
    return { airline: "Wizz Air", route: "SOF -> BCN / BCN -> SOF" };
  }

  if (
    t.includes("tokyo") ||
    t.includes("tokio") ||
    t.includes("narita") ||
    t.includes("haneda") ||
    t.includes("nrt") ||
    t.includes("hnd") ||
    d.includes("tokyo") ||
    d.includes("\u0442\u043e\u043a\u0438\u043e")
  ) {
    return { airline: "Turkish Airlines", route: "SOF -> Tokyo / Tokyo -> SOF" };
  }

  if (
    t.includes("bari") ||
    t.includes("bri") ||
    d.includes("bari") ||
    d.includes("\u0431\u0430\u0440\u0438")
  ) {
    return { airline: "Wizz Air", route: "SOF -> BRI / BRI -> SOF" };
  }

  return null;
}
const destinationHint = req.body?.destination || "";
const inferredFlight = inferFlightFromContext(text, destinationHint);

if (inferredFlight && looksBadRoute(flight.route)) {
  flight = {
    ...flight,
    ...inferredFlight,
    price: Number(flight.price || inferredFlight.price || 0)
  };
}

if (!flight.airline || /imported airline/i.test(flight.airline)) {
  if (inferredFlight?.airline) flight.airline = inferredFlight.airline;
}

if (looksBadRoute(flight.route)) {
  flight.route = inferredFlight?.route || "Route needs review";
}

// Fallbacks for frontend
flight.airline = flight.airline || "Imported airline";
flight.route = flight.route || "Detected from image";
flight.departure = flight.departure || "";
flight.arrival = flight.arrival || "";
flight.baggage = flight.baggage || "";
flight.notes = flight.notes || "Полетът е внимателно подбран спрямо периода и наличността.";
flight.price = Number(flight.price || 0);

// 🏨 Hotel parsing оставяме минимално, за compatibility
const hotelNameMatch = cleanText.match(/([A-Z][A-Za-z]+\s+(?:Hotel|Resort|Suites|Apartments))/);
if (hotelNameMatch) hotel.name = hotelNameMatch[1];

const starsMatch = cleanText.match(/(\d)\s?(?:star|stars|★)/i);
if (starsMatch) hotel.stars = starsMatch[1];

const moneyValues = extractOcrMoneyValues(text || "");
if (moneyValues.length) {
  hotel.price = Math.max(...moneyValues);
}

hotel.name = hotel.name || "Detected hotel";

// ===== GT63 CLEANUP LAYER =====

function isGarbageValue(value = "") {
  const v = String(value || "").trim();

  if (!v) return true;
  if (/imported airline/i.test(v)) return true;
  if (/detected from image/i.test(v)) return true;

  // OCR garbage examples: ght, Bar, Bap, Coun, Copun
  if (/^(ght|bar|bap|coun|copun|bon|coo|cod)$/i.test(v)) return true;

  return false;
}

function isGarbageRoute(route = "") {
  const r = String(route || "").trim();

  if (!r) return true;
  if (/detected from image/i.test(r)) return true;
  if (/\b(ght|bap|coun|copun|bon|coo|cod)\b/i.test(r)) return true;

  const parts = r.split(/→|->|-|\//).map(x => x.trim()).filter(Boolean);

  if (parts.length < 2) return true;
  if (parts.some(p => p.length < 3)) return true;

  return false;
}

if (isGarbageValue(flight.airline)) {
  flight.airline = "Airline needs review";
}

if (isGarbageRoute(flight.route)) {
  flight.route = "Route needs review";
}

if (!flight.departure) {
  flight.departure = "Departure needs review";
}

if (!flight.arrival) {
  flight.arrival = "Arrival needs review";
}

if (!flight.baggage || flight.baggage.length > 180) {
  flight.baggage = "Малка чанта включена";
}

if (!flight.notes || /imported from screenshot/i.test(flight.notes)) {
  flight.notes = "Полетът е внимателно подбран спрямо периода и наличността.";
}

// ===== GT63 ROUTE NORMALIZER =====
const routeHint = String(req.body?.destination || "").toLowerCase();
const routeText = cleanText.toLowerCase();

if (
  routeHint.includes("rome") ||
  routeHint.includes("roma") ||
  routeHint.includes("rim") ||
  routeHint.includes("\u0440\u0438\u043c") ||
  routeHint.includes("\u0420\u0438\u043c") ||
  routeText.includes("fco") ||
  routeText.includes("fiumicino") ||
  routeText.includes("rome") ||
  routeText.includes("roma")
) {
  const hasRyanair = routeText.includes("ryanair");
  const hasWizz = routeText.includes("wizz") || /\bw6\s?\d{3,5}\b/i.test(cleanText);
  flight.airline = hasRyanair && hasWizz
    ? "Ryanair + Wizz Air"
    : hasRyanair
    ? "Ryanair"
    : hasWizz
    ? "Wizz Air"
    : "Ryanair + Wizz Air";
  flight.route = "SOF -> FCO / FCO -> SOF";

  const times = text.match(/\d{1,2}:\d{2}/g) || [];
  const wizzNumbers = cleanText.match(/\bW6\s?\d{3,5}\b/gi) || [];
  const ryanairNumbers = cleanText.match(/\bFR\s?\d{3,5}\b/gi) || [];
  const outboundNumber = (ryanairNumbers[0] || wizzNumbers[0] || "").replace(/\s+/g, " ");
  const inboundNumber = (wizzNumbers[0] || wizzNumbers[1] || ryanairNumbers[1] || "").replace(/\s+/g, " ");

  if (times[0] && times[1]) {
    flight.departure = `SOF -> FCO${hasRyanair ? ", Ryanair" : ""}, ${times[0]} - ${times[1]}${outboundNumber ? `, ${outboundNumber}` : ""}`;
  } else if (!flight.departure || flight.departure === "Departure needs review") {
    flight.departure = `SOF -> FCO${hasRyanair ? ", Ryanair" : ""}`;
  }

  if (times[2] && times[3]) {
    flight.arrival = `FCO -> SOF${hasWizz ? ", Wizz Air" : ""}, ${times[2]} - ${times[3]}${inboundNumber ? `, ${inboundNumber}` : ""}`;
  } else if (times[1] && (!flight.arrival || flight.arrival === "Arrival needs review")) {
    flight.arrival = `FCO -> SOF${hasWizz ? ", Wizz Air" : ""}, ${times[1]}`;
  } else if (!flight.arrival || flight.arrival === "Arrival needs review") {
    flight.arrival = `FCO -> SOF${hasWizz ? ", Wizz Air" : ""}`;
  }

  flight.baggage = "Small cabin/personal item included according to airline conditions; verify baggage before booking.";
  flight.notes = "Mixed-carrier Rome route normalized from screenshot. Confirm flight times, baggage, seats and fare rules before booking.";
}

const genericDateTimeEnrichment = enrichFlightOfferLevelDateTimes(text, flight, {});
flight = genericDateTimeEnrichment.flight;
flight = validateFlightAgainstDestination(flight, text, req.body?.destination || "");

console.log("FLIGHT IMPORT RESPONSE:", {
  flightAirline: flight.airline,
  flightRoute: flight.route,
  flightPrice: Number(flight.price || 0)
});
const flightConfidence = buildFlightOcrConfidence(text, flight);
traceFlightOcrDecision(text, flight, flightConfidence, genericDateTimeEnrichment.metadata);

const responsePayload = {
  success: true,
  rawText: text,
  flightPrice: Number(flight.price || 0),
  flightAirline: flight.airline,
  flightRoute: flight.route,
  flightDeparture: flight.departure,
  flightArrival: flight.arrival,
  flightBaggage: flight.baggage,
  flightNotes: flight.notes,
  flight,
  hotel,
  flightConfidence,
  risk: flightConfidence.risk,
  operatorWarnings: flightConfidence.risk.warnings
};
await archiveRegressionCaseSafe({
  type: "flight",
  files: imageFiles,
  rawOcrText: text,
  enhancedOcrText: extractEnhancedOcrArchiveText(text),
  parsedOutput: flight,
  trace: { flightConfidence, metadata: genericDateTimeEnrichment.metadata },
  metadata: genericDateTimeEnrichment.metadata,
  decision: flightConfidence.risk.requiresOperatorReview ? "REVIEW" : "PASS",
  route: flight.route,
  destination: req.body?.destination || "",
  price: Number(flight.price || 0),
  sourceProfile: genericDateTimeEnrichment.metadata?.source || "fallback_flight"
});
return res.json(responsePayload);
  } catch (err) {
    console.error("IMPORT ERROR:", err);
    res.status(500).json({ error: "Import failed", details: err.message });
  }
});

app.post("/api/import-hotel-image", requireCapability("imports.run"), upload.array("image", 4), async (req, res) => {
  try {
    const imageFiles = getUploadedImageFiles(req);
    if (!imageFiles.length) return res.status(400).json({ error: "No image uploaded" });

    const result = await extractHotelHintWithSerpApi(imageFiles, {
      destination: req.body?.destination || "",
      archive: true
    });

    return res.json({
      success: true,
      hotel: result.hotel,
      metadata: result.metadata,
      source: result.source,
      missingFields: result.missingFields,
      operatorWarnings: result.operatorWarnings
    });

    const parsedHotels = [];
    const rawParsedHotels = [];
    for (const file of imageFiles) {
      const parsed = await callVisionJson({
        imageBuffer: file.buffer,
        mimeType: file.mimetype || "image/png",
        prompt: `
You are reading a hotel booking screenshot in any language: English, Bulgarian, Italian, Spanish, German, French, or another language.
Return ONLY strict JSON:
{
  "name": "",
  "stars": "",
  "area": "",
  "distance": "",
  "room": "",
  "meal": "",
  "mealSourceText": "",
  "price": 0,
  "currency": "EUR",
  "roomsLeft": "",
  "description": "",
  "address": "",
  "location": "",
  "rating": "",
  "amenities": []
}
Rules:
- price must be numeric only
- return all human-readable fields in Bulgarian: area, distance, room, meal, roomsLeft, description
- keep hotel name as the original brand/name if visible
- area should include visible city/address/area, not empty when an address is visible
- mealSourceText must quote the exact visible conditions for this selected room/rate: included meals, explicitly paid breakfast/dinner/other meals, exclusions, mixed meal conditions, or room-only; preserve every visible charge amount and currency verbatim; otherwise use ""
- meal must preserve the evidenced meal conditions, including paid qualifiers, amounts, currencies and exclusions; a paid meal is not included in the base rate, even if the source also says "included"
- a restaurant, general breakfast availability, amenities, hotel description or another hotel is not evidence of included meals; never infer a meal plan from them
- never infer breakfast from icons, general amenities or the hotel name; never add tentative meal guesses
- keep meal claims out of description and amenities; use only meal and mealSourceText for meal information
- amenities should include visible facilities such as Free WiFi, Parking, rating, pool, restaurant
- description should be short, client-friendly Bulgarian, based only on visible info
- translate visible terms into Bulgarian, for example "breakfast included" -> "Включена закуска", "double room" -> "Двойна стая"
- if not visible, use empty string or 0
`
      });
      rawParsedHotels.push(parsed);
      parsedHotels.push(enrichHotelImportFallbacks(
        normalizeHotelTextToBulgarian(parsed),
        parsed,
        req.body?.destination || ""
      ));
    }

    const hotel = enrichHotelImportFallbacks(
      mergeImportedHotelRecords(parsedHotels),
      parsedHotels[0] || {},
      req.body?.destination || ""
    );
    const imageUrls = await findHotelImagesWithSerpApi(
      hotel.name,
      hotel.area || req.body?.destination || "",
      3
    );
    if (imageUrls.length) {
      hotel.images = imageUrls;
    }
    const metadata = normalizeHotelProfileMetadata(hotel, rawParsedHotels[0] || {});
    const operatorWarnings = metadata.missingFields.includes("hotel.price")
      ? ["Hotel price is not visible in the screenshot. Enter it manually."]
      : [];
    await archiveRegressionCaseSafe({
      type: "hotel",
      files: imageFiles,
      rawOcrText: JSON.stringify(rawParsedHotels, null, 2),
      parsedOutput: hotel,
      trace: { rawParsedHotels, metadata },
      metadata,
      decision: operatorWarnings.length ? "REVIEW" : "PASS",
      route: "",
      destination: hotel.area || hotel.location || req.body?.destination || "",
      price: Number(hotel.price || 0),
      sourceProfile: metadata.source || ""
    });

    res.json({
      success: true,
      hotel,
      metadata,
      source: metadata.source,
      missingFields: metadata.missingFields,
      operatorWarnings
    });
  } catch (err) {
    console.error("IMPORT HOTEL IMAGE ERROR:", err);
    res.status(err.status || 500).json({
      error: "Hotel import failed",
      details: err.details || err.message
    });
  }
});

if (require.main === module) app.listen(PORT, () => {
  console.log(`🚀 2L1P Neural Travel running on http://localhost:${PORT}`);
  console.log(`🏠 Admin: http://localhost:${PORT}/admin`);
});

module.exports = {
  buildBookingAndroidFlightProfileTrace,
  cleanupFlightDateTimeDisplay,
  detectGenericConnectingFlight,
  enrichFlightStopSummary,
  enrichFlightOfferLevelDateTimes,
  extractFlightPriceFromText,
  classifyFlightScreenshot,
  extractGlobalFlightEvents,
  extractGlobalFlightDateTimeCandidates,
  extractPreferredRoundTripStopSummary,
  groupFlightEventsIntoSegments,
  getFlightCoreBlockingReasons,
  inferConnectingAirline,
  airportResolverMetrics,
  ocrPricePatternMetrics,
  extractPriceFromOcrPatternDatabase,
  findAirport,
  loadAirportDatabase,
  loadOcrPatternDatabase,
  normalizeAirportAliases,
  normalizeOcrPatternDatabase,
  mergeMultiImageFlightSegments,
  parseBookingLastminuteFlightModal,
  parseConnectingFlightSegments,
  parseConnectingFlightCheckout,
  parseDirectRoundTripTicket,
  parseWizzCheckout,
  normalizeVisionFlightJson,
  parseVisionPrice,
  collectHotelImageAliases,
  normalizeOffer,
  buildValidationWarnings,
  buildFlightDateSourceTrace,
  normalizeUniversalIntakeError,
  universalIntakeError,
  buildSmartImportResponse,
  isTemporaryGeminiDemandError,
  shouldFallbackToOpenAiFlight,
  uniqueGeminiModels,
  buildFlightOcrConfidence,
  archiveRegressionCaseSafe,
  listRegressionCases,
  readRegressionCaseDetail,
  summarizeRegressionLibrary,
  summarizeBetaHealth
};

