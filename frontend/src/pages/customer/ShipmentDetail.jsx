import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { apiClient, API_ENDPOINTS, getTrackingEvents } from "../../api";
import ErrorMessage from "../../components/ErrorMessage";
import LoadingSpinner from "../../components/LoadingSpinner";
import ShipmentMap from "../../components/ShipmentMap";
import StatusBadge from "../../components/StatusBadge";
import { formatEtaDate } from "../../utils/status";

export default function ShipmentDetail() {
  const { id } = useParams();
  const [shipment, setShipment] = useState(null), [events, setEvents] = useState([]), [error, setError] = useState(""), [loading, setLoading] = useState(true);
  const load = useCallback(async () => {
    setLoading(true); setError("");
    try { const response = await apiClient.get(API_ENDPOINTS.SHIPMENTS.GET_BY_ID(id)); setShipment(response.data); setEvents(await getTrackingEvents(response.data.trackingNumber || response.data.trackingId)); }
    catch (e) { setError(e.message); } finally { setLoading(false); }
  }, [id]);
  useEffect(() => { const timer = window.setTimeout(load, 0); return () => window.clearTimeout(timer); }, [load]);
  if (loading) return <LoadingSpinner label="Loading shipment details…" />;
  if (error) return <div className="shipments-page"><ErrorMessage message={error} onRetry={load} /><Link to="/shipments">← My Shipments</Link></div>;
  if (!shipment) return null;
  return (
    <article className="shipments-page">
      <Link to="/shipments" className="view-link">← My Shipments</Link>
      <div className="tracking-result">
        <header className="tracking-summary">
          <div>
            <span className="page-eyebrow">TRACKING NUMBER</span>
            <h2>{shipment.trackingNumber || shipment.trackingId}</h2>
          </div>
          <StatusBadge status={shipment.currentStatus || shipment.status} delayed={shipment.isDelayed} />
        </header>
        <p>
          Estimated delivery: <strong>{formatEtaDate(shipment.estimatedDelivery)}</strong>
          {shipment.estimatedDelivery ? " (estimate, not guaranteed)" : ""}
          {shipment.isDelayed && <> · <strong className="shipment-status delayed">Delayed</strong></>}
        </p>
        <div className="tracking-route">
          <div><small>ORIGIN</small><strong>{shipment.origin || "—"}</strong></div>
          <span className="tracking-route-arrow" aria-hidden="true">→</span>
          <div><small>DESTINATION</small><strong>{shipment.destination || "—"}</strong></div>
          <div className="tracking-route-current">
            <small>LATEST RECORDED LOCATION</small>
            <strong>{shipment.currentLocation?.city || "Not available yet"}</strong>
            <span className="tracking-gps-note">
              {shipment.currentLocation?.accuracy != null
                ? `Driver GPS reported (±${Math.round(shipment.currentLocation.accuracy)} m).`
                : "Live GPS tracking is unavailable until a driver shares GPS coordinates."}
            </span>
          </div>
        </div>
        <section className="tracking-map-section">
          <h2>Shipment route</h2>
          <ShipmentMap shipment={shipment} />
        </section>
        <section className="tracking-events">
          <h2>Status timeline</h2>
          {!events.length ? (
            <p className="page-message">No tracking updates have been recorded yet.</p>
          ) : (
            <ol>
              {events.map((event, index) => (
                <li key={event.id || event._id || index}>
                  <StatusBadge status={event.status} />
                  <time>{new Date(event.timestamp || event.createdAt).toLocaleString()}</time>
                  <span>{event.location?.city || event.note || ""}</span>
                </li>
              ))}
            </ol>
          )}
        </section>
      </div>
    </article>
  );
}
