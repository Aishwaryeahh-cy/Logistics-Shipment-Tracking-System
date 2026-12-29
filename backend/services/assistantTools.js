const mongoose = require("mongoose");
const Shipment = require("../models/Shipment");
const Driver = require("../models/Driver");
const TrackingEvent = require("../models/TrackingEvent");
const statusConfig = require("../../shared/shipmentStatus.json");
const { shipmentStatus } = require("./shipmentStatus");
const { delayFields } = require("./eta");
const { displayLocation } = require("./driverLocation");

const SUGGESTED_QUESTIONS = Object.freeze([
    { id: "WHERE_IS_MY_ORDER", label: "Where is my order?" },
    { id: "WHATS_HAPPENING", label: "What's happening with my shipment?" },
    { id: "WHEN_DELIVERED", label: "When will it be delivered?" }
]);

const statusLabelFor = (status) => {
    const normalized = shipmentStatus({ status });
    return statusConfig.labels[normalized] || normalized.replaceAll("_", " ") || "Unknown";
};

const isOwnerOfShipment = (user, shipment) => {
    if (!user || !shipment) return false;
    if (shipment.customer) {
        return shipment.customer.toString() === user._id.toString();
    }
    const candidateIds = [user.id, user._id.toString()].filter(Boolean);
    return Boolean(shipment.customerId && candidateIds.includes(shipment.customerId));
};

const buildIdentifierQuery = (identifier) => {
    const value = String(identifier || "").trim();
    const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const insensitive = new RegExp(`^${escaped}$`, "i");
    const conditions = [
        { trackingNumber: insensitive },
        { trackingId: insensitive },
        { id: value }
    ];
    if (mongoose.Types.ObjectId.isValid(value)) {
        conditions.push({ _id: value });
    }
    return { $or: conditions };
};

const findCustomerShipment = async (user, rawIdentifier) => {
    const identifier = typeof rawIdentifier === "string" ? rawIdentifier.trim() : "";
    if (!identifier || identifier.length > 100 || !/^[A-Za-z0-9_-]+$/.test(identifier)) {
        return { error: "invalid", status: 400, message: "Please enter a valid Shipment ID or Tracking Number." };
    }

    const shipment = await Shipment.findOne(buildIdentifierQuery(identifier));
    if (!shipment) {
        return { error: "not_found", status: 404, message: "We could not find a shipment with that Shipment ID or Tracking Number." };
    }

    if (!isOwnerOfShipment(user, shipment)) {
        return { error: "forbidden", status: 403, message: "Access denied. This shipment does not belong to your account." };
    }

    return { shipment };
};

const resolveCurrentLocation = async (shipment) => {
    const status = shipmentStatus(shipment);
    const assignedDriver = shipment.assignedDriver && !["DELIVERED", "CANCELLED"].includes(status)
        ? await Driver.findById(shipment.assignedDriver).select("currentLocation currentLocationUpdatedAt")
        : null;
    const rawLocation = assignedDriver?.currentLocation
        ? displayLocation(assignedDriver.currentLocation)
        : displayLocation(shipment.currentLocation);
    const city = typeof rawLocation?.city === "string" ? rawLocation.city.trim() : "";
    const state = typeof rawLocation?.state === "string" ? rawLocation.state.trim() : "";
    const coordinates = rawLocation?.coordinates &&
        Number.isFinite(Number(rawLocation.coordinates.lat)) &&
        Number.isFinite(Number(rawLocation.coordinates.lng))
        ? { lat: Number(rawLocation.coordinates.lat), lng: Number(rawLocation.coordinates.lng) }
        : null;

    if (!city && !state && !coordinates) {
        return {
            available: false,
            city: "",
            state: "",
            label: "",
            coordinates: null,
            updatedAt: assignedDriver?.currentLocationUpdatedAt || null
        };
    }

    const label = [city, state].filter(Boolean).join(", ") ||
        `${coordinates.lat.toFixed(4)}, ${coordinates.lng.toFixed(4)}`;

    return {
        available: true,
        city,
        state,
        label,
        coordinates,
        updatedAt: assignedDriver?.currentLocationUpdatedAt || null
    };
};

const fetchShipmentEvents = async (shipment) => {
    const query = [
        shipment.trackingNumber ? { trackingNumber: shipment.trackingNumber } : null,
        shipment.trackingId ? { shipmentId: shipment.trackingId } : null,
        shipment._id ? { shipment: shipment._id } : null
    ].filter(Boolean);

    if (!query.length) return [];

    const events = await TrackingEvent.find({ $or: query })
        .select("status location note notes timestamp createdAt")
        .sort({ timestamp: -1, createdAt: -1 })
        .limit(25)
        .lean();

    return events.map((event) => {
        const eventStatus = shipmentStatus({ status: event.status });
        const city = typeof event.location?.city === "string" ? event.location.city.trim() : "";
        const state = typeof event.location?.state === "string" ? event.location.state.trim() : "";
        const coordinates = event.location?.coordinates &&
            Number.isFinite(Number(event.location.coordinates.lat)) &&
            Number.isFinite(Number(event.location.coordinates.lng))
            ? { lat: Number(event.location.coordinates.lat), lng: Number(event.location.coordinates.lng) }
            : null;
        return {
            status: eventStatus,
            statusLabel: statusLabelFor(eventStatus),
            timestamp: event.timestamp || event.createdAt || null,
            location: [city, state].filter(Boolean).join(", ") || "",
            hasCoordinates: Boolean(coordinates),
            note: event.note || event.notes || ""
        };
    });
};

const buildShipmentSummary = async (shipment) => {
    const status = shipmentStatus(shipment);
    const currentLocation = await resolveCurrentLocation(shipment);
    const delay = delayFields(shipment);
    const estimatedDelivery = shipment.estimatedDelivery || shipment.expectedDeliveryAt || null;

    return {
        shipmentId: shipment.trackingId || shipment.id || "",
        internalRef: shipment.id || "",
        trackingNumber: shipment.trackingNumber || shipment.trackingId || "",
        origin: shipment.origin || shipment.sender?.city || "",
        destination: shipment.destination || shipment.receiver?.city || "",
        status,
        statusLabel: statusLabelFor(status),
        currentLocation: currentLocation.available ? {
            city: currentLocation.city,
            state: currentLocation.state,
            label: currentLocation.label,
            coordinates: currentLocation.coordinates,
            updatedAt: currentLocation.updatedAt
        } : null,
        locationAvailable: currentLocation.available,
        estimatedDelivery: estimatedDelivery ? new Date(estimatedDelivery).toISOString() : null,
        originalEstimatedDelivery: delay.originalEstimatedDelivery
            ? new Date(delay.originalEstimatedDelivery).toISOString()
            : null,
        isDelayed: delay.isDelayed,
        deliveredAt: shipment.deliveredAt ? new Date(shipment.deliveredAt).toISOString() : null,
        packageType: shipment.packageType || shipment.package?.type || "General",
        weight: Number.isFinite(Number(shipment.weight)) ? Number(shipment.weight) : null
    };
};

const getShipmentDetailsTool = async (shipment) => buildShipmentSummary(shipment);

const getLatestStatusTool = async (shipment) => {
    const status = shipmentStatus(shipment);
    const events = await fetchShipmentEvents(shipment);
    const delay = delayFields(shipment);
    const pickedUpStatuses = new Set(["PICKED_UP", "WAREHOUSE", "IN_TRANSIT", "OUT_FOR_DELIVERY", "DELIVERED"]);

    return {
        trackingNumber: shipment.trackingNumber || shipment.trackingId || "",
        shipmentId: shipment.trackingId || shipment.id || "",
        status,
        statusLabel: statusLabelFor(status),
        origin: shipment.origin || shipment.sender?.city || "",
        destination: shipment.destination || shipment.receiver?.city || "",
        isPickedUp: pickedUpStatuses.has(status),
        isAtWarehouse: status === "WAREHOUSE",
        isInTransit: status === "IN_TRANSIT",
        isOutForDelivery: status === "OUT_FOR_DELIVERY",
        isDelivered: status === "DELIVERED",
        isCancelled: status === "CANCELLED",
        isDelayed: delay.isDelayed,
        deliveredAt: shipment.deliveredAt ? new Date(shipment.deliveredAt).toISOString() : null,
        latestEvent: events[0] || null
    };
};

const getTrackingHistoryTool = async (shipment) => {
    const events = await fetchShipmentEvents(shipment);
    const delay = delayFields(shipment);

    return {
        trackingNumber: shipment.trackingNumber || shipment.trackingId || "",
        shipmentId: shipment.trackingId || shipment.id || "",
        totalEvents: events.length,
        latestEvent: events[0] || null,
        events,
        isDelayed: delay.isDelayed
    };
};

const getEtaTool = async (shipment) => {
    const status = shipmentStatus(shipment);
    const delay = delayFields(shipment);
    const estimatedDelivery = shipment.estimatedDelivery || shipment.expectedDeliveryAt || null;

    return {
        trackingNumber: shipment.trackingNumber || shipment.trackingId || "",
        shipmentId: shipment.trackingId || shipment.id || "",
        status,
        statusLabel: statusLabelFor(status),
        estimatedDelivery: estimatedDelivery ? new Date(estimatedDelivery).toISOString() : null,
        originalEstimatedDelivery: delay.originalEstimatedDelivery
            ? new Date(delay.originalEstimatedDelivery).toISOString()
            : null,
        isDelayed: delay.isDelayed,
        deliveredAt: shipment.deliveredAt ? new Date(shipment.deliveredAt).toISOString() : null,
        etaAvailable: Boolean(estimatedDelivery),
        isEstimate: true,
        disclaimer: "Estimated delivery times are not guaranteed and may change based on transit conditions."
    };
};

const getCurrentLocationTool = async (shipment) => {
    const location = await resolveCurrentLocation(shipment);
    const status = shipmentStatus(shipment);

    return {
        trackingNumber: shipment.trackingNumber || shipment.trackingId || "",
        shipmentId: shipment.trackingId || shipment.id || "",
        status,
        statusLabel: statusLabelFor(status),
        origin: shipment.origin || shipment.sender?.city || "",
        destination: shipment.destination || shipment.receiver?.city || "",
        locationAvailable: location.available,
        currentLocation: location.available ? {
            city: location.city,
            state: location.state,
            label: location.label,
            coordinates: location.coordinates,
            updatedAt: location.updatedAt
        } : null
    };
};

const TOOL_REGISTRY = Object.freeze({
    get_shipment_details: {
        description: "Get the authenticated customer's verified shipment summary including ID, tracking number, pickup location, destination, status, package type, and weight.",
        execute: getShipmentDetailsTool
    },
    get_latest_status: {
        description: "Get the latest canonical shipment status, lifecycle progress flags, delay indicator, and the most recent tracking event.",
        execute: getLatestStatusTool
    },
    get_tracking_history: {
        description: "Get the chronological tracking event history (up to 25 most recent events) and delay status for the verified shipment.",
        execute: getTrackingHistoryTool
    },
    get_eta: {
        description: "Get the backend estimated delivery time (ETA), original ETA, delay indicator, delivered timestamp, and estimate disclaimer.",
        execute: getEtaTool
    },
    get_current_location: {
        description: "Get the latest available shipment/driver location, origin, and destination for the verified shipment.",
        execute: getCurrentLocationTool
    }
});

const runApprovedTool = async (toolName, shipment) => {
    const tool = TOOL_REGISTRY[toolName];
    if (!tool) {
        throw new Error(`Unsupported tool requested: ${toolName}`);
    }
    return tool.execute(shipment);
};

module.exports = {
    SUGGESTED_QUESTIONS,
    TOOL_REGISTRY,
    findCustomerShipment,
    buildShipmentSummary,
    runApprovedTool,
    statusLabelFor
};
