"use strict";

(function exposePresentationViewModel(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.GT63PresentationViewModel = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createPresentationViewModel() {
  const occupancyQa = globalThis.AYAHotelOccupancy || (typeof require === "function" ? require("../public/hotel-occupancy") : null);
  const hotelOccupancyLabel = value => occupancyQa ? occupancyQa.label(value) : "Хотелска заетост за потвърждение";
  const currencyCodes = new Set(Intl.supportedValuesOf?.("currency"));
  const VALID_PRINT_MODES = new Set(["selected", "comparison"]);

  function asArray(value) {
    return Array.isArray(value) ? value : [];
  }

  function text(value, fallback = "-") {
    const cleaned = String(value ?? "").trim();
    return cleaned || fallback;
  }

  function normalizeRoomsLeft(value) {
    if (typeof value !== "string" && !Number.isSafeInteger(value)) return "";
    const raw = text(value, "").replace(/\s+/gu, " ");
    const count = raw.match(/^(?:(?:only|остава(?: само)?|остават(?: само)?|само) )?(\d+)(?: (?:left|rooms?(?: left| remaining| available)?|ста[яи](?: остават| налични)?|оставащи стаи))?[.!]?$/iu)?.[1];
    if (count && Number.isSafeInteger(Number(count))) return String(Number(count));
    if (/^(?:sold out|unavailable|not available|no availability|няма (?:наличност|свободни стаи)|изчерпано)[.!]?$/iu.test(raw)) return "Няма свободни стаи";
    if (/^(?:available|налично|има свободни стаи)[.!]?$/iu.test(raw)) return "Има свободни стаи";
    return "";
  }

  function roomsLeftLabel(value) {
    const availability = normalizeRoomsLeft(value);
    if (availability === "0") return "Няма свободни стаи";
    if (/^\d+$/.test(availability)) return availability === "1" ? "Остава 1 стая" : `Остават ${availability} стаи`;
    return availability;
  }

  function amount(value) {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? number : 0;
  }

  function money(value, currency = "EUR") {
    const number = Number(value);
    if (!Number.isFinite(number) || number <= 0) return "-";
    return `${number.toLocaleString("bg-BG", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency || "EUR"}`;
  }

  function localizeClientText(value) {
    const raw = text(value, "");
    if (!raw) return "";
    return raw
      .replace(/\bJanuary\b/gi, "януари")
      .replace(/\bFebruary\b/gi, "февруари")
      .replace(/\bMarch\b/gi, "март")
      .replace(/\bApril\b/gi, "април")
      .replace(/\bMay\b/gi, "май")
      .replace(/\bJune\b/gi, "юни")
      .replace(/\bJuly\b/gi, "юли")
      .replace(/\bAugust\b/gi, "август")
      .replace(/\bSeptember\b/gi, "септември")
      .replace(/\bOctober\b/gi, "октомври")
      .replace(/\bNovember\b/gi, "ноември")
      .replace(/\bDecember\b/gi, "декември")
      .replace(/\bself[-\s]?transfer\b/gi, "Самостоятелно прехвърляне")
      .replace(/\bchecked baggage included\b/gi, "Включен регистриран багаж")
      .replace(/\bcabin baggage included\b/gi, "Включен ръчен багаж")
      .replace(/\bbreakfast included\b/gi, "Включена закуска")
      .replace(/\bbreakfast (?:excluded|not included)\b/gi, "Закуската не е включена")
      .replace(/\b(?:room|bed) only\b/gi, "Без включено хранене")
      .replace(/\bnot specified\b/gi, "Не е посочено")
      .replace(/\s+г\.\s*-\s*/g, " г. – ")
      .replace(/\bTokyo\b/g, "Токио")
      .replace(/\bJapan\b/g, "Япония")
      .replace(/Дизайнирано пушене/gi, "Зона за пушачи")
      .replace(/Designated smoking area/gi, "Зона за пушачи");
  }

  // Only top-level separators delimit services or rates.
  function mealClauses(raw, boundaries) {
    const clauses = [];
    let start = 0;
    let depth = 0;
    let qualifierStart;
    let qualifiers = [];
    for (const { 0: boundary, index } of raw.matchAll(boundaries)) {
      if (boundary === "(") {
        if (depth === 0) qualifierStart = index;
        depth += 1;
      } else if (boundary === ")") {
        if (depth > 0 && --depth === 0) qualifiers.push([qualifierStart, index + 1]);
      } else if (depth === 0) {
        clauses.push({ start, end: index, value: raw.slice(start, index).trim(), qualifiers });
        start = index + 1;
        qualifiers = [];
      }
    }
    clauses.push({ start, end: raw.length, value: raw.slice(start).trim(), qualifiers });
    return clauses;
  }

  // Bind each condition to its meal, never to another amenity in the quote.
  function mealServiceEvidence(value) {
    const raw = text(value, "");
    const fee = "(?:for\\s+(?:an?\\s+)?(?:fee|(?:extra|additional)\\s+(?:fee|charge))|at\\s+an?\\s+(?:extra|additional)\\s+charge|срещу\\s+(?:(?:допълнително|допълнителна)\\s+)?(?:такса|заплащане|доплащане)|с\\s+доплащане)";
    const currency = "(?:[A-Z]{3}\\b|[€$£])";
    const amount = "\\d+(?:[.,]\\d+)?";
    const traveler = "(?:adults?|child(?:ren)?|persons?|възрастен|възрастни|дете|деца|човек)";
    const day = "(?:day|night|ден|нощ)";
    const period = `(?:\\s*/\\s*|\\s+per\\s+|\\s+на\\s+)${day}`;
    const price = `(?:${currency}\\s*${amount}|${amount}\\s*${currency})`;
    const rate = `${price}\\s*(?:/\\s*|per\\s+|на\\s+)${traveler}(?:${period})?`;
    const travelerRate = new RegExp(`^${rate}$`, "i");
    const alternativeRate = new RegExp(`^${rate}\\s+on\\s+week(?:days|ends)$`, "i");
    const childRateUnit = new RegExp(`child(?:ren)?${period}$`, "i");
    const ageRange = /^ages?\s+\d{1,2}(?:\s*[-–—]\s*\d{1,2})?(?:\s+years?)?$/i;
    const boundaries = new RegExp(`[();]|(?<!\\d),(?!\\s*${fee})|(?<=\\d),(?!\\d|\\s*${fee})`, "gi");
    const clauses = mealClauses(raw, boundaries);
    const otherService = /\b(?:parking|spa|(?:airport|hotel) transfers?|wi-?fi)\b|паркинг|спа\s|трансфер/i;
    const currencyToken = "(\\b[A-Z]{3}\\b|[€$£])";
    const chargeAmount = new RegExp(`(?=${currencyToken}\\s*${amount}|${amount}\\s*${currencyToken})`, "gi");
    function hasIndependentCharge(value) {
      for (const [, prefix, suffix] of value.matchAll(chargeAmount)) {
        const code = prefix || suffix;
        if (code === code.toUpperCase() || currencyCodes.has(code.toUpperCase())) return true;
      }
      return false;
    }
    const chargeLanguage = new RegExp(fee, "i");

    function withoutQualifiers(source, entry) {
      let plain = source.slice(entry.start, entry.end);
      for (const [start, end] of entry.qualifiers.slice().reverse()) {
        plain = plain.slice(0, start - entry.start) + " " + plain.slice(end - entry.start);
      }
      return plain.trim();
    }

    function projectQualifiers(source, entry, context = null) {
      let projected = "";
      let cursor = entry.start;
      let owner = "meal";
      let serviceLabel;
      for (const [start, end] of entry.qualifiers) {
        const prefix = source.slice(cursor, start);
        projected += prefix;
        if (otherService.test(prefix)) {
          owner = "other";
          serviceLabel = undefined;
        }
        const qualifier = source.slice(start + 1, end - 1);
        const parts = mealClauses(qualifier, boundaries);
        const retained = parts.flatMap(part => {
          const plain = withoutQualifiers(qualifier, part);
          const marker = plain.replace(/:\s*$/, "");
          if (context && !part.qualifiers.length && context.mealMarker.test(marker)) {
            owner = "meal";
            serviceLabel = undefined;
            return [];
          }
          if (context && !part.qualifiers.length && alternativeRate.test(plain)) {
            if (owner === "meal") return [part.value];
            if (owner === "uncertain") context.unconfirmed.push({ value: part.value, start: start + 1 + part.start });
            if (owner === "other" && serviceLabel) context.services.push({ label: serviceLabel, value: part.value });
            return [];
          }
          if (!ageRange.test(plain) &&
              (hasIndependentCharge(plain) || chargeLanguage.test(plain) || otherService.test(plain))) {
            owner = "other";
            serviceLabel = !part.qualifiers.length && otherService.exec(marker)?.[0] === marker ? marker : undefined;
            return [];
          }
          // Free text cannot establish ownership of a later bare rate.
          if (plain && !ageRange.test(plain) && !/^(?:advance booking|when sharing a room|inclusive)$/i.test(plain)) {
            if (owner === "meal" || serviceLabel) owner = "uncertain";
            serviceLabel = undefined;
          }
          const projectedPart = projectQualifiers(qualifier, part).trim();
          return projectedPart ? [projectedPart] : [];
        });
        if (retained.length === parts.length && retained.every((part, index) => part === parts[index].value)) {
          projected += source.slice(start, end);
        } else if (retained.length) {
          projected += "(" + retained.join("; ") + ")";
        }
        cursor = end;
      }
      return (projected + source.slice(cursor, entry.end)).trimEnd();
    }

    function continuationState(entry) {
      if (!entry) return null;
      const core = withoutQualifiers(raw, entry);
      if (!travelerRate.test(core)) return null;
      if (!entry.qualifiers.length) return "paid";
      const [[start, end]] = entry.qualifiers;
      if (entry.qualifiers.length !== 1 || raw.slice(end, entry.end).trim()) return null;
      if (projectQualifiers(raw, entry).trim() !== entry.value) return null;
      const qualifier = raw.slice(start + 1, end - 1);
      const [age, ...conditions] = mealClauses(qualifier, boundaries);
      const inclusive = age.qualifiers.every(([start, end]) => /^inclusive$/i.test(qualifier.slice(start + 1, end - 1).trim()));
      if (childRateUnit.test(core) && ageRange.test(withoutQualifiers(qualifier, age)) && inclusive &&
          conditions.every(condition => /^when\s+sharing\s+a\s+room$/i.test(condition.value))) return "paid";
      return "uncertain";
    }
    const names = { breakfast: "(?:breakfast|закуска(?:та)?)", dinner: "(?:dinner|вечеря(?:та)?)" };
    const result = {};
    for (const [name, noun] of Object.entries(names)) {
      const other = names[name === "breakfast" ? "dinner" : "breakfast"];
      const group = `(?:${noun}(?:\\s+(?:and|и|&)\\s+${other})?|${other}\\s+(?:and|и|&)\\s+${noun})`;
      const evidence = [];
      const mealMarker = new RegExp(`^${noun}$`, "i");
      for (const [index, entry] of clauses.entries()) {
        const clause = entry.value;
        if (!new RegExp(noun, "i").test(clause)) continue;
        const has = pattern => new RegExp(pattern, "i").test(clause);
        const link = "\\s+(?:(?:is|are|е|са)\\s+)?";
        let state = "declared";
        if (has(`${group}${link}(?:(?:available|included|се\\s+предлага|включен[аои])(?:\\s*,\\s*|\\s+))?${fee}`) || has(`(?:доплащане|extra charge|additional charge)\\s+(?:за\\s+)?${group}`)) state = "paid";
        else if (has(`(?:no|without|без)\\s+(?:включен[аои]\\s+)?${group}`) || has(`${group}${link}(?:excluded|not\\s+included|не\\s+(?:е\\s+)?включен[аои])`)) state = "excluded";
        else if (has(`(?:възможна|непотвърдена|possible|unconfirmed)\\s+${group}`) || has(`${group}${link}(?:available|on request|not confirmed|за потвърждение|подлежи на потвърждение)`)) state = "uncertain";
        else if (has(`(?:included|включен[аои])\\s+${group}`) || has(`${group}${link}(?:included|включен[аои])`)) state = "included";
        let last = index;
        const unconfirmed = [];
        const services = [];
        // A complete adjacent traveler rate continues the explicit fee, across either separator.
        if (state === "paid") {
          while (continuationState(clauses[last + 1]) === "paid") last += 1;
          if (continuationState(clauses[last + 1]) === "uncertain") unconfirmed.push(clauses[last + 1]);
        }
        const clauseText = state === "paid" ? projectQualifiers(raw, entry, { mealMarker, unconfirmed, services }) : raw.slice(entry.start, entry.end);
        const continuation = raw.slice(entry.end, clauses[last].end);
        evidence.push({ state, clause: (clauseText + continuation).trim(), start: entry.start, unconfirmed, services });
      }
      if (evidence.length) {
        const state = evidence[0].state;
        result[name] = {
          state: evidence.every(item => item.state === state) ? state : "uncertain",
          clauses: evidence.map(item => item.clause),
          starts: evidence.map(item => item.start),
          unconfirmed: evidence.flatMap(item => item.unconfirmed),
          services: evidence.flatMap(item => item.services)
        };
      }
    }
    return result;
  }

  function mealServiceConditions(value) {
    return Object.fromEntries(Object.entries(mealServiceEvidence(value)).map(([name, evidence]) => [name, evidence.state]));
  }

  function paidMealText(value, meals = Object.values(mealServiceEvidence(value))) {
    const raw = text(value, "");
    if (!meals.some(meal => meal.state === "paid")) return raw;
    const evidence = meals.flatMap(meal => meal.clauses.map((clause, index) => ({ clause, start: meal.starts[index] })));
    for (const meal of meals) {
      for (const rate of meal.unconfirmed) {
        evidence.push({ clause: "Тарифа за потвърждение – " + rate.value, start: rate.start });
      }
    }
    evidence.sort((a, b) => a.start - b.start);
    const projected = [...new Set(evidence.map(item => item.clause))].join("; ");
    const normalizeSeparators = source => source.replace(/\s*[,;]\s*/g, ",");
    const normalized = normalizeSeparators(raw);
    return normalizeSeparators(projected) === normalized ? raw : projected;
  }

  function compactMealLabel(value) {
    const raw = text(value, "");
    if (!raw) return "Хранене за потвърждение";
    const meals = Object.values(mealServiceEvidence(raw));
    const services = meals.map(meal => meal.state);
    // Keep the actual paid/mixed condition, including any visible charge amount.
    if (services.includes("paid")) return localizeClientText(paidMealText(raw, meals));
    if (services.includes("excluded")) return localizeClientText(raw);
    if (services.includes("uncertain")) return services.includes("included") ? localizeClientText(raw) : "Хранене за потвърждение";
    // Qualifiers and exclusions take precedence over board-plan keywords.
    if (/възмож|вероят|непотвърден|не е потвърден|за потвърждение|подлежи на потвърждение|по заявка|според видим|при запитване|срещу (?:допълнително )?заплащане|доплащане|may|might|possible|unconfirmed|not confirmed|subject to|on request|extra charge|additional charge|not included|without breakfast|no breakfast|не е включен|не са включен/i.test(raw)) return "Хранене за потвърждение";
    if (/(?:room|bed)\s*only|no meals?|без (?:включен[оаи] )?(?:хранене|изхранване|закуска)/i.test(raw)) return "Без включено хранене";
    if (/all\s*inclusive|всичко включено/i.test(raw)) return "All Inclusive";
    if (/half\s*board|полупансион/i.test(raw)) return "Полупансион";
    if (/full\s*board|пълен пансион/i.test(raw)) return "Пълен пансион";
    if (/(?:breakfast|закуска)/i.test(raw) && /(?:dinner|вечеря)/i.test(raw)) return "Закуска и вечеря";
    if (/breakfast|закуска/i.test(raw)) return "Закуска";
    if (/room\s*only|без хранене/i.test(raw)) return "Без включено хранене";
    return raw.length > 34 ? "Хранене за потвърждение" : localizeClientText(raw);
  }

  function resolvedMealPlan(hotel = {}) {
    return compactMealLabel(hotel.meal || hotel.board);
  }

  function mealSafeDescription(hotel = {}) {
    const description = text(hotel.description, "");
    const breakfast = mealServiceConditions(hotel.meal || hotel.board).breakfast;
    if (!["paid", "excluded", "uncertain"].includes(breakfast) && !["Хранене за потвърждение", "Без включено хранене"].includes(resolvedMealPlan(hotel))) return description;
    return description.replace(/(?:включен[аои]?\s+(?:безплатн[аои]?\s+)?(?:закуска(?:\s+и\s+вечеря)?|изхранване)|закуска(?:та)?\s+е\s+включена(?:\s+в цената)?|(?:breakfast|meals?)\s+included|included\s+breakfast)/gi,
      (match, offset, source) => /(?:не е|не са|not)\s*$/i.test(source.slice(0, offset)) ? match : "Изхранването е за потвърждение");
  }

  function serviceSafeDescription(hotel = {}, transfer = {}) {
    transfer = transfer && typeof transfer === "object" ? transfer : {};
    const description = mealSafeDescription(hotel);
    if (transfer.included === true) return description;
    const inclusionClaim = /(?:included|included in (?:the )?price|free of charge|включен[аои]?|включен[аои]? в цената|безплатен|безплатна)/iu;
    const negatedInclusion = /(?:(?:is|are|was|were)\s+)?(?:not|isn't|aren't|не\s+(?:е|са|бил[аои]?))\s+(?:included|включен[аои]?)/iu;
    const transferTerm = /(?:airport\s+transfer|transfer|трансфер|летищен\s+трансфер)/iu;
    const clauseSeparator = /(\s+(?:and|и)\s+|[,;])/iu;
    const clauses = description.split(clauseSeparator);
    for (let index = 0; index < clauses.length; index += 1) {
      if (clauses[index] && transferTerm.test(clauses[index]) && inclusionClaim.test(clauses[index]) && !negatedInclusion.test(clauses[index])) {
        clauses[index] = "Трансферът подлежи на потвърждение";
      }
    }
    return clauses.join("").replace(/\s+([,;.])/g, "$1").replace(/[,;]\s*[,;]/g, ", ").trim();
  }

  function serviceSafeTransferSummary(route = "", status = "", transfer = {}) {
    const rawStatus = String(status || "").trim();
    const positiveInclusion = /(?:included|included in (?:the )?price|free of charge|включен[аои]?|включен[аои]? в цената|безплатен|безплатна)/iu;
    const negatedInclusion = /(?:(?:is|are|was|were)\s+)?(?:not|isn't|aren't|не\s+(?:е|са|бил[аои]?))\s+(?:included|включен[аои]?)/iu;
    const safeStatus = transfer?.included === true || !positiveInclusion.test(rawStatus) || negatedInclusion.test(rawStatus)
      ? rawStatus : "Трансферът подлежи на потвърждение";
    return [String(route || "").trim(), safeStatus].filter(Boolean).join(". ");
  }

  function packageTransport(input = {}) {
    const { pricing = {}, flight = {}, transfer = {} } = input;
    const flightDetails = flight && (flight.airline || flight.route ||
      asArray(flight.outboundSegments).length || asArray(flight.inboundSegments).length);
    const flightIncluded = Boolean(flightDetails && amount(pricing.flightAmount ?? flight?.price));
    const service = transfer || {};
    const priced = amount(pricing.transferAmount ?? service.price) > 0;
    const explicit = service.included === true;
    const route = text(service.route || service.description, "");
    const status = text(service.status || service.type || service.note, "");
    const detail = serviceSafeTransferSummary(route, status, service);
    const externalTransfer = priced || explicit || detail ? {
      label: "Външен трансфер",
      state: explicit ? "included" : priced ? "quoted" : "pending",
      value: [
        priced || explicit ? "Включен в офертната цена" : "За потвърждение",
        detail
      ].filter(Boolean).join(". ")
    } : null;
    return { flightIncluded, externalTransfer };
  }

  function hotelBookingFacts(hotel = {}) {
    const nights = hotel.nights;
    return [
      ...(Number.isSafeInteger(nights) && nights > 0 ? [["Престой", `${nights} ${nights === 1 ? "нощувка" : "нощувки"}`]] : []),
      ...(hotel.nonRefundable === true ? [["Условия на тарифата", "Невъзвръщаема тарифа"]] : []),
      ...(hotel.transferOnRequest === true ? [["Хотелски трансфер", "При заявка, извън включените услуги"]] : [])
    ];
  }

  function numericStars(hotel = {}) {
    // Only the dedicated star-category field is authoritative; review scores and
    // free-text categories are not evidence of an official hotel classification.
    if (hotel.accommodationType === "apartment" ||
      /\bapartments?\b|(?:^|\s)апартаменти?(?=\s|$)/iu.test(text(hotel.name, ""))) return "";
    const value = hotel.stars;
    if (typeof value !== "string" && typeof value !== "number") return "";
    const raw = String(value).trim();
    return /^[1-5]$/.test(raw) ? raw : "";
  }

  function dateRangeNights(value = "") {
    const matches = String(value || "").match(/\d{4}-\d{2}-\d{2}/g) || [];
    if (matches.length < 2) return "";
    const start = new Date(`${matches[0]}T00:00:00Z`);
    const end = new Date(`${matches[1]}T00:00:00Z`);
    const diff = Math.round((end - start) / 86400000);
    return Number.isFinite(diff) && diff > 0 ? `${diff} нощувки` : "";
  }

  // Work on decimal digits until the final cent rounding, never on a binary product.
  function decimal(value) {
    const number = Number(value);
    if (!Number.isFinite(number) || number === 0) return { units: 0n, scale: 0 };
    const [digits, exponent = "0"] = String(number).split("e");
    const scale = (digits.split(".")[1]?.length || 0) - Number(exponent);
    const units = BigInt(digits.replace(".", ""));
    return scale < 0 ? { units: units * 10n ** BigInt(-scale), scale: 0 } : { units, scale };
  }

  function addDecimals(values) {
    const scale = Math.max(0, ...values.map(value => value.scale));
    const units = values.reduce((sum, value) => sum + value.units * 10n ** BigInt(scale - value.scale), 0n);
    return { units, scale };
  }

  function decimalNumber({ units, scale }) {
    return Number(`${units}e-${scale}`);
  }

  function sumCommercialAmounts(values) {
    return decimalNumber(addDecimals(values.map(decimal)));
  }

  function commercialPrice(components, markup, override, adjustment = 0) {
    const base = addDecimals(components.map(decimal));
    const rate = decimal(markup);
    const markedUp = {
      units: base.units * (100n * 10n ** BigInt(rate.scale) + rate.units),
      scale: base.scale + rate.scale + 2
    };
    const { units, scale } = Number(override) > 0
      ? decimal(override)
      : addDecimals([markedUp, decimal(adjustment)]);
    const divisor = 10n ** BigInt(Math.max(0, scale - 2));
    const magnitude = (units < 0n ? -units : units) * 10n ** BigInt(Math.max(0, 2 - scale));
    const cents = (magnitude + divisor / 2n) / divisor;
    return decimalNumber({ units: units < 0n ? -cents : cents, scale: 2 });
  }

  function optionPackageTotal(hotel = {}, input = {}) {
    const pricing = input.pricing || {};
    const flightAmount = amount(pricing.flightAmount ?? input.flight?.price);
    const hotelAmount = amount(hotel.price);
    const transferAmount = amount(pricing.transferAmount ?? input.transfer?.price);
    const marginPercent = amount(pricing.marginPercent);
    const baseAmount = flightAmount + hotelAmount + transferAmount;
    const adjustment = Number(pricing.packageAdjustmentAmount);
    if (pricing.savedHotelId && hotel.id === pricing.savedHotelId && amount(pricing.totalAmount) > 0) {
      return amount(pricing.totalAmount);
    }
    if (baseAmount <= 0) return amount(pricing.totalAmount);
    // Historical records have no reliable split between an override and rounding residual.
    if (pricing.legacyUnclassifiedAdjustment) {
      return (baseAmount * (1 + marginPercent / 100)) + (Number.isFinite(adjustment) ? adjustment : 0);
    }
    return commercialPrice([flightAmount, hotelAmount, transferAmount], marginPercent, null, adjustment);
  }

  function optionPositionSummary(hotel = {}, hotelOptions = [], input = {}) {
    const selectedPrice = optionPackageTotal(hotel, input) || amount(hotel.price);
    const optionPrices = hotelOptions
      .map((option) => optionPackageTotal(option, input) || amount(option.price))
      .filter((price) => price > 0);
    if (!selectedPrice || optionPrices.length < 2) return "";
    const lowerCount = optionPrices.filter((price) => selectedPrice < price).length;
    const higherCount = optionPrices.filter((price) => selectedPrice > price).length;
    const optionCountText = hotelOptions.length === 6 ? "шестте" : String(hotelOptions.length);
    if (lowerCount === hotelOptions.length - 1 && hotelOptions.length >= 2) return `Това е най-достъпният от ${optionCountText} сравнени варианта.`;
    if (lowerCount === 1) return "Цената е по-ниска от един от сравняваните варианти.";
    if (lowerCount > 1) return `Цената е по-ниска от ${lowerCount} от сравняваните варианти.`;
    if (higherCount === 0) return "Това е най-ниската цена сред показаните варианти.";
    return "";
  }

  function supportedRecommendationReasons(input = {}, selectedHotel = {}, hotelOptions = []) {
    const reasons = [];
    const add = (value) => {
      const cleaned = text(value, "");
      if (cleaned && !reasons.includes(cleaned)) reasons.push(cleaned);
    };
    const stars = numericStars(selectedHotel);
    add(optionPositionSummary(selectedHotel, hotelOptions, input));
    if (stars) add(`Хотелът е с категория ${stars} звезди.`);
    if (selectedHotel.room || selectedHotel.roomType) add(`Стая: ${localizeClientText(selectedHotel.room || selectedHotel.roomType)}.`);
    if (selectedHotel.meal || selectedHotel.board || reasons.length) add(`Изхранване: ${resolvedMealPlan(selectedHotel)}.`);
    if (input.client?.travelers) add(`Офертата е подготвена за ${text(input.client.travelers)} пътуващи.`);
    if (input.client?.travelDates || input.destination?.requested) add(`Период: ${localizeClientText(input.client?.travelDates || input.destination?.requested)}`);
    if (input.transfer?.included || input.transfer?.type || input.transfer?.status || input.transfer?.price > 0) add("Има данни за трансфер в офертата.");
    if (selectedHotel.area || selectedHotel.location || selectedHotel.city) add(`Локация: ${localizeClientText(selectedHotel.area || selectedHotel.location || selectedHotel.city)}.`);
    if (selectedHotel.reviewScore || selectedHotel.ratingText || selectedHotel.reviews) add(`Има подадени данни за оценка/ревю: ${localizeClientText(selectedHotel.reviewScore || selectedHotel.ratingText || selectedHotel.reviews)}.`);
    if (selectedHotel.cancellation || selectedHotel.bookingConditions || selectedHotel.conditions) add(`Условия: ${localizeClientText(selectedHotel.cancellation || selectedHotel.bookingConditions || selectedHotel.conditions)}.`);
    const amenities = [
      ...(Array.isArray(selectedHotel.amenities) ? selectedHotel.amenities : []),
      ...(Array.isArray(selectedHotel.highlights) ? selectedHotel.highlights : [])
    ].map((item) => text(item, "")).filter(Boolean);
    amenities.slice(0, 2).forEach((item) => add(`Посочено удобство: ${localizeClientText(item)}.`));
    return reasons.slice(0, 4);
  }

  function hotelIdentity(hotel = {}, index = 0) {
    return text(
      hotel.id ||
      hotel.hotelId ||
      hotel.optionId ||
      hotel.sourceId ||
      hotel.url ||
      hotel.websiteUrl ||
      hotel.name,
      `hotel-option-${index + 1}`
    );
  }

  function selectedHotelIndex(hotelOptions = [], activeHotel = {}, input = {}) {
    const explicitIndex = Number(
      input.selectedHotelIndex ??
      input.selectedHotel?.index ??
      input.selection?.selectedHotelIndex ??
      input.selection?.hotelIndex
    );
    if (Number.isInteger(explicitIndex) && explicitIndex >= 0 && explicitIndex < hotelOptions.length) {
      return explicitIndex;
    }
    const selectedIndex = hotelOptions.findIndex((hotel) => hotel?.selected);
    if (selectedIndex >= 0) return selectedIndex;
    const activeName = String(input.selectedHotel?.name || activeHotel?.name || "").trim();
    if (activeName) {
      const matchingIndex = hotelOptions.findIndex((hotel) => String(hotel?.name || "").trim() === activeName);
      if (matchingIndex >= 0) return matchingIndex;
    }
    return 0;
  }

  function selectedOptionPayload(hotel = {}, index, currency, input, displayedTotal) {
    const label = `Хотелска опция ${index + 1}`;
    const hotelOnly = amount(hotel.price);
    const total = displayedTotal ?? (optionPackageTotal(hotel, input) || hotelOnly);
    const name = text(hotel.name, label);
    const priceDisplay = money(total, currency);
    const hotelPriceDisplay = money(hotelOnly, currency);
    const whatsappPhone = String(input.contact?.whatsappPhone || "359885078980").replace(/[^\d]/g, "");
    const mealPlan = resolvedMealPlan(hotel);
    const dates = localizeClientText(input.client?.travelDates || input.destination?.requested || "Дати за потвърждение");
    const message = [`Предпочитам ${name} - обща пакетна цена ${priceDisplay}; хранене: ${mealPlan}`, `Период: ${dates}`];
    if (input.contact?.clientOfferUrl && URL.canParse(input.contact.clientOfferUrl)) {
      const offerUrl = new URL(input.contact.clientOfferUrl);
      offerUrl.searchParams.set("selectedHotelId", hotelIdentity(hotel, index));
      message.push(offerUrl.href);
    }
    const preferMessage = encodeURIComponent(message.join("\n"));

    return {
      label,
      name,
      priceDisplay,
      hotelPriceDisplay,
      mealPlan,
      whatsappUrl: `https://wa.me/${whatsappPhone}?text=${preferMessage}`
    };
  }

  function heroFacts(input = {}, selectedPayload = {}, selectedHotel = {}, travelDates = "") {
    const facts = [];
    const add = (label, value, key = "") => {
      const cleaned = text(value, "");
      if (cleaned) facts.push([label, localizeClientText(cleaned), key]);
    };
    add("Дестинация", input.destination?.name || input.destination?.requested || input.content?.heroTitle, "destination");
    add("Категория", numericStars(selectedHotel) ? `${numericStars(selectedHotel)} звезди` : "", "stars");
    add("Дати", travelDates);
    add("Период", dateRangeNights(travelDates));
    add("Пътуващи", input.client?.travelers);
    add("Стая", selectedHotel.room || selectedHotel.roomType, "room");
    add("Хранене", resolvedMealPlan(selectedHotel), "meal");
    add("Локация", selectedHotel.area || selectedHotel.location || selectedHotel.city, "area");
    return facts.slice(0, 9);
  }

  function resolveSelectedHotel(input = {}, options = {}) {
    const hotelOptions = asArray(input.hotelOptions).length ? asArray(input.hotelOptions) : (input.hotel ? [input.hotel] : []);
    const explicitSelectedHotelId = text(options.selectedHotelId ?? input.selectedHotelId ?? input.selection?.selectedHotelId, "");
    if (explicitSelectedHotelId) {
      const index = hotelOptions.findIndex((hotel, hotelIndex) => hotelIdentity(hotel, hotelIndex) === explicitSelectedHotelId);
      if (index < 0) {
        const error = new Error(`Invalid selectedHotelId: ${explicitSelectedHotelId}`);
        error.code = "GT63_PRINT_INVALID_SELECTED_HOTEL_ID";
        error.status = 400;
        throw error;
      }
      return {
        index,
        hotel: hotelOptions[index],
        hotelOptions,
        selectedHotelId: explicitSelectedHotelId,
        explicit: true,
        fallbackUsed: false
      };
    }

    const activeHotel = input.selectedHotel || hotelOptions.find((hotel) => hotel?.selected) || input.hotel || hotelOptions[0] || {};
    const index = selectedHotelIndex(hotelOptions, activeHotel, input);
    const selectedHotel = hotelOptions[index] || activeHotel || {};
    return {
      index,
      hotel: selectedHotel,
      hotelOptions,
      selectedHotelId: hotelIdentity(selectedHotel, index),
      explicit: false,
      fallbackUsed: !input.selectedHotel && !hotelOptions.some((hotel) => hotel?.selected) && !input.hotel
    };
  }

  function resolvePrintModeContract(input = {}, options = {}) {
    const mode = text(options.mode || input.printMode || "selected", "selected");
    if (!VALID_PRINT_MODES.has(mode)) {
      const error = new Error(`Unsupported print mode: ${mode}`);
      error.code = "GT63_PRINT_INVALID_MODE";
      error.status = 400;
      throw error;
    }
    const selection = resolveSelectedHotel(input, options);
    return {
      mode,
      selectedHotelId: selection.selectedHotelId,
      selectedHotelIndex: selection.index,
      selectedHotel: selection.hotel,
      hotelOptions: selection.hotelOptions,
      explicitSelectedHotelId: selection.explicit,
      fallbackUsed: selection.fallbackUsed
    };
  }

  const unconfirmedMealNotice = "Изхранването за избрания хотел подлежи на потвърждение преди резервация.";
  const trustedNotices = new WeakMap();

  function setTrustedNotices(input, notices) {
    trustedNotices.set(input, notices);
  }

  function presentationNotices(input = {}, options = {}) {
    const selection = resolveSelectedHotel(input, options);
    const comparison = (options.mode || input.printMode) === "comparison";
    return (trustedNotices.get(input) || []).filter(notice=>options.allHotels || !notice.parameters?.hotelId || (comparison ? selection.hotelOptions.some((hotel,index)=>hotelIdentity(hotel,index) === notice.parameters.hotelId) : notice.parameters.hotelId === selection.selectedHotelId)).map(notice => {
      const hotelId = notice.parameters?.hotelId || "";
      let message = notice.message;
      if (comparison && hotelId) {
        const hotel = selection.hotelOptions.find((item,index)=>hotelIdentity(item,index) === hotelId);
        const prefix = message.match(/^\[(?:INFO|WARNING|CRITICAL)\]\s*/)?.[0] || "";
        message = `${prefix}${hotel?.name || hotelId}: ${message.slice(prefix.length)}`;
      }
      return {text:message, hotelId,
        level: notice.severity === "BLOCKING" ? "blocking" : notice.severity === "INFO" ? "info" : "warning"};
    });
  }

  function extractBaggageDetails(value) {
    const raw = typeof value === "string" ? value.replace(/\s+/gu, " ").trim() : "";
    const rows = [...raw.matchAll(/\b(\d+)\s*(personal items?|carry[- ]on bags?|cabin bags?|hand baggage|checked bags?|checked baggage|лични вещи|лични багажа|личен багаж|ръчни багажа|ръчен багаж|чекирани багажа|чекиран багаж)(?=\s|[,;:.()]|$)/giu)];
    const details = { confirmed: true };
    for (const [index, row] of rows.entries()) {
      const key = /^(?:personal|лич)/iu.test(row[2]) ? "personalItem" : /^(?:checked|чекиран)/iu.test(row[2]) ? "checked" : "cabin";
      const tail = raw.slice(row.index + row[0].length, rows[index + 1]?.index ?? raw.length);
      const limits = tail.match(/^[\s(:,-]*(?:(?:max(?:imum)?(?:\.? weight)?|up to|макс(?:имум)?\.?|до)\s*[:.]?\s*)?(\d+(?:[.,]\d+)?)\s*(?:kg|кг)(?=\s|[,;.)]|$)/iu);
      const size = tail.match(/^[\s(:,.-]*(?:(?:max(?:imum)?(?:\.? weight)?|up to|макс(?:имум)?\.?|до)\s*[:.]?\s*)?(?:\d+(?:[.,]\d+)?\s*(?:kg|кг)[\s(),;.-]*)?(?:max(?:imum)?(?: dimensions)?\s*[:.]?\s*)?(\d{1,3}\s*[xх×]\s*\d{1,3}\s*[xх×]\s*\d{1,3})\s*(?:cm|см)(?=\s|[,;.)]|$)/iu);
      if (details[key]) return null; // Repeated rows may refer to different legs or fares.
      details[key] = { pieces: Number(row[1]),
        ...(limits ? { weightKg: Number(limits[1].replace(",", ".")) } : {}),
        ...(size ? { dimensionsCm: size[1].split(/[xх×]/iu).map(Number) } : {}) };
    }
    return rows.length ? details : null;
  }

  function baggageLabel(value) {
    const pending = "Багажът подлежи на потвърждение";
    if (typeof value === "string") {
      const details = extractBaggageDetails(value);
      if (details) value = details;
    }
    if (value && typeof value === "object") {
      if (value.confirmed !== true) return pending;
      const parts = [];
      for (const [key,label] of [["checked","Регистриран багаж"],["cabin","Ръчен багаж"],["personalItem","Личен багаж"]]) {
        const detail = value[key];
        if (!detail || typeof detail !== "object" || detail.confirmed === false) continue;
        const facts = [];
        if (Number.isInteger(detail.pieces) && detail.pieces >= 0) facts.push(`${detail.pieces} бр.`);
        if (typeof detail.weightKg === "number" && Number.isFinite(detail.weightKg) && detail.weightKg > 0) facts.push(`${detail.weightKg} кг`);
        if (Array.isArray(detail.dimensionsCm) && detail.dimensionsCm.length === 3 &&
          detail.dimensionsCm.every(dimension => Number.isInteger(dimension) && dimension > 0)) {
          facts.push(`${detail.dimensionsCm.join(" × ")} см`);
        }
        if (facts.length) parts.push(`${label}: ${facts.join(", ")}`);
      }
      return parts.join("; ") || pending;
    }
    const raw = typeof value === "string" ? value.trim() : "";
    return !raw || /^\d+(?:[.,]\d+)?$/.test(raw) || /\[object Object\]|^(?:unknown|not specified|not provided|BusinessPrime|PrimeFly|(?:багаж )?за потвърждение|багажът подлежи на потвърждение|не е посочен[оа]?)$/i.test(raw) ? pending : raw;
  }

  function buildPresentationViewModel(input = {}, options = {}) {
    const contract = resolvePrintModeContract(input, options);
    const currency = input.pricing?.currency || "EUR";
    const selectedPayload = selectedOptionPayload(contract.selectedHotel, contract.selectedHotelIndex, currency, input);
    const travelDates = localizeClientText(input.client?.travelDates || input.destination?.requested || "");

    return {
      input,
      currency,
      travelDates,
      contract,
      hotelOptions: contract.hotelOptions,
      selectedHotel: contract.selectedHotel,
      selectedHotelIndex: contract.selectedHotelIndex,
      selectedPayload,
      selectedMealPlan: resolvedMealPlan(contract.selectedHotel),
      selectedRecommendationReasons: supportedRecommendationReasons(input, contract.selectedHotel, contract.hotelOptions),
      heroFacts: heroFacts(input, selectedPayload, contract.selectedHotel, travelDates)
    };
  }

  return {
    hotelBookingFacts,
    amount,
    baggageLabel,
    extractBaggageDetails,
    presentationNotices,
    setTrustedNotices,
    unconfirmedMealNotice,
    buildPresentationViewModel,
    compactMealLabel,
    mealServiceConditions,
    mealServiceEvidence,
    paidMealText,
    mealSafeDescription,
    serviceSafeDescription,
    serviceSafeTransferSummary,
    packageTransport,
    dateRangeNights,
    heroFacts,
    hotelIdentity,
    localizeClientText,
    money,
    numericStars,
    normalizeRoomsLeft,
    roomsLeftLabel,
    commercialPrice,
    sumCommercialAmounts,
    optionPackageTotal,
    optionPositionSummary,
    resolvePrintModeContract,
    resolveSelectedHotel,
    resolvedMealPlan,
    hotelOccupancyLabel,
    selectedHotelIndex,
    selectedOptionPayload,
    supportedRecommendationReasons,
    text
  };
});

