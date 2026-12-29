const express = require("express");
const { rateLimit } = require("express-rate-limit");
const authMiddleware = require("../middleware/authMiddleware");
const { requireRole } = require("../middleware/requireRole");
const {
    getStatus,
    verifyShipment,
    chatWithAssistant
} = require("../controllers/assistantController");

const router = express.Router();

const assistantLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 60,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    message: {
        success: false,
        message: "Too many assistant requests. Please wait a moment and try again."
    }
});

router.use(authMiddleware, requireRole("customer"), assistantLimiter);

router.get("/status", getStatus);
router.post("/verify", verifyShipment);
router.post("/chat", chatWithAssistant);

module.exports = router;
