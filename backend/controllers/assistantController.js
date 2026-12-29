const findAuthenticatedUser = require("../utils/authenticatedUser");
const sendControllerError = require("./responseHelpers");
const {
    SUGGESTED_QUESTIONS,
    findCustomerShipment,
    buildShipmentSummary
} = require("../services/assistantTools");
const {
    COMMAND_PROMPTS,
    getAssistantStatus,
    answerQuestion
} = require("../services/assistantAgent");

const getStatus = (_req, res) => res.status(200).json({
    success: true,
    data: getAssistantStatus()
});

const verifyShipment = async (req, res) => {
    const shipmentId = req.body?.shipmentId;

    try {
        const user = await findAuthenticatedUser(req.user.id);
        if (!user) {
            return res.status(401).json({
                success: false,
                message: "Your session is no longer valid. Please log in again."
            });
        }

        const lookup = await findCustomerShipment(user, shipmentId);
        if (lookup.error) {
            return res.status(lookup.status).json({
                success: false,
                message: lookup.message
            });
        }

        const summary = await buildShipmentSummary(lookup.shipment);
        return res.status(200).json({
            success: true,
            data: {
                shipment: summary,
                suggestedQuestions: SUGGESTED_QUESTIONS,
                assistant: getAssistantStatus()
            }
        });
    } catch (error) {
        return sendControllerError(res, error, "Unable to verify shipment right now. Please try again.");
    }
};

const chatWithAssistant = async (req, res) => {
    const { shipmentId, question, command, history } = req.body || {};

    const hasCommand = typeof command === "string" && Object.prototype.hasOwnProperty.call(COMMAND_PROMPTS, command);
    const trimmedQuestion = typeof question === "string" ? question.trim() : "";

    if (!hasCommand && (!trimmedQuestion || trimmedQuestion.length > 500)) {
        return res.status(400).json({
            success: false,
            message: "Please enter a question (up to 500 characters) or select a suggested question."
        });
    }

    try {
        const user = await findAuthenticatedUser(req.user.id);
        if (!user) {
            return res.status(401).json({
                success: false,
                message: "Your session is no longer valid. Please log in again."
            });
        }

        // Always re-verify ownership on every chat request.
        const lookup = await findCustomerShipment(user, shipmentId);
        if (lookup.error) {
            return res.status(lookup.status).json({
                success: false,
                message: lookup.message
            });
        }

        const safeHistory = Array.isArray(history)
            ? history
                .filter((item) => item && (item.role === "user" || item.role === "assistant") && typeof item.content === "string")
                .slice(-8)
            : [];

        const result = await answerQuestion({
            shipment: lookup.shipment,
            question: trimmedQuestion,
            command: hasCommand ? command : undefined,
            history: safeHistory
        });
        const updatedSummary = await buildShipmentSummary(lookup.shipment);

        return res.status(200).json({
            success: true,
            data: {
                ...result,
                question: hasCommand ? COMMAND_PROMPTS[command] : trimmedQuestion,
                shipment: updatedSummary,
                suggestedQuestions: SUGGESTED_QUESTIONS
            }
        });
    } catch (error) {
        return sendControllerError(res, error, "ShipTrack AI Assistant could not process your request. Please try again.");
    }
};

module.exports = {
    getStatus,
    verifyShipment,
    chatWithAssistant
};
