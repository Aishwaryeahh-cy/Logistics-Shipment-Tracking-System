const { TOOL_REGISTRY, runApprovedTool } = require("./assistantTools");

const SYSTEM_PROMPT = [
    "You are ShipTrack AI Assistant, a friendly, professional, reassuring customer support agent for ShipTrack Logistics.",
    "You are assisting an authenticated customer with their ONE verified shipment.",
    "Use ONLY the approved backend tools to retrieve shipment information before answering.",
    "Strict factual rules:",
    "- Use ONLY facts returned by the tools.",
    "- NEVER invent locations, dates, ETAs, tracking events, or delay reasons.",
    "- If a location, ETA, or tracking history is unavailable, explicitly say so.",
    "- Never reveal internal database IDs, driver contact info, or internal delay notes.",
    "- Whenever providing an ETA, explicitly state that it is an estimate and not a guaranteed delivery time.",
    "- Mention delays ONLY if a tool returns isDelayed: true, and never speculate on why a delay occurred.",
    "- Keep responses concise, helpful, and easy to read."
].join("\n");

const formatDate = (value) => {
    if (!value) return null;
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return null;
    return new Intl.DateTimeFormat("en-IN", {
        weekday: "short",
        day: "numeric",
        month: "short",
        year: "numeric"
    }).format(date);
};

const formatDateTime = (value) => {
    if (!value) return null;
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return null;
    return new Intl.DateTimeFormat("en-IN", {
        day: "numeric",
        month: "short",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit"
    }).format(date);
};

const getProviderConfig = () => {
    const openAiKey = process.env.OPENAI_API_KEY?.trim();
    if (openAiKey) {
        return {
            mode: "llm",
            provider: "openai",
            model: process.env.OPENAI_MODEL?.trim() || "gpt-4o-mini",
            baseUrl: (process.env.OPENAI_BASE_URL?.trim() || "https://api.openai.com/v1").replace(/\/$/, ""),
            apiKey: openAiKey
        };
    }

    const geminiKey = process.env.GEMINI_API_KEY?.trim();
    if (geminiKey) {
        return {
            mode: "llm",
            provider: "gemini",
            model: process.env.GEMINI_MODEL?.trim() || "gemini-2.0-flash",
            apiKey: geminiKey
        };
    }

    return {
        mode: "fallback",
        provider: "backend-rules",
        model: null,
        apiKey: null
    };
};

const getAssistantStatus = () => {
    const config = getProviderConfig();
    return {
        mode: config.mode,
        provider: config.provider,
        llmConfigured: config.mode === "llm"
    };
};

const openAiToolDefinitions = () => Object.entries(TOOL_REGISTRY).map(([name, def]) => ({
    type: "function",
    function: {
        name,
        description: def.description,
        parameters: { type: "object", properties: {}, additionalProperties: false }
    }
}));

const geminiToolDefinitions = () => [{
    functionDeclarations: Object.entries(TOOL_REGISTRY).map(([name, def]) => ({
        name,
        description: def.description,
        parameters: { type: "OBJECT", properties: {} }
    }))
}];

const runOpenAiAgent = async ({ config, question, history, shipment }) => {
    const messages = [
        { role: "system", content: SYSTEM_PROMPT },
        ...history.slice(-8).map((item) => ({
            role: item.role === "assistant" ? "assistant" : "user",
            content: String(item.content || "").slice(0, 1000)
        })),
        { role: "user", content: question }
    ];
    const toolsUsed = [];

    for (let round = 0; round < 4; round += 1) {
        const response = await fetch(`${config.baseUrl}/chat/completions`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${config.apiKey}`
            },
            body: JSON.stringify({
                model: config.model,
                messages,
                tools: openAiToolDefinitions(),
                tool_choice: "auto",
                temperature: 0.2
            }),
            signal: AbortSignal.timeout(15000)
        });

        if (!response.ok) {
            throw new Error(`OpenAI request failed with HTTP ${response.status}`);
        }

        const payload = await response.json();
        const message = payload?.choices?.[0]?.message;
        if (!message) throw new Error("OpenAI returned an empty response");

        if (!Array.isArray(message.tool_calls) || message.tool_calls.length === 0) {
            if (!message.content?.trim()) throw new Error("OpenAI returned empty content");
            return { reply: message.content.trim(), toolsUsed: [...new Set(toolsUsed)] };
        }

        messages.push(message);
        for (const call of message.tool_calls) {
            const toolName = call?.function?.name;
            if (!TOOL_REGISTRY[toolName]) continue;
            const result = await runApprovedTool(toolName, shipment);
            toolsUsed.push(toolName);
            messages.push({
                role: "tool",
                tool_call_id: call.id,
                content: JSON.stringify(result)
            });
        }
    }

    throw new Error("OpenAI agent exceeded maximum tool-call rounds");
};

const runGeminiAgent = async ({ config, question, history, shipment }) => {
    const contents = [
        ...history.slice(-8).map((item) => ({
            role: item.role === "assistant" ? "model" : "user",
            parts: [{ text: String(item.content || "").slice(0, 1000) }]
        })),
        { role: "user", parts: [{ text: question }] }
    ];
    const toolsUsed = [];
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(config.model)}:generateContent?key=${encodeURIComponent(config.apiKey)}`;

    for (let round = 0; round < 4; round += 1) {
        const response = await fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
                contents,
                tools: geminiToolDefinitions(),
                generationConfig: { temperature: 0.2 }
            }),
            signal: AbortSignal.timeout(15000)
        });

        if (!response.ok) {
            throw new Error(`Gemini request failed with HTTP ${response.status}`);
        }

        const payload = await response.json();
        const candidateContent = payload?.candidates?.[0]?.content;
        const parts = candidateContent?.parts || [];
        const functionCalls = parts.filter((part) => part.functionCall);

        if (!functionCalls.length) {
            const text = parts.map((part) => part.text || "").join("").trim();
            if (!text) throw new Error("Gemini returned empty content");
            return { reply: text, toolsUsed: [...new Set(toolsUsed)] };
        }

        contents.push(candidateContent);
        const functionResponses = [];
        for (const part of functionCalls) {
            const toolName = part.functionCall.name;
            if (!TOOL_REGISTRY[toolName]) continue;
            const result = await runApprovedTool(toolName, shipment);
            toolsUsed.push(toolName);
            functionResponses.push({
                functionResponse: {
                    name: toolName,
                    response: { result }
                }
            });
        }
        contents.push({ role: "user", parts: functionResponses });
    }

    throw new Error("Gemini agent exceeded maximum tool-call rounds");
};

const describeLifecycleProgress = (statusInfo) => {
    switch (statusInfo.status) {
        case "ORDER_CREATED":
            return "Your order has been created and is waiting to be picked up.";
        case "PICKED_UP":
            return "Your shipment has been picked up and is preparing to move along its route.";
        case "WAREHOUSE":
            return "Your shipment is currently being processed at a warehouse facility.";
        case "IN_TRANSIT":
            return "Your shipment is actively in transit toward its destination.";
        case "OUT_FOR_DELIVERY":
            return "Great news — your shipment is out for delivery and on its final leg.";
        case "DELIVERED":
            return statusInfo.deliveredAt
                ? `Your shipment has been delivered on ${formatDateTime(statusInfo.deliveredAt)}.`
                : "Your shipment has been marked as delivered.";
        case "CANCELLED":
            return "This shipment has been cancelled.";
        default:
            return `Current recorded status is ${statusInfo.statusLabel}.`;
    }
};

const buildWhereIsMyOrderReply = async (shipment) => {
    const [statusInfo, locationInfo] = await Promise.all([
        runApprovedTool("get_latest_status", shipment),
        runApprovedTool("get_current_location", shipment)
    ]);
    const lines = [
        `Your shipment **${statusInfo.trackingNumber}** is currently **${statusInfo.statusLabel}**.`
    ];

    if (locationInfo.locationAvailable) {
        lines.push(`Latest available location: **${locationInfo.currentLocation.label}**.`);
    } else {
        lines.push("Latest available location: **Not available yet**.");
    }

    if (locationInfo.origin || locationInfo.destination) {
        lines.push(`Route: **${locationInfo.origin || "Unknown pickup"}** → **${locationInfo.destination || "Unknown destination"}**.`);
    }

    lines.push(describeLifecycleProgress(statusInfo));

    if (statusInfo.latestEvent) {
        const eventTime = formatDateTime(statusInfo.latestEvent.timestamp);
        const eventPlace = statusInfo.latestEvent.location ? ` at ${statusInfo.latestEvent.location}` : "";
        lines.push(`Latest tracking update: **${statusInfo.latestEvent.statusLabel}**${eventPlace}${eventTime ? ` (${eventTime})` : ""}.`);
    } else {
        lines.push("No tracking events have been recorded yet.");
    }

    return {
        reply: lines.join("\n"),
        toolsUsed: ["get_latest_status", "get_current_location"]
    };
};

const buildWhatsHappeningReply = async (shipment) => {
    const [statusInfo, historyInfo] = await Promise.all([
        runApprovedTool("get_latest_status", shipment),
        runApprovedTool("get_tracking_history", shipment)
    ]);
    const lines = [
        `Here is the latest update for **${statusInfo.trackingNumber}** (status: **${statusInfo.statusLabel}**):`,
        describeLifecycleProgress(statusInfo)
    ];

    if (historyInfo.isDelayed) {
        lines.push("Our tracking data currently indicates this shipment is **delayed** relative to its original schedule. No specific delay reason is available to share.");
    }

    if (!historyInfo.totalEvents) {
        lines.push("No tracking events have been recorded yet. Please check back once your shipment moves further.");
    } else {
        const recent = historyInfo.events.slice(0, 5);
        lines.push(`Recent tracking events (${historyInfo.totalEvents} recorded):`);
        for (const event of recent) {
            const when = formatDateTime(event.timestamp) || "Time unavailable";
            const where = event.location ? ` — ${event.location}` : "";
            lines.push(`• **${event.statusLabel}**${where} (${when})`);
        }
    }

    return {
        reply: lines.join("\n"),
        toolsUsed: ["get_latest_status", "get_tracking_history"]
    };
};

const buildWhenDeliveredReply = async (shipment) => {
    const etaInfo = await runApprovedTool("get_eta", shipment);
    const lines = [];

    if (etaInfo.status === "DELIVERED") {
        lines.push(
            etaInfo.deliveredAt
                ? `Your shipment **${etaInfo.trackingNumber}** has already been **Delivered** on **${formatDateTime(etaInfo.deliveredAt)}**.`
                : `Your shipment **${etaInfo.trackingNumber}** has already been **Delivered**.`
        );
        return { reply: lines.join("\n"), toolsUsed: ["get_eta"] };
    }

    if (etaInfo.status === "CANCELLED") {
        lines.push(`Your shipment **${etaInfo.trackingNumber}** is **Cancelled**, so there is no upcoming delivery estimate.`);
        return { reply: lines.join("\n"), toolsUsed: ["get_eta"] };
    }

    if (!etaInfo.etaAvailable) {
        lines.push(`An estimated delivery date for **${etaInfo.trackingNumber}** is currently **unavailable**.`);
        lines.push("Please check back later as tracking updates are recorded. Note that once available, an ETA is an estimate and not a guaranteed delivery time.");
        return { reply: lines.join("\n"), toolsUsed: ["get_eta"] };
    }

    const formattedEta = formatDate(etaInfo.estimatedDelivery);
    lines.push(`The estimated delivery date for **${etaInfo.trackingNumber}** is **${formattedEta}**.`);

    if (etaInfo.isDelayed) {
        lines.push("Please note: this shipment is currently flagged as **delayed** compared with its original estimate.");
    }

    lines.push(etaInfo.disclaimer);
    return { reply: lines.join("\n"), toolsUsed: ["get_eta"] };
};

const runFallbackAgent = async ({ command, question, shipment }) => {
    if (command === "WHERE_IS_MY_ORDER") {
        return buildWhereIsMyOrderReply(shipment);
    }
    if (command === "WHATS_HAPPENING") {
        return buildWhatsHappeningReply(shipment);
    }
    if (command === "WHEN_DELIVERED") {
        return buildWhenDeliveredReply(shipment);
    }

    const text = String(question || "").trim().toLowerCase();

    if (/\b(delivered|delivery complete|has it arrived|did it arrive|received)\b/.test(text)) {
        const statusInfo = await runApprovedTool("get_latest_status", shipment);
        const reply = statusInfo.isDelivered
            ? (statusInfo.deliveredAt
                ? `Yes! Your shipment **${statusInfo.trackingNumber}** was delivered on **${formatDateTime(statusInfo.deliveredAt)}**.`
                : `Yes! Your shipment **${statusInfo.trackingNumber}** is marked as **Delivered**.`)
            : `Not yet. Your shipment **${statusInfo.trackingNumber}** is currently **${statusInfo.statusLabel}**. ${describeLifecycleProgress(statusInfo)}`;
        return { reply, toolsUsed: ["get_latest_status"] };
    }

    if (/\b(picked up|pickup completed|has .* picked)\b/.test(text)) {
        const statusInfo = await runApprovedTool("get_latest_status", shipment);
        const reply = statusInfo.isPickedUp
            ? `Yes, your shipment **${statusInfo.trackingNumber}** has been picked up. Its current status is **${statusInfo.statusLabel}**.`
            : statusInfo.isCancelled
                ? `Your shipment **${statusInfo.trackingNumber}** is **Cancelled**.`
                : `Not yet. Your shipment **${statusInfo.trackingNumber}** is currently **${statusInfo.statusLabel}** and awaiting pickup.`;
        return { reply, toolsUsed: ["get_latest_status"] };
    }

    if (/\b(destination|going to|delivering to|shipped to|drop.?off)\b/.test(text)) {
        const details = await runApprovedTool("get_shipment_details", shipment);
        return {
            reply: details.destination
                ? `The delivery destination for **${details.trackingNumber}** is **${details.destination}** (from **${details.origin || "unknown origin"}**).`
                : `A delivery destination is not currently available for **${details.trackingNumber}**.`,
            toolsUsed: ["get_shipment_details"]
        };
    }

    if (/\b(origin|pickup location|shipped from|sent from|starting point)\b/.test(text)) {
        const details = await runApprovedTool("get_shipment_details", shipment);
        return {
            reply: details.origin
                ? `The pickup location for **${details.trackingNumber}** is **${details.origin}**.`
                : `A pickup location is not currently available for **${details.trackingNumber}**.`,
            toolsUsed: ["get_shipment_details"]
        };
    }

    if (/\b(when|eta|estimated|how long|arrival|arrive|delivery date|delivery time)\b/.test(text)) {
        return buildWhenDeliveredReply(shipment);
    }

    if (/\b(where|location|current city|currently|track my order|find my order)\b/.test(text)) {
        return buildWhereIsMyOrderReply(shipment);
    }

    if (/\b(happen|happening|update|latest|history|events|progress|delay|delayed|status)\b/.test(text)) {
        return buildWhatsHappeningReply(shipment);
    }

    if (/\b(package|weight|item|parcel|heavy|type)\b/.test(text)) {
        const details = await runApprovedTool("get_shipment_details", shipment);
        const weightPart = details.weight !== null ? `${details.weight} kg` : "not recorded";
        return {
            reply: `Shipment **${details.trackingNumber}** package details: Type **${details.packageType || "General"}**, weight **${weightPart}**.`,
            toolsUsed: ["get_shipment_details"]
        };
    }

    const [details, locationInfo] = await Promise.all([
        runApprovedTool("get_shipment_details", shipment),
        runApprovedTool("get_current_location", shipment)
    ]);
    return {
        reply: [
            `I can help with verified details for **${details.trackingNumber}** (status: **${details.statusLabel}**, location: **${locationInfo.locationAvailable ? locationInfo.currentLocation.label : "Not available yet"}**).`,
            "Try one of the quick buttons or ask things like:",
            "• \"Has my shipment been picked up?\"",
            "• \"What is my destination?\"",
            "• \"What was the latest tracking update?\"",
            "• \"Has my shipment been delivered?\""
        ].join("\n"),
        toolsUsed: ["get_shipment_details", "get_current_location"]
    };
};

const COMMAND_PROMPTS = Object.freeze({
    WHERE_IS_MY_ORDER: "Where is my order?",
    WHATS_HAPPENING: "What's happening with my shipment?",
    WHEN_DELIVERED: "When will it be delivered?"
});

const answerQuestion = async ({ shipment, question, command, history = [] }) => {
    const resolvedQuestion = COMMAND_PROMPTS[command] || String(question || "").trim();
    const config = getProviderConfig();

    if (config.mode === "llm") {
        try {
            const result = config.provider === "openai"
                ? await runOpenAiAgent({ config, question: resolvedQuestion, history, shipment })
                : await runGeminiAgent({ config, question: resolvedQuestion, history, shipment });
            return {
                reply: result.reply,
                toolsUsed: result.toolsUsed,
                mode: "llm",
                provider: config.provider,
                providerNotice: null
            };
        } catch (error) {
            console.warn(`[ShipTrack AI Assistant] ${config.provider} unavailable; falling back to backend tool response: ${error.message}`);
            const fallback = await runFallbackAgent({ command, question: resolvedQuestion, shipment });
            return {
                ...fallback,
                mode: "fallback",
                provider: "backend-rules",
                providerNotice: "AI provider is currently unavailable. Showing verified shipment data from our backend."
            };
        }
    }

    const fallback = await runFallbackAgent({ command, question: resolvedQuestion, shipment });
    return {
        ...fallback,
        mode: "fallback",
        provider: "backend-rules",
        providerNotice: null
    };
};

module.exports = {
    COMMAND_PROMPTS,
    getAssistantStatus,
    answerQuestion
};
