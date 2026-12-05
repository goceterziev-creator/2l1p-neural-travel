let editingOfferId = null;
let editingOfferVersion = null;
let offerEditPricing = null;
let offerEditSnapshot = null;
const hotelPersistenceUI = { busy: false, pending: null, reloadRequired: false, snapshot: null };
let allOffers = [];
let currentUser = null;
let currentAgency = null;
let offerViewMode = "list";
let allActivities = [];
let activeClientKey = "";
let activeWorkspaceOfferId = "";
let workspaceReturnClientKey = "";
let activeWorkspaceTab = "overview";
let commandPaletteOpen = false;
let commandPaletteQuery = "";
let commandPaletteActiveIndex = 0;
let operationalCommandFilter = "all";
let createSurfaceOpen = false;
let opsPanelState = {};
let currentCapabilities = [];
let regressionCaseCache = [];
let latestUniversalTravelIntake = null;
let latestUniversalTravelObjectUrls = [];
let appliedSmartImportIntakeId = "";
const NAV_STATE_KEY = "gt63_navigation_state_v1";
const WORKSPACE_LAZY_FLAGS = {
  activity: "lazy",
  assets: "lazy",
  qa: "lazy",
  pricing: "local",
  overview: "instant"
};

let flights = [];
let hotels = [];

function flightIdentityKey(flight = {}) {
  const normalized = normalizeFlightFields(flight);
  return [
    normalized.route,
    normalized.departure,
    normalized.arrival,
    Number(normalized.price || 0).toFixed(2)
  ]
    .map((value) => String(value || "").replace(/\s+/g, " ").trim().toLowerCase())
    .join("|");
}

function roundTripRouteKey(flight = {}) {
  const route = String(normalizeFlightFields(flight).route || "")
    .replace(/[→]/g, "->")
    .replace(/\s+/g, "")
    .toUpperCase();
  return route.includes("/") ? route : "";
}

async function addFlight(flight = {}) {
  const reviewed = await reviewFlightDateConsistencyUI(flight);
  if (!reviewed) return false;
  const cleanFlight = normalizeFlightFields(reviewed);
  const nextFlight = {
    airline: cleanFlight.airline || "",
    route: cleanFlight.route || "",
    departure: cleanFlight.departure || "",
    arrival: cleanFlight.arrival || "",
    baggage: cleanFlight.baggage || "",
    notes: cleanFlight.notes || "",
    price: Number(cleanFlight.price || 0),
    ...(cleanFlight.importSelection ? { importSelection: cleanFlight.importSelection } : {}),
    ...(cleanFlight.importedFlightPrice ? { importedFlightPrice: cleanFlight.importedFlightPrice } : {}),
    outboundSegments: Array.isArray(cleanFlight.outboundSegments) ? cleanFlight.outboundSegments : [],
    inboundSegments: Array.isArray(cleanFlight.inboundSegments) ? cleanFlight.inboundSegments : [],
    stopoverAirports: Array.isArray(cleanFlight.stopoverAirports) ? cleanFlight.stopoverAirports : [],
    transferTimes: Array.isArray(cleanFlight.transferTimes) ? cleanFlight.transferTimes : [],
    displayBg: cleanFlight.displayBg && typeof cleanFlight.displayBg === "object" ? cleanFlight.displayBg : null
  };
  const nextRoundTripRoute = roundTripRouteKey(nextFlight);
  const existingIndex = flights.findIndex((item) =>
    flightIdentityKey(item) === flightIdentityKey(nextFlight) ||
    (nextRoundTripRoute && roundTripRouteKey(item) === nextRoundTripRoute)
  );
  if (existingIndex >= 0) {
    flights[existingIndex] = nextFlight;
  } else {
    flights.push(nextFlight);
  }

  renderFlightCards();
  updateAutoPrice();
}

function addHotel(hotel = {}) {
  hotels.push({
    occupancy: globalThis.AYAHotelOccupancy.normalize({ ...hotel.occupancy, confirmed: false }),
    name: hotel.name || "",
    stars: hotel.stars || "",
    area: hotel.area || "",
    distance: hotel.distance || "",
    room: hotel.room || "",
    meal: hotel.meal || "",
    mealSourceText: hotel.mealSourceText,
    price: Number(hotel.price || 0),
    currency: hotel.currency || "EUR",
    sourcePrice: hotel.sourcePrice,
    sourceCurrency: hotel.sourceCurrency,
    exchangeRate: hotel.exchangeRate,
    exchangeRateDate: hotel.exchangeRateDate,
    exchangeRateSource: hotel.exchangeRateSource,
    roomsLeft: hotel.roomsLeft || "",
    description: hotel.description || "",
    images: uniqueHotelImages(collectHotelImageAliases(hotel)),
    selected: hotels.length === 0
  });

  renderHotelCards();
  updateAutoPrice();
}

function readNavigationState() {
  try {
    return JSON.parse(localStorage.getItem(NAV_STATE_KEY) || "{}") || {};
  } catch (error) {
    console.warn("Navigation state read failed:", error);
    return {};
  }
}

function writeNavigationState(partial = {}) {
  try {
    const current = readNavigationState();
    localStorage.setItem(NAV_STATE_KEY, JSON.stringify({
      ...current,
      ...partial,
      updatedAt: new Date().toISOString()
    }));
  } catch (error) {
    console.warn("Navigation state write failed:", error);
  }
}

function persistNavigationState() {
  writeNavigationState({
    offerViewMode,
    activeClientKey,
    activeWorkspaceOfferId,
    workspaceReturnClientKey,
    activeWorkspaceTab,
    operationalCommandFilter,
    opsPanelState,
    filters: {
      search: $("offerSearch")?.value || "",
      owner: $("offerOwnerFilter")?.value || "agency",
      status: $("offerStatusFilter")?.value || "all"
    }
  });
}

async function fetchJson(url, options = {}, observeStatus) {
  const res = await fetch(url, options);
  try { observeStatus?.(res.status); } catch { /* Optional observation. */ }

  let data = null;
  const contentType = res.headers.get("content-type") || "";

  if (contentType.includes("application/json")) {
    data = await res.json();
  } else {
    data = await res.text();
  }

  if (!res.ok) {
    if (res.status === 401) {
      window.location.href = "/login";
      return;
    }

    const message =
      data?.details?.error?.message ||
      data?.details?.message ||
      data?.error ||
      data?.message ||
      `HTTP ${res.status}`;

    const error = new Error(message);
    error.status = res.status;
    if (data && typeof data === "object") {
      error.stage = data.stage || "";
      error.reason = data.reason || "";
      error.details = data.details || "";
      error.requestId = data.requestId || "";
      error.response = data;
    }
    throw error;
  }

  return data;
}

async function loadCurrentUser() {
  try {
    const data = await fetchJson("/api/auth/me");
    const user = data.user || {};
    currentUser = user;
    currentCapabilities = Array.isArray(user.capabilities) ? user.capabilities : [];
    document.body.dataset.role = user.role || "viewer";
    document.body.dataset.agency = user.agencyId || "";
    renderCapabilityReflection();
  } catch (error) {
    console.error("User load error:", error);
  }
}

async function loadAgencyContext() {
  try {
    if (!hasCapability("agency.view")) {
      currentAgency = null;
      renderCapabilityReflection();
      return;
    }
    const data = await fetchJson("/api/agency");
    currentAgency = data.agency || null;
    renderCapabilityReflection();
  } catch (error) {
    console.warn("Agency context unavailable:", error);
    currentAgency = null;
    renderCapabilityReflection();
  }
}

function hasCapability(capability = "") {
  return currentCapabilities.includes(capability);
}

function capabilityAttrs(capability = "", label = "Action unavailable for your role") {
  return `data-capability="${escapeHtml(capability)}" data-capability-label="${escapeHtml(label)}"`;
}

function setCapabilityState(element, capability = "", label = "Not allowed") {
  if (!element) return;
  const allowed = hasCapability(capability);
  element.disabled = !allowed;
  element.classList.toggle("capability-disabled", !allowed);
  element.title = allowed ? "" : label;
  element.setAttribute("aria-disabled", allowed ? "false" : "true");
}

function reflectCapabilities(root = document) {
  root.querySelectorAll("[data-capability]").forEach((element) => {
    setCapabilityState(
      element,
      element.dataset.capability,
      element.dataset.capabilityLabel || "Action unavailable for your role"
    );
  });
}

function roleLabel() {
  return String(currentUser?.role || "viewer").toUpperCase();
}

function agencyLabel() {
  return currentAgency?.name || currentUser?.agencyName || currentUser?.agencyId || "Scoped agency";
}

function renderTenantIdentity() {
  return `
    <div class="tenant-strip">
      <span>Agency</span>
      <strong>${escapeHtml(agencyLabel())}</strong>
      <span>${escapeHtml(roleLabel())}</span>
      <span>${currentCapabilities.length} caps</span>
    </div>
  `;
}

function renderCapabilitySummary() {
  const groups = [
    { label: "Offers", caps: ["offers.view", "offers.create", "offers.update"] },
    { label: "Clients", caps: ["clients.view"] },
    { label: "Activity", caps: ["activities.view"] },
    { label: "Imports", caps: ["imports.run"] },
    { label: "Users", caps: ["users.manage"] }
  ];

  return `
    <div class="capability-strip">
      ${groups.map((group) => {
        const allowed = group.caps.some((capability) => hasCapability(capability));
        return `<span class="${allowed ? "allowed" : "blocked"}">${escapeHtml(group.label)}</span>`;
      }).join("")}
    </div>
  `;
}

function renderCapabilityNotice() {
  if (hasCapability("offers.create")) {
    return "";
  }
  return `<div class="note capability-note">Read-only access: your role can review scoped operational data, but cannot create or update offers.</div>`;
}

function renderCapabilityReflection(root = document) {
  if ($("currentUser")) {
    $("currentUser").textContent = `${currentUser?.name || currentUser?.email || "User"} · ${roleLabel()}`;
  }
  if ($("tenantIdentity")) $("tenantIdentity").innerHTML = renderTenantIdentity();
  if ($("capabilitySummary")) $("capabilitySummary").innerHTML = renderCapabilitySummary();
  if ($("capabilityNotice")) $("capabilityNotice").innerHTML = renderCapabilityNotice();
  reflectCapabilities(root);
}

async function logout() {
  try {
    await fetchJson("/api/auth/logout", { method: "POST" });
  } finally {
    window.location.href = "/login";
  }
}

function $(id) {
  return document.getElementById(id);
}

function num(id) {
  return Number($(id)?.value || 0);
}

function formatPrice(value, currency = "EUR") {
  return `${Number(value || 0).toFixed(2)} ${currency}`;
}

function escapeHtml(value = "") {
  return String(value || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function getOfferWarnings(offer = {}) {
  const warnings = Array.isArray(offer.validationWarnings) ? offer.validationWarnings.filter(Boolean) : [];
  const occupancyWarning = globalThis.AYAHotelOccupancy.warning(offer);
  if (occupancyWarning) warnings.push(occupancyWarning);
  for (const issue of globalThis.AYAHotelOccupancy.insufficient(offer)) {
    if (issue.warning !== occupancyWarning) warnings.push(`[WARNING] ${issue.hotelId}: ${issue.warning}`);
  }
  const hotels = Array.isArray(offer.hotels) && offer.hotels.length
    ? offer.hotels
    : (Array.isArray(offer.hotelOptions) ? offer.hotelOptions : []);
  if (!String(offer.guests || "").trim()) warnings.push("[WARNING] Липсва потвърден брой пътуващи.");
  if (!String(offer.travelDates || "").trim()) warnings.push("[WARNING] Липсват потвърдени дати на пътуването.");
  const childPattern = /(?:\d+\s*(?:деца|children|kids)|(?:две|три|четири|пет)\s+деца|едно\s+дете)/i;
  const selectedHotelSource = globalThis.AYAHotelOccupancy.selected(offer) || {};
  const guestsIncludeChildren = globalThis.AYAHotelOccupancy.normalize(selectedHotelSource.occupancy).children > 0;
  if (!guestsIncludeChildren && childPattern.test(String(selectedHotelSource.room || "") + " " + String(selectedHotelSource.description || ""))) {
    warnings.push("[WARNING] Хотелският източник посочва деца, но те липсват в хотелската заетост.");
  }
  if (hotels.some((hotel) => !String(hotel?.meal || hotel?.board || "").trim())) {
    warnings.push("[WARNING] Не е потвърдено изхранването за поне един хотел.");
  }
  if (hotels.some((hotel) => ![
    ...(Array.isArray(hotel?.images) ? hotel.images : []),
    ...(Array.isArray(hotel?.imageUrls) ? hotel.imageUrls : []),
    hotel?.heroImage, hotel?.image, hotel?.imageUrl, hotel?.photo, hotel?.thumbnail
  ].some((value) => /^https?:\/\//i.test(String(value || "").trim())))) {
    warnings.push("[WARNING] Поне един хотел няма запазени адреси на снимки; проверете PDF.");
  }
  return [...new Set(warnings)];
}

function warningSeverity(warning = "") {
  const text = String(warning || "").trim().toLowerCase();
  if (text.startsWith("[critical]") || text.includes("0 eur") || text.includes("0.00 eur")) return "critical";
  if (text.startsWith("[info]")) return "info";
  return "warning";
}

function displayWarning(warning = "") {
  return String(warning || "").replace(/^\[(INFO|WARNING|CRITICAL)\]\s*/i, "");
}

function classifyWarning(warning = "") {
  const text = String(warning || "").toLowerCase();
  const severity = warningSeverity(warning);
  if (severity === "critical") return "critical";
  if (severity === "info") return "info";
  if (/date|дат|период|нощув/.test(text)) return "dates";
  if (/guest|adult|passenger|гост|възраст|пътни|деца|дете|заетост/.test(text)) return "guests";
  if (text.includes("availability") || text.includes("available") || text.includes("налич")) return "availability";
  if (/image|сним|изображ/.test(text)) return "images";
  if (/destination|дестинац|маршрут|локаци|район/.test(text)) return "destination";
  return "review";
}

function qaScore(offer = {}) {
  const warnings = getOfferWarnings(offer).filter((warning) => warningSeverity(warning) !== "info");
  const finalPrice = Number(offer.finalPrice || offer.price || 0);
  let score = 100;

  score -= Math.min(55, warnings.length * 18);
  if (Number(offer.flightPrice || 0) <= 0) score -= 10;
  if (Number(offer.hotelPrice || 0) <= 0) score -= 10;
  if (finalPrice <= 0) score -= 20;
  if (!offer.destination) score -= 10;
  if (!offer.travelDates) score -= 10;

  return Math.max(0, Math.min(100, score));
}

function qaTone(score, warnings = []) {
  const actionableWarnings = warnings.filter((warning) => warningSeverity(warning) !== "info");
  if (actionableWarnings.some((warning) => warningSeverity(warning) === "critical") || actionableWarnings.length >= 3 || score < 60) return "risk";
  if (actionableWarnings.length || score < 85) return "review";
  return "ready";
}

function qaBadge(offer = {}) {
  const warnings = getOfferWarnings(offer);
  const score = qaScore(offer);
  const tone = qaTone(score, warnings);
  const label = tone === "ready" ? "SAFE" : tone === "review" ? "REVIEW" : "RISK";
  return `<span class="qa-badge qa-${tone}" title="QA ${score} · ${warnings.length ? `${warnings.length} warning(s)` : "No warnings"}">${label}</span>`;
}

function warningChips(offer = {}) {
  const warnings = getOfferWarnings(offer);
  if (!warnings.length) return `<div class="warning-chips"><span class="warning-chip ok">No QA warnings</span></div>`;

  return `
    <div class="warning-chips">
      ${warnings.slice(0, 4).map((warning) => {
        const kind = classifyWarning(warning);
        return `<span class="warning-chip ${kind}" title="${escapeHtml(displayWarning(warning))}">${escapeHtml(kind)}</span>`;
      }).join("")}
      ${warnings.length > 4 ? `<span class="warning-chip more">+${warnings.length - 4}</span>` : ""}
    </div>
  `;
}

function riskSummary(offer = {}) {
  const warnings = getOfferWarnings(offer);
  const score = qaScore(offer);
  const tone = qaTone(score, warnings);
  const label = tone === "ready"
    ? "Safe automation"
    : tone === "review"
      ? "Needs review"
      : "High risk";

  return `
    <div class="risk-summary risk-${tone}">
      <span>${label}</span>
      <strong>QA ${score}</strong>
    </div>
  `;
}

function renderQaSnapshot() {
  const box = $("qaSnapshot");
  if (!box) return;

  const offers = Array.isArray(allOffers) ? allOffers : [];
  const warningOffers = offers.filter((offer) => getOfferWarnings(offer).length);
  const readyOffers = offers.filter((offer) => qaTone(qaScore(offer), getOfferWarnings(offer)) === "ready");
  const riskOffers = offers.filter((offer) => qaTone(qaScore(offer), getOfferWarnings(offer)) === "risk");
  const avgScore = offers.length
    ? Math.round(offers.reduce((sum, offer) => sum + qaScore(offer), 0) / offers.length)
    : 100;

  box.innerHTML = `
    <div class="qa-grid">
      <div class="qa-metric"><span>Avg QA</span><strong>${avgScore}%</strong></div>
      <div class="qa-metric"><span>Ready</span><strong>${readyOffers.length}</strong></div>
      <div class="qa-metric"><span>Warnings</span><strong>${warningOffers.length}</strong></div>
      <div class="qa-metric"><span>Risk</span><strong>${riskOffers.length}</strong></div>
    </div>
  `;
}

function renderAirportResolverMetrics(data = {}) {
  const box = $("airportResolverMetrics");
  if (!box) return;

  const metrics = data.metrics || {};
  const mode = data.mode || "SHADOW";
  const lookups = Number(metrics.totalAirportLookups || 0);
  const matches = Number(metrics.airportResolverMatches || 0);
  const mismatches = Number(metrics.airportResolverMismatches || 0);
  const fallbacks = Number(metrics.airportResolverFallbacks || 0);
  const tone = mismatches > 0 ? "review" : "ready";
  const label = mismatches > 0 ? "Shadow mismatch warning" : "Shadow OK";
  const recentMismatches = Array.isArray(data.recentMismatches) ? data.recentMismatches : [];
  const seedMissingRuntimeCodes = Array.isArray(data.seedMissingRuntimeCodes) ? data.seedMissingRuntimeCodes : [];
  const mismatchRows = recentMismatches.length
    ? recentMismatches.map((item) => `
      <div class="qa-metric">
        <span>lookup: ${escapeHtml(item.lookupText || "Unknown lookup")}</span>
        <strong>hardcoded: ${escapeHtml(item.hardcoded || "missing")}</strong>
        <small>json: ${escapeHtml(item.json || "missing")} · ${escapeHtml(item.time || "")}</small>
      </div>
    `).join("")
    : `<div class="muted">No airport shadow mismatches captured.</div>`;
  const seedGapRows = seedMissingRuntimeCodes.length
    ? seedMissingRuntimeCodes.map((code) => `
      <div class="qa-metric">
        <span>Seed airport missing from runtime config</span>
        <strong>${escapeHtml(code)}</strong>
        <small>Runtime config was not overwritten.</small>
      </div>
    `).join("")
    : `<div class="muted">Runtime config contains all seed airport codes.</div>`;

  box.innerHTML = `
    <div class="risk-summary risk-${tone}">
      <span>${escapeHtml(label)}</span>
      <strong>${escapeHtml(mode)}</strong>
    </div>
    <div class="qa-grid">
      <div class="qa-metric"><span>Lookups</span><strong>${lookups}</strong></div>
      <div class="qa-metric"><span>Matches</span><strong>${matches}</strong></div>
      <div class="qa-metric"><span>Mismatches</span><strong>${mismatches}</strong></div>
      <div class="qa-metric"><span>Fallbacks</span><strong>${fallbacks}</strong></div>
    </div>
    <h4>Last mismatches</h4>
    <div class="qa-grid">${mismatchRows}</div>
    <h4>Seed/runtime config note</h4>
    <div class="qa-grid">${seedGapRows}</div>
  `;
}

async function loadAirportResolverMetrics() {
  try {
    const data = await fetchJson("/api/admin/airport-resolver-metrics");
    renderAirportResolverMetrics(data);
  } catch (error) {
    console.error("Airport resolver metrics error:", error);
    renderAirportResolverMetrics({
      mode: "SHADOW",
      metrics: {
        totalAirportLookups: 0,
        airportResolverMatches: 0,
        airportResolverMismatches: 0,
        airportResolverFallbacks: 0
      },
      recentMismatches: [],
      seedMissingRuntimeCodes: []
    });
  }
}

function renderRegressionLibraryMetrics(data = {}) {
  const box = $("regressionLibraryMetrics");
  if (!box) return;

  const flightCases = Number(data.flightCases || 0);
  const hotelCases = Number(data.hotelCases || 0);
  const lastArchived = data.lastArchivedCase || null;
  const lastError = data.lastArchiveError || null;
  const tone = lastError ? "review" : "ready";
  const label = lastError ? "Archive warning" : "Archive OK";

  box.innerHTML = `
    <div class="risk-summary risk-${tone}">
      <span>${escapeHtml(label)}</span>
      <strong>${escapeHtml(lastError ? "CHECK" : "PASSIVE")}</strong>
    </div>
    <div class="qa-grid">
      <div class="qa-metric"><span>Flight cases</span><strong>${flightCases}</strong></div>
      <div class="qa-metric"><span>Hotel cases</span><strong>${hotelCases}</strong></div>
      <div class="qa-metric"><span>Last archived</span><strong>${escapeHtml(lastArchived?.decision || "-")}</strong><small>${escapeHtml(lastArchived?.path || "")}</small></div>
      <div class="qa-metric"><span>Last error</span><strong>${escapeHtml(lastError?.message || "-")}</strong><small>${escapeHtml(lastError?.time || "")}</small></div>
    </div>
    <div class="toolbar compact-toolbar">
      <button type="button" class="ghost" id="openLatestRegressionCase">Open latest case</button>
    </div>
    <h4>Latest regression cases</h4>
    <div id="regressionCaseList"><div class="muted">Loading cases...</div></div>
    <div id="regressionCaseInspector"></div>
  `;
}

function prettyJson(value) {
  try {
    return JSON.stringify(value || {}, null, 2);
  } catch {
    return String(value || "");
  }
}

function renderRegressionCaseList(cases = []) {
  const box = $("regressionCaseList");
  if (!box) return;
  regressionCaseCache = Array.isArray(cases) ? cases : [];

  if (!regressionCaseCache.length) {
    box.innerHTML = `<div class="muted">No regression cases archived yet.</div>`;
    return;
  }

  box.innerHTML = `
    <div class="qa-grid">
      ${regressionCaseCache.map((item) => `
        <div class="qa-metric">
          <span>${escapeHtml(item.route || "-")}</span>
          <strong>${escapeHtml(item.decision || "-")} · ${escapeHtml(item.type || "-")}</strong>
          <small>${escapeHtml(item.airline || "-")} · ${escapeHtml((item.reviewReasons || [])[0] || "No review reason")} · ${escapeHtml(item.timestamp || "")}</small>
          <button type="button" class="ghost regression-open-case" data-case-id="${escapeHtml(item.id || "")}">Open</button>
        </div>
      `).join("")}
    </div>
  `;

  $("openLatestRegressionCase")?.addEventListener("click", () => {
    const latest = regressionCaseCache[0];
    if (latest?.id) openRegressionCase(latest.id);
  });
  box.querySelectorAll(".regression-open-case").forEach((button) => {
    button.addEventListener("click", () => openRegressionCase(button.dataset.caseId || ""));
  });
}

function renderRegressionCaseInspector(data = null, error = "") {
  const box = $("regressionCaseInspector");
  if (!box) return;

  if (error) {
    box.innerHTML = `<div class="note risk-note">${escapeHtml(error)}</div>`;
    return;
  }

  if (!data) {
    box.innerHTML = "";
    return;
  }

  const files = Array.isArray(data.files) ? data.files : [];
  box.innerHTML = `
    <h4>Case inspector</h4>
    <div class="qa-grid">
      <div class="qa-metric"><span>Case</span><strong>${escapeHtml(data.id || "-")}</strong><small>${escapeHtml(data.path || "")}</small></div>
      <div class="qa-metric"><span>Decision</span><strong>${escapeHtml(data.decision || "-")}</strong><small>${escapeHtml(data.timestamp || "")}</small></div>
      <div class="qa-metric"><span>Route</span><strong>${escapeHtml(data.route || "-")}</strong><small>${escapeHtml(data.airline || "-")}</small></div>
      <div class="qa-metric"><span>Files</span><strong>${files.length}</strong><small>${escapeHtml(files.join(", "))}</small></div>
    </div>
    <h4>Metadata</h4>
    <pre class="debug-pre">${escapeHtml(prettyJson(data.metadata))}</pre>
    <h4>Parsed Output</h4>
    <pre class="debug-pre">${escapeHtml(prettyJson(data.parsedOutput))}</pre>
    <h4>Trace</h4>
    <pre class="debug-pre">${escapeHtml(prettyJson(data.trace))}</pre>
    <h4>Raw OCR</h4>
    <pre class="debug-pre">${escapeHtml(data.rawOcr || "")}</pre>
    <h4>Enhanced OCR</h4>
    <pre class="debug-pre">${escapeHtml(data.enhancedOcr || "")}</pre>
  `;
}

async function loadRegressionCases() {
  try {
    const data = await fetchJson("/api/admin/regression-cases?limit=20");
    renderRegressionCaseList(data.cases || []);
  } catch (error) {
    console.error("Regression cases error:", error);
    renderRegressionCaseList([]);
    renderRegressionCaseInspector(null, "Regression cases unavailable.");
  }
}

async function openRegressionCase(caseId = "") {
  if (!caseId) return;
  renderRegressionCaseInspector({ id: caseId, decision: "Loading..." });
  try {
    const data = await fetchJson(`/api/admin/regression-cases/${encodeURIComponent(caseId)}`);
    renderRegressionCaseInspector(data);
  } catch (error) {
    console.error("Regression case detail error:", error);
    renderRegressionCaseInspector(null, error.message || "Regression case unavailable.");
  }
}

async function loadRegressionLibraryMetrics() {
  try {
    const data = await fetchJson("/api/admin/regression-library-metrics");
    renderRegressionLibraryMetrics(data);
    await loadRegressionCases();
  } catch (error) {
    console.error("Regression library metrics error:", error);
    renderRegressionLibraryMetrics({
      flightCases: 0,
      hotelCases: 0,
      lastArchivedCase: null,
      lastArchiveError: { message: "Metrics unavailable", time: "" }
    });
    renderRegressionCaseList([]);
  }
}

function renderBetaHealthMetrics(data = {}) {
  const box = $("betaHealthMetrics");
  if (!box) return;

  const totalImports = Number(data.totalImports || 0);
  const passImports = Number(data.passImports || 0);
  const reviewImports = Number(data.reviewImports || 0);
  const rejectImports = Number(data.rejectImports || 0);
  const reviewRate = Number(data.reviewRate || 0);
  const tone = reviewRate > 30 ? "risk" : reviewRate >= 15 ? "review" : "ready";
  const label = tone === "ready" ? "Beta healthy" : tone === "review" ? "Review load rising" : "High review load";
  const topReasons = Array.isArray(data.topReviewReasons) ? data.topReviewReasons : [];
  const reasonGroups = Array.isArray(data.reviewReasonGroups) ? data.reviewReasonGroups : [];
  const topRoutes = Array.isArray(data.topAffectedRoutes) ? data.topAffectedRoutes : [];
  const recentCases = Array.isArray(data.recentReviewCases) ? data.recentReviewCases : [];
  const regression = data.regressionSummary || {};

  const reasonRows = topReasons.length
    ? topReasons.map((item, index) => `
      <div class="qa-metric">
        <span>${index + 1}. ${escapeHtml(item.reason || "Review")}</span>
        <strong>${Number(item.count || 0)}</strong>
      </div>
    `).join("")
    : `<div class="muted">No review reasons captured yet.</div>`;

  const groupRows = reasonGroups.length
    ? reasonGroups.map((item) => `
      <div class="qa-metric">
        <span>${escapeHtml(item.category || "OTHER")}</span>
        <strong>${Number(item.count || 0)}</strong>
        <small>${Number(item.reviewShare || 0).toFixed(1)}% of review cases</small>
      </div>
    `).join("")
    : `<div class="muted">No review groups captured yet.</div>`;

  const routeRows = topRoutes.length
    ? topRoutes.map((item) => {
      const reasonGroups = Array.isArray(item.reasonGroups) ? item.reasonGroups : [];
      const topReasons = Array.isArray(item.topReasons) ? item.topReasons : [];
      const reasonGroupText = reasonGroups.length
        ? reasonGroups.map((group) => `${escapeHtml(group.category || "OTHER")} ${Number(group.count || 0)}`).join(" · ")
        : "No grouped reasons";
      const topReasonText = topReasons.length
        ? topReasons.map((reason) => `${escapeHtml(reason.reason || "Review")} (${Number(reason.count || 0)})`).join(" · ")
        : "";
      return `
      <div class="qa-metric">
        <span>${escapeHtml(item.route || "-")}</span>
        <strong>${Number(item.count || 0)} cases</strong>
        <small>${Number(item.reviewRate || 0).toFixed(1)}% review</small>
        <small>${reasonGroupText}</small>
        ${topReasonText ? `<small>${topReasonText}</small>` : ""}
      </div>
    `;
    }).join("")
    : `<div class="muted">No affected routes captured yet.</div>`;

  const recentRows = recentCases.length
    ? recentCases.map((item) => `
      <div class="qa-metric">
        <span>${escapeHtml(item.route || "-")}</span>
        <strong>${escapeHtml(item.airline || item.type || "-")}</strong>
        <small>${escapeHtml(item.reviewReason || "Review")} · ${escapeHtml(item.timestamp || "")}</small>
      </div>
    `).join("")
    : `<div class="muted">No recent review cases.</div>`;

  box.innerHTML = `
    <div class="risk-summary risk-${tone}">
      <span>${escapeHtml(label)}</span>
      <strong>${reviewRate.toFixed(1)}%</strong>
    </div>
    <div class="qa-grid">
      <div class="qa-metric"><span>Total imports</span><strong>${totalImports}</strong></div>
      <div class="qa-metric"><span>PASS</span><strong>${passImports}</strong></div>
      <div class="qa-metric"><span>REVIEW</span><strong>${reviewImports}</strong></div>
      <div class="qa-metric"><span>REJECT</span><strong>${rejectImports}</strong></div>
    </div>
    <h4>Top review reasons</h4>
    <div class="qa-grid">${reasonRows}</div>
    <h4>Review reason groups</h4>
    <div class="qa-grid">${groupRows}</div>
    <h4>Top affected routes</h4>
    <div class="qa-grid">${routeRows}</div>
    <h4>Recent review cases</h4>
    <div class="qa-grid">${recentRows}</div>
    <h4>Regression snapshot</h4>
    <div class="qa-grid">
      <div class="qa-metric"><span>Flight cases</span><strong>${Number(regression.flightCases || 0)}</strong></div>
      <div class="qa-metric"><span>Hotel cases</span><strong>${Number(regression.hotelCases || 0)}</strong></div>
      <div class="qa-metric"><span>Last archived</span><strong>${escapeHtml(regression.lastArchivedCase?.decision || "-")}</strong><small>${escapeHtml(regression.lastArchivedCase?.path || "")}</small></div>
    </div>
  `;
}

async function loadBetaHealthMetrics() {
  try {
    const data = await fetchJson("/api/admin/beta-health");
    renderBetaHealthMetrics(data);
  } catch (error) {
    console.error("Beta health metrics error:", error);
    renderBetaHealthMetrics({
      totalImports: 0,
      passImports: 0,
      reviewImports: 0,
      rejectImports: 0,
      reviewRate: 0,
      topReviewReasons: [],
      reviewReasonGroups: [],
      topAffectedRoutes: [],
      recentReviewCases: [],
      regressionSummary: {}
    });
  }
}

function pipelineStage(offer = {}) {
  const status = String(offer.status || "draft").toLowerCase();
  const hasWarnings = getOfferWarnings(offer).length > 0;

  if (["booked", "lost", "cancelled", "expired"].includes(status)) return "closed";
  if (status === "viewed") return "viewed";
  if (status === "sent") return "sent";
  if (hasWarnings) return "review";
  return "draft";
}

function kanbanStage(offer = {}) {
  const status = String(offer.status || "draft").toLowerCase();
  if (status === "booked") return "booked";
  if (["lost", "cancelled", "expired"].includes(status)) return "lost";
  if (status === "viewed") return "viewed";
  if (status === "sent") return "sent";
  if (getOfferWarnings(offer).length) return "review";
  return "draft";
}

function renderKanbanCard(offer = {}) {
  const id = escapeHtml(offer.id || "");
  const currency = offer.currency || "EUR";
  const warnings = getOfferWarnings(offer);
  const finalPrice = Number(offer.finalPrice || offer.price || 0);
  const warningText = warnings.length ? `${warnings.length} review item${warnings.length === 1 ? "" : "s"}` : "Clean";

  return `
    <article class="kanban-card qa-card-${qaTone(qaScore(offer), warnings)}">
      <div class="kanban-card-top">
        <strong>${escapeHtml(offer.destination || "Untitled")}</strong>
        ${qaBadge(offer)}
      </div>
      <div class="kanban-client">${escapeHtml(offer.clientName || "-")}</div>
      <div class="kanban-meta">
        <span>${escapeHtml(offer.travelDates || "-")}</span>
        <strong>${formatPrice(finalPrice, currency)}</strong>
      </div>
      <div class="kanban-warning-count">${escapeHtml(warningText)}</div>
      <div class="kanban-actions">
        <button class="primary-action" type="button" onclick="openOfferWorkspace('${id}')">Work</button>
      </div>
    </article>
  `;
}

function renderKanbanOffers(offers = []) {
  const columns = [
    { id: "draft", label: "Draft" },
    { id: "review", label: "Review" },
    { id: "sent", label: "Sent" },
    { id: "viewed", label: "Viewed" },
    { id: "booked", label: "Booked" },
    { id: "lost", label: "Lost" }
  ];
  const grouped = columns.reduce((acc, column) => ({ ...acc, [column.id]: [] }), {});
  offers.forEach((offer) => grouped[kanbanStage(offer)].push(offer));

  return `
    <div class="kanban-board">
      ${columns.map((column) => {
        const visible = grouped[column.id].slice(0, 12);
        const hidden = grouped[column.id].length - visible.length;
        return `
          <section class="kanban-column stage-${column.id}">
            <div class="kanban-head">
              <span>${column.label}</span>
              <strong>${grouped[column.id].length}</strong>
            </div>
            <div class="kanban-stack">
              ${visible.map(renderKanbanCard).join("") || `<div class="kanban-empty">No offers</div>`}
              ${hidden > 0 ? `<div class="kanban-more">+${hidden} more</div>` : ""}
            </div>
          </section>
        `;
      }).join("")}
    </div>
  `;
}

function renderPipelinePreview() {
  const box = $("pipelinePreview");
  if (!box) return;

  const stages = [
    { id: "draft", label: "Draft" },
    { id: "review", label: "Review" },
    { id: "sent", label: "Sent" },
    { id: "viewed", label: "Viewed" },
    { id: "closed", label: "Booked/Lost" }
  ];

  const counts = stages.reduce((acc, stage) => ({ ...acc, [stage.id]: 0 }), {});
  allOffers.forEach((offer) => {
    counts[pipelineStage(offer)] += 1;
  });

  const max = Math.max(1, ...Object.values(counts));

  box.innerHTML = `
    <div class="pipeline-mini">
      ${stages.map((stage) => {
        const count = counts[stage.id] || 0;
        const width = Math.max(8, Math.round((count / max) * 100));
        return `
          <div class="pipeline-row stage-${stage.id}">
            <div class="pipeline-label"><span>${stage.label}</span><strong>${count}</strong></div>
            <div class="pipeline-track"><i style="width:${width}%"></i></div>
          </div>
        `;
      }).join("")}
    </div>
  `;
}

function activityLabel(type = "") {
  const labels = {
    offer_created: "Created",
    offer_updated: "Updated",
    offer_viewed: "Viewed",
    status_changed: "Status",
    pdf_downloaded: "PDF",
    whatsapp_clicked: "WhatsApp",
    client_extraction_migrated: "Client Migration",
    activity_system_migrated: "Activity Migration",
    audit_cleanup_migrated: "Audit Cleanup",
    auth_agency_migrated: "Auth Migration",
    foundation_migrated: "Foundation"
  };
  return labels[type] || String(type || "Activity").replace(/_/g, " ");
}

function activityTone(type = "") {
  if (String(type).includes("viewed")) return "viewed";
  if (String(type).includes("status")) return "status";
  if (String(type).includes("pdf")) return "pdf";
  if (String(type).includes("whatsapp")) return "whatsapp";
  if (String(type).includes("created")) return "created";
  if (String(type).includes("migrated")) return "system";
  return "default";
}

function formatActivityTime(value = "") {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "-";
  return date.toLocaleString("bg-BG", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  });
}

function renderActivityTimeline(activities = []) {
  const box = $("activityTimeline");
  if (!box) return;

  if (!activities.length) {
    box.innerHTML = `<div class="muted">No activity yet.</div>`;
    return;
  }

  box.innerHTML = `
    <div class="activity-timeline">
      ${activities.slice(0, 8).map((activity) => {
        const type = escapeHtml(activity.type || "");
        const offerId = escapeHtml(activity.offerId || "");
        const link = offerId ? `/api/offers/view/${offerId}` : "";
        return `
          <div class="activity-row">
            <span class="activity-dot activity-${activityTone(activity.type)}"></span>
            <div class="activity-main">
              <div class="activity-top">
                <strong>${escapeHtml(activityLabel(activity.type))}</strong>
                <span>${escapeHtml(formatActivityTime(activity.timestamp || activity.createdAt))}</span>
              </div>
              <div class="activity-meta">
                <span>${type}</span>
                ${offerId ? `<a href="${link}" target="_blank">${offerId.slice(0, 14)}</a>` : ""}
              </div>
            </div>
          </div>
        `;
      }).join("")}
    </div>
  `;
}

async function loadActivities() {
  const box = $("activityTimeline");
  if (!box) return;

  try {
    const data = await fetchJson("/api/activities?limit=12");
    allActivities = Array.isArray(data.activities) ? data.activities : [];
    renderActivityTimeline(allActivities);
    if (activeClientKey) renderClientDrawer(activeClientKey);
    if (activeWorkspaceOfferId) renderOfferWorkspace(activeWorkspaceOfferId);
  } catch (error) {
    console.error("Activities error:", error);
    box.innerHTML = `<div class="muted">Error loading activity: ${escapeHtml(error.message)}</div>`;
  }
}

function splitLines(text) {
  const urls = String(text || "").match(/https?:\/\/[^\s]+?(?=https?:\/\/|$|\s)/g);

  if (urls?.length) {
    return urls.map((x) => x.trim()).filter(Boolean);
  }

  return String(text || "")
    .split("\n")
    .map((x) => x.trim())
    .filter(Boolean);
}

function isLikelyHotelImageUrl(value = "") {
  const text = String(value || "").trim();
  if (!/^https?:\/\//i.test(text)) return false;
  if (/\.(?:jpg|jpeg|png|webp|gif)(?:[?#].*)?$/i.test(text)) return true;
  return /\/images?\//i.test(text) && !/\/hotel\/[^/]+\/[^/?#]+\.html/i.test(text);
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
  const candidates = (Array.isArray(images) ? images : [])
    .map((source) => typeof source === "string" ? source.trim() : "")
    .filter((image) => image && isLikelyHotelImageUrl(image));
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

function collectHotelImageAliases(hotel = {}) {
  return [hotel.images, hotel.imageUrls, hotel.image, hotel.imageUrl,
    hotel.heroImage, hotel.photo, hotel.thumbnail, hotel.gallery].flat(Infinity);
}

function dedupeHotelOptionImages(sourceHotels = [], limit = 6) {
  return (Array.isArray(sourceHotels) ? sourceHotels : []).map((hotel) => {
    const normalized = { ...hotel, images: uniqueHotelImages(collectHotelImageAliases(hotel), limit) };
    // Canonical local state prevents an old alias from undoing an explicit edit/clear.
    for (const key of ["imageUrls", "image", "imageUrl", "heroImage", "photo", "thumbnail", "gallery"]) delete normalized[key];
    return normalized;
  });
}

function calculatePricing() {
  const flight = num("flightPrice");
  const hotel = num("hotelPrice");
  const transfer = num("transferPrice");
  const markup = num("markupPercent");
  const currency = $("currency")?.value || "EUR";

  const { commercialPrice, sumCommercialAmounts } = globalThis.GT63PresentationViewModel;
  const components = [flight, hotel, transfer];
  const base = sumCommercialAmounts(components);
  const finalInput = $("finalPrice")?.value;
  const inputs = JSON.stringify([flight, hotel, transfer, markup, currency, finalInput]);
  const final = offerEditPricing?.inputs === inputs && offerEditPricing.historicalFinal !== null
    ? offerEditPricing.historicalFinal : commercialPrice(components, markup, finalInput);
  const profit = final - base;

  if ($("basePrice")) {
    $("basePrice").value = base.toFixed(2);
  }

  if ($("pricingPreview")) {
    $("pricingPreview").innerHTML = `
      <div><strong>Base:</strong> ${formatPrice(base, currency)}</div>
      <div><strong>Final:</strong> ${formatPrice(final, currency)}</div>
      <div><strong>Profit:</strong> ${formatPrice(profit, currency)}</div>
    `;
  }

  return { base, final, profit };
}

function selectedHotel() {
  return hotels.find((hotel) => hotel.selected) || hotels[0] || {};
}

function syncLegacyFieldsFromBuilder() {
  const firstFlight = flights[0] || {};
  if (adminBaggageInputEdited("flightBaggage")) firstFlight.baggage = readAdminBaggageInput("flightBaggage", firstFlight.baggage);
  const hotel = selectedHotel();
  const flightTotal = globalThis.GT63PresentationViewModel.sumCommercialAmounts(flights.map(flight => flight.price));

  setValue("flightAirline", firstFlight.airline || "");
  setValue("flightRoute", firstFlight.route || "");
  setValue("flightDeparture", firstFlight.departure || "");
  setValue("flightArrival", firstFlight.arrival || "");
  setValue("flightBaggage", firstFlight.baggage || "");
  setValue("flightNotes", firstFlight.notes || "");
  if (!offerEditPricing || offerEditPricing.componentPrices !== JSON.stringify(flights.map(item => item.price))) {
    setValue("flightPrice", flightTotal.toFixed(2));
    if (offerEditPricing) offerEditPricing.componentPrices = JSON.stringify(flights.map(item => item.price));
  }

  setValue("hotelName", hotel.name || "");
  setValue("hotelStars", hotel.stars || "");
  setValue("hotelArea", hotel.area || "");
  setValue("hotelDistance", hotel.distance || "");
  setValue("hotelRoom", hotel.room || "");
  setValue("hotelMeal", hotel.meal || "");
  setValue("hotelRoomsLeft", hotel.roomsLeft || "");
  setValue("hotelDescription", hotel.description || "");
  setValue("hotelImages", uniqueHotelImages(collectHotelImageAliases(hotel)).join("\n"));
  if (hotels.length) setValue("hotelPrice", Number(hotel.price || 0).toFixed(2));
}

function updateAutoPrice() {
  syncLegacyFieldsFromBuilder();
  calculatePricing();
}

async function loadStats() {
  try {
    const stats = await fetchJson("/api/offers/stats/summary");

    $("statTotal").textContent = stats.totalOffers || 0;
    $("statActive").textContent = stats.activeOffers || 0;
    $("statRevenue").textContent = formatPrice(stats.revenuePotential || 0);
    $("statMargin").textContent = formatPrice(stats.marginPotential || 0);
    $("statBooked").textContent = formatPrice(stats.bookedRevenue || 0);
    $("statLost").textContent = formatPrice(stats.lostRevenue || 0);
  } catch (error) {
    console.error("Stats error:", error);
  }
}

function getOfferFlightPrice(offer) {
  if (Number(offer.flightPrice || 0) > 0) return Number(offer.flightPrice || 0);

  const flights = Array.isArray(offer.flights)
    ? offer.flights
    : Array.isArray(offer.flightOptions)
    ? offer.flightOptions
    : [];

  return flights.reduce((sum, f) => sum + Number(f.price || 0), 0);
}

function getOfferHotelPrice(offer) {
  if (Number(offer.hotelPrice || 0) > 0) return Number(offer.hotelPrice || 0);

  const hotels = Array.isArray(offer.hotels)
    ? offer.hotels
    : Array.isArray(offer.hotelOptions)
    ? offer.hotelOptions
    : [];

  return hotels.reduce((sum, h) => sum + Number(h.price || 0), 0);
}

function getOfferById(id) {
  return allOffers.find((offer) => offer.id === id);
}

function getPublicOfferUrl(id) {
  return `${window.location.origin}/offer/${id}`;
}

function getPdfOfferUrl(id) {
  const offer = getOfferById(id);
  const revision = Number(offer?.editorialRevision) || 0;
  return `${window.location.origin}/api/offers/${encodeURIComponent(id)}/pdf?revision=${revision}`;
}

function getWhatsAppText(id) {
  const offer = getOfferById(id) || {};
  if (!flightDateClientReady(offer) || offer.unresolvedNoticeCount > 0 || globalThis.AYAHotelOccupancy.insufficient(offer).length) return "";
  return `Здравейте!\nВашата оферта е готова:\n${getPublicOfferUrl(id)}`;
}

function offerTimestamp(offer = {}) {
  return Date.parse(offer.updatedAt || offer.createdAt || offer.created_at || offer.id || "") || 0;
}

function offerNeedsReview(offer = {}) {
  return getOfferWarnings(offer).length > 0 || String(offer.status || "").toLowerCase() === "review";
}

function flightDateClientReady(offer = {}) {
  return offer.flightDateSafety?.ready === true && offer.flightDateSafety.checkedOn === new Date().toISOString().slice(0, 10);
}

function offerReadyToSend(offer = {}) {
  const status = String(offer.status || "draft").toLowerCase();
  // An explicit review status still requires review; INFO alone is not a blocker.
  return status === "draft" && !(offer.unresolvedNoticeCount > 0) && flightDateClientReady(offer) && qaTone(qaScore(offer), getOfferWarnings(offer)) === "ready";
}

function syncHomeFieldsToCreateSurface() {
  const mappings = [
    ["homeClientName", "clientName"],
    ["homeDestination", "destination"],
    ["homeTravelDates", "travelDates"]
  ];
  mappings.forEach(([sourceId, targetId]) => {
    const value = $(sourceId)?.value || "";
    if ($(targetId) && value) $(targetId).value = value;
  });
  updateCreateSurfaceSummary();
}

function startHomeSmartImport() {
  syncHomeFieldsToCreateSurface();
  setCreateSurfaceOpen(true);
  $("createSurface")?.scrollIntoView({ behavior: "smooth", block: "start" });
  setTimeout(() => $("smartImportImage")?.focus(), 220);
}

function startHomeUniversalIntake() {
  startHomeSmartImport();
}

function startHomeManualProposal() {
  syncHomeFieldsToCreateSurface();
  setCreateSurfaceOpen(true);
  $("createSurface")?.scrollIntoView({ behavior: "smooth", block: "start" });
  setTimeout(() => $("clientName")?.focus(), 220);
}

function scrollToRecentOffers() {
  $("offersBox")?.closest(".card")?.scrollIntoView({ behavior: "smooth", block: "start" });
}

function scrollToAdminWorkspace() {
  $("createSurface")?.scrollIntoView({ behavior: "smooth", block: "start" });
}

function renderHomeOfferActions(offer = {}) {
  const id = escapeHtml(offer.id || "");
  if (!id) return "";
  return `
    <div class="home-offer-actions">
      <button type="button" onclick="openOfferWorkspace('${id}')">Open</button>
      <a href="/api/offers/view/${id}" target="_blank" rel="noopener">Preview</a>
      <a href="${escapeHtml(getPdfOfferUrl(offer.id))}" target="_blank" rel="noopener">Current PDF</a>
    </div>
  `;
}

function renderHomeRecentWork() {
  const box = $("homeRecentWork");
  if (!box) return;
  const offers = [...allOffers]
    .sort((a, b) => offerTimestamp(b) - offerTimestamp(a))
    .slice(0, 5);
  if (!offers.length) {
    box.innerHTML = `<div class="muted">No recent offers yet.</div>`;
    return;
  }
  box.innerHTML = offers.map((offer) => `
    <div class="home-offer">
      <div>
        <strong>${escapeHtml(offer.destination || "Untitled offer")}</strong>
        <div class="muted">${escapeHtml(offer.clientName || "No client")} · ${escapeHtml(offer.status || "draft")}</div>
      </div>
      ${renderHomeOfferActions(offer)}
    </div>
  `).join("");
}

function renderHomeLatestProposal() {
  const box = $("homeLatestProposal");
  if (!box) return;
  const latest = [...allOffers].sort((a, b) => offerTimestamp(b) - offerTimestamp(a))[0];
  if (!latest) {
    box.innerHTML = `<div class="muted">No proposal generated yet.</div>`;
    return;
  }
  const finalPrice = Number(latest.finalPrice || latest.price || 0);
  box.innerHTML = `
    <div class="home-offer" style="grid-template-columns:1fr;">
      <div>
        <span class="muted">Latest client proposal</span>
        <h3 style="margin:6px 0 4px;">${escapeHtml(latest.destination || "Untitled offer")}</h3>
        <div class="muted">${escapeHtml(latest.clientName || "No client")} · ${escapeHtml(latest.status || "draft")}</div>
        <strong style="display:block; margin-top:10px;">${formatPrice(finalPrice, latest.currency || "EUR")}</strong>
      </div>
      ${renderHomeOfferActions(latest)}
    </div>
  `;
}

function renderGt63Home() {
  if (!$("gt63Home")) return;
  const reviewCount = allOffers.filter(offerNeedsReview).length;
  const readyCount = allOffers.filter(offerReadyToSend).length;
  const potential = allOffers.reduce((sum, offer) => sum + Number(offer.finalPrice || offer.price || 0), 0);
  if ($("homeReviewCount")) $("homeReviewCount").textContent = reviewCount;
  if ($("homeReadyCount")) $("homeReadyCount").textContent = readyCount;
  if ($("homePotential")) $("homePotential").textContent = formatPrice(potential);
  renderHomeRecentWork();
  renderHomeLatestProposal();
}

function statusBadge(status = "draft") {
  const safeStatus = String(status || "draft").toLowerCase();
  return `<span class="status-badge status-${escapeHtml(safeStatus)}">${escapeHtml(safeStatus)}</span>`;
}

function offerMatchesFilters(offer) {
  const query = normalizeText($("offerSearch")?.value || "");
  const status = $("offerStatusFilter")?.value || "all";
  const ownerScope = $("offerOwnerFilter")?.value || "agency";
  const offerStatus = offer.status || "draft";
  const warnings = getOfferWarnings(offer);
  const tone = qaTone(qaScore(offer), warnings);

  if (status !== "all" && offerStatus !== status) return false;
  if (ownerScope === "mine" && offer.createdBy !== currentUser?.id) return false;
  if (operationalCommandFilter === "risk" && tone !== "risk") return false;
  if (operationalCommandFilter === "review" && !warnings.length) return false;
  if (operationalCommandFilter === "booked" && offerStatus !== "booked") return false;
  if (!query) return true;

  const searchable = normalizeText(
    [
      offer.id,
      offer.destination,
      offer.clientName,
      offer.clientPhone,
      offer.ownerName,
      offer.travelDates,
      offerStatus
    ].join(" ")
  );

  return searchable.includes(query);
}

function buildClientSummaries() {
  const clients = new Map();

  allOffers.forEach((offer) => {
    const name = String(offer.clientName || "Unnamed client").trim() || "Unnamed client";
    const phone = String(offer.clientPhone || "").trim();
    const key = `${name.toLowerCase()}|${phone}`;
    const finalPrice = Number(offer.finalPrice || offer.price || 0);
    const warnings = getOfferWarnings(offer);
    const current = clients.get(key) || {
      key,
      name,
      phone,
      offers: 0,
      totalValue: 0,
      bookedValue: 0,
      reviewCount: 0,
      riskCount: 0,
      lastDestination: "",
      lastStatus: "draft",
      lastDate: "",
      offerIds: []
    };

    current.offers += 1;
    current.offerIds.push(offer.id);
    current.totalValue += finalPrice;
    if (offer.status === "booked") current.bookedValue += finalPrice;
    if (warnings.length) current.reviewCount += 1;
    if (qaTone(qaScore(offer), warnings) === "risk") current.riskCount += 1;
    current.lastDestination = offer.destination || current.lastDestination;
    current.lastStatus = offer.status || current.lastStatus;
    current.lastDate = offer.travelDates || current.lastDate;

    clients.set(key, current);
  });

  return Array.from(clients.values()).sort((a, b) => b.totalValue - a.totalValue);
}

function renderClients() {
  const box = $("clientsBox");
  if (!box) return;

  const clients = buildClientSummaries();

  if (!clients.length) {
    box.innerHTML = `<div class="muted">No clients yet.</div>`;
    return;
  }

  box.innerHTML = clients
    .slice(0, 8)
    .map((client) => {
      const search = encodeURIComponent(client.phone || client.name);
      const key = encodeURIComponent(client.key);
      return `
        <div class="client-row" role="button" tabindex="0" onclick="openClientDrawer('${key}')" onkeydown="if(event.key==='Enter'){openClientDrawer('${key}')}">
          <div>
            <strong>${escapeHtml(client.name)}</strong>
            <div class="muted">${escapeHtml(client.phone || "No phone")} · ${client.offers} offer${client.offers === 1 ? "" : "s"}</div>
            <div class="muted">${escapeHtml(client.lastDestination || "-")} · ${escapeHtml(client.lastDate || "-")}</div>
          </div>
          <div class="client-side">
            ${statusBadge(client.lastStatus)}
            <strong>${formatPrice(client.totalValue)}</strong>
            <button type="button" onclick="event.stopPropagation(); focusOfferSearch('${search}')">Find</button>
          </div>
        </div>
      `;
    })
    .join("");
}

function getClientByKey(clientKey = "") {
  return buildClientSummaries().find((client) => client.key === clientKey) || null;
}

function buildCommandItems() {
  const offerItems = allOffers.flatMap((offer) => {
    const id = String(offer.id || "");
    const destination = offer.destination || "Untitled offer";
    const client = offer.clientName || "-";
    const dates = offer.travelDates || "-";
    const searchable = [id, destination, client, offer.clientPhone, dates, offer.status].join(" ");

    return [
      {
        type: "workspace",
        action: "workspace",
        title: `Work: ${destination}`,
        subtitle: `${client} · ${dates}`,
        searchable,
        run: () => openOfferWorkspace(id)
      },
      {
        type: "offer",
        action: "open",
        title: `Open client page: ${destination}`,
        subtitle: `${client} · ${id}`,
        searchable,
        run: () => window.open(`/api/offers/view/${encodeURIComponent(id)}`, "_blank")
      },
      {
        type: "pdf",
        action: "pdf",
        title: `Open PDF: ${destination}`,
        subtitle: `${client} · ${id}`,
        searchable,
        run: () => window.open(getPdfOfferUrl(id), "_blank")
      }
    ];
  });

  const destinationItems = Array.from(
    new Map(
      allOffers
        .filter((offer) => offer.destination)
        .map((offer) => [normalizeText(offer.destination), offer.destination])
    ).values()
  ).map((destination) => ({
    type: "destination",
    action: "search",
    title: `Search destination: ${destination}`,
    subtitle: "Filter recent offers",
    searchable: destination,
    run: () => {
      focusOfferSearch(encodeURIComponent(destination));
    }
  }));

  const clientItems = buildClientSummaries().map((client) => ({
    type: "client",
    action: "client",
    title: `Client: ${client.name}`,
    subtitle: `${client.phone || "No phone"} · ${client.offers} offer${client.offers === 1 ? "" : "s"}`,
    searchable: [client.name, client.phone, client.lastDestination, client.lastDate].join(" "),
    run: () => openClientDrawer(encodeURIComponent(client.key))
  }));

  const operationalItems = [
    {
      type: "ops",
      action: "filter",
      title: "Show risky offers",
      subtitle: "Read-only filter: QA risk",
      searchable: "risk risky high risk offers qa",
      run: () => applyOperationalCommandFilter("risk")
    },
    {
      type: "ops",
      action: "filter",
      title: "Show review offers",
      subtitle: "Read-only filter: offers with warnings",
      searchable: "review warnings needs review offers qa",
      run: () => applyOperationalCommandFilter("review")
    },
    {
      type: "ops",
      action: "filter",
      title: "Show booked offers",
      subtitle: "Read-only filter: status booked",
      searchable: "booked closed won offers status",
      run: () => applyOperationalCommandFilter("booked")
    },
    {
      type: "workspace",
      action: "restore",
      title: "Restore last workspace",
      subtitle: "Reopen last remembered workspace",
      searchable: "restore last workspace reopen continue",
      run: restoreLastWorkspaceFromCommand
    }
  ];

  return [...operationalItems, ...clientItems, ...destinationItems, ...offerItems];
}

function findBestOfferForQuery(query = "") {
  const normalizedQuery = normalizeText(query);
  if (!normalizedQuery) return null;

  return allOffers.find((offer) => normalizeText(offer.id || "").includes(normalizedQuery))
    || allOffers.find((offer) => normalizeText(offer.destination || "").includes(normalizedQuery))
    || allOffers.find((offer) => normalizeText(offer.clientName || "").includes(normalizedQuery))
    || null;
}

function findBestClientForQuery(query = "") {
  const normalizedQuery = normalizeText(query);
  if (!normalizedQuery) return null;

  return buildClientSummaries().find((client) => normalizeText(`${client.name} ${client.phone}`).includes(normalizedQuery)) || null;
}

function parseOperationalQuery(rawQuery = "") {
  const query = normalizeText(rawQuery).trim();
  if (!query) return [];

  const commands = [];
  const isRisk = /^(risk|risky|show risky offers|show risk|high risk|qa risk)$/.test(query);
  const isReview = /^(review|reviews|show review|show review queue|review queue|warnings|needs review)$/.test(query);
  const isBooked = /^(booked|show booked|show booked offers|booked offers|won)$/.test(query);
  const isRestoreWorkspace = /^(restore|restore workspace|restore last workspace|reopen workspace|reopen last workspace|continue)$/.test(query);

  if (isRisk) {
    commands.push({
      type: "ops",
      action: "query",
      title: "Show risky offers",
      subtitle: "Deterministic query: QA risk",
      searchable: query,
      run: () => applyOperationalCommandFilter("risk")
    });
  }

  if (isReview) {
    commands.push({
      type: "ops",
      action: "query",
      title: "Show review queue",
      subtitle: "Deterministic query: offers with persisted warnings",
      searchable: query,
      run: () => applyOperationalCommandFilter("review")
    });
  }

  if (isBooked) {
    commands.push({
      type: "ops",
      action: "query",
      title: "Show booked offers",
      subtitle: "Deterministic query: status booked",
      searchable: query,
      run: () => applyOperationalCommandFilter("booked")
    });
  }

  if (isRestoreWorkspace) {
    commands.push({
      type: "workspace",
      action: "query",
      title: "Reopen last workspace",
      subtitle: "Deterministic query: restore UI navigation state",
      searchable: query,
      run: restoreLastWorkspaceFromCommand
    });
  }

  const clientMatch = query.match(/^(open client|client|find client|show client)\s+(.+)$/);
  if (clientMatch) {
    const client = findBestClientForQuery(clientMatch[2]);
    if (client) {
      commands.push({
        type: "client",
        action: "query",
        title: `Open client: ${client.name}`,
        subtitle: `${client.phone || "No phone"} · ${client.offers} offer${client.offers === 1 ? "" : "s"}`,
        searchable: query,
        run: () => openClientDrawer(encodeURIComponent(client.key))
      });
    }
  }

  const workspaceMatch = query.match(/^(workspace|open workspace|work|open offer)\s+(.+)$/);
  if (workspaceMatch) {
    const offer = findBestOfferForQuery(workspaceMatch[2]);
    if (offer) {
      commands.push({
        type: "workspace",
        action: "query",
        title: `Open workspace: ${offer.destination || "Untitled offer"}`,
        subtitle: `${offer.clientName || "-"} · ${offer.travelDates || "-"}`,
        searchable: query,
        run: () => openOfferWorkspace(offer.id)
      });
    }
  }

  const pdfMatch = query.match(/^(pdf|open pdf|show pdf)\s+(.+)$/);
  if (pdfMatch) {
    const offer = findBestOfferForQuery(pdfMatch[2]);
    if (offer) {
      commands.push({
        type: "pdf",
        action: "query",
        title: `Open PDF: ${offer.destination || "Untitled offer"}`,
        subtitle: `${offer.clientName || "-"} · ${offer.id || "-"}`,
        searchable: query,
        run: () => window.open(getPdfOfferUrl(offer.id), "_blank")
      });
    }
  }

  const destinationMatch = query.match(/^(show|open|search)\s+(.+)\s+(offers|trips)$/);
  if (destinationMatch) {
    const destination = destinationMatch[2];
    commands.push({
      type: "destination",
      action: "query",
      title: `Search destination: ${destination}`,
      subtitle: "Deterministic query: filter offer list",
      searchable: query,
      run: () => focusOfferSearch(encodeURIComponent(destination))
    });
  }

  return commands;
}

function getCommandResults() {
  const query = normalizeText(commandPaletteQuery);
  const queryCommands = parseOperationalQuery(commandPaletteQuery);
  const items = buildCommandItems();
  if (!query) return items.slice(0, 12);

  const matches = items
    .filter((item) => normalizeText(`${item.title} ${item.subtitle} ${item.searchable}`).includes(query))
    .slice(0, 18 - queryCommands.length);

  return [...queryCommands, ...matches].slice(0, 18);
}

function renderCommandPalette() {
  const overlay = $("commandPaletteOverlay");
  const input = $("commandPaletteInput");
  const resultsBox = $("commandPaletteResults");
  const title = $("commandPaletteTitle");
  const footer = $("commandPaletteFooter");
  if (!overlay || !input || !resultsBox) return;

  overlay.classList.toggle("open", commandPaletteOpen);
  if (!commandPaletteOpen) return;

  input.value = commandPaletteQuery;
  const results = getCommandResults();
  commandPaletteActiveIndex = Math.min(commandPaletteActiveIndex, Math.max(0, results.length - 1));
  if (title) {
    title.textContent = commandPaletteQuery
      ? `Search results · ${agencyLabel()}`
      : `Recent / operational commands · ${agencyLabel()}`;
  }
  resultsBox.innerHTML = results.length
    ? results.map((item, index) => `
      <button class="command-${escapeHtml(item.type)} ${item.action === "query" ? "command-query" : ""} ${index === commandPaletteActiveIndex ? "active" : ""}" type="button" onclick="runCommandItem(${index})" onmouseenter="setCommandPaletteActiveIndex(${index})">
        <span>${escapeHtml(item.type)}</span>
        <strong>${escapeHtml(item.title)}</strong>
        <small>${escapeHtml(item.subtitle)}</small>
      </button>
    `).join("")
    : `<div class="command-empty">No matching offers, clients, destinations, or operational commands.</div>`;
  if (footer) footer.textContent = `${roleLabel()} · scoped to ${agencyLabel()} · Enter Open · Esc Close`;
  scrollActiveCommandIntoView();
}

function openCommandPalette() {
  commandPaletteOpen = true;
  commandPaletteQuery = "";
  commandPaletteActiveIndex = 0;
  renderCommandPalette();
  setTimeout(() => $("commandPaletteInput")?.focus(), 0);
}

function closeCommandPalette() {
  commandPaletteOpen = false;
  commandPaletteQuery = "";
  renderCommandPalette();
}

function updateCommandPaletteQuery(value = "") {
  commandPaletteQuery = value;
  commandPaletteActiveIndex = 0;
  renderCommandPalette();
  $("commandPaletteInput")?.focus();
}

function setCommandPaletteActiveIndex(index = 0) {
  commandPaletteActiveIndex = index;
  renderCommandPalette();
}

function scrollActiveCommandIntoView() {
  const active = document.querySelector("#commandPaletteResults button.active");
  if (!active) return;
  active.scrollIntoView({ block: "nearest" });
}

function runCommandItem(index = 0) {
  const item = getCommandResults()[index];
  if (!item) return;
  closeCommandPalette();
  item.run();
}

function getClientOffers(client = {}) {
  const offerIds = new Set(client.offerIds || []);
  return allOffers
    .filter((offer) => offerIds.has(offer.id))
    .sort((a, b) => new Date(b.createdAt || b.updatedAt || 0) - new Date(a.createdAt || a.updatedAt || 0));
}

function getClientActivities(client = {}) {
  const offerIds = new Set(client.offerIds || []);
  return allActivities.filter((activity) => offerIds.has(activity.offerId)).slice(0, 8);
}

function groupClientWarnings(offers = []) {
  const groups = {
    flight: [],
    hotel: [],
    image: [],
    destination: [],
    other: []
  };

  offers.forEach((offer) => {
    getOfferWarnings(offer).forEach((warning) => {
      const kind = classifyWarning(warning);
      const item = {
        destination: offer.destination || "Offer",
        warning
      };

      if (kind === "dates" || kind === "guests") groups.flight.push(item);
      else if (kind === "availability") groups.hotel.push(item);
      else if (kind === "images") groups.image.push(item);
      else if (kind === "destination") groups.destination.push(item);
      else groups.other.push(item);
    });
  });

  return groups;
}

function renderWarningGroup(title, items = []) {
  if (!items.length) return "";
  return `
    <div class="warning-group">
      <h4>${escapeHtml(title)}</h4>
      ${items.slice(0, 6).map((item) => `
        <div class="drawer-warning">
          <span>${escapeHtml(item.destination)}</span>
          <strong>${escapeHtml(displayWarning(item.warning))}</strong>
        </div>
      `).join("")}
      ${items.length > 6 ? `<div class="drawer-more">+${items.length - 6} more</div>` : ""}
    </div>
  `;
}

function showClientOffers(encodedKey = "") {
  const client = getClientByKey(decodeURIComponent(encodedKey));
  if (!client) return;
  const query = client.phone || client.name || "";
  focusOfferSearch(encodeURIComponent(query));
  closeClientDrawer();
}

function renderClientDrawer(clientKey = activeClientKey) {
  const drawer = $("clientDrawer");
  const overlay = $("drawerOverlay");
  if (!drawer || !overlay) return;

  const client = getClientByKey(clientKey);
  if (!client) {
    closeClientDrawer();
    return;
  }

  activeClientKey = client.key;
  if (document.readyState !== "loading") persistNavigationState();
  const offers = getClientOffers(client);
  const activities = getClientActivities(client);
  const booked = offers.filter((offer) => String(offer.status || "").toLowerCase() === "booked").length;
  const lost = offers.filter((offer) => ["lost", "cancelled", "expired"].includes(String(offer.status || "").toLowerCase())).length;
  const avgValue = offers.length ? client.totalValue / offers.length : 0;
  const warningGroups = groupClientWarnings(offers);
  const totalWarnings = Object.values(warningGroups).reduce((sum, group) => sum + group.length, 0);
  const encodedKey = encodeURIComponent(client.key);

  drawer.innerHTML = `
    <div class="drawer-head">
      <div>
        <span>Client CRM</span>
        <h2>${escapeHtml(client.name)}</h2>
        <p>${escapeHtml(client.phone || "No phone")}</p>
      </div>
      <button type="button" onclick="closeClientDrawer()" aria-label="Close client drawer">×</button>
    </div>

    <div class="drawer-risk">
      <div>
        <span>Client risk</span>
        <strong>${client.riskCount ? "High attention" : client.reviewCount ? "Needs review" : "Operationally clean"}</strong>
      </div>
      <button type="button" onclick="showClientOffers('${encodedKey}')">Show client offers</button>
    </div>

    <div class="drawer-grid">
      <div><span>Offers</span><strong>${client.offers}</strong></div>
      <div><span>Total value</span><strong>${formatPrice(client.totalValue)}</strong></div>
      <div><span>Booked</span><strong>${booked}</strong></div>
      <div><span>Review</span><strong>${client.reviewCount}</strong></div>
    </div>

    <div class="drawer-section">
      <h3>Client Snapshot</h3>
      <div class="snapshot-list">
        <div><span>Latest destination</span><strong>${escapeHtml(client.lastDestination || "-")}</strong></div>
        <div><span>Latest period</span><strong>${escapeHtml(client.lastDate || "-")}</strong></div>
        <div><span>Average offer</span><strong>${formatPrice(avgValue)}</strong></div>
        <div><span>Lost / cancelled</span><strong>${lost}</strong></div>
      </div>
    </div>

    <div class="drawer-section">
      <h3>Offer History</h3>
      <div class="drawer-offers">
        ${offers.slice(0, 8).map((offer) => `
          <div class="drawer-offer">
            <div>
              <strong>${escapeHtml(offer.destination || "Untitled")}</strong>
              <span>${escapeHtml(offer.travelDates || "-")}</span>
            </div>
            <div>
              ${qaBadge(offer)}
              <span>${formatPrice(offer.finalPrice || offer.price, offer.currency || "EUR")}</span>
              <div class="drawer-offer-actions">
                <button type="button" onclick="openOfferWorkspace('${escapeHtml(offer.id || "")}', '${encodedKey}')">Work</button>
                <a href="/api/offers/view/${escapeHtml(offer.id || "")}" target="_blank">Open</a>
              </div>
            </div>
          </div>
        `).join("") || `<div class="muted">No offers yet.</div>`}
      </div>
    </div>

    <div class="drawer-section">
      <h3>Warnings</h3>
      ${totalWarnings
        ? [
            renderWarningGroup("Flight Issues", warningGroups.flight),
            renderWarningGroup("Hotel Issues", warningGroups.hotel),
            renderWarningGroup("Image Issues", warningGroups.image),
            renderWarningGroup("Destination Issues", warningGroups.destination),
            renderWarningGroup("Other Review Items", warningGroups.other)
          ].join("")
        : `<div class="muted">No persisted warnings for this client.</div>`}
    </div>

    <div class="drawer-section">
      <h3>Activity</h3>
      <div class="drawer-activity">
        ${activities.map((activity) => `
          <div class="drawer-activity-row">
            <span class="activity-dot activity-${activityTone(activity.type)}"></span>
            <div>
              <strong>${escapeHtml(activityLabel(activity.type))}</strong>
              <span>${escapeHtml(formatActivityTime(activity.timestamp || activity.createdAt))}</span>
            </div>
          </div>
        `).join("") || `<div class="muted">No scoped activity yet.</div>`}
      </div>
    </div>

    <div class="drawer-source">
      Data source: offers / validationWarnings / activities. Read-only operational view.
    </div>
  `;

  drawer.classList.add("open");
  overlay.classList.add("open");
}

function openClientDrawer(encodedKey = "") {
  renderClientDrawer(decodeURIComponent(encodedKey));
}

function closeClientDrawer() {
  activeClientKey = "";
  $("clientDrawer")?.classList.remove("open");
  $("drawerOverlay")?.classList.remove("open");
  persistNavigationState();
}

function getOfferById(id = "") {
  return allOffers.find((offer) => String(offer.id || "") === String(id || "")) || null;
}

function getOfferActivities(offerId = "") {
  return allActivities.filter((activity) => String(activity.offerId || "") === String(offerId || "")).slice(0, 10);
}

function getLatestOfferActivity(offerId = "") {
  return allActivities.find((activity) => String(activity.offerId || "") === String(offerId || "")) || null;
}

function offerWorkspaceWarningGroups(offer = {}) {
  return groupClientWarnings([offer]);
}

function clientKeyFromOffer(offer = {}) {
  const name = String(offer.clientName || "Unnamed client").trim() || "Unnamed client";
  const phone = String(offer.clientPhone || "").trim();
  return `${name.toLowerCase()}|${phone}`;
}

function renderWorkspaceSection(id, title, content) {
  return `
    <div class="workspace-section workspace-panel ${activeWorkspaceTab === id ? "active" : ""}" data-workspace-panel="${escapeHtml(id)}" data-render-mode="${escapeHtml(WORKSPACE_LAZY_FLAGS[id] || "active")}">
      <h3>${escapeHtml(title)}</h3>
      ${content}
    </div>
  `;
}

function renderWorkspaceCommandBar(offer = {}) {
  const id = escapeHtml(offer.id || "");
  const phone = String(offer.clientPhone || "").replace(/\D/g, "");
  const waText = getWhatsAppText(offer.id || "");
  const waLink = waText ? `https://wa.me/${phone}?text=${encodeURIComponent(waText)}` : "";

  return `
    <div class="workspace-command-bar" aria-label="Workspace command bar">
      <div class="workspace-command-group primary">
        <a href="/api/offers/${id}/qa-preview" target="_blank">Internal QA</a>
        <a href="/api/offers/view/${id}" target="_blank">Client view</a>
        <span data-workspace-pdf-actions aria-live="polite">Зареждане на PDF…</span>
      </div>
      <div class="workspace-command-group workflow">
        <button type="button" ${capabilityAttrs("offers.update")} onclick="setStatus('${id}', 'sent')">Sent</button>
        <button type="button" ${capabilityAttrs("offers.update")} onclick="setStatus('${id}', 'booked')">Book</button>
      </div>
      <details class="workspace-command-more">
        <summary>More</summary>
        <div>
          <button type="button" ${capabilityAttrs("offers.update")} onclick="setStatus('${id}', 'viewed')">Viewed</button>
          <button type="button" onclick="copyOfferLink('${id}')">Copy</button>
          ${waLink ? `<a href="${escapeHtml(waLink)}" target="_blank">WhatsApp</a>` : offer.unresolvedNoticeCount > 0 ? "<span>Има предупреждения за преглед преди изпращане.</span>" : "<span>Flight-date review required before sending</span>"}
          <button type="button" ${capabilityAttrs("offers.update")} onclick="editOfferFromWorkspace('${id}')">Edit</button>
          <button class="danger-action" type="button" ${capabilityAttrs("offers.update")} onclick="setStatus('${id}', 'lost')">Lost</button>
        </div>
      </details>
    </div>
  `;
}

async function renderWorkspacePdfLinks(actions, hotelLinks, offerId) {
  try {
    const detail = await fetchJson(`/api/offers/${encodeURIComponent(offerId)}?selectedPdfOptions=1`, { cache: "no-store" });
    if (!detail || !actions.isConnected || activeWorkspaceOfferId !== offerId) return;
    if (!detail.offerVersion) throw new Error("Missing saved offer version");
    const options = detail.selectedPdfOptions || [];
    const pdfLink = (mode, label, selectedHotelId) => {
      const query = new URLSearchParams({ mode, version: detail.offerVersion });
      if (selectedHotelId) query.set("selectedHotelId", selectedHotelId);
      const href = `/api/offers/${encodeURIComponent(offerId)}/pdf?${query}`;
      return `<a href="${escapeHtml(href)}" target="_blank" rel="noopener">${label}</a>`;
    };
    actions.outerHTML = options.length
      ? pdfLink("selected", "Selected PDF") + (options.length >= 2 ? pdfLink("comparison", "Comparison PDF") : "")
      : "<span>Няма записани хотелски варианти.</span>";
    if (!hotelLinks) return;
    hotelLinks.innerHTML = options.map(({ name, room, selectedHotelId }) => {
      const label = escapeHtml([name, room].filter(Boolean).join(" · ") || "Записан хотел");
      return `<div><span>${label}</span> ${selectedHotelId
        ? pdfLink("selected", "PDF за този хотел", selectedHotelId)
        : "<small>PDF е недостъпен: липсва уникален записан ID с еднозначно съответствие.</small>"}</div>`;
    }).join("") || "Няма записани хотелски варианти.";
  } catch {
    actions.textContent = "PDF действията не са достъпни.";
    if (hotelLinks) hotelLinks.textContent = "Записаните хотелски варианти не са достъпни.";
  }
}

function renderOfferWorkspace(offerId = activeWorkspaceOfferId) {
  const drawer = $("offerWorkspace");
  const overlay = $("workspaceOverlay");
  if (!drawer || !overlay) return;

  const offer = getOfferById(offerId);
  if (!offer) {
    closeOfferWorkspace();
    return;
  }

  activeWorkspaceOfferId = offer.id;
  const warnings = getOfferWarnings(offer);
  const score = qaScore(offer);
  const tone = qaTone(score, warnings);
  const groups = activeWorkspaceTab === "qa"
    ? offerWorkspaceWarningGroups(offer)
    : { flight: [], hotel: [], image: [], destination: [], other: [] };
  const activities = activeWorkspaceTab === "activity" ? getOfferActivities(offer.id) : [];
  const currency = offer.currency || "EUR";
  const flightPrice = getOfferFlightPrice(offer);
  const hotelPrice = getOfferHotelPrice(offer);
  const transferPrice = Number(offer.transferPrice || 0);
  const basePrice = Number(offer.basePrice || flightPrice + hotelPrice + transferPrice);
  const finalPrice = Number(offer.finalPrice || offer.price || 0);
  const margin = Number(offer.margin || (finalPrice - basePrice));
  const flights = Array.isArray(offer.flights) ? offer.flights : [];
  const hotels = Array.isArray(offer.hotels) ? offer.hotels : [];
  const hotelImages = activeWorkspaceTab === "assets"
    ? uniqueHotelImages(hotels.flatMap((hotel) => Array.isArray(hotel.images) ? hotel.images : []), 6)
    : [];
  const rawClientKey = clientKeyFromOffer(offer);
  const clientKey = encodeURIComponent(rawClientKey);
  const returnClientKey = encodeURIComponent(workspaceReturnClientKey || rawClientKey);
  const sourceClient = getClientByKey(workspaceReturnClientKey || rawClientKey);
  const lastActivity = getLatestOfferActivity(offer.id);
  const lastActivityLabel = lastActivity
    ? `${activityLabel(lastActivity.type)} · ${formatActivityTime(lastActivity.timestamp || lastActivity.createdAt)}`
    : "No activity yet";
  const confidenceLabel = tone === "ready" ? "High confidence" : tone === "review" ? "Needs review" : "High risk";
  const qaTiles = activeWorkspaceTab === "qa"
    ? [
        { label: "Flight", count: groups.flight.length },
        { label: "Hotel", count: groups.hotel.length },
        { label: "Images", count: groups.image.length },
        { label: "Other", count: groups.destination.length + groups.other.length }
      ]
    : [];

  drawer.innerHTML = `
    <div class="workspace-head">
      <div class="workspace-head-left">
        <div class="entity-flow">
          <button type="button" onclick="openClientFromWorkspace('${returnClientKey}')">Client</button>
          <span>Offer</span>
          <strong>Workspace</strong>
        </div>
        <div class="workspace-identity">
          <span>Offer Identity</span>
          <h2>${escapeHtml(offer.destination || "Untitled offer")}</h2>
          <p>${escapeHtml(offer.clientName || "-")} · ${escapeHtml(offer.travelDates || "-")}</p>
        </div>
      </div>
      <div class="workspace-head-center">
        <div class="workspace-identity-strip">
          <span>${escapeHtml(agencyLabel())}</span>
          <span>${escapeHtml(roleLabel())}</span>
          ${statusBadge(offer.status)}
          ${qaBadge(offer)}
          <strong class="workspace-score qa-${tone}">QA ${score}</strong>
          <span>${escapeHtml(confidenceLabel)}</span>
        </div>
        <div class="workspace-identity-metrics">
          <div><span>Total value</span><strong>${formatPrice(finalPrice, currency)}</strong></div>
          <div><span>Last activity</span><strong>${escapeHtml(lastActivityLabel)}</strong></div>
        </div>
      </div>
      <div class="workspace-head-right">
        <div class="workspace-context-source">Opened from: <strong>${escapeHtml(sourceClient ? `CLIENT: ${sourceClient.name}` : "Direct workspace")}</strong></div>
        <div class="workspace-head-actions">
          <button type="button" onclick="openClientFromWorkspace('${returnClientKey}')" aria-label="Back to client">←</button>
          <button type="button" onclick="closeOfferWorkspace()" aria-label="Close offer workspace">×</button>
        </div>
      </div>
    </div>

    ${renderWorkspaceCommandBar(offer)}

    <nav class="workspace-nav" aria-label="Offer workspace sections">
      ${["overview", "qa", "pricing", "activity", "assets"].map((tab) => `
        <button class="${activeWorkspaceTab === tab ? "active" : ""}" type="button" onclick="setWorkspaceTab('${tab}')">${escapeHtml(tab[0].toUpperCase() + tab.slice(1))}</button>
      `).join("")}
    </nav>

    ${activeWorkspaceTab === "overview" ? renderWorkspaceSection("overview", "Overview", `
      <div class="workspace-grid">
        <div><span>Client</span><strong>${escapeHtml(offer.clientName || "-")}</strong></div>
        <div><span>Phone</span><strong>${escapeHtml(offer.clientPhone || "-")}</strong></div>
        <div><span>Guests</span><strong>${escapeHtml(offer.guests || "-")}</strong></div>
        <div><span>Status</span><strong>${escapeHtml(offer.status || "draft")}</strong></div>
        <div><span>Flight</span><strong>${escapeHtml(flights[0]?.route || offer.flightRoute || "-")}</strong></div>
        <div><span>Hotel</span><strong>${escapeHtml(hotels[0]?.name || offer.hotel || "-")}</strong></div>
      </div>
      <div class="workspace-inline-actions">
        <button type="button" onclick="openClientFromWorkspace('${clientKey}')">Show related client</button>
        <button type="button" onclick="showClientOffersFromWorkspace('${clientKey}')">Show client offers</button>
      </div>
    `) : ""}

    ${activeWorkspaceTab === "qa" ? renderWorkspaceSection("qa", "QA", `
      <div class="workspace-risk risk-${tone}">
        <div>
          <span>${tone === "ready" ? "Safe automation" : tone === "review" ? "Needs review" : "High risk"}</span>
          <strong>${warnings.length} warning${warnings.length === 1 ? "" : "s"}</strong>
        </div>
        <strong>QA ${score}</strong>
      </div>
      <div class="workspace-qa-summary">
        ${qaTiles.map((tile) => `
          <div class="workspace-qa-chip ${tile.count ? "has-issues" : "is-clear"}">
            <span>${escapeHtml(tile.label)}</span>
            <strong>${tile.count}</strong>
          </div>
        `).join("")}
      </div>
      ${warnings.length ? [
        renderWarningGroup("Flight Issues", groups.flight),
        renderWarningGroup("Hotel Issues", groups.hotel),
        renderWarningGroup("Image Issues", groups.image),
        renderWarningGroup("Destination Issues", groups.destination),
        renderWarningGroup("Other Review Items", groups.other)
      ].join("") : `<div class="muted">No persisted warnings for this offer.</div>`}
    `) : ""}

    ${activeWorkspaceTab === "pricing" ? renderWorkspaceSection("pricing", "Pricing", `
      <div class="workspace-price-hero">
        <div>
          <span>Final client price</span>
          <strong>${formatPrice(finalPrice, currency)}</strong>
        </div>
        <small>Base ${formatPrice(basePrice, currency)} · Margin ${formatPrice(margin, currency)}</small>
      </div>
      <div class="workspace-grid pricing-grid">
        <div><span>Flight</span><strong>${formatPrice(flightPrice, currency)}</strong></div>
        <div><span>Hotel</span><strong>${formatPrice(hotelPrice, currency)}</strong></div>
        <div><span>Transfer</span><strong>${formatPrice(transferPrice, currency)}</strong></div>
        <div><span>Base</span><strong>${formatPrice(basePrice, currency)}</strong></div>
        <div><span>Markup</span><strong>${Number(offer.markupPercent || 0).toFixed(2)}%</strong></div>
        <div><span>Margin</span><strong>${formatPrice(margin, currency)}</strong></div>
      </div>
    `) : ""}

    ${activeWorkspaceTab === "activity" ? renderWorkspaceSection("activity", "Activity", `
      <div class="workspace-activity">
        ${activities.map((activity) => `
          <div class="workspace-activity-row">
            <span class="activity-dot activity-${activityTone(activity.type)}"></span>
            <div class="workspace-activity-main">
              <strong>${escapeHtml(activityLabel(activity.type))}</strong>
              <span>${escapeHtml(activity.type || "activity")}</span>
            </div>
            <time>${escapeHtml(formatActivityTime(activity.timestamp || activity.createdAt))}</time>
          </div>
        `).join("") || `<div class="muted">No activity scoped to this offer yet.</div>`}
      </div>
    `) : ""}

    ${activeWorkspaceTab === "assets" ? renderWorkspaceSection("assets", "Assets", `
      <div class="workspace-asset-grid">
        <a class="workspace-asset-card" href="/api/offers/view/${escapeHtml(offer.id)}" target="_blank"><span>Client Page</span><strong>Open</strong></a>
        <button class="workspace-asset-card" type="button" onclick="copyOfferLink('${escapeHtml(offer.id)}')"><span>Share Link</span><strong>Copy</strong></button>
      </div>
      <div class="workspace-asset-note" data-saved-hotel-pdfs>Зареждане на записаните хотели…</div>
      <div class="workspace-asset-note">Saved hotel image URLs: ${hotelImages.length}</div>
      ${hotelImages.length ? `<div class="workspace-images">${hotelImages.map((src) => `<img src="${escapeHtml(src)}" alt="Hotel image" loading="lazy" decoding="async" />`).join("")}</div>` : `<div class="muted">No persisted hotel images.</div>`}
    `) : ""}

    <div class="drawer-source">
      Data source: offers / validationWarnings / activities / persisted assets. Read-only offer workspace.
      Agency scope: ${escapeHtml(agencyLabel())} · Role: ${escapeHtml(roleLabel())} · Active tab: ${escapeHtml(activeWorkspaceTab)} · Render mode: ${escapeHtml(WORKSPACE_LAZY_FLAGS[activeWorkspaceTab] || "active")}
    </div>
  `;

  drawer.classList.add("open");
  overlay.classList.add("open");
  document.body.classList.add("workspace-focus");
  drawer.setAttribute("tabindex", "-1");
  reflectCapabilities(drawer);
  void renderWorkspacePdfLinks(drawer.querySelector("[data-workspace-pdf-actions]"),
    drawer.querySelector("[data-saved-hotel-pdfs]"), offer.id);
  persistNavigationState();
  setTimeout(() => drawer.focus(), 0);
}

function openOfferWorkspace(offerId = "", returnClientKey = "") {
  workspaceReturnClientKey = returnClientKey ? decodeURIComponent(returnClientKey) : activeClientKey;
  if (!["overview", "qa", "pricing", "activity", "assets"].includes(activeWorkspaceTab)) {
    activeWorkspaceTab = "overview";
  }
  renderOfferWorkspace(offerId);
}

function closeOfferWorkspace() {
  activeWorkspaceOfferId = "";
  workspaceReturnClientKey = "";
  $("offerWorkspace")?.classList.remove("open");
  $("workspaceOverlay")?.classList.remove("open");
  document.body.classList.remove("workspace-focus");
  persistNavigationState();
}

function openClientFromWorkspace(encodedKey = "") {
  const key = decodeURIComponent(encodedKey || "");
  closeOfferWorkspace();
  openClientDrawer(encodeURIComponent(key));
}

function showClientOffersFromWorkspace(encodedKey = "") {
  closeOfferWorkspace();
  showClientOffers(encodedKey);
}

function setWorkspaceTab(tab = "overview") {
  if (!["overview", "qa", "pricing", "activity", "assets"].includes(tab)) return;
  activeWorkspaceTab = tab;
  persistNavigationState();
  renderOfferWorkspace(activeWorkspaceOfferId);
}

async function editOfferFromWorkspace(id = "") {
  closeOfferWorkspace();
  await editOffer(id);
}

function handleEntityFlowKeydown(event) {
  const isCommandK = (event.ctrlKey || event.metaKey) && String(event.key || "").toLowerCase() === "k";
  if (isCommandK) {
    event.preventDefault();
    openCommandPalette();
    return;
  }

  if (commandPaletteOpen && event.key === "Enter") {
    event.preventDefault();
    runCommandItem(commandPaletteActiveIndex);
    return;
  }

  if (commandPaletteOpen && ["ArrowDown", "ArrowUp"].includes(event.key)) {
    event.preventDefault();
    const results = getCommandResults();
    if (!results.length) return;
    const direction = event.key === "ArrowDown" ? 1 : -1;
    commandPaletteActiveIndex = (commandPaletteActiveIndex + direction + results.length) % results.length;
    renderCommandPalette();
    return;
  }

  if (commandPaletteOpen && event.key === "Escape") {
    event.preventDefault();
    closeCommandPalette();
    return;
  }

  if (activeWorkspaceOfferId && event.key === "Tab") {
    const workspace = $("offerWorkspace");
    const focusable = Array.from(workspace?.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])') || []);
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];

    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
      return;
    }

    if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  if (event.key !== "Escape") return;
  if (activeWorkspaceOfferId) {
    closeOfferWorkspace();
    return;
  }
  if (activeClientKey) {
    closeClientDrawer();
  }
}

function renderOffers() {
  const box = $("offersBox");
  if (!box) return;
  renderGt63Home();

  if (!allOffers.length) {
    box.innerHTML = `<div class="muted">No offers yet.</div>`;
    return;
  }

  const offers = allOffers.filter(offerMatchesFilters);

  if (!offers.length) {
    box.innerHTML = `${renderOperationalFilterBanner()}<div class="muted">No offers match this filter.</div>`;
    return;
  }

  if (offerViewMode === "kanban") {
    box.innerHTML = `${renderOperationalFilterBanner()}${renderKanbanOffers(offers)}`;
    reflectCapabilities(box);
    return;
  }

  box.innerHTML = renderOperationalFilterBanner() + offers
    .map((offer) => {
      const currency = offer.currency || "EUR";
      const id = escapeHtml(offer.id || "");
      const clientLink = `/api/offers/view/${id}`;
      const pdfLink = `${escapeHtml(getPdfOfferUrl(offer.id))}`;
      const finalPrice = Number(offer.finalPrice || offer.price || 0);
      const score = qaScore(offer);
      const warnings = getOfferWarnings(offer);
      const tone = qaTone(score, warnings);
      const warningLabel = warnings.length ? `${warnings.length} review item${warnings.length === 1 ? "" : "s"}` : "Clean";

      return `
        <div class="offer qa-card-${tone}" ondblclick="openOfferWorkspace('${id}')">
          <div class="offer-head">
            <div class="offer-title">
              <strong>${escapeHtml(offer.destination || "Untitled offer")}</strong>
              <span>${id || "-"}</span>
            </div>
            <div class="offer-badges">
              ${statusBadge(offer.status)}
              ${qaBadge(offer)}
            </div>
          </div>

          <div class="offer-summary-line">
            <span>${escapeHtml(offer.clientName || "-")}</span>
            <span>${escapeHtml(offer.travelDates || "-")}</span>
          </div>

          <div class="offer-compact-meta">
            <strong>${formatPrice(finalPrice, currency)}</strong>
            <span>${escapeHtml(warningLabel)}</span>
          </div>

          <div class="offer-actions primary-actions">
            <button class="primary-action" type="button" onclick="openOfferWorkspace('${id}')">Work</button>
            <a href="${clientLink}" target="_blank">Open</a>
            <a href="${pdfLink}" target="_blank">Current PDF</a>
          </div>
        </div>
      `;
    })
    .join("");
  reflectCapabilities(box);
}

function renderOperationalFilterBanner() {
  if (operationalCommandFilter === "all") return "";
  const labels = {
    risk: "Risky offers",
    review: "Review offers",
    booked: "Booked offers"
  };

  return `
    <div class="ops-filter-banner">
      <span>${escapeHtml(labels[operationalCommandFilter] || "Operational filter")}</span>
      <button type="button" onclick="applyOperationalCommandFilter('all')">Clear</button>
    </div>
  `;
}

function setOfferViewMode(mode = "list") {
  offerViewMode = mode === "kanban" ? "kanban" : "list";
  document.querySelectorAll("[data-offer-view]").forEach((button) => {
    button.classList.toggle("active", button.dataset.offerView === offerViewMode);
  });
  if (document.readyState !== "loading") persistNavigationState();
  renderOffers();
}

async function loadOffers() {
  const box = $("offersBox");
  if (!box) return;

  box.innerHTML = `<div class="muted">Loading...</div>`;

  try {
    const data = await fetchJson("/api/offers");
    allOffers = Array.isArray(data.offers) ? data.offers : [];
    renderClients();
    renderQaSnapshot();
    renderPipelinePreview();
    renderGt63Home();
    renderOffers();
  } catch (error) {
    console.error("Offers error:", error);
    box.innerHTML = `<div class="muted">Error loading offers: ${error.message}</div>`;
  }
}

async function copyText(text, label = "Text") {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      alert(`${label} copied.`);
      return;
    }
  } catch (error) {
    console.warn("Clipboard failed:", error);
  }

  prompt(`${label}:`, text);
}

function copyOfferLink(id) {
  copyText(getPublicOfferUrl(id), "Offer link");
}

function copyPdfLink(id) {
  copyText(getPdfOfferUrl(id), "PDF link");
}

function copyWhatsAppText(id) {
  const offer = getOfferById(id);
  const text = getWhatsAppText(offer?.id || id);
  if (!text) { alert("Flight-date review required before sending. Reload the current offer."); return; }
  copyText(text, "WhatsApp text");
}

function focusOfferSearch(query) {
  if ($("offerSearch")) {
    $("offerSearch").value = decodeURIComponent(query || "");
    if ($("offerOwnerFilter")) $("offerOwnerFilter").value = "agency";
    operationalCommandFilter = "all";
    persistNavigationState();
    renderOffers();
    renderClients();
    $("offerSearch").focus();
  }
}

function applyOperationalCommandFilter(filter = "all") {
  operationalCommandFilter = ["all", "risk", "review", "booked"].includes(filter) ? filter : "all";
  if ($("offerSearch")) $("offerSearch").value = "";
  if ($("offerOwnerFilter")) $("offerOwnerFilter").value = "agency";
  if ($("offerStatusFilter")) $("offerStatusFilter").value = operationalCommandFilter === "booked" ? "booked" : "all";
  persistNavigationState();
  renderClients();
  renderOffers();
}

function restoreLastWorkspaceFromCommand() {
  const state = readNavigationState();
  if (state.activeWorkspaceOfferId && getOfferById(state.activeWorkspaceOfferId)) {
    workspaceReturnClientKey = state.workspaceReturnClientKey || state.activeClientKey || "";
    activeWorkspaceTab = state.activeWorkspaceTab || "overview";
    openOfferWorkspace(state.activeWorkspaceOfferId, workspaceReturnClientKey);
  }
}

function restoreFilterState() {
  const state = readNavigationState();
  const filters = state.filters || {};

  if ($("offerSearch")) $("offerSearch").value = filters.search || "";
  if ($("offerOwnerFilter")) $("offerOwnerFilter").value = filters.owner || "agency";
  if ($("offerStatusFilter")) $("offerStatusFilter").value = filters.status || "all";
  if (state.offerViewMode) offerViewMode = state.offerViewMode === "kanban" ? "kanban" : "list";
  if (state.operationalCommandFilter) {
    operationalCommandFilter = ["all", "risk", "review", "booked"].includes(state.operationalCommandFilter)
      ? state.operationalCommandFilter
      : "all";
  }
  if (state.opsPanelState && typeof state.opsPanelState === "object") {
    opsPanelState = state.opsPanelState;
  }
  if (state.activeWorkspaceTab && ["overview", "qa", "pricing", "activity", "assets"].includes(state.activeWorkspaceTab)) {
    activeWorkspaceTab = state.activeWorkspaceTab;
  }
}

function bindOpsPanelMemory() {
  document.querySelectorAll("[data-ops-panel]").forEach((panel) => {
    const key = panel.dataset.opsPanel;
    if (!key) return;
    panel.open = Boolean(opsPanelState[key]);
    panel.addEventListener("toggle", () => {
      opsPanelState = {
        ...opsPanelState,
        [key]: panel.open
      };
      persistNavigationState();
    });
  });
}

function restoreNavigationStateAfterLoad() {
  const state = readNavigationState();

  if (state.activeClientKey && getClientByKey(state.activeClientKey)) {
    renderClientDrawer(state.activeClientKey);
  }

  if (state.activeWorkspaceOfferId && getOfferById(state.activeWorkspaceOfferId)) {
    workspaceReturnClientKey = state.workspaceReturnClientKey || state.activeClientKey || "";
    renderOfferWorkspace(state.activeWorkspaceOfferId);
  }
}

async function setStatus(id, status) {
  if (!hasCapability("offers.update")) {
    alert("Your role cannot update offer status.");
    return;
  }

  try {
    await fetchJson(`/api/offers/${id}/status`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status })
    });

    await loadStats();
    await loadOffers();
    if (activeWorkspaceOfferId) renderOfferWorkspace(activeWorkspaceOfferId);
  } catch (error) {
    alert(`Status update failed: ${error.message}`);
  }
}

function firstItem(items) {
  return Array.isArray(items) && items.length ? items[0] : {};
}

function setValue(id, value = "") {
  if (id === "flightBaggage") return setAdminBaggageInput(id, value);
  const el = $(id);
  if (el) el.value = value ?? "";
}

let offerUpdateDiagnostic = null;

function canUseOfferUpdateDiagnostic() {
  return roleLabel() === "ADMIN" && hasCapability("offers.update") && hasCapability("offers.view");
}

function diagnosticStars(object, key) {
  if (!object || !Object.hasOwn(object, key)) return { state: "MISSING" };
  const value = object[key];
  if (value === null || value === "") return { state: "UNKNOWN", value };
  if (["string", "number"].includes(typeof value) && /^[0-5](?:[.,][0-9])?\s*\u2605?$/u.test(String(value).trim())) {
    return { state: "VALUE", value };
  }
  return { state: "REDACTED" };
}

function diagnosticClassification(offer) {
  return {
    legacyHotelStars: diagnosticStars(offer, "hotelStars"),
    hotels: (Array.isArray(offer.hotels) ? offer.hotels : []).slice(0, 20).map((hotel, index) => {
      const provenance = hotel?.classificationProvenance;
      return {
        index, selected: hotel?.selected === true,
        stars: diagnosticStars(hotel, "stars"),
        provenance: !provenance ? { state: "MISSING" } : {
          kind: ["source", "operator-correction"].includes(provenance.kind) ? provenance.kind : "REDACTED",
          sourceStars: diagnosticStars(provenance, "sourceStars"),
          value: diagnosticStars(provenance, "value"),
          sourceIds: Array.isArray(provenance.sourceIds) ? provenance.sourceIds.filter(id => typeof id === "string" && /^SRC-[1-8]$/.test(id)).slice(0, 8) : [],
          ...(typeof provenance.actorId === "string" && /^(?:USR|USER|U)-[a-z0-9-]{1,60}$/i.test(provenance.actorId) ? { actorId: provenance.actorId } : {}),
          ...(typeof provenance.correctedAt === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(provenance.correctedAt) ? { correctedAt: provenance.correctedAt } : {})
        }
      };
    })
  };
}

function diagnosticOfferVersion(value) {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value) ? value : null;
}

function diagnosticHttpOutcome(http, data) {
  const code = data?.details?.code || data?.error;
  const safeCodes = ["OFFER_VERSION_CONFLICT", "AYA_FLIGHT_DATA_CONFLICT", "AYA_FLIGHT_DATE_BLOCKED",
    "CHECKOUT_REFERENCE_INVALID", "CHECKOUT_HOTEL_RATE_MISMATCH", "CHECKOUT_COMMERCIAL_SCOPE_MISMATCH",
    "CHECKOUT_COMMERCIAL_SCOPE_UNAVAILABLE", "CHECKOUT_AMOUNT_OR_FX_MISMATCH", "FLIGHT_OPERATOR_PRICE_INVALID",
    "FLIGHT_PRICE_REFERENCE_INVALID", "FLIGHT_PRICE_ROUTE_MISMATCH", "FLIGHT_PRICE_ITINERARY_MISMATCH",
    "FLIGHT_PRICE_PASSENGERS_MISMATCH", "FLIGHT_PRICE_AMOUNT_OR_FX_MISMATCH", "FLIGHT_PRICE_MULTIPLE_CANDIDATES",
    "FLIGHT_PRICE_PROVENANCE_REQUIRED", "SMART_IMPORT_CLASSIFICATION_SOURCE_MISMATCH", "SMART_IMPORT_INTAKE_INVALID",
    "SMART_IMPORT_INTAKE_UNKNOWN", "SMART_IMPORT_INTAKE_AGENCY_MISMATCH", "SMART_IMPORT_INTAKE_UNRELATED",
    "SMART_IMPORT_INTAKE_STALE"];
  return {
    ...(Number.isInteger(http) && http >= 100 && http <= 599 && { http }),
    ...(safeCodes.includes(code) && { code })
  };
}

function assessOfferUpdateDiagnostic(report) {
  if (report.hotelOrderChanged) return { status: "UNKNOWN", firstObservedDivergence: null, checks: [] };
  const intents = new Map();
  for (const event of report.events) {
    if (event.type !== "blur") intents.set(event.hotelIndex, event.value);
  }
  const stages = [
    ["CANONICAL", report.beforeCollectForm],
    ["SERIALIZED_PUT", report.serializedPut],
    ["PUT_RESPONSE", report.update?.returned],
    ["SAME_VERSION_GET", report.readback?.state === "SAME_VERSION" ? report.readback.returned : null]
  ];
  const comparable = entry => ["VALUE", "UNKNOWN", "MISSING"].includes(entry?.state);
  const checks = stages.flatMap(([stage, snapshot], index) =>
    [...intents].sort(([a], [b]) => a - b).map(([hotelIndex, intent]) => {
      const before = index === 0 ? intent : stages[index - 1][1]?.hotels?.[hotelIndex]?.stars;
      const after = snapshot?.hotels?.[hotelIndex]?.stars;
      const status = !comparable(before) || !comparable(after) ? "UNKNOWN"
        : before.state === after.state && String(before.value ?? "").trim() === String(after.value ?? "").trim()
          ? "PASS" : "FAIL";
      return { stage, hotelIndex, status };
    }));
  const firstObservedDivergence = checks.find(check => check.status === "FAIL") || null;
  return { status: firstObservedDivergence ? "FAIL" : !checks.length || checks.some(check => check.status === "UNKNOWN")
    ? "UNKNOWN" : "PASS", firstObservedDivergence, checks };
}

function renderOfferUpdateDiagnostic() {
  const panel = $("offerUpdateDiagnostic");
  if (!panel) return;
  const enabled = canUseOfferUpdateDiagnostic();
  const diagnostic = enabled ? offerUpdateDiagnostic : null;
  panel.hidden = !enabled || (!editingOfferId && !diagnostic);
  $("armOfferUpdateDiagnostic").hidden = !editingOfferId || diagnostic?.state === "ARMED" || diagnostic?.state === "CAPTURING";
  $("copyOfferUpdateDiagnostic").hidden = !diagnostic || ["ARMED", "CAPTURING"].includes(diagnostic.state);
  $("offerUpdateDiagnosticJson").textContent = diagnostic ? JSON.stringify(diagnostic.report, null, 2) : "";
  if (!diagnostic) panel.open = false;
}

function armOfferUpdateDiagnostic() {
  if (!editingOfferId || !canUseOfferUpdateDiagnostic()) return;
  offerUpdateDiagnostic = { offerId: editingOfferId, state: "ARMED",
    report: { events: [], serverIntermediateNormalization: "UNOBSERVED",
      transaction: { offerId: /^OFF-\d{13}-[a-z0-9]{5}$/i.test(editingOfferId) ? editingOfferId : null,
        expectedVersion: null, putOfferVersion: null, getOfferVersion: null } } };
  renderOfferUpdateDiagnostic();
}

function copyOfferUpdateDiagnostic() {
  if (!canUseOfferUpdateDiagnostic() || !offerUpdateDiagnostic ||
      ["ARMED", "CAPTURING"].includes(offerUpdateDiagnostic.state)) return;
  copyText(JSON.stringify(offerUpdateDiagnostic.report, null, 2), "Diagnostic JSON");
}

for (const type of ["input", "change", "blur"]) {
  document.addEventListener(type, event => {
    try {
      const diagnostic = offerUpdateDiagnostic;
      if (!event.isTrusted || !diagnostic || diagnostic.state !== "ARMED" ||
          diagnostic.offerId !== editingOfferId || !canUseOfferUpdateDiagnostic() ||
          !event.target.matches?.("#hotelCards [data-classification-input]")) return;
      const hotelIndex = Number(event.target.dataset.classificationInput);
      if (!Number.isInteger(hotelIndex) || hotelIndex < 0 || hotelIndex >= Math.min(hotels.length, 20)) return;
      const events = diagnostic.report.events;
      if (events.length >= 30) events.shift();
      events.push({ type, hotelIndex, value: diagnosticStars({ value: event.target.value }, "value"),
        timestamp: new Date().toISOString() });
    } catch { /* Observation is optional. */ }
  }, true);
}

async function readOfferUpdateDiagnostic(diagnostic, result, http) {
  try {
    if (!canUseOfferUpdateDiagnostic() || offerUpdateDiagnostic !== diagnostic) return;
    diagnostic.report.transaction.putOfferVersion = diagnosticOfferVersion(result.offerVersion);
    diagnostic.report.update = { state: "RETURNED", ...diagnosticHttpOutcome(http, result),
      returned: diagnosticClassification(result.offer) };
    const response = await fetch(`/api/offers/${encodeURIComponent(diagnostic.offerId)}`,
      { cache: "no-store", credentials: "same-origin", redirect: "error", signal: AbortSignal.timeout(5000) });
    if (!response.ok) {
      const data = await response.json().catch(() => null);
      diagnostic.report.readback = { state: "UNKNOWN", ...diagnosticHttpOutcome(response.status, data) };
    } else {
      const data = await response.json();
      const putVersion = diagnostic.report.transaction.putOfferVersion;
      const getVersion = diagnosticOfferVersion(data.offerVersion);
      diagnostic.report.transaction.getOfferVersion = getVersion;
      const sameVersion = Boolean(putVersion && getVersion === putVersion);
      diagnostic.report.readback = {
        state: sameVersion ? "SAME_VERSION" : "UNKNOWN",
        ...diagnosticHttpOutcome(response.status, data),
        versionDrift: putVersion && getVersion ? !sameVersion : null,
        ...(data.offer ? { returned: diagnosticClassification(data.offer) } : {})
      };
    }
  } catch {
    diagnostic.report.readback = { state: "UNKNOWN" };
  } finally {
    diagnostic.report.assessment = assessOfferUpdateDiagnostic(diagnostic.report);
    diagnostic.state = "COMPLETE";
    if (offerUpdateDiagnostic === diagnostic) renderOfferUpdateDiagnostic();
  }
}

function setEditMode(offerId = null, offerVersion = null, completedDiagnostic = null) {
  offerUpdateDiagnostic = completedDiagnostic;
  editingOfferId = offerId;
  try { renderOfferUpdateDiagnostic(); } catch { /* Saving and editing remain available. */ }
  editingOfferVersion = offerId ? offerVersion : null;
  const isEditing = Boolean(offerId);
  if (!isEditing) {
    window.currentValidationWarnings = [];
    offerEditPricing = null;
  }
  offerEditSnapshot = isEditing ? editorialSnapshot(collectForm()) : null;
  if (isEditing) setCreateSurfaceOpen(true);

  if ($("formTitle")) $("formTitle").textContent = isEditing ? "Edit Offer" : "Create Offer";
  if ($("editBanner")) {
    $("editBanner").style.display = isEditing ? "block" : "none";
    $("editBanner").textContent = isEditing
      ? `Editing ${offerId}. Update will change this offer instead of creating a new one.`
      : "";
  }
  if ($("saveOfferBtn")) {
    $("saveOfferBtn").textContent = isEditing ? "Update Offer" : "Save Offer";
    $("saveOfferBtn").dataset.capability = isEditing ? "offers.update" : "offers.create";
    $("saveOfferBtn").dataset.capabilityLabel = isEditing ? "Your role cannot update offers" : "Your role cannot create offers";
  }
  if ($("cancelEditBtn")) $("cancelEditBtn").style.display = isEditing ? "inline-block" : "none";
  reflectCapabilities();
  updateCreateSurfaceSummary();
  resetHotelPersistenceEditor();
  $("noticeReviewPanel")?.replaceChildren();
}

function setCreateSurfaceOpen(isOpen = true) {
  createSurfaceOpen = Boolean(isOpen);
  $("createSurface")?.classList.toggle("collapsed", !createSurfaceOpen);
  $("createSurfaceBody")?.setAttribute("aria-hidden", createSurfaceOpen ? "false" : "true");
  if ($("createSurfaceToggle")) $("createSurfaceToggle").textContent = createSurfaceOpen ? "Collapse" : "+ New Offer";
  updateCreateSurfaceSummary();
}

function toggleCreateSurface() {
  setCreateSurfaceOpen(!createSurfaceOpen);
}

function updateCreateSurfaceSummary() {
  const summary = $("createSurfaceSummary");
  if (!summary) return;
  const destination = $("destination")?.value || "No destination";
  const client = $("clientName")?.value || "No client";
  const mode = editingOfferId ? "Editing" : "Ready";
  summary.textContent = createSurfaceOpen ? `${mode}: ${destination} · ${client}` : "Creation surface collapsed";
}

function populateForm(offer = {}) {
  appliedSmartImportIntakeId = offer.smartImportIntakeId || "";
  const flight = firstItem(offer.flights || offer.flightOptions);
  const hotel = firstItem(offer.hotels || offer.hotelOptions);
  flights = Array.isArray(offer.flights) && offer.flights.length ? offer.flights.map((item) => ({ ...item })) : (flight.airline || flight.route || flight.price ? [{ ...flight, price: Number(flight.price ?? offer.flightPrice ?? 0) }] : []);
  flights = flights.map(normalizeFlightFields);
  hotels = Array.isArray(offer.hotels) && offer.hotels.length
    ? offer.hotels.map((item) => ({ ...item }))
    : (hotel.name || hotel.price ? [{ ...hotel, price: Number(offer.hotelPrice || hotel.price || 0), selected: true }] : []);
  hotels = dedupeHotelOptionImages(hotels);
  const selectedHotelIndex = hotels.findIndex((item) => item.selected);
  hotels = hotels.map((item, index) => ({
    ...item,
    selected: selectedHotelIndex >= 0 ? index === selectedHotelIndex : index === 0
  }));
  renderFlightCards();
  renderHotelCards();

  setValue("clientName", offer.clientName);
  setValue("clientPhone", offer.clientPhone);
  setValue("destination", offer.destination);
  setValue("travelDates", offer.travelDates);
  setValue("guests", offer.guests);
  setValue("status", offer.status || "draft");
  setValue("currency", offer.currency || "EUR");

  setValue("flightAirline", flight.airline);
  setValue("flightRoute", flight.route || offer.flightRoute);
  setValue("flightDeparture", flight.departure);
  setValue("flightArrival", flight.arrival);
  setValue("flightBaggage", flight.baggage ?? offer.flightBaggage);
  setValue("flightNotes", flight.notes);

  setValue("hotelName", hotel.name || offer.hotel);
  setValue("hotelStars", hotel.stars);
  setValue("hotelArea", hotel.area);
  setValue("hotelDistance", hotel.distance);
  setValue("hotelRoom", hotel.room);
  setValue("hotelMeal", hotel.meal);
  setValue("hotelRoomsLeft", hotel.roomsLeft);
  setValue("hotelDescription", hotel.description);
  setValue("hotelImages", uniqueHotelImages(collectHotelImageAliases(hotel)).join("\n"));
  if ($("smartImportRecoveryId")) $("smartImportRecoveryId").value = appliedSmartImportIntakeId;

  setValue("destinationDescription", offer.destinationDescription);
  setValue("notes", offer.notes);
  const { sumCommercialAmounts } = globalThis.GT63PresentationViewModel;
  const savedFlightPrice = offer.flightPrice == null || offer.flightPrice === ""
    ? sumCommercialAmounts(flights.map(item => item.price)) : Number(offer.flightPrice);
  setValue("flightPrice", savedFlightPrice.toFixed(2));
  setValue("hotelPrice", Number(offer.hotelPrice || hotel.price || 0).toFixed(2));
  setValue("transferPrice", Number(offer.transferPrice || 0).toFixed(2));
  setValue("markupPercent", Number(offer.markupPercent || 0).toFixed(2));
  setValue("finalPrice", offer.finalOverride ? Number(offer.finalPrice || 0).toFixed(2) : "");
  setValue("validForDays", offer.validForDays || 1);
  setValue("customValidUntil", "");

  offerEditPricing = {
    componentPrices: JSON.stringify(flights.map(item => item.price)),
    historicalFinal: typeof offer.finalOverride !== "boolean" && Number(offer.finalPrice) > 0
      ? Number(offer.finalPrice) : null,
    inputs: null
  };
  syncLegacyFieldsFromBuilder();
  offerEditPricing.inputs = JSON.stringify([num("flightPrice"), num("hotelPrice"), num("transferPrice"),
    num("markupPercent"), $("currency")?.value || "EUR", $("finalPrice")?.value]);
  calculatePricing();
}

function renderNoticeReview(id, review) {
  const panel = $("noticeReviewPanel");
  if (!panel) return;
  panel.replaceChildren();
  if (!review?.notices?.length) return;
  const heading = document.createElement("h3");
  heading.textContent = "Преглед на предупрежденията";
  panel.append(heading);
  for (const notice of review.notices) {
    const row = document.createElement("div");
    const diagnostic = document.createElement("p");
    diagnostic.textContent = notice.message;
    const state = document.createElement("p");
    state.textContent = notice.classification;
    row.append(diagnostic, state);
    for (const [classification, label] of [
      ["INTERNAL_DIAGNOSTIC", "Вътрешна диагностика"],
      ["CLIENT_MATERIAL_CONDITION", "Клиентско условие"],
      ["UNRESOLVED", "За преглед"]
    ]) {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.capability = "users.manage";
      button.textContent = label;
      button.addEventListener("click", async () => {
        if (editingOfferId !== id) return;
        let clientText;
        if (classification === "CLIENT_MATERIAL_CONDITION") {
          clientText = window.prompt("Въведете точния текст за клиента с всички срокове, суми, валути и условия.", notice.decision?.clientText || "");
          if (!clientText?.trim() || !window.confirm("Потвърждавате ли, че текстът запазва всички материални условия?")) return;
        }
        try {
          const result = await fetchJson(`/api/offers/${encodeURIComponent(id)}/notice-classification`, {
            method: "PATCH", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ expectedVersion: editingOfferVersion, noticeId: notice.id, classification, clientText, confirmed: Boolean(clientText) })
          });
          if (editingOfferId !== id) return;
          editingOfferVersion = result.offerVersion;
          const offer = getOfferById(id);
          if (offer) offer.unresolvedNoticeCount = result.noticeReview.unresolved;
          renderNoticeReview(id, result.noticeReview);
        } catch (error) {
          alert(error.message);
        }
      });
      row.append(button);
    }
    panel.append(row);
  }
  reflectCapabilities();
}

async function editOffer(id) {
  try {
    const data = await fetchJson(`/api/offers/${id}`);
    populateForm(data.offer || {});
    window.currentValidationWarnings = [...(data.offer.legacyNoticeWarnings ?? data.offer.validationWarnings ?? [])];
    setEditMode(id, data.offerVersion);
    renderNoticeReview(id, data.offer.noticeReview);
    window.scrollTo({ top: 0, behavior: "smooth" });
  } catch (error) {
    alert(`Edit failed: ${error.message}`);
  }
}

function cancelEdit() {
  setEditMode(null);
  clearForm();
  setCreateSurfaceOpen(false);
}

async function importData() {
  if (!hasCapability("imports.run")) {
    alert("Your role cannot run imports.");
    return;
  }

  const flightUrl = $("flightUrl")?.value.trim() || "";
  const hotelUrl = $("hotelUrl")?.value.trim() || "";

  if (!flightUrl && !hotelUrl) {
    alert("Paste at least one URL.");
    return;
  }

  try {
    const data = await fetchJson("/api/import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ flightUrl, hotelUrl })
    });

    if (data.flight) {
      if ($("flightRoute")) $("flightRoute").value = data.flight.route || $("flightRoute").value || "";
      if ($("flightAirline")) $("flightAirline").value = data.flight.airline || $("flightAirline").value || "";
      if (data.flight.dates && $("travelDates") && !$("travelDates").value) {
        $("travelDates").value = data.flight.dates;
      }
    }

    if (data.hotel && $("hotelName")) {
      $("hotelName").value = data.hotel.name || $("hotelName").value || "";
    }

    calculatePricing();
    alert("URL data imported.");
  } catch (error) {
    alert(`Import failed: ${error.message}`);
  }
}

async function applyFlightImportResult(data = {}, successMessage = "Flight screenshot imported successfully.") {
    const reviewed = await reviewFlightDateConsistencyUI(data.flight || {});
    if (!reviewed) return false;
    const f = normalizeFlightFields(reviewed);
    const flightPrice = getImportedFlightPrice(data, f);
    const importWarnings = getFlightImportWarnings(data);
    const blockingWarnings = getBlockingFlightImportWarnings(f, flightPrice);
    if (blockingWarnings.length) {
      alert(formatBlockedFlightImportMessage(blockingWarnings, importWarnings));
      return false;
    }
    mergeCurrentValidationWarnings(importWarnings);
    console.log("FLIGHT IMPORT RESPONSE:", {
      flightAirline: f.airline,
      flightRoute: f.route,
      flightPrice
    });
    const selectedDestination = getDestinationValue();

    if (!destinationMatchesFlight(selectedDestination, f)) {
      alert(
        `Flight screenshot does not match the selected destination.\n\n` +
        `Destination: ${selectedDestination || "-"}\n` +
        `Flight: ${f?.route || "-"}\n\n` +
        `Import stopped. Select the matching flight screenshot or change Destination.`
      );
      return false;
    }

    if ($("flightAirline")) $("flightAirline").value = f.airline || "";
    if ($("flightRoute")) $("flightRoute").value = f.route || "";
    if ($("mainFlightRoute")) $("mainFlightRoute").value = f.route || "";
    if ($("flightDeparture")) $("flightDeparture").value = f.departure || "";
    if ($("flightArrival")) $("flightArrival").value = f.arrival || "";
    setAdminBaggageInput("flightBaggage", f.baggage || "");
    if ($("flightNotes")) $("flightNotes").value = f.notes || "";
    setValue("flightPrice", flightPrice.toFixed(2));
    await addFlight({ ...f, price: flightPrice });

    calculatePricing();
    if (shouldReviewFlightImport(data) && importWarnings.length) {
      alert(`Flight screenshot imported, but needs operator review:\n\n${importWarnings.join("\n")}`);
    } else {
      alert(successMessage);
    }
    return true;
}

async function uploadFlightImage() {
  if (!hasCapability("imports.run")) {
    alert("Your role cannot run imports.");
    return;
  }

  const input = $("flightImage");
  const files = Array.from(input?.files || []);

  if (!files.length) {
    alert("Select at least one flight screenshot first.");
    return;
  }

  try {
    const formData = new FormData();
    files.slice(0, 4).forEach((file) => formData.append("image", file));
    formData.append("destination", $("destination")?.value || "");

    const data = await fetchJson("/api/import-image", {
      method: "POST",
      body: formData
    });

    console.log("FLIGHT OCR DATA:", data);
    await applyFlightImportResult(data, "Flight screenshot imported successfully.");
  } catch (error) {
    console.error("Flight image import failed:", error);
    alert(`Error: ${error.message}`);
  }
}

function formatGeminiComparisonLine(label, item = {}) {
  return `${label}: parser=${item.parser || item.parser === 0 ? item.parser : "-"} | gemini=${item.gemini || item.gemini === 0 ? item.gemini : "-"} | ${item.match ? "match" : "diff"}`;
}

async function uploadFlightImageGeminiTest() {
  if (!hasCapability("imports.run")) {
    alert("Your role cannot run imports.");
    return;
  }

  const input = $("flightImage");
  const files = Array.from(input?.files || []);

  if (!files.length) {
    alert("Select at least one flight screenshot first.");
    return;
  }

  try {
    const formData = new FormData();
    files.slice(0, 4).forEach((file) => formData.append("image", file));
    formData.append("destination", $("destination")?.value || "");

    const data = await fetchJson("/api/import-image-gemini-test", {
      method: "POST",
      body: formData
    });

    console.log("GEMINI VISION TEST DATA:", data);
    const comparison = data.comparison || {};
    const message = [
      "Gemini Vision Test complete.",
      "",
      formatGeminiComparisonLine("Route", comparison.route),
      formatGeminiComparisonLine("Price", comparison.price),
      `Dates: parser=${(comparison.dates?.parser || []).join(" / ") || "-"} | gemini=${(comparison.dates?.gemini || []).join(" / ") || "-"} | ${comparison.dates?.match ? "present" : "missing"}`,
      formatGeminiComparisonLine("Segments", comparison.segments),
      formatGeminiComparisonLine("Airline", comparison.airline),
      "",
      "Type GEMINI to use Gemini result.",
      "Type PARSER to use parser result.",
      "Cancel = do not apply anything."
    ].join("\n");

    const choice = window.prompt(message, "GEMINI");
    if (choice === null) return;
    const normalizedChoice = String(choice || "").trim().toLowerCase();
    if (!["gemini", "parser"].includes(normalizedChoice)) {
      alert("Gemini Vision Test cancelled. Type GEMINI or PARSER next time.");
      return;
    }

    const selected = normalizedChoice === "gemini"
      ? {
          flight: data.gemini?.flight || {},
          flightPrice: Number(data.gemini?.flight?.price || data.gemini?.canonical?.price || 0) || 0,
          operatorWarnings: [],
          risk: { requiresOperatorReview: false, warnings: [] }
        }
      : {
          flight: data.parser?.flight || {},
          flightPrice: Number(data.parser?.flight?.price || 0) || 0,
          flightConfidence: data.parser?.flightConfidence,
          operatorWarnings: data.parser?.operatorWarnings || []
        };

    await applyFlightImportResult(
      selected,
      normalizedChoice === "gemini"
        ? "Gemini Vision result applied to the offer."
        : "Parser result applied to the offer."
    );
  } catch (error) {
    console.error("Gemini Vision Test failed:", error);
    alert(`Gemini Vision Test failed: ${error.message}`);
  }
}

function universalWarningText(warning = "") {
  const text = String(warning || "").trim();
  if (!text) return "";
  if (/[А-Яа-я]/.test(text)) return text;
  if (/price|fare|amount|currency/i.test(text)) return "Проверете цената.";
  if (/date|time|departure|arrival/i.test(text)) return "Проверете датите и часовете.";
  if (/hotel|room|check/i.test(text)) return "Проверете данните за хотела.";
  if (/flight|segment|airport|route/i.test(text)) return "Проверете данните за полета.";
  return text;
}

function hotelImageCandidatePreview(candidate) {
  const safe = value => typeof value === "string" && /^(?:https?:\/\/|\/images\/hotel-cache\/[a-f0-9]{64}\.jpg$)/i.test(value) ? escapeHtml(value) : "";
  const thumb = safe(candidate.thumbnailUrl);
  const source = safe(candidate.sourcePage);
  return `<span style="display:block;margin:.5rem 0">
    ${thumb ? `<img src="${thumb}" alt="" width="96" height="64" loading="lazy" referrerpolicy="no-referrer">` : ""}
    ${escapeHtml(candidate.title || "Снимка без заглавие")} · ${escapeHtml(candidate.status)}
    ${candidate.available === false ? '<strong>Снимката е недостъпна</strong>' : ""}
    ${source ? `<a href="${source}" target="_blank" rel="noopener noreferrer">${escapeHtml(candidate.source || "Страница източник")}</a>` : ""}
  </span>`;
}

function renderUniversalTravelReview(data = {}, files = []) {
  latestUniversalTravelIntake = data;
  latestUniversalTravelObjectUrls.forEach((url) => URL.revokeObjectURL(url));
  latestUniversalTravelObjectUrls = files.map((file) => URL.createObjectURL(file));

  const reviewTarget = data.reviewTarget || "universalTravelReview";
  const box = $(reviewTarget);
  if (!box) return;

  const candidates = data.flightCandidates || [];
  const candidate = candidates[data.selectedFlightIndex || 0];
  const flight = candidate?.flight || data.offerFlight || {};
  const hotel = data.offerHotel || {};
  const hotelAuthority = hotel.sourceAuthority || {};
  const hotelOptions = data.offerHotelOptions?.length ? data.offerHotelOptions : (hotel.name ? [hotel] : []);
  const hotelSourceLinks = [...new Set([...(data.hotelLinks || []),hotel.url].filter(Boolean))];
  const sourceCurrencies = [...new Set([candidate?.checkoutBinding ? "" : flight.currency, ...hotelOptions.map(h=>h.currency || h.propertyRate?.currency)].filter(c=>c && c !== "EUR"))];
  const occupancyFindings = globalThis.AYAHotelOccupancy.insufficient({ guests: $("guests")?.value, hotels: hotelOptions });
  const warnings = Array.from(new Set([...(data.warnings || []).map(universalWarningText),
    ...occupancyFindings.map(item => [item.hotelId, item.warning].filter(Boolean).join(" — "))].filter(Boolean)));
  const sources = Array.isArray(data.sources) ? data.sources : [];
  const hasFlight = Boolean(flight.route || flight.airline || (flight.outboundSegments || []).length || (flight.inboundSegments || []).length);
  const showFlight = hasFlight || Boolean(candidate);
  const hasHotel = Boolean(hotel.name || hotel.area || hotel.room || hotel.price);

  box.innerHTML = `
    <div class="upload-box" style="margin-top: 12px;">
      <h3>${data.mode === "GT63_SMART_IMPORT" ? "Smart Import Review" : "Universal Intake Review"}</h3>
      <div class="muted">${data.mode === "GT63_SMART_IMPORT" ? "Review recognized flight and hotel details before using the result." : "Test mode. Review and edit before using the result."}</div>
      ${data.mode === "GT63_SMART_IMPORT" && data.intakeId ? `<div class="notice ${data.recoveryVerified ? "notice-success" : "warning"}"><strong>Intake ID:</strong> <code>${escapeHtml(data.intakeId)}</code> <button type="button" onclick="navigator.clipboard.writeText('${escapeHtml(data.intakeId)}')">Copy ID</button><div>${data.recoveryVerified ? "Original evidence archive verified and recoverable." : "Extraction succeeded; future recovery is not verified. Retain the original screenshots."}</div></div>` : ""}

      <div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; margin: 12px 0;">
        ${latestUniversalTravelObjectUrls.map((url, index) => `
          <div>
            <img src="${url}" alt="Original screenshot ${index + 1}" style="width:100%; max-height:220px; object-fit:contain; border:1px solid rgba(148,163,184,.35); border-radius:8px; background:#020617;" />
            <div class="muted">${escapeHtml(sources[index]?.sourceType || "unknown")} · ${escapeHtml(sources[index]?.originalFilename || files[index]?.name || `Screenshot ${index + 1}`)}</div>
            ${sources[index]?.confidence || sources[index]?.reason ? `<div class="muted">${Math.round(Number(sources[index]?.confidence || 0) * 100)}% · ${escapeHtml(sources[index]?.reason || "")}</div>` : ""}
          </div>
        `).join("")}
      </div>

      ${warnings.length ? `
        <div class="warning" style="margin: 10px 0;">
          ${warnings.map((warning) => `<div>• ${escapeHtml(warning)}</div>`).join("")}
        </div>
      ` : `<div class="muted">Няма критични предупреждения от импорта.</div>`}

      ${data.flightSourceReview ? `<section data-flight-source-review><h4>Полетен линк — вътрешен преглед</h4>
        ${(data.flightSourceReview.warnings || []).map(value=>`<div class="muted">${escapeHtml(value)}</div>`).join("")}
        ${(data.flightSourceReview.comparisons || []).map(item=>`<div><strong>${escapeHtml(item.field)} — ${escapeHtml(item.status)}</strong><br>URL подсказка: ${escapeHtml(item.urlValue)}<br>Скрийншот: ${escapeHtml(item.screenshotValue || "UNKNOWN")}</div>`).join("")}
        <div class="muted">Всички сегменти, цена, наличност и резервация: UNKNOWN спрямо URL.</div></section>` : ""}
      ${hotelSourceLinks.map(link=>`<div class="muted">Линк към хотел: <a href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer" style="color:#93c5fd">${escapeHtml(link)}</a></div>`).join("")}
      <div class="muted" style="display:grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 8px; margin: 10px 0;">
        <div><strong>Flight source:</strong> ${escapeHtml([flight.sourceAuthority?.flightPrimary || "unknown", flight.sourceAuthority?.extractionPath].filter(Boolean).join(" / "))}</div>
        <div><strong>Hotel source:</strong> ${escapeHtml(Object.hasOwn(hotelAuthority, "imageEnrichment") ? hotelAuthority.hotelPrimary : "unknown")}</div>
        <div><strong>Hotel image enrichment:</strong> ${escapeHtml(hotelAuthority.imageEnrichment || "none")}</div>
      </div>

      <div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 12px; margin-top: 12px;">
        <section>
          <h3>Flight Details</h3>
          ${showFlight ? `
            ${!hasFlight ? `<p class="warning">Попълнете проверените полетни данни. Операторската цена и въведените данни не са потвърдени от доставчик.</p>` : ""}
            <label>Airline</label>
            <input id="universalFlightAirline" value="${escapeHtml(candidate?.itineraryEvidence ? "" : flight.airline || "")}" />
            <label>Route</label>
            <input id="universalFlightRoute" value="${escapeHtml(candidate?.itineraryEvidence ? "" : flight.route || "")}" />
            <label>Outbound</label>
            <input id="universalFlightDeparture" value="${escapeHtml(candidate?.itineraryEvidence ? "" : flight.departure || "")}" />
            <label>Inbound</label>
            <input id="universalFlightArrival" value="${escapeHtml(candidate?.itineraryEvidence ? "" : flight.arrival || "")}" />
            <label>Baggage</label>
            <input id="universalFlightBaggage" value="${escapeHtml(adminBaggageText(flight.baggage))}" />
            <label>Flight Price (${escapeHtml(flight.currency || "неизвестна валута")})</label>
            <input id="universalFlightPrice" type="number" step="0.01" value="${Number(flight.price || 0) || ""}" ${candidate ? "readonly" : ""} />
            ${candidate ? `<label>Операторска полетна цена в EUR
              <input id="reviewFlightOperatorPrice" type="number" min="0.01" step="0.01" placeholder="Въведете изрично след проверка" />
            </label>
            ${(candidate.warnings || []).map(warning => `<p class="warning">${warning === "FLIGHT_EXTRACTION_INCOMPLETE" ? "Непълно извличане. Прегледайте източника и въведете потвърдени маршрут и дати." : "Цената изисква преглед"} (${escapeHtml(warning)}).</p>`).join("")}
            ${Object.entries(candidate.itineraryEvidence || {}).map(([direction, segments]) =>
              segments.map(segment => `<p>${escapeHtml([...(candidate.sourceIds || []), direction === "outbound" ? "Отиване" : "Връщане",
                ...["from", "to", "departure", "arrival", "airline", "flightNumber", "transferBefore"].map(key => segment[key] || "?")
              ].join(" · "))}</p>`).join("")).join("")}
            ${(candidate.observations || []).map(item => `<p>${escapeHtml([item.sourceId, item.label, item.text, item.priceUnit, item.routeScope, item.componentRole].filter(Boolean).join(" · "))}</p>`).join("")}` : ""}
            ${flight.displayBg?.itineraryText ? `<pre class="flight-segment-summary" style="white-space:pre-wrap; line-height:1.45;">${escapeHtml(flight.displayBg.itineraryText)}</pre>` : ""}
          ` : `<div class="muted">Не е открит видим полет.</div>`}
        </section>

        <section>
          <h3>Hotel Details</h3>
          ${hasHotel ? `
            <label>Hotel Name</label>
            <input id="universalHotelName" value="${escapeHtml(hotel.name || "")}" />
            <label>Hotel classification (source evidence or operator correction)</label>
            <input id="universalHotelStars" placeholder="Unknown" value="${escapeHtml(hotel.stars || "")}" />
            <label>Area</label>
            <input id="universalHotelArea" value="${escapeHtml(hotel.area || "")}" />
            <label>Room</label>
            <input id="universalHotelRoom" value="${escapeHtml(hotel.room || "")}" />
            <label>Meal</label>
            <input id="universalHotelMeal" value="${escapeHtml(hotel.meal || "")}" />
            <label>Hotel Price (${escapeHtml(hotel.currency || "неизвестна валута")})</label>
            <input id="universalHotelPrice" readonly type="number" step="0.01" value="${Number(hotel.price || 0)}" />
            <label>Description</label>
            <textarea id="universalHotelDescription" rows="4">${escapeHtml(hotel.description || "")}</textarea>
            ${hotelAuthority.serpApiImages ? `<div class="muted">SerpAPI images: ${Number(hotelAuthority.serpApiImages || 0)}</div>` : ""}
          ` : `<div class="muted">Не е открит видим хотел.</div>`}
        </section>
      </div>

      ${candidates.length > 1 ? `<label>Полетен вариант за калкулация
        <select id="reviewFlightCandidate"><option value="" ${data.selectedFlightIndex == null ? "selected" : ""} disabled>Изберете полетен вариант</option>${candidates.map((candidate, index) =>
          `<option value="${index}" ${index === data.selectedFlightIndex ? "selected" : ""}>${escapeHtml(candidate.provider || candidate.sourceIds.join(", "))} · ${escapeHtml(formatPrice(candidate.flight.price, candidate.flight.currency))}</option>`
        ).join("")}</select></label>` : ""}
      ${hotelOptions.map(h => h.checkoutOcr?.conflict).filter(Boolean).map(conflict =>
        `<p><strong>${escapeHtml(conflict.sourceId)}: несъответствие в броя стаи.</strong>
        Vision: ${escapeHtml(String(conflict.reportedRooms))}, OCR: ${escapeHtml(String(conflict.observedRooms))}.
        ${conflict.headings.map(words => escapeHtml(words.map(word => word.text).join(" "))).join(" · ")}.
        Проверете оригинала и заетостта. „Операторска цена“ потвърждава само цената. Заетостта се проверява отделно.</p>`).join("")}
      ${hotelOptions.some(h => h.checkoutOcr?.status === "unavailable") ? "<p>OCR проверката на заетостта не е налична за част от checkout документите.</p>" : ""}
      ${hotelOptions.length ? `<section><h3>Всички хотелски варианти</h3>${hotelOptions.map((h,i)=>`<label>${escapeHtml([h.name, h.address, h.room, h.ratePlan, h.checkoutSourceId || h.propertyRate?.sourceId].filter(Boolean).join(" · "))} — ${escapeHtml(h.currency || h.propertyRate?.currency || "въведете проверена цена в EUR")}
        ${h.propertyRate ? `<small>Наблюдавана тарифа, изисква операторско потвърждение. ${escapeHtml([h.nights ? h.nights + " нощувки" : "Нощувки за проверка", globalThis.AYAHotelOccupancy.label(h.occupancy), h.stayDates ? (typeof h.stayDates === "string" ? h.stayDates : JSON.stringify(h.stayDates)) : "Дати за проверка", h.meal || "Хранене за проверка", h.stars || "Категоризация за проверка"].join(" · "))}</small>` : ""}
        <input id="reviewHotelPrice${i}" type="number" step="0.01" value="${Number(h.propertyRate?.amount ?? h.price) || ""}" />${Array.isArray(h.priceEvidence) ? `<span><input id="reviewHotelOperator${i}" type="checkbox" /> Операторска цена</span>` : ""}${h.checkoutBinding && h.currency !== "EUR" ? `<small>Курс при импорта: ${escapeHtml(String(h.checkoutBinding.rate))} · ${escapeHtml(formatPrice(h.checkoutBinding.eurPrice, "EUR"))}</small>` : ""}${(h.priceEvidence || []).map(e => `<small>${escapeHtml([e.sourceId, e.label, e.text, e.role].filter(Boolean).join(" · "))}</small>`).join("")}</label>`).join("")}</section>` : ""}
      ${hotelOptions.filter(hotel => hotel.imageCandidates?.length).map(hotel =>
        `<details><summary>Кандидат-снимки · ${escapeHtml(hotel.name)}</summary>
          <p>Сверете страницата източник и адреса. Потвърждението е достъпно след Save и Reopen.</p>
          ${hotel.imageCandidates.map(hotelImageCandidatePreview).join("")}</details>`).join("")}
      ${(data.propertyReview || []).map((property, index) => `<label>${escapeHtml([property.sourceId, property.name,
        property.address || "без адрес", property.conflict ? "Противоречащи условия" : "Нееднозначна връзка",
        property.transferOnRequest === true ? "трансфер при заявка" : property.transferOnRequest === false ? "трансфер не се предлага" : ""].filter(Boolean).join(" · "))}
        ${property.conflictFields?.length ? `<small>${escapeHtml([
          ...property.conflictFields.map(field => ({ dates: "Дати", occupancy: "Заетост", price: "Цена" })[field]),
          property.room, property.ratePlan, property.priceText, property.stayDates && JSON.stringify(property.stayDates),
          globalThis.AYAHotelOccupancy.label(property.occupancy)
        ].filter(Boolean).join(" · "))}</small>` : ""}
        <select id="reviewProperty${index}">
          <option value="">Изберете свързване или изключване</option>
          <option value="exclude">Изключи този документ</option>
          ${hotelOptions.map((option, optionIndex) => property.candidateSourceIds.includes(option.checkoutSourceId)
            ? `<option value="${optionIndex}">${escapeHtml([option.checkoutSourceId, option.name, option.address, option.room, option.ratePlan].filter(Boolean).join(" · "))}</option>` : "").join("")}
        </select></label>`).join("")}
      ${sourceCurrencies.length ? `<section class="warning"><h3>Превалутиране към EUR</h3><div id="reviewExchangeRateStatus">Зареждане на дневните курсове…</div><p>Проверете или променете курса: колко единици от изходната валута са 1 EUR. Сумите се запазват в оригиналната валута и се превалутират само с този курс.</p>${sourceCurrencies.map((c,i)=>`<label>1 EUR = ${escapeHtml(c)}<input id="reviewExchangeRate${i}" data-source-currency="${escapeHtml(c)}" type="number" step="any" min="0" placeholder="Курс" /></label>`).join("")}</section>` : ""}
      <div class="actions" style="margin-top: 12px;">
        <button type="button" onclick="applyUniversalTravelIntakeResult()">Use Result</button>
        <button type="button" class="secondary" onclick="$('${escapeHtml(reviewTarget)}').innerHTML=''">Cancel</button>
      </div>

      <details style="margin-top: 12px;">
        <summary>Admin/debug JSON</summary>
        <pre style="white-space:pre-wrap; max-height:360px; overflow:auto;">${escapeHtml(JSON.stringify({
          intakeId: data.intakeId,
          confidence: data.confidence,
          sources: data.sources,
          flight: candidate ? {
            representation: candidates.length > 1 && data.selectedFlightIndex == null
              ? "normalized-preview-candidate" : "normalized-selected-candidate",
            candidateId: candidate.candidateId,
            provider: candidate.provider, sourceIds: candidate.sourceIds, flight: candidate.flight,
            observations: candidate.observations, itineraryEvidence: candidate.itineraryEvidence, priceReview: candidate.priceReview, warnings: candidate.warnings || []
          } : data.flight,
          hotel: data.hotel,
          sourceAuthority: {
            flight: flight.sourceAuthority || {},
            hotel: hotel.sourceAuthority || {}
          },
          parser: data.parser,
          evidence: data.evidence
        }, null, 2))}</pre>
      </details>
    </div>
  `;
  if (showFlight) setAdminBaggageInput("universalFlightBaggage", flight.baggage || "");
  if (sourceCurrencies.length) loadReviewExchangeRates(data, sourceCurrencies);
  $("reviewFlightCandidate")?.addEventListener("change", event => {
    const hotelFields = ["universalHotelName", "universalHotelArea", "universalHotelRoom",
      "universalHotelMeal", "universalHotelStars", "universalHotelDescription", ...hotelOptions.map((_, index) => "reviewHotelPrice" + index),
      ...(data.propertyReview || []).map((_, index) => "reviewProperty" + index)];
    const edits = hotelFields.map(id => [id, $(id)?.value]);
    const operatorPrices = hotelOptions.map((_, i) => $("reviewHotelOperator" + i)?.checked);
    renderUniversalTravelReview({ ...data, selectedFlightIndex: Number(event.target.value) }, files);
    for (const [id, value] of edits) if (value !== undefined && $(id)) $(id).value = value;
    operatorPrices.forEach((checked, i) => { if ($("reviewHotelOperator" + i)) $("reviewHotelOperator" + i).checked = checked; });
  });
}

async function loadReviewExchangeRates(data, currencies) {
  const status = $("reviewExchangeRateStatus");
  try {
    const quote = await fetchJson("/api/exchange-rates?currencies=" + currencies.join(","));
    if (latestUniversalTravelIntake !== data || !status?.isConnected) return;
    currencies.forEach((currency,index)=> {
      const input=$("reviewExchangeRate"+index);
      if (input && !input.value && quote.rates[currency]>0) {
        input.value=quote.rates[currency];
        input.dataset.quoteRate=String(quote.rates[currency]);
        input.dataset.quoteDate=quote.updatedAt;
      }
    });
    status.innerHTML=`Дневен ориентировъчен курс от ${escapeHtml(new Date(quote.updatedAt).toLocaleString("bg-BG"))}. <a href="https://www.exchangerate-api.com" target="_blank" rel="noopener">Rates By Exchange Rate API</a>${quote.missing.length ? " · Няма курс за: "+escapeHtml(quote.missing.join(", ")) : ""}`;
  } catch(error) { if(latestUniversalTravelIntake===data && status?.isConnected) status.textContent="Автоматичният курс не е достъпен. Въведете ръчно проверен курс."; }
}

function renderUniversalTravelError(error = {}) {
  const box = $(error.reviewTarget || "universalTravelReview");
  if (!box) return;
  const stage = error.stage || error.response?.stage || "unknown";
  const reason = error.reason || error.response?.reason || error.message || "Universal Intake failed";
  const details = error.details || error.response?.details || error.message || "-";
  const requestId = error.requestId || error.response?.requestId || "-";
  box.innerHTML = `
    <div class="upload-box warning" style="margin-top: 12px;">
      <h3>Universal Intake Error</h3>
      <p><strong>Stage:</strong><br>${escapeHtml(stage)}</p>
      <p><strong>Reason:</strong><br>${escapeHtml(reason)}</p>
      <p><strong>Details:</strong><br>${escapeHtml(details)}</p>
      <p><strong>Reference:</strong><br>${escapeHtml(requestId)}</p>
    </div>
  `;
}

function addSmartImportHotelLink() {
  const box=$("smartImportHotelLinks");
  if (!box) return;
  const row=document.createElement("div");
  row.dataset.hotelLinkRow="";
  row.style.cssText="display:flex;gap:8px;align-items:center;margin-bottom:8px";
  const input=document.createElement("input");
  input.type="url";input.dataset.hotelImportLink="";
  input.setAttribute("aria-label","Линк към хотел");input.placeholder="Публичен линк към хотела";
  const remove=document.createElement("button");remove.type="button";remove.className="secondary";remove.textContent="Премахни";
  remove.addEventListener("click",()=>row.remove());
  row.append(input,remove);box.append(row);input.focus();
}

let smartImportInProgress = false;
async function uploadSmartImport() {
  if (smartImportInProgress) return;
  if (!hasCapability("imports.run")) {
    alert("Your role cannot run imports.");
    return;
  }

  const input = $("smartImportImage");
  const files = Array.from(input?.files || []);
  if (!files.length) {
    alert("Select at least one travel screenshot first.");
    return;
  }

  try {
    const formData = new FormData();
    files.slice(0, 8).forEach((file) => formData.append("image", file));
    formData.append("destination", $("destination")?.value || "");

    smartImportInProgress = true;
    if ($("homeLastIntake")) $("homeLastIntake").textContent = "PROCESSING";
    formData.append("flightSourceUrl", $("smartImportFlightUrl")?.value.trim() || "");
    formData.append("hotelLinks", JSON.stringify(Array.from(document.querySelectorAll("[data-hotel-import-link]")).map(input=>input.value.trim()).filter(Boolean)));
    const data = await fetchJson("/api/smart-import", {
      method: "POST",
      body: formData
    });

    console.log("SMART IMPORT DATA:", data);
    data.reviewTarget = "smartImportReview";
    if (data.intakeId && $("smartImportRecoveryId")) $("smartImportRecoveryId").value = data.intakeId;
    if (data.intakeId) {
      try {
        const archived = await fetchJson(`/api/smart-import/${encodeURIComponent(data.intakeId)}`);
        data.recoveryVerified = archived?.intakeId === data.intakeId && archived?.evidence?.archived === true &&
          Array.isArray(archived.sources) && archived.sources.length === data.sources?.length;
      } catch { data.recoveryVerified = false; }
    }
    smartImportInProgress = false;
    if ($("homeLastIntake")) $("homeLastIntake").textContent = (data.warnings?.length || data.flightSourceReview?.warnings?.length || data.recoveryVerified !== true) ? "REVIEW" : "PASS";
    renderUniversalTravelReview(data, files.slice(0, 8));
  } catch (error) {
    smartImportInProgress = false;
    console.error("Smart Import failed:", error);
    if ($("homeLastIntake")) $("homeLastIntake").textContent = "FAILED";
    renderUniversalTravelError({
      ...error,
      reviewTarget: "smartImportReview",
      stage: error.stage || "smart-import",
      reason: error.reason || error.message || "Smart Import failed",
      details: error.details || error.response?.details || error.message || "-"
    });
    alert(`Smart Import failed: ${error.message}`);
  }
}

async function recoverSmartImport() {
  if (smartImportInProgress || !hasCapability("imports.run")) return;
  const intakeId = $("smartImportRecoveryId")?.value.trim();
  if (!/^SMART-\d{13}-[a-f0-9]{6}$/.test(intakeId || "")) {
    alert("Въведете валиден Smart Import intake ID.");
    return;
  }
  smartImportInProgress = true;
  try {
    const url = `/api/smart-import/${encodeURIComponent(intakeId)}`;
    const data = await fetchJson(url);
    const files = await Promise.all(data.sources.map(async source => {
      const response = await fetch(`${url}/source/${encodeURIComponent(source.sourceId)}`);
      if (!response.ok || !response.headers.get("content-type")?.startsWith("application/octet-stream")) {
        throw new Error("Липсва оригинален кадър.");
      }
      return new File([await response.blob()], source.originalFilename, { type: source.mimeType });
    }));
    renderUniversalTravelReview({ ...data, reviewTarget: "smartImportReview", recoveryVerified: true }, files);
  } catch {
    alert("Архивът на Smart Import е недостъпен или непълен.");
  } finally {
    smartImportInProgress = false;
  }
}

async function uploadUniversalTravelIntake() {
  if (!hasCapability("imports.run")) {
    alert("Your role cannot run imports.");
    return;
  }

  const input = $("universalTravelImage");
  const files = Array.from(input?.files || []);
  if (!files.length) {
    alert("Select at least one travel screenshot first.");
    return;
  }

  try {
    const formData = new FormData();
    files.slice(0, 8).forEach((file) => formData.append("image", file));
    formData.append("destination", $("destination")?.value || "");

    const data = await fetchJson("/api/universal-travel-intake-gemini-test", {
      method: "POST",
      body: formData
    });

    console.log("UNIVERSAL GEMINI INTAKE DATA:", data);
    if ($("homeLastIntake")) $("homeLastIntake").textContent = "PASS";
    renderUniversalTravelReview(data, files.slice(0, 8));
  } catch (error) {
    console.error("Universal Travel Intake failed:", error);
    if ($("homeLastIntake")) $("homeLastIntake").textContent = "FAILED";
    renderUniversalTravelError(error);
    const stage = error.stage || error.response?.stage || "unknown";
    const reason = error.reason || error.response?.reason || error.message || "Universal Intake failed";
    const details = error.details || error.response?.details || error.message || "-";
    const requestId = error.requestId || error.response?.requestId || "-";
    alert(`Universal Travel Intake failed\n\nStage: ${stage}\nReason: ${reason}\nDetails: ${details}\nReference: ${requestId}`);
  }
}

async function applyUniversalTravelIntakeResult() {
  const data = latestUniversalTravelIntake || {};
  const candidates = data.flightCandidates || [];
  if (candidates.length > 1 && !candidates[data.selectedFlightIndex]) {
    alert("Изберете полетен вариант за калкулация.");
    return;
  }
  const selectedIndex = data.selectedFlightIndex ?? 0;
  const selectedCandidate = candidates[selectedIndex];
  let flight = { ...(selectedCandidate?.flight || data.offerFlight || {}) };
  const hotel = { ...(data.offerHotel || {}) };
  if (selectedCandidate?.itineraryEvidence) {
    if (!$("reviewFlightOperatorPrice")?.value) {
      alert("Непълно извличане: проверете източника и въведете потвърдени полетни данни и операторска цена.");
      return;
    }
    // Only explicitly entered itinerary details may be applied for this candidate.
    flight = {};
  }

  if ($("universalFlightAirline")) flight.airline = $("universalFlightAirline").value.trim();
  if ($("universalFlightRoute")) flight.route = $("universalFlightRoute").value.trim();
  if ($("universalFlightDeparture")) flight.departure = $("universalFlightDeparture").value.trim();
  if ($("universalFlightArrival")) flight.arrival = $("universalFlightArrival").value.trim();
  if ($("universalFlightBaggage")) flight.baggage = readAdminBaggageInput("universalFlightBaggage", flight.baggage);
  if ($("universalFlightPrice")) flight.price = Number($("universalFlightPrice").value || 0);
  if (selectedCandidate) {
    const operatorPrice = $("reviewFlightOperatorPrice")?.value;
    const binding = selectedCandidate.checkoutBinding;
    if (operatorPrice) {
      const entered = Math.round(Number(operatorPrice) * 100) / 100;
      if (!Number.isFinite(entered) || entered <= 0) { alert("Въведете положителна операторска цена в EUR."); return; }
      flight.price = entered;
      flight.currency = "EUR";
      flight.importedFlightPrice = { kind: "operator" };
      if (!flight.airline || !flight.route || !flight.departure || !flight.arrival) {
        alert("Попълнете авиокомпания, маршрут и потвърдени дати за двата полета.");
        return;
      }
      const dateApi = globalThis.AYAFlightDataConsistency;
      if (dateApi) {
        const { legs } = dateApi.inspect(flight);
        const summaries = [[legs.outbound, flight.departure], [legs.inbound, flight.arrival]];
        if (summaries.some(([segments, summary]) => {
          if (segments?.length) return false;
          const dates = dateApi.tokens(summary);
          return dates.length === 0 || dates.some(({ key }) => !dateApi.calendar(key));
        })) {
          alert("Полет без сегментни дати изисква изрично въведена дата с година в обобщението.");
          return;
        }
      }
    } else if (binding) {
      flight.importedFlightPrice = { kind: "source-total", version: binding.version, intakeId: binding.intakeId,
        referenceId: binding.referenceId, candidateId: binding.candidateId, rate: binding.rate };
    } else {
      alert("Изберете полет с доказана обща цена или въведете изрично операторска цена в EUR.");
      return;
    }
  }
  flight = await reviewFlightDateConsistencyUI(flight);
  if (!flight) return;
  if (selectedCandidate) {
    const candidateSummary = item => ({
      provider: item.provider, sourceIds: item.sourceIds, amount: item.flight.price, currency: item.flight.currency,
      observations: item.observations
    });
    flight.importSelection = {
      ...candidateSummary(selectedCandidate),
      intakeId: data.intakeId,
      alternatives: candidates.filter((_, index) => index !== selectedIndex).map(candidateSummary)
    };
  }

  if ($("universalHotelName")) hotel.name = $("universalHotelName").value.trim();
  if ($("universalHotelStars")) hotel.stars = $("universalHotelStars").value.trim();
  if ($("universalHotelArea")) hotel.area = $("universalHotelArea").value.trim();
  if ($("universalHotelRoom")) hotel.room = $("universalHotelRoom").value.trim();
  if ($("universalHotelMeal")) hotel.meal = $("universalHotelMeal").value.trim();
  if ($("universalHotelPrice")) hotel.price = Number($("universalHotelPrice").value || 0);
  if ($("universalHotelDescription")) hotel.description = $("universalHotelDescription").value.trim();

  const options = data.offerHotelOptions?.length ? data.offerHotelOptions : (hotel.name ? [hotel] : []);
  if (options.some((option, i) => option.checkoutOcr?.conflict && !$("reviewHotelOperator" + i)?.checked)) {
    alert("Проверете разминаването в броя стаи и потвърдете изрична операторска цена.");
    return;
  }
  if (options.some((option, i) => option.propertyRate && !$("reviewHotelOperator" + i)?.checked)) {
    alert("Потвърдете изрично операторската цена за всяка наблюдавана property тарифа.");
    return;
  }
  if (options.some(option => option.propertyRate) && (!data.intakeId || data.recoveryVerified !== true)) {
    alert("Наблюдаваната хотелска тарифа изисква удостоверен архив на източника.");
    return;
  }
  const reviewedHotels = options.map((option, i) => {
    const { checkoutOcr, propertyRate, ...h } = option;
    const operatorPrice = $("reviewHotelOperator" + i)?.checked;
    const price = Number($("reviewHotelPrice" + i)?.value ?? h.price);
    const currency = h.currency || propertyRate?.currency || (price > 0 ? "EUR" : "");
    let importedPrice;
    if (data.mode === "GT63_SMART_IMPORT" && Array.isArray(h.priceEvidence) && price > 0) {
      if (operatorPrice || (!h.checkoutBinding && price !== h.price)) importedPrice = { kind: "operator" };
      else if (h.checkoutBinding) importedPrice = { kind: "checkout", version: h.checkoutBinding.version,
        referenceId: h.checkoutBinding.referenceId, intakeId: h.checkoutBinding.intakeId, sourceId: h.checkoutBinding.sourceId };
    }
    const sourceStars = String(h.stars ?? "");
    const reviewedStars = i === 0 ? String(hotel.stars ?? "") : sourceStars;
    const classificationProvenance = reviewedStars === sourceStars
      ? (h.classificationProvenance || { kind: "source", sourceIds: [...new Set([h.checkoutSourceId, ...(h.propertySourceIds || [])].filter(Boolean))] })
      : { kind: "operator-correction", sourceStars, value: reviewedStars,
          sourceIds: [...new Set([h.checkoutSourceId, ...(h.propertySourceIds || [])].filter(Boolean))] };
    return { ...h, stars: reviewedStars, classificationProvenance, price, currency, importedPrice,
      ...(data.recoveryVerified && h.imageCandidates?.length ? { id: h.id || crypto.randomUUID() } : {}),
      ...(data.mode === "GT63_SMART_IMPORT" && data.recoveryVerified === true && data.intakeId
        ? { smartImportIntakeId: data.intakeId } : {}) };
  });
  if (reviewedHotels.length) reviewedHotels[0] = { ...reviewedHotels[0], name: hotel.name, stars: hotel.stars, area: hotel.area, room: hotel.room, meal: hotel.meal, description: hotel.description };
  for (const [index, property] of (data.propertyReview || []).entries()) {
    const choice = $("reviewProperty" + index)?.value;
    if (choice === "exclude") continue;
    const option = choice ? reviewedHotels[Number(choice)] : null;
    if (!option || !property.candidateSourceIds.includes(option.checkoutSourceId)) {
      alert("Свържете или изключете всеки нееднозначен хотелски документ.");
      return;
    }
    if (typeof property.transferOnRequest === "boolean" && typeof option.transferOnRequest === "boolean" &&
        option.transferOnRequest !== property.transferOnRequest) {
      alert("Противоречащи условия за трансфер. Изключете несъвместимия документ.");
      return;
    }
    option.transferOnRequest ??= property.transferOnRequest;
    if (!option.accommodationType && property.accommodationType) option.accommodationType = property.accommodationType;
    if (!options[Number(choice)].propertyRate && option.classificationProvenance?.kind !== "operator-correction") option.stars ||= property.stars;
    option.description ||= property.description;
    option.propertySourceIds = [...(option.propertySourceIds || []), property.sourceId];
  }
  const currencies = [...new Set([flight.importedFlightPrice?.kind === "source-total" ? "" : flight.currency, ...reviewedHotels.map(h=>h.currency)].filter(c=>c && c !== "EUR"))];
  const rateInputs = Object.fromEntries(currencies.map(currency => [
    currency, $("smartImportReview")?.querySelector(`[data-source-currency="${CSS.escape(currency)}"]`)
  ]));
  const rates = Object.fromEntries(currencies.map(currency => [currency, Number(rateInputs[currency]?.value || 0)]));
  const requiresRate = [flight, ...reviewedHotels].some(item => item.currency && item.currency !== "EUR" &&
    item.importedPrice?.kind !== "checkout" && item.importedFlightPrice?.kind !== "source-total" && !(rates[item.currency]>0));
  if (requiresRate) { alert("Въведете положителен курс за всяка изходна валута. Не могат да се събират различни валути."); return; }
  if (data.mode === "GT63_SMART_IMPORT" && reviewedHotels.some(h => Array.isArray(h.priceEvidence) && h.price > 0 && !h.importedPrice)) {
    alert("Изберете операторска цена или прегледайте checkout доказателството.");
    return;
  }
  if (reviewedHotels.some(h=>!h.name || !(h.price>0) || !h.currency)) { alert("Проверете име, крайна цена и валута за всеки хотел."); return; }
  function inEuro(item) {
    const sourceCurrency = item.currency || "EUR";
    const sourcePrice = item.price;
    const exchangeRate = item.importedFlightPrice?.kind === "source-total" ? item.importedFlightPrice.rate :
      item.importedPrice?.kind === "checkout" ? item.checkoutBinding.rate : sourceCurrency === "EUR" ? 1 : rates[sourceCurrency];
    const rateInput = rateInputs[sourceCurrency];
    const automatic = rateInput?.dataset?.quoteRate === String(exchangeRate);
    return {...item, sourcePrice, sourceCurrency, exchangeRate, exchangeRateDate:automatic ? rateInput.dataset.quoteDate : new Date().toISOString(), exchangeRateSource:automatic ? "ExchangeRate-API" : "operator", currency:"EUR", price: Math.round(sourcePrice / exchangeRate * 100) / 100};
  }
  const convertedHotels = reviewedHotels.map(inEuro);
  Object.assign(flight, inEuro(flight));
  if (flight.route || flight.airline || Number(flight.price || 0) > 0) {
    if (await addFlight(flight) === false) return;
    if ($("flightAirline")) $("flightAirline").value = flight.airline || "";
    if ($("flightRoute")) $("flightRoute").value = flight.route || "";
    if ($("flightDeparture")) $("flightDeparture").value = flight.departure || "";
    if ($("flightArrival")) $("flightArrival").value = flight.arrival || "";
    setAdminBaggageInput("flightBaggage", flight.baggage || "");
    if ($("flightNotes")) $("flightNotes").value = flight.notes || "";
    if ($("flightPrice")) $("flightPrice").value = Number(flight.price || 0).toFixed(2);
  }

  if (convertedHotels.length) {
    Object.assign(hotel, convertedHotels[0]);
    convertedHotels.forEach(addHotel);
    if ($("hotelName")) $("hotelName").value = hotel.name || "";
    if ($("hotelArea")) $("hotelArea").value = hotel.area || "";
    if ($("hotelRoom")) $("hotelRoom").value = hotel.room || "";
    if ($("hotelMeal")) $("hotelMeal").value = hotel.meal || "";
    if ($("hotelDescription")) $("hotelDescription").value = hotel.description || "";
    if ($("hotelPrice")) $("hotelPrice").value = Number(hotel.price || 0).toFixed(2);
  }

  const importedHotelGuestText = convertedHotels.map((h) => `${h.room || ""} ${h.description || ""}`).join(" ");
  const importedChildren = importedHotelGuestText.match(/(?:\d+\s*(?:деца|children|kids)|(?:две|три|четири|пет)\s+деца|едно\s+дете)/i);
  const currentGuests = String($("guests")?.value || "").trim();
  if (importedChildren && !/(?:\d+\s*(?:деца|children|kids)|(?:две|три|четири|пет)\s+деца|едно\s+дете)/i.test(currentGuests)) {
    mergeCurrentValidationWarnings(["[WARNING] Smart Import: хотелските данни посочват деца, но полето за гости не ги включва. Потвърдете броя и възрастите преди запис."]);
  }
  if (convertedHotels.some((h) => !String(h.meal || "").trim())) {
    mergeCurrentValidationWarnings(["[WARNING] Smart Import: храненето за поне един хотел не е потвърдено."]);
  }

  calculatePricing();
  appliedSmartImportIntakeId = data.mode === "GT63_SMART_IMPORT" && data.recoveryVerified === true ? data.intakeId : "";
  if ($("smartImportRecoveryId") && appliedSmartImportIntakeId) $("smartImportRecoveryId").value = appliedSmartImportIntakeId;
  alert(`${data.mode === "GT63_SMART_IMPORT" ? "Smart Import" : "Universal Travel Intake"} result applied. Review and save the offer.`);
}

function getImportedFlightPrice(data = {}, flight = {}) {
  return Number(
    data.flightPrice ??
    data.price ??
    data.extractedPrice ??
    flight.flightPrice ??
    flight.price ??
    flight.extractedPrice ??
    0
  ) || 0;
}

function getFlightImportWarnings(data = {}) {
  return [...new Set([
    ...(Array.isArray(data.operatorWarnings) ? data.operatorWarnings : []),
    ...(Array.isArray(data?.risk?.warnings) ? data.risk.warnings : []),
    ...(Array.isArray(data?.flightConfidence?.risk?.warnings) ? data.flightConfidence.risk.warnings : [])
  ].map((warning) => String(warning || "").trim()).filter(Boolean))];
}

function appendValidationWarnings(stored = [], findings = []) {
  // Keep each existing occurrence and its position. Add only new editor findings.
  const seen = new Set(stored);
  return [...stored, ...findings.filter(message => {
    if (seen.has(message)) return false;
    seen.add(message);
    return true;
  })];
}

function mergeCurrentValidationWarnings(warnings = []) {
  const existing = Array.isArray(window.currentValidationWarnings)
    ? window.currentValidationWarnings
    : [];
  window.currentValidationWarnings = appendValidationWarnings(
    existing, warnings.map(warning => String(warning || "").trim()).filter(Boolean)
  );
  return window.currentValidationWarnings;
}

function shouldReviewFlightImport(data = {}) {
  return Boolean(
    data?.risk?.requiresOperatorReview ||
    data?.flightConfidence?.risk?.requiresOperatorReview
  );
}

function getBlockingFlightImportWarnings(flight = {}, flightPrice = 0) {
  const warnings = [];
  if (!String(flight?.route || "").trim()) warnings.push("Маршрутът на полета не е разпознат надеждно.");
  if (!String(flight?.departure || "").trim() || !String(flight?.arrival || "").trim()) {
    warnings.push("Датите или часовете на полета не са разпознати надеждно.");
  }
  if (Number(flightPrice || 0) <= 0) warnings.push("Крайната цена на полета не е разпозната надеждно.");
  return warnings;
}

function formatBlockedFlightImportMessage(blockingWarnings = [], importWarnings = []) {
  const details = [...new Set([
    ...blockingWarnings,
    ...importWarnings
  ].map((warning) => String(warning || "").trim()).filter(Boolean))];
  return [
    "Flight import stopped. Existing flight data was not changed.",
    "",
    ...details.map((warning) => `• ${warning}`),
    "",
    "Използвайте по-ясна снимка или въведете полета ръчно."
  ].join("\n");
}

async function uploadHotelImage() {
  if (!hasCapability("imports.run")) {
    alert("Your role cannot run imports.");
    return;
  }

  const input = $("hotelImage");
  const files = Array.from(input?.files || []);

  if (!files.length) {
    alert("Select at least one hotel screenshot first.");
    return;
  }

  try {
    const formData = new FormData();
    files.slice(0, 4).forEach((file) => formData.append("image", file));
    formData.append("destination", $("destination")?.value || "");

    const data = await fetchJson("/api/import-hotel-image", {
      method: "POST",
      body: formData
    });

    const h = data.hotel || {};
    const hotelImportWarnings = Array.isArray(data.operatorWarnings) ? data.operatorWarnings : [];
    const hotelStayWarnings = getHotelStayMismatchWarnings(
      {
        travelDates: $("travelDates")?.value.trim() || "",
        guests: $("guests")?.value.trim() || ""
      },
      h
    );

    if (hotelStayWarnings.length) {
      const shouldContinue = confirm(
        `${hotelStayWarnings.join("\n")}\n\n` +
        `Hotel: ${h?.name || "-"}\n\n` +
        `Да продължа ли въпреки това?`
      );

      if (!shouldContinue) {
        alert("Hotel import stopped. Please check guests/travel dates or use the matching hotel screenshot.");
        return;
      }
    }

    if ($("hotelName")) $("hotelName").value = h.name || $("hotelName").value || "";
    if ($("hotelStars")) $("hotelStars").value = h.stars || $("hotelStars").value || "";
    if ($("hotelArea")) $("hotelArea").value = h.area || h.location || $("hotelArea").value || "";
    if ($("hotelDistance")) $("hotelDistance").value = h.distance || $("hotelDistance").value || "";
    if ($("hotelRoom")) $("hotelRoom").value = h.room || $("hotelRoom").value || "";
    if ($("hotelMeal")) $("hotelMeal").value = h.meal || $("hotelMeal").value || "";
    setValue("hotelRoomsLeft", globalThis.GT63PresentationViewModel?.normalizeRoomsLeft(h.roomsLeft) ?? "");
    if ($("hotelDescription")) {
      $("hotelDescription").value = h.description || $("hotelDescription").value || "";
    }

    if (Number(h.price || 0) > 0 && $("hotelPrice")) {
      $("hotelPrice").value = Number(h.price || 0).toFixed(2);
    }
    addHotel(h);

    calculatePricing();
    alert(hotelImportWarnings.length
      ? `Hotel screenshot imported with warning:\n\n${hotelImportWarnings.join("\n")}`
      : "Hotel screenshot imported successfully.");
  } catch (error) {
    console.error("Hotel image import failed:", error);
    alert(`Error: ${error.message}`);
  }
}

function collectForm() {
  updateAutoPrice();

const destinationValue = $("destination")?.value.trim() || "";

const flightForValidation = {
  route: $("flightRoute")?.value.trim() || "",
  airline: $("flightAirline")?.value.trim() || "",
  departure: $("flightDeparture")?.value.trim() || "",
  arrival: $("flightArrival")?.value.trim() || "",
  notes: $("flightNotes")?.value.trim() || ""
};

const hotelForValidation = {
  name: $("hotelName")?.value.trim() || "",
  area: $("hotelArea")?.value.trim() || "",
  room: $("hotelRoom")?.value.trim() || "",
  description: $("hotelDescription")?.value.trim() || ""
};

const formValidationWarnings = [];

formValidationWarnings.push(
  ...getDestinationMismatchWarnings(destinationValue, flightForValidation, hotelForValidation)
);

formValidationWarnings.push(
  ...getHotelStayMismatchWarnings(
    {
      travelDates: $("travelDates")?.value.trim() || "",
      guests: $("guests")?.value.trim() || ""
    },
    hotelForValidation
  )
);

formValidationWarnings.push(
  ...getFlightPassengerMismatchWarnings(
    { guests: $("guests")?.value.trim() || "" },
    flightForValidation
  )
);

formValidationWarnings.push(
  ...(Array.isArray(window.currentValidationWarnings) ? window.currentValidationWarnings : [])
);

  return {
    clientName: $("clientName")?.value.trim() || "",
    clientPhone: $("clientPhone")?.value.trim() || "",
    destination: $("destination")?.value.trim() || "",
    travelDates: $("travelDates")?.value.trim() || "",
    guests: $("guests")?.value.trim() || "",
    status: $("status")?.value || "draft",
    currency: $("currency")?.value.trim() || "EUR",

    flightAirline: $("flightAirline")?.value.trim() || "",
    flightRoute: $("flightRoute")?.value.trim() || "",
    flightDeparture: $("flightDeparture")?.value.trim() || "",
    flightArrival: $("flightArrival")?.value.trim() || "",
    flightBaggage: readAdminBaggageInput("flightBaggage"),
    flightNotes: $("flightNotes")?.value.trim() || "",

    hotelName: $("hotelName")?.value.trim() || "",
    hotelStars: $("hotelStars")?.value.trim() || "",
    hotelArea: $("hotelArea")?.value.trim() || "",
    hotelDistance: $("hotelDistance")?.value.trim() || "",
    hotelRoom: $("hotelRoom")?.value.trim() || "",
    hotelMeal: $("hotelMeal")?.value.trim() || "",
    hotelRoomsLeft: $("hotelRoomsLeft")?.value.trim() || "",
    hotelDescription: $("hotelDescription")?.value.trim() || "",
    hotelImages: uniqueHotelImages(splitLines($("hotelImages")?.value || "")),
    smartImportIntakeId: appliedSmartImportIntakeId,

    destinationDescription: $("destinationDescription")?.value.trim() || "",
    notes: $("notes")?.value.trim() || "",

    flightPrice: num("flightPrice"),
    hotelPrice: num("hotelPrice"),
    transferPrice: num("transferPrice"),
    basePrice: num("basePrice"),
    markupPercent: num("markupPercent"),
    finalPrice: $("finalPrice")?.value ? Number($("finalPrice").value) : "",

    validForDays: Number($("validForDays")?.value || 1),
    customValidUntil: $("customValidUntil")?.value || "",
    validationWarnings: formValidationWarnings
  };
}

function editorialSnapshot(payload) {
  const { notes, ...fields } = payload;
  return JSON.stringify([fields, flights.map(normalizeFlightFields), dedupeHotelOptionImages(hotels)]);
}

async function saveOffer() {
  if (hotelPersistenceUI.busy || hotelPersistenceUI.pending || hotelPersistenceUI.reloadRequired) {
    alert("Finish the pending hotel operation or reopen the current offer before saving.");
    return;
  }
  const neededCapability = editingOfferId ? "offers.update" : "offers.create";
  if (!hasCapability(neededCapability)) {
    alert("Your role cannot save this offer.");
    return;
  }

  const notesOnly = editingOfferId && offerEditSnapshot !== null
    && editorialSnapshot(collectForm()) === offerEditSnapshot;
  if (!notesOnly) {
    const reviewedFlights = [];
    for (const [index, flight] of flights.entries()) {
      const candidate = index === 0 ? {...flight,
        departure: $("flightDeparture")?.value.trim() || flight.departure,
        arrival: $("flightArrival")?.value.trim() || flight.arrival,
        baggage: readAdminBaggageInput("flightBaggage", flight.baggage)} : flight;
      const next = await reviewFlightDateConsistencyUI(candidate);
      if (!next) return;
      reviewedFlights.push(next);
    }
    flights = reviewedFlights;
    syncPrimaryFlightDateFields();
  }
  let diagnostic = null;
  try {
    if (offerUpdateDiagnostic?.state === "ARMED" && offerUpdateDiagnostic.offerId === editingOfferId &&
        canUseOfferUpdateDiagnostic()) {
      diagnostic = offerUpdateDiagnostic;
      const mirror = $("hotelStars");
      diagnostic.report.beforeCollectForm = diagnosticClassification({ hotels, ...(mirror && { hotelStars: mirror.value }) });
    }
  } catch { diagnostic = null; }
  const payload = collectForm();

  payload.flights = flights.map(normalizeFlightFields);
  payload.hotels = dedupeHotelOptionImages(hotels);

  // Keep the offer-level guest summary consistent with independently confirmed
  // hotel occupancy. Never infer children or silently overwrite operator input.
  const selectedHotelForGuests = payload.hotels.find((item) => item.selected) || payload.hotels[0];
  const confirmedOccupancy = globalThis.AYAHotelOccupancy.normalize(selectedHotelForGuests?.occupancy);
  const adultsOnlyGuests = String(payload.guests || "").match(/^\s*(\d+)\s*(?:възрастни|възрастен|adults?)\s*$/i);
  if (
    confirmedOccupancy.confirmed &&
    confirmedOccupancy.adults > 0 &&
    confirmedOccupancy.children > 0 &&
    adultsOnlyGuests &&
    Number(adultsOnlyGuests[1]) === confirmedOccupancy.adults
  ) {
    const correctedGuests = `${confirmedOccupancy.adults} възрастни и ${confirmedOccupancy.children} деца`;
    if (confirm(`Общите пътуващи в офертата са "${payload.guests}", но потвърдената хотелска заетост е "${correctedGuests}". Да актуализирам ли полето Guests преди запис? Това не потвърждава броя пътници по самолетните билети; проверете ги отделно.`)) {
      payload.guests = correctedGuests;
      if ($("guests")) $("guests").value = correctedGuests;
    }
  }

  const destinationValue = payload.destination || "";

  const flightForValidation = {
    route: payload.flightRoute || "",
    airline: payload.flightAirline || "",
    departure: payload.flightDeparture || "",
    arrival: payload.flightArrival || "",
    notes: payload.flightNotes || ""
  };

  const hotelForValidation = {
    name: payload.hotelName || payload.hotel || "",
    area: payload.hotelArea || "",
    room: payload.hotelRoom || "",
    description: payload.hotelDescription || ""
  };

const flightText = JSON.stringify(flightForValidation).toLowerCase();
const hotelText = JSON.stringify(hotelForValidation).toLowerCase();

  const validationWarnings = [];

if (
  (flightText && !flightText.includes("needs review")) ||
  (hotelText && !hotelText.includes("needs review"))
) {
  validationWarnings.push(
    ...getDestinationMismatchWarnings(destinationValue, flightForValidation, hotelForValidation)
  );
}

validationWarnings.push(
  ...getHotelStayMismatchWarnings(
    {
      travelDates: payload.travelDates || "",
      guests: payload.guests || ""
    },
    hotelForValidation
  )
);

validationWarnings.push(
  ...getFlightPassengerMismatchWarnings(
    { guests: payload.guests || "" },
    flightForValidation
  )
);

  payload.validationWarnings = appendValidationWarnings(
    Array.isArray(window.currentValidationWarnings) ? window.currentValidationWarnings : [],
    validationWarnings
  );
console.log("SAVE PAYLOAD WARNINGS:", payload.validationWarnings);

  if (!payload.destination) {
    alert("Destination is required.");
    return;
  }
  let updateReturned = false;
  let updateHttp;
  try {
    const wasEditing = Boolean(editingOfferId);
    const editId = editingOfferId;

    if (diagnostic !== offerUpdateDiagnostic || diagnostic?.offerId !== editId ||
        diagnostic?.state !== "ARMED" || !wasEditing) diagnostic = null;
    if (diagnostic) {
      try {
        const mirror = $("hotelStars");
        diagnostic.report.beforeSerialization = diagnosticClassification({ hotels, ...(mirror && { hotelStars: mirror.value }) });
      } catch { diagnostic.report.beforeSerialization = { state: "UNKNOWN" }; }
    }
    // Never round-trip normalized commercial data on an editorial-only Save.
    const body = JSON.stringify(wasEditing
      ? { ...(notesOnly ? { notes: payload.notes } : payload), expectedVersion: editingOfferVersion } : payload);
    if (diagnostic) {
      diagnostic.state = "CAPTURING";
      try {
        const serialized = JSON.parse(body);
        diagnostic.report.transaction.expectedVersion = diagnosticOfferVersion(serialized.expectedVersion);
        diagnostic.report.serializedPut = diagnosticClassification(serialized);
      }
      catch { diagnostic.report.serializedPut = { state: "UNKNOWN" }; }
    }
    const result = await fetchJson(wasEditing ? `/api/offers/${editId}` : "/api/offers", {
      method: wasEditing ? "PUT" : "POST",
      headers: { "Content-Type": "application/json" },
      body
    }, diagnostic ? http => { updateHttp = http; } : undefined);

    updateReturned = Boolean(result?.offer);
    alert(wasEditing ? `Offer updated: ${result.offer.id}` : `Offer saved: ${result.offer.id}`);
    const completedDiagnostic = offerUpdateDiagnostic === diagnostic ? diagnostic : null;
    setEditMode(null, null, completedDiagnostic);
    if (completedDiagnostic) void readOfferUpdateDiagnostic(completedDiagnostic, result, updateHttp).catch(() => {});
    if (!wasEditing) setCreateSurfaceOpen(false);

    await loadStats();
    await loadOffers();

    if (!wasEditing) {
      window.open(`/api/offers/view/${result.offer.id}`, "_blank");
    }
  } catch (error) {
    if (!updateReturned && diagnostic && offerUpdateDiagnostic === diagnostic) {
      try {
        diagnostic.report.update = { state: "REJECTED_OR_UNAVAILABLE",
          ...diagnosticHttpOutcome(updateHttp ?? error.status, error.response) };
        diagnostic.report.readback = { state: "NOT_EXECUTED" };
        diagnostic.report.assessment = assessOfferUpdateDiagnostic(diagnostic.report);
        diagnostic.state = "COMPLETE";
        renderOfferUpdateDiagnostic();
      } catch { /* The original save error still reaches the operator. */ }
    }
    if (/^FLIGHT_(?:PRICE|OPERATOR_PRICE)_/.test(error.details?.code || "")) {
      alert(`Полетен вариант ${error.details.flightIndex + 1}: ${error.details.code}. Проверете маршрута, пътниците и цената или изберете „Използвай операторска полетна цена“.`);
      return;
    }
    if (/^CHECKOUT_/.test(error.details?.code || "")) {
      const fields = error.details.fields?.join(", ");
      alert(`Хотелски вариант ${error.details.hotelIndex + 1}: checkout доказателството не съвпада${fields ? " (" + fields + ")" : ""}. Възстановете доказаните данни, импортирайте нов checkout или изберете „Използвай операторска цена“.`);
      return;
    }
    alert(`Save failed: ${error.message}`);
  }
}

function formatOperatorFlightSegment(segment = {}) {
  const itinerary = [
    segment.departure || "?",
    segment.from || "?",
    "->",
    segment.arrival || "?",
    segment.to || "?"
  ].join(" ");
  const metadata = [segment.flightNumber, segment.airline, segment.class, segment.duration]
    .filter(Boolean)
    .join(" | ");
  return { itinerary, metadata };
}

function renderOperatorFlightSegments(flight = {}) {
  const bgItinerary = String(flight?.displayBg?.itineraryText || "").trim();
  if (bgItinerary) {
    return `
      <div class="flight-segment-review">
        <div class="flight-segment-review-title">Segment review</div>
        <pre class="flight-segment-summary" style="white-space: pre-wrap; line-height: 1.45;">${escapeHtml(bgItinerary)}</pre>
      </div>
    `;
  }

  const renderDirection = (label, segments = []) => {
    if (!Array.isArray(segments) || !segments.length) return "";

    return `
      <section class="flight-segment-direction">
        <strong>${label}</strong>
        ${segments.map((segment, index) => {
          const formatted = formatOperatorFlightSegment(segment);
          const transfer = index > 0 && segment.transferBefore
            ? `<div class="flight-transfer-badge">Transfer: ${escapeHtml(segment.transferBefore)}</div>`
            : "";
          return `
            ${transfer}
            <div class="flight-segment-row">
              <span>${escapeHtml(formatted.itinerary)}</span>
              ${formatted.metadata ? `<small>${escapeHtml(formatted.metadata)}</small>` : ""}
            </div>
          `;
        }).join("")}
      </section>
    `;
  };

  const outbound = renderDirection("Outbound segments", flight.outboundSegments);
  const inbound = renderDirection("Inbound segments", flight.inboundSegments);
  if (!outbound && !inbound) return "";

  const stopovers = Array.isArray(flight.stopoverAirports) && flight.stopoverAirports.length
    ? `Stopovers: ${flight.stopoverAirports.join(", ")}`
    : "";
  const transferTimes = Array.isArray(flight.transferTimes) && flight.transferTimes.length
    ? `Transfer times: ${flight.transferTimes.join(", ")}`
    : "";
  const summary = [stopovers, transferTimes].filter(Boolean).join(" | ");

  return `
    <div class="flight-segment-review">
      <div class="flight-segment-review-title">Segment review</div>
      ${outbound}
      ${inbound}
      ${summary ? `<div class="flight-segment-summary">${escapeHtml(summary)}</div>` : ""}
    </div>
  `;
}

async function reviewFlightDateConsistencyUI(flight, forceReview = false) {
  const api = globalThis.AYAFlightDataConsistency;
  if (!api) { alert("Flight date checker unavailable. Reload before saving."); return null; }
  const analysis = api.inspect(flight);
  const requiresYearResolution = api.needsYearResolution?.(flight) === true;
  if ((!analysis.ok || requiresYearResolution) && !forceReview && api.resolveYearContext) {
    const verifiedTravelDates = typeof $ === "function" ? $("travelDates")?.value.trim() || "" : "";
    const candidate = api.resolveYearContext(flight, { verifiedTravelDates });
    if (candidate.ok) {
      const evidence = candidate.flight.dateResolution.evidence;
      if (!confirm(`Потвърдете полетните дати и източника на годината:\n${evidence.map(item => `${item.raw} → ${item.resolved} (${item.provenance}; ${item.basis})`).join("\n")}\nОригиналните стойности се запазват. Да приложа?`)) return null;
      return candidate.flight;
    }
  }
  if (analysis.ok && !requiresYearResolution && !forceReview) return JSON.parse(JSON.stringify(flight));
  const choice = await new Promise(resolve => {
    const dialog = document.createElement("dialog");
    dialog.setAttribute("aria-label", "Потвърждаване на полетни дати");
    dialog.style.cssText = "max-width: min(90vw, 700px); max-height: 85vh; overflow:auto; padding:20px;";
    const title = document.createElement("h2");
    title.textContent = "Изберете източник на полетните дати";
    const detail = document.createElement("pre");
    detail.style.cssText = "white-space:pre-wrap;overflow-wrap:anywhere;max-height:40vh;overflow:auto";
    detail.textContent = analysis.ok ? JSON.stringify(flight, null, 2) : analysis.conflicts.map(item => `${item.path}: ${item.message}\n${JSON.stringify(item.values)}`).join("\n\n");
    dialog.append(title, detail);
    const finish = value => { dialog.close(); dialog.remove(); resolve(value); };
    for (const [value, label] of [["summary", "Дати от обобщението"], ["segments", "Дати от сегментите"], ["manual", "Въвеждане на точни дати"], [null, "Отказ — без промяна"]]) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = label;
      button.dataset.dateSource = value || "cancel";
      button.style.cssText = "display:block;width:100%;margin-top:10px;min-height:44px";
      button.onclick = () => finish(value);
      dialog.append(button);
    }
    dialog.addEventListener("cancel", event => { event.preventDefault(); finish(null); });
    document.body.append(dialog);
    dialog.showModal();
  });
  return reviewFlightDateConsistency(flight, forceReview || requiresYearResolution, choice);
}

function reviewFlightDateConsistency(flight, forceReview = false, sourceChoice = null) {
  const api = globalThis.AYAFlightDataConsistency;
  if (!api) { alert("Flight date checker unavailable. Reload before saving."); return null; }
  const analysis = api.inspect(flight);
  if (analysis.ok && !forceReview) return JSON.parse(JSON.stringify(flight));
  const choice = sourceChoice;
  if (choice === null) return null;
  const selected = choice.trim().toLowerCase();
  const reviewed = {};
  if (selected === "manual") {
    for (const leg of ["outbound","inbound"]) {
      reviewed[leg] = [];
      for (const segment of analysis.legs[leg]) {
        const values = {};
        for (const side of ["departure","arrival"]) {
          const raw = segment?.[side] || "";
          const value = prompt(`${leg} · ${segment?.flightNumber || ""} · ${segment?.from || ""} → ${segment?.to || ""}\n${side}: ${raw}\nПотвърдена дата YYYY-MM-DD (часът остава непроменен):`, api.tokens(raw)[0]?.key || "");
          if (value === null) return null;
          values[side] = value.trim();
        }
        reviewed[leg].push(values);
      }
    }
  }
  try {
    const next = api.resolve(flight, selected, reviewed);
    const changes = ["departure","arrival"].map(key => `${key}\nПреди: ${flight[key] || ""}\nСлед: ${next[key]}`).join("\n\n");
    if (!confirm(`Потвърждавам изрично проверените полетни дати:\n\n${changes}\n\nПреди:\n${JSON.stringify({outbound:flight.outboundSegments,inbound:flight.inboundSegments},null,2)}\nСлед:\n${JSON.stringify({outbound:next.outboundSegments,inbound:next.inboundSegments},null,2)}\n\nЧасовете на сегментите се запазват. Годината не е изведена от периода на офертата. Да приложа?`)) return null;
    return next;
  } catch (error) { alert(`Датите не са приложени: ${error.message}`); return null; }
}

function syncPrimaryFlightDateFields() {
  if ($("flightDeparture")) $("flightDeparture").value = flights[0]?.departure || "";
  if ($("flightArrival")) $("flightArrival").value = flights[0]?.arrival || "";
}

async function editFlightDateSummary(index, field, value) {
  const next = await reviewFlightDateConsistencyUI({...flights[index], [field]:value});
  if (next) flights[index] = next;
  syncPrimaryFlightDateFields();
  renderFlightCards();
}

async function reviewMainFlightDateSummaries() {
  if (!flights.length) return;
  const next = await reviewFlightDateConsistencyUI({...flights[0],
    departure:$("flightDeparture")?.value.trim() || "",
    arrival:$("flightArrival")?.value.trim() || ""});
  if (next) flights[0] = next;
  syncPrimaryFlightDateFields();
  renderFlightCards();
}

async function reviewSavedFlightDates(index) {
  const next = await reviewFlightDateConsistencyUI(flights[index], true);
  if (next) { flights[index] = next; syncPrimaryFlightDateFields(); renderFlightCards(); }
}

function editFlightBaggage(index, value) {
  flights[index].baggage = value;
  if (index === 0) setAdminBaggageInput("flightBaggage", value);
  updateAutoPrice();
}

function renderFlightCards() {
  const box = document.getElementById("flightCards");

  if (!box) return;

  box.innerHTML = flights.map((f, i) => `
    <div class="flight-card">
      <input placeholder="Airline" value="${escapeHtml(f.airline || "")}" onchange="flights[${i}].airline=this.value;updateAutoPrice();" />
      <input placeholder="Route" value="${escapeHtml(f.route || "")}" onchange="flights[${i}].route=this.value;updateAutoPrice();" />
      <input placeholder="Departure" value="${escapeHtml(f.departure || "")}" onchange="editFlightDateSummary(${i}, 'departure', this.value)" />
      <input placeholder="Arrival" value="${escapeHtml(f.arrival || "")}" onchange="editFlightDateSummary(${i}, 'arrival', this.value)" />
      <input placeholder="Baggage" value="${escapeHtml(adminBaggageText(f.baggage))}" onchange="editFlightBaggage(${i},this.value);" />
      <input type="number" step="0.01" placeholder="Price" value="${Number(f.price || 0)}" onchange="flights[${i}].price=Number(this.value||0);updateAutoPrice();" />
      <textarea class="flight-notes-field" rows="6" placeholder="Flight Notes" onchange="flights[${i}].notes=this.value;updateAutoPrice();">${escapeHtml(f.notes || "")}</textarea>
      ${renderOperatorFlightSegments(f)}
      <button type="button" onclick="reviewSavedFlightDates(${i})">Провери / коригирай полетните дати</button>
      ${f.importedFlightPrice?.kind === "source-total" ? `<button type="button" onclick="flights[${i}].importedFlightPrice={kind:'operator'};renderFlightCards();">Използвай операторска полетна цена</button>` : ""}
      ${f.importedFlightPrice?.kind === "operator" ? "<small>Операторска полетна цена</small>" : ""}
      <button type="button" onclick="removeFlight(${i})">Remove Flight</button>
    </div>
  `).join("");
}


function removeFlight(index) {
  flights.splice(index, 1);

  renderFlightCards();
  updateAutoPrice();
}

function setHotelOccupancyField(index, field, value) {
  const occupancy = { ...(hotels[index].occupancy || {}), confirmed: false };
  occupancy[field] = field === "childAges"
    ? (value.trim() ? value.split(",").map(age => age.trim()) : null)
    : value;
  hotels[index].occupancy = globalThis.AYAHotelOccupancy.normalize(occupancy);
  renderHotelCards();
}

function confirmHotelOccupancy(index, checked) {
  hotels[index].occupancy = globalThis.AYAHotelOccupancy.normalize({ ...hotels[index].occupancy, confirmed: checked });
  renderHotelCards();
}

// Explicit operator actions; never run during import, rendering or ordinary save.
function hotelPersistenceEditorSnapshot() {
  return JSON.stringify({ offerId: editingOfferId, version: editingOfferVersion, hotels, flights,
    fields: Array.from(document.querySelectorAll("#createSurface input, #createSurface textarea, #createSurface select"))
      .map(field => [field.id, field.value, field.checked]) });
}
function resetHotelPersistenceEditor() {
  hotelPersistenceUI.pending = null;
  hotelPersistenceUI.reloadRequired = false;
  renderHotelCards();
  hotelPersistenceUI.snapshot = hotelPersistenceEditorSnapshot();
}
function canStartHotelPersistence() {
  if (!hasCapability("offers.update") || !editingOfferId || !editingOfferVersion) {
    alert("Open a saved offer with update permission first."); return false;
  }
  if (hotelPersistenceUI.busy || hotelPersistenceUI.pending || hotelPersistenceUI.reloadRequired) {
    alert("Retry the pending operation or reopen the current offer first."); return false;
  }
  if (hotelPersistenceUI.snapshot !== hotelPersistenceEditorSnapshot()) {
    alert("Save your edits and reopen the offer before hotel persistence."); return false;
  }
  return true;
}
async function confirmPersistedHotelIdentities() {
  if (!canStartHotelPersistence()) return;
  if (!confirm(`Confirm the identity of EVERY saved hotel in offer ${editingOfferId}:\n${hotels.map(hotel => `${hotel.name} — ${hotel.id || "missing ID"}`).join("\n")}\nAssign IDs only to missing records? This writes to the saved offer.`)) return;
  await startHotelPersistence("identity", {});
}
async function persistReviewedHotelImages(hotelId) {
  if (!canStartHotelPersistence()) return;
  const matches = hotels.filter(hotel => hotelId && hotel.id === hotelId);
  if (matches.length !== 1) { alert("A unique saved hotel ID is required. Assign identities first."); return; }
  const hotel = matches[0];
  if (hotel.smartImportIntakeId || hotel.importedPrice?.intakeId) {
    const offerId = editingOfferId;
    const version = editingOfferVersion;
    try {
      const result = await fetchJson(`/api/offers/${encodeURIComponent(offerId)}/hotel-persistence/${encodeURIComponent(hotelId)}/candidates`);
      if (editingOfferId !== offerId || editingOfferVersion !== version) return;
      if (Array.isArray(result.candidates)) {
        openHotelImageReview(hotel, result.candidates, result.suggestions);
        return;
      }
    } catch {
      alert("Кандидат-снимките от архива са недостъпни.");
      return;
    }
    alert("Няма налични кандидат-снимки от удостоверения архив.");
    return;
  }
  const raw = prompt(`Reviewed ORIGINAL image URLs for ${matches[0].name} (${hotelId}). Enter 1–3 URLs, one per line. PDF fallback/cache output is not evidence.`);
  if (raw === null) return;
  const urls = [...new Set(raw.split(/\r?\n/).map(url => url.trim()).filter(Boolean))];
  if (!urls.length || urls.length > 3 || urls.some(url => {
    try { const parsed = new URL(url); return !["https:", "http:"].includes(parsed.protocol) || !!parsed.username || !!parsed.password; } catch { return true; }
  })) { alert("Supply 1–3 reviewed HTTP(S) original URLs."); return; }
  const source = prompt("Evidence source: type persisted-alias for a reviewed saved source, or hotel-lookup for a reviewed hotel lookup. Do not label PDF fallback as either source.");
  if (source === null) return;
  if (!["persisted-alias", "hotel-lookup"].includes(source)) { alert("An explicit supported evidence source is required."); return; }
  if (!confirm(`I checked these images belong to ${matches[0].name}, ID ${hotelId}, in offer ${editingOfferId}.\nSource: ${source}\n${urls.join("\n")}\nPersist these reviewed originals? Server image validation still applies.`)) return;
  await startHotelPersistence("images", { hotelId, candidates: urls.map(url => ({ hotelId, url, source })) });
}
function openHotelImageReview(hotel, candidates, suggestions = []) {
  const dialog = document.createElement("dialog");
  dialog.className = "hotel-image-review";
  dialog.setAttribute("aria-label", `Снимки · ${hotel.name}`);
  const suggested = new Map(suggestions.map(({ candidateId, subject }) => [candidateId, subject]));
  const subjects = {
    exterior: "Сграда / екстериор", common: "Общи пространства",
    interior: "Интериор на обекта", room: "Удостоверена конкретна стая / апартамент"
  };
  const renderCandidate = candidate => `<div>${hotelImageCandidatePreview(candidate)}
    ${suggested.get(candidate.id) === "unknown" ? "<p>Предложение · обхватът е неизвестен. Укажете обхват, за да включите снимката.</p>" : ""}
    ${["CANDIDATE", "VERIFIED"].includes(candidate.status) && candidate.available !== false ? `<label>Обхват на снимката
    <select data-image-candidate="${escapeHtml(candidate.id)}">
      <option value="">Не включвай</option>
      ${Object.entries(subjects).map(([key, title]) => `<option value="${key}" ${suggested.get(candidate.id) === key ? "selected" : ""}>${title}</option>`).join("")}
    </select></label>` : ""}</div>`;
  const hasGallery = Boolean(hotel.images?.length);
  const gallery = (hotel.images || []).map((value, index) => {
    try {
      const url = new URL(value, location.origin);
      if (url.origin === location.origin && /^\/images\/hotel-cache\/[a-f0-9]{64}\.jpg$/.test(url.pathname)) {
        return `<img src="${escapeHtml(url.pathname)}" width="96" height="64"
          alt="Одобрена снимка ${index + 1}" onerror="this.replaceWith(document.createTextNode('Одобрената снимка е недостъпна'))">`;
      }
    } catch { /* Invalid saved URL. */ }
    return "<span>Одобрена снимка без локален преглед</span>";
  }).join(" ");
  dialog.innerHTML = `<form method="dialog">
    <h3>Снимки · ${escapeHtml(hotel.name)}</h3>
    <p>${escapeHtml(hotel.address || "")} · ${escapeHtml(hotel.room || "")}</p>
    <p>Сверете снимките и обхвата им със страниците източници.
       Потвърждението е операторско.</p>
    <h4>Текуща одобрена галерия</h4>
    <div data-approved-gallery>${hasGallery ? gallery : "Няма одобрени снимки."}</div>
    <h4>Нови предложения</h4>
    ${suggestions.length === 0 ? "<p>Няма нови предложения с достатъчно доказателства за обекта.</p>" :
      suggestions.length < 3 ? "<p>Има по-малко от три предложения с достатъчно доказателства за обекта.</p>" : ""}
    ${candidates.filter(candidate => suggested.has(candidate.id)).sort((a, b) =>
      suggestions.findIndex(item => item.candidateId === a.id) -
      suggestions.findIndex(item => item.candidateId === b.id)).map(renderCandidate).join("")}
    <details><summary>Други кандидат-снимки и текущ архивен избор</summary>
      ${candidates.filter(candidate => !suggested.has(candidate.id)).map(renderCandidate).join("")}
    </details>
    ${hasGallery ? "<p>Потвърждението ще замени текущата галерия с избраните снимки.</p>" : ""}
    <button type="submit" value="save">${hasGallery ? "Потвърди и замени галерията" : "Потвърди избраните снимки"}</button>
    <button type="submit" value="cancel" autofocus>Отказ</button>
  </form>`;
  dialog.addEventListener("submit", event => {
    if (event.submitter?.value !== "save") return;
    event.preventDefault();
    const selected = [...dialog.querySelectorAll("[data-image-candidate]")].filter(input => input.value);
    if (selected.length < 1 || selected.length > 3) {
      alert("Изберете от 1 до 3 снимки.");
      return;
    }
    if (!canStartHotelPersistence()) return;
    dialog.close();
    void startHotelPersistence("images", { hotelId: hotel.id, replaceGallery: hasGallery, candidates: selected.map(input => ({
      hotelId: hotel.id, candidateId: input.dataset.imageCandidate, subject: input.value
    })) });
  });
  dialog.addEventListener("close", () => dialog.remove(), { once: true });
  document.body.append(dialog);
  dialog.showModal();
}
async function startHotelPersistence(operation, extra) {
  // Bind the confirmation to the exact editor snapshot and retain the same body for uncertain retries.
  if (!canStartHotelPersistence()) return;
  hotelPersistenceUI.pending = { offerId: editingOfferId, operation,
    body: { offerId: editingOfferId, expectedVersion: editingOfferVersion,
      operationId: crypto.randomUUID(), confirmedHotelIdentity: true, ...extra } };
  await retryHotelPersistence();
}
async function retryHotelPersistence() {
  const pending = hotelPersistenceUI.pending;
  if (!pending || hotelPersistenceUI.busy || hotelPersistenceUI.reloadRequired ||
    !hasCapability("offers.update") || pending.offerId !== editingOfferId) return;
  if (hotelPersistenceUI.snapshot !== hotelPersistenceEditorSnapshot()) {
    alert("The editor changed. Reopen the offer before continuing."); return;
  }
  hotelPersistenceUI.busy = true;
  const controls = Array.from(document.querySelectorAll("#createSurface input, #createSurface textarea, #createSurface select, #createSurface button"));
  const disabled = controls.map(control => control.disabled);
  controls.forEach(control => { control.disabled = true; });
  try {
    const result = await fetchJson(`/api/offers/${encodeURIComponent(pending.offerId)}/hotel-persistence/${pending.operation}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(pending.body)
    });
    if (!result?.success || !result.offer || !result.offerVersion || result.offer.id !== pending.offerId) throw new Error("Uncertain response. Retry the same operation or reopen the offer.");
    if (editingOfferId !== pending.offerId || hotelPersistenceUI.snapshot !== hotelPersistenceEditorSnapshot()) {
      hotelPersistenceUI.reloadRequired = true;
      alert("Operation completed, but the editor changed. Reopen the current offer."); return;
    }
    populateForm(result.offer);
    setEditMode(pending.offerId, result.offerVersion);
    alert(result.changed ? "Hotel persistence saved." : "Operation already applied; no new change.");
  } catch (error) {
    if (error.status === 409) {
      hotelPersistenceUI.pending = null;
      hotelPersistenceUI.reloadRequired = true;
      alert("Offer changed (409). Reopen the current offer before any further save or hotel operation.");
    } else if (error.status >= 400 && error.status < 500) {
      hotelPersistenceUI.pending = null;
      alert(`Hotel operation denied: ${error.message}`);
    } else {
      alert(`Outcome uncertain: ${error.message}. Use Retry pending hotel operation; do not create another request.`);
    }
  } finally {
    hotelPersistenceUI.busy = false;
    controls.forEach((control, index) => { control.disabled = disabled[index]; });
    renderHotelCards();
  }
}

function setHotelCardPrice(index, value) {
  const hotel = hotels[index];
  const price = Number(value || 0);
  if (hotel.importedPrice?.propertySourceId && price !== hotel.price) {
    hotel.importedPrice = { ...hotel.importedPrice, propertyBasis: "operator-eur" };
    Object.assign(hotel, { sourcePrice: price, sourceCurrency: "EUR", exchangeRate: 1,
      exchangeRateSource: "operator", exchangeRateDate: new Date().toISOString() });
  }
  hotel.price = price;
  updateAutoPrice();
}

function renderHotelCards() {
  const box = document.getElementById("hotelCards");

  if (!box) return;

  hotels = dedupeHotelOptionImages(hotels);

  const persistenceActions = editingOfferId && hasCapability("offers.update") ? `
    <div class="hotel-persistence-actions">
      <strong>Explicit saved-hotel persistence</strong>
      <p>Review saved records first. Unsaved edits must be saved and reopened. These actions write to the offer.</p>
      <button type="button" onclick="confirmPersistedHotelIdentities()" ${hotelPersistenceUI.busy || hotelPersistenceUI.pending || hotelPersistenceUI.reloadRequired ? "disabled" : ""}>Confirm identities and assign missing IDs</button>
      ${hotelPersistenceUI.pending ? `<button type="button" onclick="retryHotelPersistence()" ${hotelPersistenceUI.busy ? "disabled" : ""}>Retry pending hotel operation</button>` : ""}
      ${hotelPersistenceUI.reloadRequired ? "<p>Conflict: reopen the current offer before continuing.</p>" : ""}
    </div>` : "";
  box.innerHTML = persistenceActions + hotels.map((h, i) => `
    <div class="hotel-card">
      ${editingOfferId && hasCapability("offers.update") && h.id && hotels.filter(item => item.id === h.id).length === 1 ? `<button type="button" data-persist-hotel-id="${escapeHtml(h.id)}" onclick="persistReviewedHotelImages(this.dataset.persistHotelId)" ${hotelPersistenceUI.busy || hotelPersistenceUI.pending || hotelPersistenceUI.reloadRequired ? "disabled" : ""}>Review and persist verified images</button>` : ""}
      <label>Hotel Name
        <input placeholder="Hotel Name" value="${escapeHtml(h.name || "")}" onchange="hotels[${i}].name=this.value;hotels[${i}].occupancy={...hotels[${i}].occupancy,confirmed:false};renderHotelCards();updateAutoPrice();" />
      </label>
      <label>Stars
        <input data-classification-input="${i}" placeholder="Unknown" value="${escapeHtml(h.stars || "")}" onchange="setHotelStars(${i}, this.value)" />
      </label>
      <label>Area
        <input placeholder="Not specified" value="${escapeHtml(h.area || "")}" onchange="hotels[${i}].area=this.value;updateAutoPrice();" />
      </label>
      <label>Distance
        <input placeholder="Not specified" value="${escapeHtml(h.distance || "")}" onchange="hotels[${i}].distance=this.value;updateAutoPrice();" />
      </label>
      <label>Room
        <input placeholder="Not specified" value="${escapeHtml(h.room || "")}" onchange="hotels[${i}].room=this.value;hotels[${i}].occupancy={...hotels[${i}].occupancy,confirmed:false};renderHotelCards();updateAutoPrice();" />
      </label>
      <label>Meal
        <input placeholder="Not specified" value="${escapeHtml(h.meal || "")}" onchange="hotels[${i}].meal=this.value;updateAutoPrice();" />
      </label>
      <fieldset>
        <legend>Хотелска заетост — отделно от полетните пътници</legend>
        ${[['adults', 'Възрастни', 1], ['children', 'Деца (включително бебета)', 0], ['rooms', 'Брой стаи', 1]].map(([field, label, min]) => `
          <label>${label}<input type="number" min="${min}" step="1" value="${escapeHtml(String(h.occupancy?.[field] ?? ''))}"
            onchange="setHotelOccupancyField(${i}, '${field}', this.value)" /></label>
        `).join('')}
        <label>Възрасти на децата, ако са известни (разделени със запетая)
          <input value="${escapeHtml(Array.isArray(h.occupancy?.childAges) ? h.occupancy.childAges.join(', ') : '')}"
            onchange="setHotelOccupancyField(${i}, 'childAges', this.value)" />
        </label>
        <label><input type="checkbox" ${h.occupancy?.confirmed === true ? 'checked' : ''}
          onchange="confirmHotelOccupancy(${i}, this.checked)" /> Потвърждавам хотелските гости и броя стаи по хотелския източник</label>
        <small>${escapeHtml(globalThis.AYAHotelOccupancy.label(h.occupancy))}</small>
        <small>${escapeHtml(globalThis.AYAHotelOccupancy.coverage(document.getElementById("guests")?.value, h.occupancy))}</small>
      </fieldset>
      <fieldset>
        <legend>Условия на хотелската тарифа</legend>
        <label>Нощувки <input type="number" min="1" step="1" value="${escapeHtml(String(h.nights ?? ""))}"
          onchange="hotels[${i}].nights=this.value ? Number(this.value) : undefined" /></label>
        <label>Възвръщаемост
          <select onchange="hotels[${i}].nonRefundable=this.value === '' ? undefined : this.value === 'true'">
            <option value="" ${typeof h.nonRefundable !== "boolean" ? "selected" : ""}>Не е посочена</option>
            <option value="true" ${h.nonRefundable === true ? "selected" : ""}>Невъзвръщаема</option>
            <option value="false" ${h.nonRefundable === false ? "selected" : ""}>Възвръщаема</option>
          </select>
        </label>
        <label>Наличност на трансфер
          <select onchange="hotels[${i}].transferOnRequest=this.value === 'unknown' ? undefined : this.value === 'on_request'">
            <option value="unknown" ${typeof h.transferOnRequest !== "boolean" ? "selected" : ""}>Неизвестна</option>
            <option value="on_request" ${h.transferOnRequest === true ? "selected" : ""}>При заявка (не е включен)</option>
            <option value="unavailable" ${h.transferOnRequest === false ? "selected" : ""}>Изрично не се предлага</option>
          </select>
        </label>
      </fieldset>
      <label>Rooms Left
        <input placeholder="Not specified" value="${escapeHtml(h.roomsLeft || "")}" onchange="hotels[${i}].roomsLeft=this.value;updateAutoPrice();" />
      </label>
      <label>Hotel Price
        <input type="number" step="0.01" placeholder="0.00" value="${Number(h.price || 0)}" onchange="setHotelCardPrice(${i}, this.value)" />
      </label>
      ${h.importedPrice?.kind === "checkout" ? `<button type="button" onclick="hotels[${i}].importedPrice={kind:'operator'};renderHotelCards();">Използвай операторска цена</button>` : ""}
      ${h.importedPrice?.kind === "operator" ? `<small>Операторска цена</small>` : ""}

      <label>
        <input
          type="radio"
          name="selectedHotel"
          ${h.selected ? "checked" : ""}
          onchange="
            hotels.forEach(x=>x.selected=false);
            hotels[${i}].selected=true;
            updateAutoPrice();
          "
        />
        Selected
      </label>

      <textarea
        placeholder="Hotel Description"
        onchange="hotels[${i}].description=this.value;updateAutoPrice();"
      >${escapeHtml(h.description || "")}</textarea>
      <textarea
        placeholder="Hotel Image URLs"
        ${h.smartImportIntakeId || h.importedPrice?.intakeId ? "readonly" : ""}
        onchange="hotels[${i}].images=uniqueHotelImages(splitLines(this.value));renderHotelCards();updateAutoPrice();"
      >${escapeHtml(Array.isArray(h.images) ? h.images.join("\n") : "")}</textarea>

      ${h.smartImportIntakeId ? (h.images || []).map(url => `<div><img src="${escapeHtml(url)}" alt="Потвърдена снимка" width="96"
        onerror="this.hidden=true;this.nextElementSibling.hidden=false"><span hidden>Потвърдената снимка е недостъпна</span></div>`).join("") : ""}
      <button
        type="button"
        onclick="removeHotel(${i})"
      >
        Remove
      </button>

    </div>
  `).join("");
}

function addHotel(hotel = {}) {
  if (offerUpdateDiagnostic?.state === "ARMED") offerUpdateDiagnostic.report.hotelOrderChanged = true;
  hotels.push({
    id: hotel.id || "",
    occupancy: globalThis.AYAHotelOccupancy.normalize({ ...hotel.occupancy, confirmed: false }),
    classificationProvenance: hotel.classificationProvenance,
    accommodationType: hotel.accommodationType,
    ...(hotel.smartImportIntakeId ? { smartImportIntakeId: hotel.smartImportIntakeId } : {}),
    ...(hotel.nights ? { nights: hotel.nights } : {}),
    ...(typeof hotel.nonRefundable === "boolean" ? { nonRefundable: hotel.nonRefundable } : {}),
    ...(typeof hotel.transferOnRequest === "boolean" ? { transferOnRequest: hotel.transferOnRequest } : {}),
    name: hotel.name || "",
    stars: hotel.stars || "",
    area: hotel.area || "",
    distance: hotel.distance || "",
    room: hotel.room || "",
    meal: hotel.meal || "",
    mealSourceText: hotel.mealSourceText,
    price: Number(hotel.price || 0),
    currency: hotel.currency || "EUR",
    importedPrice: hotel.importedPrice,
    address: hotel.address,
    ratePlan: hotel.ratePlan,
    stayDates: hotel.stayDates,
    propertySourceIds: hotel.propertySourceIds,
    sourcePrice: hotel.sourcePrice,
    sourceCurrency: hotel.sourceCurrency,
    exchangeRate: hotel.exchangeRate,
    exchangeRateDate: hotel.exchangeRateDate,
    exchangeRateSource: hotel.exchangeRateSource,
    roomsLeft: globalThis.GT63PresentationViewModel?.normalizeRoomsLeft(hotel.roomsLeft) ?? "",
    description: hotel.description || "",
    url: hotel.url || "",
    sourceLinks: hotel.sourceLinks || [],
    images: uniqueHotelImages(collectHotelImageAliases(hotel)),
    selected: hotels.length === 0
  });

  renderHotelCards();
  updateAutoPrice();
}

function removeHotel(index) {
  if (offerUpdateDiagnostic?.state === "ARMED") offerUpdateDiagnostic.report.hotelOrderChanged = true;
  hotels.splice(index, 1);

  if (hotels.length && !hotels.some(h => h.selected)) {
    hotels[0].selected = true;
  }

  renderHotelCards();
  updateAutoPrice();
}

function setHotelStars(index, value) {
  const hotel = hotels[index];
  if (!hotel) return;
  const sourceStars = String(hotel.classificationProvenance?.sourceStars ?? hotel.stars ?? "");
  const nextStars = String(value ?? "").trim();
  hotel.stars = nextStars;
  hotel.classificationProvenance = nextStars === sourceStars
    ? { kind: "source", sourceIds: hotel.classificationProvenance?.sourceIds || hotel.propertySourceIds || [] }
    : { kind: "operator-correction", sourceStars, value: nextStars,
        sourceIds: hotel.classificationProvenance?.sourceIds || hotel.propertySourceIds || [] };
  updateAutoPrice();
  renderHotelCards();
}

function clearForm() {
  offerUpdateDiagnostic = null;
  try { renderOfferUpdateDiagnostic(); } catch { /* Form clearing remains available. */ }
  appliedSmartImportIntakeId = "";
  if (editingOfferId) setEditMode(null);

  const ids = [
    "clientName",
    "clientPhone",
    "destination",
    "travelDates",
    "guests",
    "flightUrl",
    "hotelUrl",
    "flightAirline",
    "flightRoute",
    "flightDeparture",
    "flightArrival",
    "flightBaggage",
    "flightNotes",
    "hotelName",
    "hotelStars",
    "hotelArea",
    "hotelDistance",
    "hotelRoom",
    "hotelMeal",
    "hotelRoomsLeft",
    "hotelDescription",
    "hotelImages",
    "smartImportRecoveryId",
    "destinationDescription",
    "notes",
    "customValidUntil",
    "finalPrice"
  ];

  ids.forEach((id) => {
    if ($(id)) $("" + id).value = "";
  });
  setAdminBaggageInput("flightBaggage", "");

  if ($("flightPrice")) $("flightPrice").value = "0";
  if ($("hotelPrice")) $("hotelPrice").value = "0";
  if ($("transferPrice")) $("transferPrice").value = "0";
  if ($("basePrice")) $("basePrice").value = "0";
  if ($("markupPercent")) $("markupPercent").value = "5";
  if ($("currency")) $("currency").value = "EUR";
  if ($("smartImportHotelLinks")) { $("smartImportHotelLinks").innerHTML=""; addSmartImportHotelLink(); }
  if ($("validForDays")) $("validForDays").value = "1";
  if ($("status")) $("status").value = "draft";
  flights = [];
  hotels = [];
  renderFlightCards();
  renderHotelCards();

  calculatePricing();
  updateCreateSurfaceSummary();
}

function bindPricingEvents() {
  ["flightPrice", "hotelPrice", "transferPrice", "markupPercent", "finalPrice", "currency"].forEach((id) => {
    const el = $(id);
    if (el) el.addEventListener("input", calculatePricing);
  });
}

function normalizeText(value = "") {
  return String(value || "").toLowerCase();
}

function isNoisyFlightDisplay(value = "") {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  return text.length > 180 ||
    /Baggage The total baggage|Fare rules|Extras you might like|Available in the next steps|Flight time \d/i.test(text);
}

function cleanFlightDisplayField(value = "") {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  if (!text || /needs review/i.test(text) || isNoisyFlightDisplay(text)) return "";
  return text;
}

const adminBaggageBindings = new WeakMap();

function adminBaggageText(value) {
  const formatter = globalThis.GT63PresentationViewModel?.baggageLabel;
  return formatter ? formatter(value) : value && typeof value === "object" ? "Багажът подлежи на потвърждение" : String(value || "");
}

function setAdminBaggageInput(id, value) {
  const input = $(id);
  if (!input) return;
  input.value = adminBaggageText(value);
  if (!adminBaggageBindings.has(input)) input.addEventListener("input", () => {
    const binding = adminBaggageBindings.get(input);
    if (binding) binding.edited = true;
  });
  adminBaggageBindings.set(input, {raw:structuredClone(value ?? ""), display:input.value, edited:false});
}

function adminBaggageInputEdited(id) {
  const input = $(id), binding = input && adminBaggageBindings.get(input);
  return Boolean(binding && (binding.edited || input.value !== binding.display));
}

function readAdminBaggageInput(id, fallback = "") {
  const input = $(id);
  if (!input) return structuredClone(fallback);
  const binding = adminBaggageBindings.get(input);
  return binding && !binding.edited && input.value === binding.display
    ? structuredClone(binding.raw) : input.value.trim();
}

function cleanFlightBaggage(value = "") {
  if (value && typeof value === "object") return structuredClone(value);
  const text = String(value || "").replace(/\s+/g, " ").trim();
  if (!text) return "";
  const viewModel = globalThis.GT63PresentationViewModel;
  const details = viewModel?.extractBaggageDetails(text);
  if (details) return viewModel.baggageLabel(details);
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

function normalizeFlightFields(flight = {}) {
  return {
    ...flight,
    departure: cleanFlightDisplayField(flight.departure || ""),
    arrival: cleanFlightDisplayField(flight.arrival || ""),
    baggage: cleanFlightBaggage(flight.baggage || ""),
    notes: cleanFlightNotes(flight.notes || "")
  };
}

function destinationAlias(value = "") {
  const text = normalizeText(value).trim();

  if (text.includes("rim")) return "rome";
  if (text.includes("prague") || text.includes("praga") || text.includes("praha") || text.includes("prg") || text.includes("прага")) return "prague";
  if (text.includes("milan") || text.includes("milano") || text.includes("милано") || text.includes("mxp") || text.includes("bgy")) return "milan";
  if (text.includes("maldives") || text.includes("maldive") || text.includes("малдив")) return "maldives";
  return text;
}

function destinationPresentationType(destination = "", hotel = {}) {
  const text = normalizeText([
    destination,
    hotel.name,
    hotel.area,
    hotel.room,
    hotel.meal,
    hotel.description
  ].filter(Boolean).join(" "));

  if (/maldiv|atoll|island|остров|resort|water villa|overwater|лагун/.test(text)) return "resort";
  if (/beach|beachfront|плаж|coast|крайбреж|sea view|морска гледка|seaside/.test(text)) return "seaside";
  return "citybreak";
}

function buildGlobalDestinationStory(destinationName = "", type = "citybreak") {
  const name = destinationName.trim() || "Избраната дестинация";

  if (type === "resort") {
    return `${name} предлага спокойна resort атмосфера, красиви природни гледки и условия за пълноценна почивка. Подходящ избор за време край водата, релакс и комфортен престой.`;
  }

  if (type === "seaside") {
    return `${name} съчетава морска атмосфера, време за почивка и възможности за разходки и местни преживявания. Дестинацията е подходяща за спокоен престой и разнообразни дни край морето.`;
  }

  return `${name} предлага възможност да усетите местната атмосфера, кухня и най-характерните части на града. Подходящ избор за city break с време за разходки, култура и местни преживявания.`;
}

function formatDestinationDisplayName(value = "") {
  const text = String(value || "").trim().replace(/\s+/g, " ");
  if (!text || text !== text.toLowerCase()) return text;
  return text.replace(/(^|[\s-])([\p{L}])/gu, (_, separator, letter) => `${separator}${letter.toUpperCase()}`);
}

const DESTINATION_QA_PROFILES = [
  {
    key: "tokyo",
    label: "Токио",
    aliases: ["tokyo", "токио", "tokio"],
    airports: ["nrt", "narita", "нарита", "hnd", "haneda", "ханеда"],
    districts: ["minato", "минато", "shinjuku", "шинджуку", "ginza", "гиндза", "shinbashi", "синбаши", "синьбай", "asakusa", "асакуса", "ueno", "уено", "akihabara", "акихабара", "chidoricho", "чидоричо", "hibiya", "хибия"]
  },
  {
    key: "rome",
    label: "Рим",
    aliases: ["rome", "roma", "rim", "рим", "rom"],
    airports: ["fco", "fiumicino", "cia", "ciampino"],
    districts: ["trionfale", "triunfale", "трионфале", "триумфале", "prati", "прати", "vatican", "ватикан"]
  },
  {
    key: "maldives",
    label: "Малдиви",
    aliases: ["maldives", "maldive", "малдиви", "малдивски"],
    airports: ["mle", "male", "malé", "мале"],
    districts: ["atoll", "атол", "ari atoll", "ари атол", "himandhoo", "химандху", "maafushi", "маафуши"]
  },
  {
    key: "barcelona",
    label: "Барселона",
    aliases: ["barcelona", "барселона"],
    airports: ["bcn"],
    districts: []
  },
  {
    key: "prague",
    label: "Прага",
    aliases: ["prague", "praga", "praha", "прага"],
    airports: ["prg"],
    districts: ["old town", "stare mesto", "staré město", "стария град", "root"]
  },
  {
    key: "bari",
    label: "Бари",
    aliases: ["bari", "бари"],
    airports: ["bri"],
    districts: []
  }
];

function matchesDestinationQaNeedle(text, needle) {
  const normalized = normalizeText(text);
  const signal = normalizeText(needle);
  return signal === "rom"
    ? /(?:^|[^\p{L}\p{N}_])rom(?=$|[^\p{L}\p{N}_])/u.test(normalized)
    : normalized.includes(signal);
}

function getDestinationQaProfile(destination = "") {
  const text = normalizeText(destination);
  return DESTINATION_QA_PROFILES.find((profile) =>
    [...profile.aliases, ...profile.airports, ...profile.districts].some((needle) => matchesDestinationQaNeedle(text, needle))
  ) || null;
}

function findDestinationQaSignal(profile, value = "", groups = ["aliases", "airports", "districts"]) {
  const text = normalizeText(typeof value === "string" ? value : JSON.stringify(value || {}));
  if (!profile || !text) return null;
  for (const group of groups) {
    const match = (profile[group] || []).find((needle) => matchesDestinationQaNeedle(text, needle));
    if (match) return { group, match };
  }
  return null;
}

function displayDestinationQaSignal(signal = {}) {
  const key = normalizeText(signal.match);
  const names = {
    nrt: "NRT",
    narita: "NRT",
    "нарита": "NRT",
    hnd: "HND",
    haneda: "HND",
    "ханеда": "HND",
    fco: "FCO",
    cia: "CIA",
    mle: "MLE",
    male: "MLE",
    "malé": "MLE",
    "мале": "MLE",
    minato: "Минато",
    "минато": "Минато",
    shinjuku: "Шинджуку",
    "шинджуку": "Шинджуку",
    ginza: "Гиндза",
    "гиндза": "Гиндза",
    atoll: "атол",
    "атол": "атол"
  };
  return names[key] || String(signal.match || "").trim();
}

function destinationMatchesFlight(destination, flight = {}) {
  const d = destinationAlias(destination);
  const text = normalizeText(JSON.stringify(flight));

  if (d.includes("rome") || d.includes("рим")) {
    return text.includes("rome") || text.includes("roma") || text.includes("рим") || text.includes("fco") || text.includes("fiumicino") || matchesDestinationQaNeedle(text, "cia") || matchesDestinationQaNeedle(text, "rom");
  }

  if (d.includes("tokyo") || d.includes("токио")) {
    return text.includes("tokyo") || text.includes("nrt") || text.includes("hnd") || text.includes("akihabara");
  }

  if (d.includes("barcelona") || d.includes("барселона")) {
    return text.includes("barcelona") || text.includes("bcn");
  }

  if (d.includes("bari") || d.includes("бари")) {
    return text.includes("bari") || text.includes("bri");
  }

  if (d.includes("maldives") || d.includes("малдив")) {
    return text.includes("maldives") || text.includes("малдив") || text.includes("mle") || text.includes("male") || text.includes("malé") || text.includes("мале");
  }

  return true;
}

function destinationMatchesHotel(destination, hotel = {}) {
  const d = destinationAlias(destination);
  const text = normalizeText(JSON.stringify(hotel));

  if (d.includes("rome") || d.includes("рим")) {
    return (
      text.includes("rome") ||
      text.includes("roma") ||
      text.includes("рим") ||
      text.includes("fiumicino") ||
      text.includes("fco") ||
      text.includes("trionfale") ||
      text.includes("трионфале") ||
      text.includes("triunfale") ||
      text.includes("триумфале") ||
      text.includes("prati") ||
      text.includes("прати") ||
      text.includes("vatican") ||
      text.includes("ватикан")
    );
  }

  if (d.includes("tokyo") || d.includes("токио")) {
    return (
      text.includes("tokyo") ||
      text.includes("токио") ||
      text.includes("akihabara") ||
      text.includes("shinjuku") ||
      text.includes("шинджуку") ||
      text.includes("ginza") ||
      text.includes("гиндза") ||
      text.includes("minato") ||
      text.includes("минато") ||
      text.includes("shinbashi") ||
      text.includes("синбаши") ||
      text.includes("синьбай") ||
      text.includes("asakusa") ||
      text.includes("асакуса") ||
      text.includes("ueno") ||
      text.includes("уено") ||
      text.includes("hibiya") ||
      text.includes("хибия") ||
      text.includes("chidoricho") ||
      text.includes("чидоричо")
    );
  }

  if (d.includes("barcelona") || d.includes("барселона")) {
    return text.includes("barcelona") || text.includes("bcn");
  }

  if (d.includes("bari") || d.includes("бари")) {
    return text.includes("bari");
  }

  if (d.includes("maldives") || d.includes("малдив")) {
    return (
      text.includes("maldives") ||
      text.includes("малдив") ||
      text.includes("mle") ||
      text.includes("male") ||
      text.includes("malé") ||
      text.includes("мале") ||
      text.includes("atoll") ||
      text.includes("атол") ||
      text.includes("himandhoo") ||
      text.includes("химандху")
    );
  }

  return true;
}

function getDestinationMismatchWarnings(destination, flight = {}, hotel = {}) {
  const warnings = [];
  const profile = getDestinationQaProfile(destination);
  const flightSignal = profile ? findDestinationQaSignal(profile, flight, ["aliases", "airports"]) : null;
  const airportSignal = profile ? findDestinationQaSignal(profile, flight, ["airports"]) : null;
  const hotelSignal = profile ? findDestinationQaSignal(profile, hotel, ["aliases", "districts", "airports"]) : null;
  const districtSignal = profile ? findDestinationQaSignal(profile, hotel, ["districts"]) : null;

  if (!destinationMatchesFlight(destination, flight)) {
    warnings.push(
      `[WARNING] Полетът не споменава ясно дестинацията "${destination || "-"}". Проверете маршрута преди изпращане.`
    );
  } else if (profile && airportSignal) {
    warnings.push(
      `[INFO] Полетът каца в ${displayDestinationQaSignal(airportSignal)}, което е разпознато като валидно летище за ${profile.label}. Проверете трансфера до хотела.`
    );
  } else if (profile && flightSignal?.group === "airports") {
    warnings.push(
      `[INFO] Полетът използва ${displayDestinationQaSignal(flightSignal)}, което е валидно за ${profile.label}.`
    );
  }

  if (!destinationMatchesHotel(destination, hotel)) {
    warnings.push(
      `[WARNING] Локацията на хотела не съвпада ясно с основната дестинация "${destination || "-"}". Проверете дали това е търсеният район.`
    );
  } else if (profile && districtSignal) {
    warnings.push(
      `[INFO] Хотелът е в район ${displayDestinationQaSignal(districtSignal)}, който е разпознат като част от ${profile.label}.`
    );
  } else if (profile && hotelSignal?.group === "districts") {
    warnings.push(
      `[INFO] Хотелската локация е разпозната като валидна за ${profile.label}.`
    );
  }

  return warnings;
}

function parseAdultCount(value = "") {
  const text = normalizeText(value);
  const match = text.match(/(\d+)(?:\s*-\s*ма)?\s*(?:adult|adults|възрастен|възрастни)/i);
  return match ? Number(match[1]) : 0;
}

function parseHotelNightCount(hotel = {}) {
  const text = normalizeText(JSON.stringify(hotel));

  if (/1\s*(?:week|седмица)/i.test(text)) return 7;

  const nightMatch = text.match(/(\d+)\s*(?:night|nights|нощ|нощи|нощувка|нощувки)/i);
  if (nightMatch) return Number(nightMatch[1]);

  const weekMatch = text.match(/(\d+)\s*(?:week|weeks|седмица|седмици)/i);
  if (weekMatch) return Number(weekMatch[1]) * 7;

  return 0;
}

function parseOfferNightCount(travelDates = "") {
  const text = String(travelDates || "");
  const matches = [...text.matchAll(/(\d{1,2})[./](\d{1,2})(?:[./](\d{2,4}))?/g)];

  if (matches.length < 2) return 0;

  const nowYear = new Date().getFullYear();
  const startYear = Number(matches[0][3] || matches[1][3] || nowYear);
  const endYear = Number(matches[1][3] || matches[0][3] || nowYear);
  const normalizedStartYear = startYear < 100 ? 2000 + startYear : startYear;
  const normalizedEndYear = endYear < 100 ? 2000 + endYear : endYear;
  const start = new Date(normalizedStartYear, Number(matches[0][2]) - 1, Number(matches[0][1]));
  const end = new Date(normalizedEndYear, Number(matches[1][2]) - 1, Number(matches[1][1]));
  const diff = Math.round((end - start) / 86400000);

  return diff > 0 && diff < 60 ? diff : 0;
}

function getHotelStayMismatchWarnings(offer = {}, hotel = {}) {
  const warnings = [];
  const offerAdults = parseAdultCount(offer.guests);
  const hotelAdults = parseAdultCount(`${hotel.room || ""} ${hotel.description || ""}`);
  const inferredSingleRoomAdults =
    !hotelAdults &&
    offerAdults > 1 &&
    /единична стая|single room/i.test(`${hotel.room || ""} ${hotel.description || ""}`)
      ? 1
      : 0;
  const effectiveHotelAdults = hotelAdults || inferredSingleRoomAdults;

  if (offerAdults && effectiveHotelAdults && offerAdults !== effectiveHotelAdults) {
    warnings.push(`[WARNING] Броят гости в офертата е "${offer.guests || "-"}", но хотелът показва ${effectiveHotelAdults} възрастни. Проверете броя гости.`);
  }

  const offerNights = parseOfferNightCount(offer.travelDates);
  const hotelNights = parseHotelNightCount(hotel);

  if (offerNights && hotelNights && offerNights !== hotelNights) {
    warnings.push(`[WARNING] Офертата е за ${offerNights} нощувки, но хотелският screenshot показва ${hotelNights} нощувки. Проверете периода.`);
  }

  return warnings;
}

function getFlightPassengerMismatchWarnings(offer = {}, flight = {}) {
  const warnings = [];
  const offerAdults = parseAdultCount(offer.guests);
  const flightAdults = parseAdultCount(
    `${flight.airline || ""} ${flight.route || ""} ${flight.departure || ""} ${flight.arrival || ""} ${flight.notes || ""}`
  );

  if (offerAdults && flightAdults && offerAdults !== flightAdults) {
    warnings.push(`[WARNING] Броят гости в офертата е "${offer.guests || "-"}", но полетът показва ${flightAdults} възрастни. Проверете броя пътници.`);
  }

  return warnings;
}

function confirmMismatchWarnings(destination, flight, hotel) {
  const warnings = getDestinationMismatchWarnings(destination, flight, hotel);
  const actionableWarnings = warnings.filter((warning) => warningSeverity(warning) !== "info");

  if (!actionableWarnings.length) return true;

  return confirm(
    `${actionableWarnings.map(displayWarning).join("\n")}\n\n` +
    `Destination: ${destination || "-"}\n` +
    `Flight: ${flight?.route || "-"}\n` +
    `Hotel: ${hotel?.name || "-"}\n\n` +
    `Да продължа ли въпреки това?`
  );
}

function getAutoBuildBlockingMismatchWarnings(destination, flight = {}, hotel = {}) {
  const value = String(destination || "").trim();
  if (!value) return [];

  const flightMatches = destinationMatchesFlight(value, flight);
  const hotelMatches = destinationMatchesHotel(value, hotel);
  const warnings = [];

  if (flightMatches && !hotelMatches) {
    warnings.push(
      `[CRITICAL] Полетът съвпада с "${value}", но хотелът изглежда за друга дестинация. Изберете правилния хотелски screenshot.`
    );
  }

  if (!flightMatches && hotelMatches) {
    warnings.push(
      `[CRITICAL] Хотелът съвпада с "${value}", но полетът изглежда за друга дестинация. Изберете правилния flight screenshot.`
    );
  }

  return warnings;
}

function getDestinationValue() {
  return (
    $("destination")?.value ||
    document.querySelector('[name="destination"]')?.value ||
    ""
  ).trim();
}

async function autoBuildOffer() {
  if (!hasCapability("imports.run")) {
    alert("Your role cannot run imports.");
    return;
  }

  try {
    const flightFiles = Array.from($("flightImage")?.files || []);
    const hotelFiles = Array.from($("hotelImage")?.files || []);

    if (!flightFiles.length) {
      alert("Select at least one flight screenshot first.");
      return;
    }

    if (!hotelFiles.length) {
      alert("Select at least one hotel screenshot first.");
      return;
    }

    // 1) Import flight screenshot
    const flightForm = new FormData();
    flightFiles.slice(0, 4).forEach((file) => flightForm.append("image", file));
    flightForm.append("destination", $("destination")?.value || "");

    const flightData = await fetchJson("/api/import-image", {
      method: "POST",
      body: flightForm
    });

    const f = await reviewFlightDateConsistencyUI(flightData.flight || {});
    if (!f) return;
    const flightPrice = getImportedFlightPrice(flightData, f);
    const flightImportWarnings = getFlightImportWarnings(flightData);
    const blockingFlightWarnings = getBlockingFlightImportWarnings(f, flightPrice);
    console.log("AUTO FLIGHT IMPORT RESPONSE:", {
      flightAirline: f.airline,
      flightRoute: f.route,
      flightPrice
    });
    if (blockingFlightWarnings.length) {
      alert(formatBlockedFlightImportMessage(blockingFlightWarnings, flightImportWarnings));
      return;
    }

    // 2) Import hotel screenshot
  const hotelForm = new FormData();

hotelFiles.slice(0, 4).forEach((file) => hotelForm.append("image", file));
hotelForm.append("destination", $("destination")?.value || "");

const hotelData = await fetchJson("/api/import-hotel-image", {
  method: "POST",
  body: hotelForm
});

    const h = hotelData.hotel || {};

console.log("AUTO HOTEL DATA:", h);

const selectedDestination = getDestinationValue();

const validationWarnings = [];

validationWarnings.push(...flightImportWarnings);
validationWarnings.push(...(Array.isArray(hotelData.operatorWarnings) ? hotelData.operatorWarnings : []));

validationWarnings.push(
  ...getDestinationMismatchWarnings(selectedDestination, f, h)
);

validationWarnings.push(
  ...getHotelStayMismatchWarnings(
    {
      travelDates: $("travelDates")?.value.trim() || "",
      guests: $("guests")?.value.trim() || ""
    },
    h
  )
);

validationWarnings.push(
  ...getFlightPassengerMismatchWarnings(
    { guests: $("guests")?.value.trim() || "" },
    f
  )
);

const blockingMismatchWarnings = getAutoBuildBlockingMismatchWarnings(selectedDestination, f, h);
if (blockingMismatchWarnings.length) {
  window.currentValidationWarnings = [...validationWarnings, ...blockingMismatchWarnings];
  alert(
    `AUTO BUILD stopped. Провери screenshot-ите преди продължаване.\n\n` +
    blockingMismatchWarnings.map(displayWarning).join("\n") +
    `\n\nDestination: ${selectedDestination || "-"}\n` +
    `Flight: ${f?.route || "-"}\n` +
    `Hotel: ${h?.name || "-"}`
  );
  return;
}

window.currentValidationWarnings = validationWarnings;

if (validationWarnings.length) {
  const shouldContinue = confirm(
    `⚠ Възможно е несъответствие в офертата.\n\n` +
    `Destination: ${selectedDestination || "-"}\n` +
    `Flight: ${f?.route || "-"}\n` +
    `Hotel: ${h?.name || "-"}\n\n` +
    `Да продължа ли въпреки това?`
  );

  if (!shouldContinue) {
    alert("AUTO BUILD stopped. Please check flight/hotel screenshots.");
    return;
  }
}
    if ($("flightAirline")) $("flightAirline").value = f.airline || "";
    if ($("flightRoute")) $("flightRoute").value = f.route || "";
    if ($("flightDeparture")) $("flightDeparture").value = f.departure || "";
    if ($("flightArrival")) $("flightArrival").value = f.arrival || "";
    setAdminBaggageInput("flightBaggage", f.baggage || "");
    if ($("flightNotes")) $("flightNotes").value = f.notes || "";
    setValue("flightPrice", flightPrice.toFixed(2));

    if ($("hotelName")) $("hotelName").value = h.name || $("hotelName").value || "";
    if ($("hotelStars")) $("hotelStars").value = h.stars || $("hotelStars").value || "";
    if ($("hotelArea")) $("hotelArea").value = h.area || h.location || $("hotelArea").value || "";
    if ($("hotelDistance")) $("hotelDistance").value = h.distance || $("hotelDistance").value || "";
    if ($("hotelRoom")) $("hotelRoom").value = h.room || $("hotelRoom").value || "";
    if ($("hotelMeal")) $("hotelMeal").value = h.meal || $("hotelMeal").value || "";
    setValue("hotelRoomsLeft", globalThis.GT63PresentationViewModel?.normalizeRoomsLeft(h.roomsLeft) ?? "");
    if ($("hotelDescription")) $("hotelDescription").value = h.description || $("hotelDescription").value || "";

    if (Number(h.price || 0) > 0 && $("hotelPrice")) {
      $("hotelPrice").value = Number(h.price || 0).toFixed(2);
    }
    await addFlight({ ...f, price: flightPrice });
    addHotel(h);

    // 3) Auto destination text
    const destination = $("destination")?.value || "";
    const destinationKey = destinationAlias(destination);
    const destinationNames = {
      rome: "Рим",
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
      milan: "Милано",
      milano: "Милано",
      "милано": "Милано",
      mxp: "Милано",
      bgy: "Милано",
      tokyo: "Токио",
      "токио": "Токио",
      maldives: "Малдиви",
      "малдиви": "Малдиви"
    };
    const destinationStories = {
      prague:
        "Прага е град на кули, площади и романтични улици. Само за няколко дни можете да посетите Стария град, Пражкия замък и Карловия мост.\n\nГрадът съчетава средновековна архитектура, гледки към река Вълтава и спокойна атмосфера за кратка европейска почивка.",
      rome:
        "Рим съчетава антична история, впечатляваща архитектура и жива градска атмосфера. Колизеумът, Ватиканът, Фонтанът ди Треви и малките улички около площадите превръщат пътуването в класически city break.",
      barcelona:
        "Барселона комбинира море, архитектура и градска енергия. Гауди, Готическият квартал, плажовете и оживените булеварди я правят отличен избор за кратко европейско пътуване.",
      milan:
        "Милано съчетава елегантна архитектура, италианска мода и оживена градска атмосфера. Дуомото, галерията „Виторио Емануеле II“ и кварталите Брера и Навили превръщат града в отличен избор за стилен city break.",
      tokyo:
        "Токио съчетава модерни квартали, традиционни храмове и впечатляваща градска култура. Градът е подходящ за пътуване с много открития, силна кухня и различни лица във всеки район.",
      maldives:
        "Малдивите са island escape дестинация с кристални лагуни, водни вили и спокойна premium resort атмосфера. Подходящи са за плажна почивка, романтично пътуване и пълен релакс."
    };
    const destinationName = destinationNames[destinationKey] || formatDestinationDisplayName(destination) || "Дестинацията";
    const hotelType = destinationPresentationType(destination, h);
    const hotelHighlights = (window.HOTEL_TAGS?.[hotelType] || [])
      .map(item => `• ${item}`)
      .join("\n");

    if ($("destinationDescription")) {
      const baseDescription =
        window.DESTINATION_DESCRIPTIONS?.[destinationKey] ||
        destinationStories[destinationKey] ||
        buildGlobalDestinationStory(destinationName, hotelType);

      $("destinationDescription").value =
        `${baseDescription.trim()}\n\n` +
        `Офертата комбинира удобен полет, подбрани варианти за настаняване ` +
        `и ясна крайна цена, без скрити вътрешни разбивки за клиента.` +
        (hotelHighlights ? `\n\nНастаняването е подбрано за:\n${hotelHighlights}` : "");
    }

    // 4) Auto notes
    if ($("notes") && !$("notes").value) {
      $("notes").value =
        `Офертата е подбрана според наличните полетни и хотелски условия. ` +
        `Препоръчваме потвърждение възможно най-скоро, тъй като местата и цените подлежат на промяна.`;
    }

    calculatePricing();

    alert("GT63 AUTO BUILD completed. Review and click Save Offer.");
  } catch (error) {
    console.error("AUTO BUILD failed:", error);
    alert(`AUTO BUILD failed: ${error.message}`);
  }
}

window.importData = importData;
window.uploadFlightImage = uploadFlightImage;
window.uploadFlightImageGeminiTest = uploadFlightImageGeminiTest;
window.uploadSmartImport = uploadSmartImport;
window.uploadUniversalTravelIntake = uploadUniversalTravelIntake;
window.applyUniversalTravelIntakeResult = applyUniversalTravelIntakeResult;
window.startHomeSmartImport = startHomeSmartImport;
window.startHomeUniversalIntake = startHomeUniversalIntake;
window.startHomeManualProposal = startHomeManualProposal;
window.scrollToRecentOffers = scrollToRecentOffers;
window.scrollToAdminWorkspace = scrollToAdminWorkspace;
window.uploadHotelImage = uploadHotelImage;
window.autoBuildOffer = autoBuildOffer;
window.saveOffer = saveOffer;
window.clearForm = clearForm;
window.setStatus = setStatus;
window.logout = logout;
window.editOffer = editOffer;
window.cancelEdit = cancelEdit;
window.copyOfferLink = copyOfferLink;
window.copyPdfLink = copyPdfLink;
window.copyWhatsAppText = copyWhatsAppText;
window.focusOfferSearch = focusOfferSearch;
window.setOfferViewMode = setOfferViewMode;
window.openClientDrawer = openClientDrawer;
window.closeClientDrawer = closeClientDrawer;
window.showClientOffers = showClientOffers;
window.openOfferWorkspace = openOfferWorkspace;
window.closeOfferWorkspace = closeOfferWorkspace;
window.openClientFromWorkspace = openClientFromWorkspace;
window.showClientOffersFromWorkspace = showClientOffersFromWorkspace;
window.setWorkspaceTab = setWorkspaceTab;
window.editOfferFromWorkspace = editOfferFromWorkspace;
window.openCommandPalette = openCommandPalette;
window.closeCommandPalette = closeCommandPalette;
window.updateCommandPaletteQuery = updateCommandPaletteQuery;
window.runCommandItem = runCommandItem;
window.setCommandPaletteActiveIndex = setCommandPaletteActiveIndex;
window.applyOperationalCommandFilter = applyOperationalCommandFilter;
window.toggleCreateSurface = toggleCreateSurface;
window.setCreateSurfaceOpen = setCreateSurfaceOpen;

window.addEventListener("DOMContentLoaded", async () => {
  try {
    await loadCurrentUser();
    await loadAgencyContext();
  } catch (e) {
    console.error("LOAD USER ERROR:", e);
  }

  try {
    bindPricingEvents();
    restoreFilterState();
    $("offerSearch")?.addEventListener("input", () => {
      persistNavigationState();
      renderClients();
      renderOffers();
    });
    $("offerStatusFilter")?.addEventListener("change", () => {
      persistNavigationState();
      renderClients();
      renderOffers();
    });
    $("offerOwnerFilter")?.addEventListener("change", () => {
      persistNavigationState();
      renderClients();
      renderOffers();
    });
    document.querySelectorAll("[data-offer-view]").forEach((button) => {
      button.addEventListener("click", () => setOfferViewMode(button.dataset.offerView));
    });
    ["clientName", "destination", "travelDates"].forEach((id) => {
      $(id)?.addEventListener("input", updateCreateSurfaceSummary);
    });
    setCreateSurfaceOpen(false);
    bindOpsPanelMemory();
    setOfferViewMode(offerViewMode);
    document.addEventListener("keydown", handleEntityFlowKeydown);
    calculatePricing();
  } catch (e) {
    console.error("INIT FORM ERROR:", e);
  }

  try {
    await loadStats();
  } catch (e) {
    console.error("LOAD STATS ERROR:", e);
  }

  try {
    await loadAirportResolverMetrics();
  } catch (e) {
    console.error("LOAD AIRPORT RESOLVER METRICS ERROR:", e);
  }

  try {
    await loadRegressionLibraryMetrics();
  } catch (e) {
    console.error("LOAD REGRESSION LIBRARY METRICS ERROR:", e);
  }

  try {
    await loadBetaHealthMetrics();
  } catch (e) {
    console.error("LOAD BETA HEALTH METRICS ERROR:", e);
  }

  try {
    await loadOffers();
    restoreNavigationStateAfterLoad();
  } catch (e) {
    console.error("LOAD OFFERS ERROR:", e);
  }

  try {
    await loadActivities();
  } catch (e) {
    console.error("LOAD ACTIVITIES ERROR:", e);
  }
});

document
  .getElementById("addFlightBtn")
  ?.addEventListener("click", () => addFlight());

document
  .getElementById("addHotelBtn")
  ?.addEventListener("click", () => addHotel());

renderFlightCards();
renderHotelCards();

