import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { getShipments } from "../../api";
import ErrorMessage from "../../components/ErrorMessage";
import LoadingSpinner from "../../components/LoadingSpinner";
import ShipmentTable from "../../components/ShipmentTable";
import { normalizeStatus } from "../../utils/status";

function History() {
  const [shipments, setShipments] = useState([]);
  const [activeCount, setActiveCount] = useState(0);
  const [cancelledCount, setCancelledCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const fetchShipments = useCallback(
    (signal) => getShipments({ signal }),
    []
  );

  const applyRecords = (records) => {
    const list = Array.isArray(records) ? records : [];
    const delivered = list.filter((shipment) =>
      normalizeStatus(shipment.currentStatus || shipment.status) === "DELIVERED"
    );
    const cancelled = list.filter((shipment) =>
      normalizeStatus(shipment.currentStatus || shipment.status) === "CANCELLED"
    );
    setShipments(delivered);
    setCancelledCount(cancelled.length);
    setActiveCount(Math.max(0, list.length - delivered.length - cancelled.length));
  };

  const retry = () => {
    setLoading(true);
    setError("");
    fetchShipments()
      .then((records) => {
        applyRecords(records);
        setError("");
      })
      .catch((loadError) => setError(loadError.message))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    const controller = new AbortController();
    fetchShipments(controller.signal)
      .then((records) => {
        if (!controller.signal.aborted) {
          applyRecords(records);
          setError("");
        }
      })
      .catch((loadError) => {
        if (!controller.signal.aborted && loadError.name !== "AbortError") {
          setError(loadError.message);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [fetchShipments]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      fetchShipments().then(applyRecords).catch((loadError) => setError(loadError.message));
    }, 15000);
    return () => window.clearInterval(timer);
  }, [fetchShipments]);

  return (
    <div className="shipments-page">
      <div className="shipments-header">
        <div>
          <h1>Shipment History</h1>
          <p>Previously delivered shipments.</p>
        </div>
        <Link to="/shipments" className="secondary-button">View Active Shipments</Link>
      </div>
      {loading ? (
        <LoadingSpinner label="Loading shipment history..." />
      ) : (
        <>
          <ErrorMessage message={error} onRetry={retry} />
          {!error && (
            <>
              <p className="shipment-count">
                <strong>{shipments.length}</strong> delivered shipment{shipments.length === 1 ? "" : "s"}
                {activeCount > 0 && ` · ${activeCount} still in progress`}
                {cancelledCount > 0 && ` · ${cancelledCount} cancelled`}
              </p>
              {shipments.length ? (
                <ShipmentTable shipments={shipments} history />
              ) : (
                <div className="empty-state">
                  <h2>No delivered shipments yet</h2>
                  {activeCount > 0 ? (
                    <p>
                      You currently have <strong>{activeCount}</strong> active or pending shipment{activeCount === 1 ? "" : "s"} in progress.
                      Shipments appear in History automatically once they are marked <strong>Delivered</strong>.
                    </p>
                  ) : (
                    <p>
                      You do not have any completed shipments yet. Create a shipment to start tracking it through delivery.
                    </p>
                  )}
                  <div className="action-buttons" style={{ justifyContent: "center", marginTop: "18px" }}>
                    {activeCount > 0 ? (
                      <Link to="/shipments" className="primary-button">View Active Shipments</Link>
                    ) : (
                      <Link to="/create-shipment" className="primary-button">Create Shipment</Link>
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}

export default History;
