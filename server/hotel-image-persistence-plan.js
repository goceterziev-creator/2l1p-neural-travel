"use strict";

// Pure plan helpers: routing and persistence are owned by server.js.
// The caller must supply the existing uniqueHotelImages / image validation path.
const crypto = require("node:crypto");
const { isIP } = require("node:net");
const { hotelImageCandidates } = require("../gt63-core/hotel-print-images");
const { isDeepStrictEqual } = require("node:util");
const issuedPlans = new WeakSet();
const identityPlans = new WeakSet();
const { offerRecordVersion: version } = require("./offer-record-version");
function reject(message, status = 409) {
  const error = new Error(message); error.status = status; throw error;
}
// Use the RAW stored offer, never the API-enriched DTO. A mirror, if stored,
// must already agree exactly; names, URLs and positions are not cross-version IDs.
function checkedHotels(offer) {
  if (!Array.isArray(offer.hotels) || !offer.hotels.length) reject("Canonical hotels required");
  if (Object.hasOwn(offer, "hotelOptions") && !isDeepStrictEqual(offer.hotels, offer.hotelOptions)) {
    reject("Stored hotel mirror mismatch; explicit reconciliation required");
  }
  const ids = new Set();
  for (const hotel of offer.hotels) {
    if (!hotel || typeof hotel !== "object") reject("Invalid hotel record");
    if (hotel.id != null && typeof hotel.id !== "string") reject("Invalid hotel ID");
    if (typeof hotel.id === "string" && hotel.id.trim()) {
      if (hotel.id !== hotel.id.trim() || ids.has(hotel.id)) reject("Invalid or duplicate hotel ID");
      ids.add(hotel.id);
    }
  }
  return offer.hotels;
}
function replaceHotels(offer, hotels) {
  return { ...offer, hotels, ...(Object.hasOwn(offer, "hotelOptions") ? { hotelOptions: hotels.map(hotel => ({ ...hotel })) } : {}) };
}
function identityCopy(offer, ids) {
  return replaceHotels(offer, checkedHotels(offer).map((hotel, index) => ({ ...hotel, id: ids[index] })));
}
function prepareHotelIdentityPlan({ offer, offerId, expectedVersion }) {
  if (!offer || !offerId || offer.id !== offerId) reject("Offer identity mismatch");
  if (!expectedVersion || version(offer) !== expectedVersion) reject("Offer version conflict");
  const hotels = checkedHotels(offer);
  const used = new Set(hotels.map(hotel => hotel.id).filter(id => typeof id === "string" && id.trim()));
  const ids = hotels.map(hotel => {
    if (typeof hotel.id === "string" && hotel.id.trim()) return hotel.id;
    const id = `hotel-${crypto.randomUUID()}`;
    if (used.has(id)) reject("Generated hotel ID collision");
    used.add(id);
    return id;
  });
  const result = identityCopy(offer, ids);
  const plan = Object.freeze({ offerId, expectedVersion, resultVersion: version(result), ids: Object.freeze(ids) });
  identityPlans.add(plan);
  return plan;
}
// Caller re-reads and applies inside the existing serialized mutation with
// access checks; this module exposes no write endpoint.
function applyHotelIdentityPlan(offer, plan) {
  if (!plan || !identityPlans.has(plan)) reject("Only a server-prepared identity plan is accepted", 422);
  if (!offer || offer.id !== plan.offerId) reject("Offer identity mismatch");
  checkedHotels(offer);
  if (version(offer) === plan.resultVersion) return { offer, changed: false };
  if (version(offer) !== plan.expectedVersion) reject("Offer version conflict");
  return { offer: identityCopy(offer, plan.ids), changed: plan.expectedVersion !== plan.resultVersion };
}
function target(offer, offerId, hotelId) {
  if (!offer || !offerId || offer.id !== offerId) reject("Offer identity mismatch");
  const hotels = checkedHotels(offer);
  const matches = hotels.map((hotel, index) => ({ hotel, index })).filter(x =>
    typeof hotelId === "string" && hotelId.trim() && x.hotel.id === hotelId);
  if (matches.length !== 1) reject("A unique persisted hotel ID is required");
  return matches[0];
}
function imageOnlyCopy(offer, index, images) {
  return replaceHotels(offer, checkedHotels(offer).map((hotel, i) => i === index ? { ...hotel, images: images.slice() } : hotel));
}

function imagePropertyIdentity(hotel, destination = "") {
  return JSON.stringify([hotel.name, hotel.address, destination || hotel.area].map(value =>
    String(value || "").normalize("NFKC").toLowerCase().trim().replace(/\s+/g, " ")));
}

function publicCandidateUrl(value) {
  if (typeof value !== "string" || value.length > 2048) return "";
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
        isIP(url.hostname.replace(/^\[|\]$/g, "")) || url.hostname === "localhost" ||
        /\.(?:localhost|local|internal)$/i.test(url.hostname) ||
        [...url.searchParams.keys()].some(key => /^(?:api.?key|key|token|access.?token)$/i.test(key))) return "";
    return url.href;
  } catch { return ""; }
}

function imageSearchCandidates(results, limit, secret = "") {
  const seen = new Set();
  const safe = value => typeof value === "string" && (!secret || !value.includes(secret));
  const text = value => safe(value) ? value.trim().slice(0, 300) : "";
  const url = value => {
    if (!safe(value)) return "";
    const parsed = publicCandidateUrl(value);
    try { return secret && decodeURIComponent(parsed).includes(secret) ? "" : parsed; }
    catch { return ""; }
  };
  return (Array.isArray(results) ? results : []).flatMap(item => {
    if (!item || typeof item !== "object") return [];
    const imageUrl = url(item.original);
    const thumbnailUrl = url(item.thumbnail);
    const sourcePage = url(item.link);
    const dedupeKey = url(item.original) || thumbnailUrl;
    if (!dedupeKey || seen.has(dedupeKey)) return [];
    seen.add(dedupeKey);
    const identifiers = Object.fromEntries(Object.entries(item).filter(([key, value]) =>
      safe(key) && (key === "position" || /(^id$|_id$|Id$)/.test(key)) &&
      (Number.isFinite(value) || safe(value))).map(([key, value]) => [key, typeof value === "string" ? text(value) : value]));
    return [{ id: crypto.createHash("sha256").update(dedupeKey).digest("hex"), imageUrl, thumbnailUrl,
      sourcePage, source: text(item.source), title: text(item.title), identifiers,
      status: imageUrl && sourcePage ? "CANDIDATE" : "REJECTED" }];
  }).slice(0, limit);
}

function archiveHotelOptions(hotel, payload) {
  const key = value => String(value || "").normalize("NFKC").toLowerCase().trim().replace(/\s+/g, " ");
  const name = key(hotel?.name);
  const address = key(hotel?.address);
  if (!name) return [];
  return (payload?.offerHotelOptions || []).filter(option =>
    (option.propertyRate || option.checkoutSourceId) && key(option.name) === name &&
    (!address || !key(option.address) || key(option.address) === address));
}

function archivedImageCandidates(hotel, payload) {
  if (!hotel || payload?.intakeId !== hotel.smartImportIntakeId || !Array.isArray(payload.offerHotelOptions)) return [];
  const ids = new Set([hotel.importedPrice?.propertySourceId, hotel.importedPrice?.sourceId,
    ...(hotel.classificationProvenance?.sourceIds || [])].filter(Boolean));
  const matches = archiveHotelOptions(hotel, payload).filter(option =>
    imagePropertyIdentity(hotel, "bound") === imagePropertyIdentity(option, "bound") &&
    hotel.room === option.room && (hotel.ratePlan || "") === (option.ratePlan || ""));
  const options = ids.size ? matches.filter(option => ids.has(option.propertyRate?.sourceId || option.checkoutSourceId)) : matches;
  if (options.length !== 1) return [];
  return (options[0].imageCandidates || []).map(candidate => {
    const imageHash = candidate.imageUrl && crypto.createHash("sha256").update(candidate.imageUrl).digest("hex");
    return (hotel.images || []).some(url => url.endsWith("/images/hotel-cache/" + imageHash + ".jpg"))
      ? { ...candidate, status: "VERIFIED" } : candidate;
  });
}

// The archive binds the candidate set to an offer option. A title naming the
// property supplies a separate relevance signal for an individual photo.
function suggestHotelImages(hotel, candidates, destination = "") {
  const tokens = value => String(value || "").normalize("NFKC").toLowerCase()
    .match(/[\p{L}\p{N}]+/gu)?.join(" ") || "";
  const name = tokens(hotel?.name);
  if (!name.includes(" ")) return [];
  const city = tokens(destination);
  const cityLabels = ["bucharest", "bucurești", "bucuresti", "букурещ"].includes(city)
    ? ["bucharest", "bucurești", "bucuresti", "букурещ"] : city ? [city] : [];
  const scopes = new Map([
    ["exterior", "exterior"], ["facade", "exterior"], ["façade", "exterior"],
    ["lobby", "common"], ["reception", "common"], ["pool", "common"], ["common areas", "common"],
    ["interior", "interior"], ["apartment interior", "interior"]
  ]);
  const originalKey = candidate => {
    const original = publicCandidateUrl(candidate.imageUrl);
    if (!original) return "";
    const url = new URL(original);
    return url.origin + url.pathname;
  };
  const seen = new Set(candidates.filter(candidate => candidate.status === "VERIFIED").map(originalKey));
  const eligible = candidates.flatMap(candidate => {
    const key = originalKey(candidate);
    if (candidate.status !== "CANDIDATE" || !key || !publicCandidateUrl(candidate.sourcePage)) return [];
    const title = String(candidate.title || "");
    const boundaries = [...title.matchAll(/\s+[-–—|:]\s+|[:,]\s+/g)];
    const boundary = boundaries.find(match => tokens(title.slice(0, match.index)) === name);
    const leadingScope = boundaries.find(match => tokens(title.slice(match.index + match[0].length)) === name);
    const suffix = boundary ? tokens(title.slice(boundary.index + boundary[0].length)) : "";
    const scope = suffix || (leadingScope ? tokens(title.slice(0, leadingScope.index)) : "");
    const subject = scopes.get(scope) || "unknown";
    // The full property label is required. Only known location and listing
    // suffixes may accompany it without an explicit photo label.
    const listing = boundary && (scope === "photo" || scope === "photos" ||
      cityLabels.some(label => suffix === label ||
        suffix.replace(/ updated prices \d{4}$/, "") === label));
    if (tokens(title) !== name && subject === "unknown" && !listing) return [];
    return [{ candidate, subject, key, exactSource: tokens(candidate.source) === name }];
  }).sort((a, b) => Number(b.exactSource) - Number(a.exactSource) ||
    Number(a.subject === "unknown") - Number(b.subject === "unknown") ||
    a.candidate.id.localeCompare(b.candidate.id, "en"));
  const chosen = [];
  for (const { candidate, subject, key } of eligible) {
    if (seen.has(key)) continue;
    chosen.push({ candidateId: candidate.id, subject });
    seen.add(key);
    if (chosen.length === 3) break;
  }
  return chosen;
}

function bindReviewedImageCandidates(candidates, archived, hotelId, { replace = false } = {}) {
  const allowedSubjects = ["exterior", "common", "interior", "room"];
  if (new Set(candidates.map(item => item?.candidateId)).size !== candidates.length) reject("Duplicate image candidates", 422);
  return candidates.map(item => {
    const source = archived.find(candidate => candidate.id === item?.candidateId && (candidate.status === "CANDIDATE" || (replace && candidate.status === "VERIFIED")));
    if (!source || item.hotelId !== hotelId || !allowedSubjects.includes(item.subject)) {
      reject("Candidate, hotel and photo subject must match the verified intake", 422);
    }
    return { hotelId, url: source.imageUrl, source: "hotel-lookup", candidateId: source.id, subject: item.subject };
  });
}

async function prepareHotelImagePlan({ offer, offerId, hotelId, expectedVersion,
  candidates, confirmedHotelIdentity = false }, { uniqueImages, validateImage, replace = false }) {
  const selected = target(offer, offerId, hotelId);
  if (!expectedVersion || version(offer) !== expectedVersion) reject("Offer version conflict");
  if (confirmedHotelIdentity !== true) reject("Explicit property identity confirmation required", 422);
  if (!Array.isArray(candidates) || !candidates.length || candidates.length > 3) reject("Supply 1–3 reviewed candidates", 422);
  const urls = [];
  for (const candidate of candidates) {
    if (candidate.hotelId !== hotelId || !["persisted-alias", "hotel-lookup"].includes(candidate.source)) {
      reject("Candidate must belong to this hotel; PDF/fallback output is not evidence", 422);
    }
    const accepted = uniqueImages([candidate.url], 1);
    const resolved = accepted.length === 1 && await validateImage(accepted[0]);
    if (!resolved || (candidate.candidateId && typeof resolved !== "string")) reject("Image validation failed", 422);
    urls.push(candidate.candidateId ? resolved : accepted[0]);
  }
  // Replacement is available only through the archive-bound confirmation path.
  const existing = Array.isArray(selected.hotel.images) ? selected.hotel.images : [];
  const images = [...new Set([...(replace ? [] : existing), ...uniqueImages(urls, 3)])];
  if (images.length > 6) reject("Explicit image review required: gallery limit exceeded", 422);
  if (version(offer) !== expectedVersion) reject("Offer changed during validation");
  const result = imageOnlyCopy(offer, selected.index, images);
  const plan = Object.freeze({ offerId, hotelId, expectedVersion,
    resultVersion: version(result), images: Object.freeze(images) });
  issuedPlans.add(plan);
  return plan;
}

// Invoke synchronously inside the EXISTING mutateDb callback, after re-reading
// the current offer and checking capability/agency access. It never writes itself.
function applyHotelImagePlan(currentOffer, plan) {
  if (!plan || !issuedPlans.has(plan)) reject("Only a server-prepared plan is accepted", 422);
  const selected = target(currentOffer, plan.offerId, plan.hotelId);
  const currentVersion = version(currentOffer);
  if (currentVersion === plan.resultVersion) return { offer: currentOffer, changed: false };
  if (currentVersion !== plan.expectedVersion) reject("Offer version conflict");
  return { offer: imageOnlyCopy(currentOffer, selected.index, plan.images),
    changed: plan.expectedVersion !== plan.resultVersion };
}

// Proposed render-time projection only. Do not rewrite a saved proposal snapshot
// merely to expose explicitly persisted images. No name/index matching is allowed.
function projectPersistedHotelImages(input, offer, { canonicalOnly = false } = {}) {
  const copy = JSON.parse(JSON.stringify(input));
  const project = hotel => {
    const matches = (offer.hotels || []).filter(saved => hotel?.id && saved.id === hotel.id);
    if (!canonicalOnly && matches.length !== 1) return hotel;
    const images = matches.length === 1 ? hotelImageCandidates({ images: matches[0].images }) : [];
    if (!canonicalOnly && !images.length) return hotel;
    const next = { ...hotel, images };
    for (const key of ["imageUrls", "image", "imageUrl", "heroImage", "photo", "thumbnail", "gallery"]) delete next[key];
    return next;
  };
  copy.hotelOptions = (copy.hotelOptions || []).map(project);
  if (copy.hotel) copy.hotel = project(copy.hotel);
  return copy;
}

module.exports = { prepareHotelIdentityPlan, applyHotelIdentityPlan, hotelImageOfferVersion: version, prepareHotelImagePlan, applyHotelImagePlan, projectPersistedHotelImages, imagePropertyIdentity, imageSearchCandidates, archiveHotelOptions, archivedImageCandidates, bindReviewedImageCandidates, suggestHotelImages };
