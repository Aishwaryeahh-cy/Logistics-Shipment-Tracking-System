import { useEffect, useRef, useState } from "react";
import {
  getAssistantStatus,
  sendAssistantMessage,
  verifyAssistantShipment
} from "../api";
import StatusBadge from "./StatusBadge";
import { formatEtaDate } from "../utils/status";
import "./ShipTrackAssistant.css";

const WELCOME_MESSAGE =
  "Hello! Welcome to ShipTrack AI Assistant. I can help you check your shipment status, location and estimated delivery. Let's get started!";
const PROMPT_MESSAGE =
  "Please enter your Shipment ID or Tracking Number to get started.";

const DEFAULT_QUESTIONS = [
  { id: "WHERE_IS_MY_ORDER", label: "Where is my order?" },
  { id: "WHATS_HAPPENING", label: "What's happening with my shipment?" },
  { id: "WHEN_DELIVERED", label: "When will it be delivered?" }
];

const createMessage = (role, content, meta = {}) => ({
  id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
  role,
  content,
  timestamp: new Date().toISOString(),
  ...meta
});

const initialMessages = () => [
  createMessage("assistant", WELCOME_MESSAGE),
  createMessage("assistant", PROMPT_MESSAGE)
];

const renderInlineBold = (text) => {
  const parts = String(text).split(/(\*\*[^*]+\*\*)/g);
  return parts.map((part, index) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return <strong key={index}>{part.slice(2, -2)}</strong>;
    }
    return <span key={index}>{part}</span>;
  });
};

const looksLikeShipmentId = (text) => {
  const trimmed = String(text || "").trim();
  return /^(LTS|SHP)[A-Za-z0-9_-]{3,}$/i.test(trimmed);
};

function AssistantIcon() {
  return (
    <svg
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 8V4H8" />
      <rect width="16" height="12" x="4" y="8" rx="2" />
      <path d="M2 14h2" />
      <path d="M20 14h2" />
      <path d="M15 13v2" />
      <path d="M9 13v2" />
    </svg>
  );
}

function ShipTrackAssistant() {
  const [messages, setMessages] = useState(() => initialMessages());
  const [shipmentInput, setShipmentInput] = useState("");
  const [followUpInput, setFollowUpInput] = useState("");
  const [verifiedShipment, setVerifiedShipment] = useState(null);
  const [suggestedQuestions, setSuggestedQuestions] = useState(DEFAULT_QUESTIONS);
  const [assistantMode, setAssistantMode] = useState(null);
  const [verifying, setVerifying] = useState(false);
  const [chatting, setChatting] = useState(false);
  const [error, setError] = useState("");
  const endRef = useRef(null);

  const busy = verifying || chatting;

  useEffect(() => {
    const controller = new AbortController();
    getAssistantStatus({ signal: controller.signal })
      .then((status) => {
        if (!controller.signal.aborted && status) {
          setAssistantMode(status);
        }
      })
      .catch(() => {
        // Non-blocking: UI still works and shows real mode on first reply.
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    endRef.current?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
  }, [messages, busy]);

  const verifyShipmentId = async (rawId) => {
    const id = String(rawId || "").trim();
    if (!id) {
      setError("Please enter a valid Shipment ID or Tracking Number.");
      return;
    }

    setError("");
    setVerifying(true);

    try {
      const data = await verifyAssistantShipment(id);
      const shipment = data.shipment;
      setVerifiedShipment(shipment);
      setShipmentInput(shipment.trackingNumber || id);
      if (Array.isArray(data.suggestedQuestions) && data.suggestedQuestions.length) {
        setSuggestedQuestions(data.suggestedQuestions);
      }
      if (data.assistant) {
        setAssistantMode(data.assistant);
      }
      setMessages((current) => [
        ...current,
        createMessage("user", `Track shipment: ${id}`),
        createMessage(
          "assistant",
          `I verified shipment **${shipment.trackingNumber}** (ID: **${shipment.shipmentId || "—"}**). Choose a quick question below or ask me anything about this shipment.`
        )
      ]);
    } catch (verifyError) {
      const message = verifyError.message || "Unable to verify that shipment. Please try again.";
      setError(message);
      setMessages((current) => [
        ...current,
        createMessage("user", `Track shipment: ${id}`),
        createMessage("assistant", message, { isError: true })
      ]);
    } finally {
      setVerifying(false);
    }
  };

  const handleVerifySubmit = (event) => {
    event.preventDefault();
    if (busy) return;
    verifyShipmentId(shipmentInput);
  };

  const sendQuestion = async ({ command, question }) => {
    if (!verifiedShipment || busy) return;
    const displayText = question || suggestedQuestions.find((q) => q.id === command)?.label || "";
    if (!displayText) return;

    setError("");
    setChatting(true);
    const historySnapshot = messages
      .filter((item) => !item.isError)
      .slice(-8)
      .map((item) => ({ role: item.role, content: item.content }));

    setMessages((current) => [...current, createMessage("user", displayText)]);

    try {
      const data = await sendAssistantMessage({
        shipmentId: verifiedShipment.trackingNumber || verifiedShipment.shipmentId,
        ...(command ? { command } : { question: displayText }),
        history: historySnapshot
      });

      if (data.shipment) {
        setVerifiedShipment(data.shipment);
      }
      if (data.mode) {
        setAssistantMode({
          mode: data.mode,
          provider: data.provider,
          llmConfigured: data.mode === "llm"
        });
      }

      setMessages((current) => [
        ...current,
        createMessage("assistant", data.reply, {
          toolsUsed: data.toolsUsed || [],
          mode: data.mode,
          providerNotice: data.providerNotice || null
        })
      ]);
    } catch (chatError) {
      const message = chatError.message || "Unable to retrieve a response right now. Please try again.";
      setError(message);
      setMessages((current) => [
        ...current,
        createMessage("assistant", message, { isError: true })
      ]);
    } finally {
      setChatting(false);
    }
  };

  const handleFollowUpSubmit = (event) => {
    event.preventDefault();
    const trimmed = followUpInput.trim();
    if (!trimmed || busy) return;
    setFollowUpInput("");

    if (!verifiedShipment || looksLikeShipmentId(trimmed)) {
      verifyShipmentId(trimmed);
      return;
    }

    sendQuestion({ question: trimmed });
  };

  const handleClearChat = () => {
    setMessages(initialMessages());
    setVerifiedShipment(null);
    setShipmentInput("");
    setFollowUpInput("");
    setError("");
  };

  const modeBadgeLabel = assistantMode?.mode === "llm"
    ? `AI Agent (${assistantMode.provider})`
    : "Verified Data Mode";

  return (
    <section
      className="assistant-card"
      aria-label="ShipTrack AI Assistant"
    >
      <header className="assistant-header">
        <div className="assistant-title-group">
          <div className="assistant-icon-wrap">
            <AssistantIcon />
          </div>
          <div>
            <h2>SHIPTRACK AI ASSISTANT</h2>
            <p className="assistant-subtitle">
              Real-time assistance backed by your verified ShipTrack shipment records
            </p>
          </div>
        </div>
        <div className="assistant-header-actions">
          <span
            className={`assistant-mode-badge ${assistantMode?.mode === "llm" ? "llm" : "fallback"}`}
            title={assistantMode?.mode === "llm"
              ? "Connected to an LLM agent using approved backend tools"
              : "Using backend rule-based shipment tools (no LLM API key configured)"}
          >
            {modeBadgeLabel}
          </span>
          <button
            type="button"
            className="assistant-clear-button"
            onClick={handleClearChat}
            disabled={busy}
          >
            Clear chat
          </button>
        </div>
      </header>

      <form className="assistant-verify-form" onSubmit={handleVerifySubmit}>
        <label htmlFor="assistant-shipment-id" className="visually-hidden">
          Shipment ID or Tracking Number
        </label>
        <input
          id="assistant-shipment-id"
          type="text"
          value={shipmentInput}
          onChange={(event) => {
            setShipmentInput(event.target.value);
            if (error) setError("");
          }}
          placeholder="Enter Shipment ID or Tracking Number (e.g. LTS...)"
          disabled={busy}
          autoComplete="off"
        />
        <button
          type="submit"
          className="primary-button assistant-track-button"
          disabled={busy}
        >
          {verifying ? "Checking..." : verifiedShipment ? "Switch / Track" : "Track"}
        </button>
      </form>

      {error && (
        <div className="assistant-error" role="alert">
          {error}
        </div>
      )}

      {verifiedShipment && (
        <div className="assistant-shipment-summary" aria-label="Verified shipment summary">
          <div className="assistant-summary-top">
            <div>
              <span className="assistant-summary-label">TRACKING NUMBER</span>
              <h3>{verifiedShipment.trackingNumber}</h3>
            </div>
            <StatusBadge
              status={verifiedShipment.status}
              delayed={verifiedShipment.isDelayed}
            />
          </div>
          <div className="assistant-summary-grid">
            <div>
              <span>Shipment ID</span>
              <strong>{verifiedShipment.shipmentId || "—"}</strong>
            </div>
            <div>
              <span>Pickup Location</span>
              <strong>{verifiedShipment.origin || "Unavailable"}</strong>
            </div>
            <div>
              <span>Delivery Destination</span>
              <strong>{verifiedShipment.destination || "Unavailable"}</strong>
            </div>
            <div>
              <span>Latest Location</span>
              <strong>
                {verifiedShipment.locationAvailable && verifiedShipment.currentLocation?.label
                  ? verifiedShipment.currentLocation.label
                  : "Location unavailable"}
              </strong>
            </div>
            <div>
              <span>Estimated Delivery</span>
              <strong>
                {verifiedShipment.estimatedDelivery
                  ? formatEtaDate(verifiedShipment.estimatedDelivery)
                  : "Not available yet"}
              </strong>
            </div>
            <div>
              <span>Current Status</span>
              <strong>{verifiedShipment.statusLabel}</strong>
            </div>
          </div>
        </div>
      )}

      <div className="assistant-messages" role="log" aria-live="polite">
        {messages.map((message) => (
          <div
            key={message.id}
            className={`assistant-bubble-row ${message.role}`}
          >
            <div className={`assistant-bubble ${message.role}${message.isError ? " error" : ""}`}>
              {message.content.split("\n").map((line, lineIndex) => (
                <p key={lineIndex}>{renderInlineBold(line)}</p>
              ))}
              {message.providerNotice && (
                <p className="assistant-provider-notice">{message.providerNotice}</p>
              )}
              <div className="assistant-bubble-meta">
                <time dateTime={message.timestamp}>
                  {new Date(message.timestamp).toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit"
                  })}
                </time>
                {Array.isArray(message.toolsUsed) && message.toolsUsed.length > 0 && (
                  <span> · Sources: {message.toolsUsed.join(", ")}</span>
                )}
              </div>
            </div>
          </div>
        ))}

        {busy && (
          <div className="assistant-bubble-row assistant">
            <div className="assistant-bubble assistant assistant-loading" role="status">
              <span className="assistant-dot" />
              <span className="assistant-dot" />
              <span className="assistant-dot" />
              <span>{verifying ? "Verifying shipment ownership..." : "Checking live shipment records..."}</span>
            </div>
          </div>
        )}
        <div ref={endRef} />
      </div>

      {verifiedShipment && (
        <div className="assistant-suggestions" aria-label="Suggested questions">
          {suggestedQuestions.slice(0, 3).map((item) => (
            <button
              key={item.id}
              type="button"
              className="assistant-suggestion-btn"
              onClick={() => sendQuestion({ command: item.id, question: item.label })}
              disabled={busy}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}

      <form className="assistant-followup-form" onSubmit={handleFollowUpSubmit}>
        <label htmlFor="assistant-followup-input" className="visually-hidden">
          Ask a follow-up question
        </label>
        <input
          id="assistant-followup-input"
          type="text"
          value={followUpInput}
          onChange={(event) => setFollowUpInput(event.target.value)}
          placeholder={verifiedShipment
            ? "Ask a follow-up question about this shipment..."
            : "Enter your Shipment ID or Tracking Number above first"}
          disabled={busy || !verifiedShipment}
          maxLength={500}
        />
        <button
          type="submit"
          className="primary-button assistant-send-button"
          disabled={busy || !verifiedShipment || !followUpInput.trim()}
        >
          Send
        </button>
      </form>
    </section>
  );
}

export default ShipTrackAssistant;
