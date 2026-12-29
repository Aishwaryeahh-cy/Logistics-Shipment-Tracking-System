import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getAssistantStatus,
  sendAssistantMessage,
  verifyAssistantShipment
} from "../api";
import ShipTrackAssistant from "./ShipTrackAssistant";

vi.mock("../api", () => ({
  getAssistantStatus: vi.fn(),
  verifyAssistantShipment: vi.fn(),
  sendAssistantMessage: vi.fn()
}));

const sampleShipment = {
  shipmentId: "SHP1001",
  trackingNumber: "LTS1001",
  origin: "Bengaluru",
  destination: "Hyderabad",
  status: "IN_TRANSIT",
  statusLabel: "In transit",
  locationAvailable: true,
  currentLocation: { label: "Kurnool, Andhra Pradesh" },
  estimatedDelivery: "2026-12-31T10:00:00.000Z",
  isDelayed: false
};

describe("ShipTrackAssistant", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("renders welcome message, shipment ID prompt, and honest mode badge", async () => {
    getAssistantStatus.mockResolvedValue({
      mode: "fallback",
      provider: "backend-rules",
      llmConfigured: false
    });

    render(<ShipTrackAssistant />);

    expect(screen.getByRole("heading", { name: "SHIPTRACK AI ASSISTANT" })).toBeInTheDocument();
    expect(screen.getByText(/Hello! Welcome to ShipTrack AI Assistant/i)).toBeInTheDocument();
    expect(screen.getByText(/Please enter your Shipment ID or Tracking Number to get started/i)).toBeInTheDocument();
    expect(await screen.findByText("Verified Data Mode")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Where is my order?" })).not.toBeInTheDocument();
  });

  it("verifies shipment ownership, shows summary, and renders exactly 3 suggested questions", async () => {
    getAssistantStatus.mockResolvedValue({ mode: "fallback", provider: "backend-rules", llmConfigured: false });
    verifyAssistantShipment.mockResolvedValue({
      shipment: sampleShipment,
      suggestedQuestions: [
        { id: "WHERE_IS_MY_ORDER", label: "Where is my order?" },
        { id: "WHATS_HAPPENING", label: "What's happening with my shipment?" },
        { id: "WHEN_DELIVERED", label: "When will it be delivered?" }
      ],
      assistant: { mode: "fallback", provider: "backend-rules", llmConfigured: false }
    });
    sendAssistantMessage.mockResolvedValue({
      reply: "Your shipment **LTS1001** is currently **In transit** at Kurnool, Andhra Pradesh.",
      toolsUsed: ["get_latest_status", "get_current_location"],
      mode: "fallback",
      provider: "backend-rules",
      shipment: sampleShipment
    });

    render(<ShipTrackAssistant />);
    fireEvent.change(screen.getByLabelText(/Shipment ID or Tracking Number/i), {
      target: { value: "LTS1001" }
    });
    fireEvent.click(screen.getByRole("button", { name: /^Track$/i }));

    const summary = await screen.findByLabelText("Verified shipment summary");
    expect(within(summary).getByText("SHP1001")).toBeInTheDocument();
    expect(within(summary).getByText("Bengaluru")).toBeInTheDocument();
    expect(within(summary).getByText("Hyderabad")).toBeInTheDocument();
    expect(within(summary).getByText("Kurnool, Andhra Pradesh")).toBeInTheDocument();

    const suggestions = screen.getByLabelText("Suggested questions");
    const buttons = within(suggestions).getAllByRole("button");
    expect(buttons).toHaveLength(3);
    expect(buttons.map((b) => b.textContent)).toEqual([
      "Where is my order?",
      "What's happening with my shipment?",
      "When will it be delivered?"
    ]);

    fireEvent.click(screen.getByRole("button", { name: "Where is my order?" }));

    await waitFor(() => {
      expect(sendAssistantMessage).toHaveBeenCalledWith(expect.objectContaining({
        shipmentId: "LTS1001",
        command: "WHERE_IS_MY_ORDER"
      }));
    });
    expect(await screen.findByText(/Kurnool, Andhra Pradesh/, { selector: ".assistant-bubble strong, .assistant-bubble span" })).toBeInTheDocument();
  });

  it("shows a safe error message when access is denied", async () => {
    getAssistantStatus.mockResolvedValue({ mode: "fallback", provider: "backend-rules", llmConfigured: false });
    verifyAssistantShipment.mockRejectedValue(new Error("Access denied. This shipment does not belong to your account."));

    render(<ShipTrackAssistant />);
    fireEvent.change(screen.getByLabelText(/Shipment ID or Tracking Number/i), {
      target: { value: "LTS-OTHER" }
    });
    fireEvent.click(screen.getByRole("button", { name: /^Track$/i }));

    const alerts = await screen.findAllByText(/Access denied/i);
    expect(alerts.length).toBeGreaterThan(0);
    expect(screen.queryByLabelText("Verified shipment summary")).not.toBeInTheDocument();
  });

  it("supports follow-up questions and clears the chat cleanly", async () => {
    getAssistantStatus.mockResolvedValue({ mode: "fallback", provider: "backend-rules", llmConfigured: false });
    verifyAssistantShipment.mockResolvedValue({
      shipment: sampleShipment,
      suggestedQuestions: [
        { id: "WHERE_IS_MY_ORDER", label: "Where is my order?" },
        { id: "WHATS_HAPPENING", label: "What's happening with my shipment?" },
        { id: "WHEN_DELIVERED", label: "When will it be delivered?" }
      ],
      assistant: { mode: "fallback", provider: "backend-rules", llmConfigured: false }
    });
    sendAssistantMessage.mockResolvedValue({
      reply: "The delivery destination for **LTS1001** is **Hyderabad**.",
      toolsUsed: ["get_shipment_details"],
      mode: "fallback",
      provider: "backend-rules",
      shipment: sampleShipment
    });

    render(<ShipTrackAssistant />);
    fireEvent.change(screen.getByLabelText(/Shipment ID or Tracking Number/i), {
      target: { value: "LTS1001" }
    });
    fireEvent.click(screen.getByRole("button", { name: /^Track$/i }));
    await screen.findByLabelText("Verified shipment summary");

    fireEvent.change(screen.getByLabelText(/Ask a follow-up question/i), {
      target: { value: "What is my destination?" }
    });
    fireEvent.click(screen.getByRole("button", { name: /^Send$/i }));

    await waitFor(() => {
      expect(sendAssistantMessage).toHaveBeenCalledWith(expect.objectContaining({
        shipmentId: "LTS1001",
        question: "What is my destination?"
      }));
    });

    fireEvent.click(screen.getByRole("button", { name: /Clear chat/i }));
    expect(screen.queryByLabelText("Verified shipment summary")).not.toBeInTheDocument();
    expect(screen.getByLabelText(/Shipment ID or Tracking Number/i)).toHaveValue("");
  });
});
