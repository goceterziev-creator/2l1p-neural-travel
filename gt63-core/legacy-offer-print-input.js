"use strict";

const { commercialPrice, sumCommercialAmounts } = require("./presentation-view-model");

// Read-only compatibility for offers saved by the original operator form.
// Keep the separate print renderer and the stored client price authoritative.
function buildLegacyOfferPrintInput(offer = {}) {
  const list = value => Array.isArray(value) ? value.filter(Boolean) : [];
  const amount = value => Number.isFinite(Number(value)) ? Number(value) : 0;
  const flights = list(offer.flights).length ? list(offer.flights) : list(offer.flightOptions);
  const hotels = list(offer.hotels).length ? list(offer.hotels) : list(offer.hotelOptions);
  const options = hotels.map((hotel, index) => ({
    ...hotel, id: hotel.id || `legacy-hotel-${index + 1}`,
    selected: hotels.some(item => item.selected) ? Boolean(hotel.selected) : index === 0
  }));
  const selected = options.find(hotel => hotel.selected) || options[0] || null;
  const join = key => [...new Set(flights.map(flight => key === "baggage" ? require("./presentation-view-model").baggageLabel(flight[key]) : flight[key]).filter(Boolean))].join(" / ");
  const knownOverride = typeof offer.finalOverride === "boolean";
  const flightAmount = amount(offer.flightPrice ?? (knownOverride
    ? sumCommercialAmounts(flights.map(flight => flight.price))
    : flights.reduce((sum, flight) => sum + amount(flight.price), 0)));
  const hotelAmount = selected ? amount(selected.price) : amount(offer.hotelPrice);
  const transferSource = offer.proposalInput?.transfer || offer.transfer || {};
  const transferAmount = amount(offer.transferPrice ?? transferSource.price);
  const marginPercent = amount(offer.markupPercent);
  const components = [flightAmount, hotelAmount, transferAmount];
  const baseAmount = knownOverride ? sumCommercialAmounts(components) : flightAmount + hotelAmount + transferAmount;
  const calculated = knownOverride ? commercialPrice(components, marginPercent) : baseAmount * (1 + marginPercent / 100);
  const finalAmount = amount(offer.finalPrice) > 0 ? amount(offer.finalPrice) : calculated;

  const transfer = transferAmount > 0 || Object.keys(transferSource).length
    ? { ...transferSource, ...(transferAmount > 0 && transferSource.price == null ? { price: transferAmount } : {}) }
    : null;

  return {
    proposalInputVersion: "1.0", mode: "GT63_LUXURY_PROPOSAL_INPUT",
    readiness: "review", blockingIssues: [], warnings: list(offer.validationWarnings),
    client: { name: offer.clientName || "", travelDates: offer.travelDates || "", travelers: offer.guests || "" },
    destination: { name: offer.destination || "", requested: offer.destination || "" },
    flight: flights.length ? {
      airline: join("airline"), route: join("route"), baggage: join("baggage"), notes: join("notes"),
      outbound: join("departure"), inbound: join("arrival"), price: flightAmount,
      outboundSegments: flights.flatMap(flight => list(flight.outboundSegments)),
      inboundSegments: flights.flatMap(flight => list(flight.inboundSegments))
    } : null,
    hotel: selected, hotelOptions: options,
    transfer,
    pricing: {
      currency: offer.currency || "EUR", flightAmount, hotelAmount, transferAmount, marginPercent,
      baseAmount, totalAmount: finalAmount,
      ...(knownOverride ? { savedHotelId: selected?.id } : { legacyUnclassifiedAdjustment: true }),
      packageAdjustmentAmount: offer.finalOverride === false ? 0
        : knownOverride ? sumCommercialAmounts([finalAmount, -calculated])
          : Number((finalAmount - calculated).toFixed(8))
    },
    proposalTemplate: { selected: "multi-hotel", recommended: "multi-hotel", source: "legacy_offer_print_adapter" },
    content: { heroTitle: offer.destination || "", heroSubtitle: offer.destinationDescription || "" },
    source: { generatedFrom: "AYA_SAVED_OFFER_PRINT_ADAPTER", offerId: offer.id || "" }
  };
}

module.exports = { buildLegacyOfferPrintInput };
