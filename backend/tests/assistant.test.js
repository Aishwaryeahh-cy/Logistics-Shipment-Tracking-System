const { spawn } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const { once } = require("node:events");
const path = require("node:path");
const request = require("supertest");

jest.setTimeout(120000);

const testJwtSecret = randomBytes(32).toString("hex");
let testServer;
let baseUrl;

const startTestServer = () => new Promise((resolve, reject) => {
    // Keep the native MongoDB connection outside Jest's VM sandbox (matches api.test.js).
    const child = spawn(
        process.execPath,
        [path.join(__dirname, "memoryApiServer.js")],
        {
            env: {
                PATH: process.env.PATH,
                SystemRoot: process.env.SystemRoot,
                JWT_SECRET: testJwtSecret
            },
            stdio: ["ignore", "pipe", "pipe"]
        }
    );

    let output = "";
    let errors = "";
    const timeout = setTimeout(() => {
        child.kill();
        reject(new Error(`Test API server timed out: ${errors}`));
    }, 90000);

    child.stdout.on("data", (chunk) => {
        output += chunk.toString();
        const match = output.match(/TEST_SERVER_PORT=(\d+)/);
        if (match) {
            clearTimeout(timeout);
            resolve({ child, url: `http://127.0.0.1:${match[1]}` });
        }
    });

    child.stderr.on("data", (chunk) => { errors += chunk.toString(); });
    child.once("error", (error) => { clearTimeout(timeout); reject(error); });
    child.once("exit", (code) => {
        if (!baseUrl) {
            clearTimeout(timeout);
            reject(new Error(`Test API server exited (${code}): ${errors}`));
        }
    });
});

let customerAToken;
let customerAUserId;
let customerBToken;
let driverToken;
let opsToken;
let shipmentA;
let shipmentNoEta;
let shipmentDelivered;

beforeAll(async () => {
    testServer = await startTestServer();
    baseUrl = testServer.url;

    const regA = await request(baseUrl).post("/api/auth/register").send({
        name: "Customer A",
        email: `cust-a-${Date.now()}@example.test`,
        password: "Password123"
    }).expect(201);
    customerAToken = regA.body.data.token;
    customerAUserId = regA.body.data.user.id;

    const regB = await request(baseUrl).post("/api/auth/register").send({
        name: "Customer B",
        email: `cust-b-${Date.now()}@example.test`,
        password: "Password123"
    }).expect(201);
    customerBToken = regB.body.data.token;

    const drvRes = await request(baseUrl).post("/_test/driver").send({ suffix: "ast1" }).expect(201);
    driverToken = drvRes.body.data.token;

    const opsRes = await request(baseUrl).post("/_test/operations").expect(201);
    opsToken = opsRes.body.data.token;

    const futureEta = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString();
    const shipARes = await request(baseUrl).post("/_test/shipments").send({
        suffix: "ASTA100",
        userId: customerAUserId,
        origin: "Bengaluru",
        destination: "Hyderabad",
        currentLocation: { city: "Kurnool", state: "Andhra Pradesh", coordinates: { lat: 15.8281, lng: 78.0373 } },
        estimatedDelivery: futureEta,
        originalEstimatedDelivery: futureEta,
        delayReason: "INTERNAL-ONLY-REASON"
    }).expect(201);
    shipmentA = shipARes.body.data;

    await request(baseUrl).post("/_test/events").send({
        trackingNumber: shipmentA.trackingNumber,
        status: "PICKED_UP",
        location: { city: "Bengaluru", state: "Karnataka" }
    }).expect(201);
    await request(baseUrl).post("/_test/events").send({
        trackingNumber: shipmentA.trackingNumber,
        status: "IN_TRANSIT",
        location: { city: "Kurnool", state: "Andhra Pradesh" }
    }).expect(201);

    const noEtaRes = await request(baseUrl).post("/_test/shipments").send({
        suffix: "ASTNOETA",
        userId: customerAUserId,
        origin: "Pune",
        destination: "Mumbai",
        currentLocation: {}
    }).expect(201);
    shipmentNoEta = noEtaRes.body.data;
    await request(baseUrl)
        .put(`/api/shipments/${shipmentNoEta.trackingNumber}`)
        .set("Authorization", `Bearer ${opsToken}`)
        .send({ status: "ORDER_CREATED" })
        .expect(200);

    const delRes = await request(baseUrl).post("/_test/shipments").send({
        suffix: "ASTDEL1",
        userId: customerAUserId,
        origin: "Chennai",
        destination: "Bengaluru",
        currentLocation: { city: "Bengaluru", state: "Karnataka" }
    }).expect(201);
    shipmentDelivered = delRes.body.data;
    await request(baseUrl)
        .put(`/api/shipments/${shipmentDelivered.trackingNumber}`)
        .set("Authorization", `Bearer ${opsToken}`)
        .send({ status: "DELIVERED" })
        .expect(200);
});

afterAll(async () => {
    if (testServer?.child.exitCode === null) {
        testServer.child.kill();
        await once(testServer.child, "exit");
    }
});

describe("ShipTrack AI Assistant API", () => {
    it("requires customer JWT authentication on assistant routes", async () => {
        await request(baseUrl).get("/api/assistant/status").expect(401);
        await request(baseUrl).post("/api/assistant/verify").send({ shipmentId: shipmentA.trackingNumber }).expect(401);
        await request(baseUrl).post("/api/assistant/chat").send({ shipmentId: shipmentA.trackingNumber, command: "WHERE_IS_MY_ORDER" }).expect(401);

        await request(baseUrl)
            .post("/api/assistant/verify")
            .set("Authorization", `Bearer ${driverToken}`)
            .send({ shipmentId: shipmentA.trackingNumber })
            .expect(403);

        await request(baseUrl)
            .post("/api/assistant/verify")
            .set("Authorization", `Bearer ${opsToken}`)
            .send({ shipmentId: shipmentA.trackingNumber })
            .expect(403);
    });

    it("reports honest fallback mode when no LLM key is configured", async () => {
        const res = await request(baseUrl)
            .get("/api/assistant/status")
            .set("Authorization", `Bearer ${customerAToken}`)
            .expect(200);

        expect(res.body.data).toEqual({
            mode: "fallback",
            provider: "backend-rules",
            llmConfigured: false
        });
    });

    it("rejects invalid and missing shipment identifiers safely", async () => {
        await request(baseUrl)
            .post("/api/assistant/verify")
            .set("Authorization", `Bearer ${customerAToken}`)
            .send({ shipmentId: "   " })
            .expect(400);

        await request(baseUrl)
            .post("/api/assistant/verify")
            .set("Authorization", `Bearer ${customerAToken}`)
            .send({ shipmentId: "bad id!!" })
            .expect(400);

        await request(baseUrl)
            .post("/api/assistant/verify")
            .set("Authorization", `Bearer ${customerAToken}`)
            .send({ shipmentId: "LTS-DOES-NOT-EXIST" })
            .expect(404);
    });

    it("denies access when another customer enters someone else's shipment ID", async () => {
        const verifyRes = await request(baseUrl)
            .post("/api/assistant/verify")
            .set("Authorization", `Bearer ${customerBToken}`)
            .send({ shipmentId: shipmentA.trackingNumber })
            .expect(403);

        expect(verifyRes.body.data).toBeUndefined();
        expect(verifyRes.body.message).toMatch(/access denied/i);

        const chatRes = await request(baseUrl)
            .post("/api/assistant/chat")
            .set("Authorization", `Bearer ${customerBToken}`)
            .send({ shipmentId: shipmentA.trackingNumber, command: "WHERE_IS_MY_ORDER" })
            .expect(403);

        expect(chatRes.body.data).toBeUndefined();
    });

    it("verifies an owned shipment and returns exactly 3 suggested questions without internal fields", async () => {
        const res = await request(baseUrl)
            .post("/api/assistant/verify")
            .set("Authorization", `Bearer ${customerAToken}`)
            .send({ shipmentId: shipmentA.trackingNumber.toLowerCase() })
            .expect(200);

        const { shipment, suggestedQuestions } = res.body.data;
        expect(shipment.trackingNumber).toBe(shipmentA.trackingNumber);
        expect(shipment.shipmentId).toBe(shipmentA.trackingId);
        expect(shipment.origin).toBe("Bengaluru");
        expect(shipment.destination).toBe("Hyderabad");
        expect(shipment.currentLocation.label).toBe("Kurnool, Andhra Pradesh");
        expect(shipment.delayReason).toBeUndefined();
        expect(suggestedQuestions.map((q) => q.label)).toEqual([
            "Where is my order?",
            "What's happening with my shipment?",
            "When will it be delivered?"
        ]);
    });

    it("answers all three automated commands using real MongoDB data", async () => {
        const whereRes = await request(baseUrl)
            .post("/api/assistant/chat")
            .set("Authorization", `Bearer ${customerAToken}`)
            .send({ shipmentId: shipmentA.trackingNumber, command: "WHERE_IS_MY_ORDER" })
            .expect(200);
        expect(whereRes.body.data.reply).toContain("Kurnool, Andhra Pradesh");
        expect(whereRes.body.data.reply).toContain("In transit");
        expect(whereRes.body.data.toolsUsed).toEqual(expect.arrayContaining(["get_latest_status", "get_current_location"]));
        expect(whereRes.body.data.mode).toBe("fallback");

        const happeningRes = await request(baseUrl)
            .post("/api/assistant/chat")
            .set("Authorization", `Bearer ${customerAToken}`)
            .send({ shipmentId: shipmentA.trackingNumber, command: "WHATS_HAPPENING" })
            .expect(200);
        expect(happeningRes.body.data.reply).toContain("Picked up");
        expect(happeningRes.body.data.reply).toContain("In transit");
        expect(happeningRes.body.data.reply).not.toContain("INTERNAL-ONLY-REASON");

        const etaRes = await request(baseUrl)
            .post("/api/assistant/chat")
            .set("Authorization", `Bearer ${customerAToken}`)
            .send({ shipmentId: shipmentA.trackingNumber, command: "WHEN_DELIVERED" })
            .expect(200);
        expect(etaRes.body.data.reply).toMatch(/estimated delivery date/i);
        expect(etaRes.body.data.reply).toMatch(/not guaranteed/i);
    });

    it("handles missing ETA and unavailable location honestly", async () => {
        const etaRes = await request(baseUrl)
            .post("/api/assistant/chat")
            .set("Authorization", `Bearer ${customerAToken}`)
            .send({ shipmentId: shipmentNoEta.trackingNumber, command: "WHEN_DELIVERED" })
            .expect(200);
        expect(etaRes.body.data.reply).toMatch(/unavailable/i);

        const whereRes = await request(baseUrl)
            .post("/api/assistant/chat")
            .set("Authorization", `Bearer ${customerAToken}`)
            .send({ shipmentId: shipmentNoEta.trackingNumber, command: "WHERE_IS_MY_ORDER" })
            .expect(200);
        expect(whereRes.body.data.reply).toMatch(/not available yet/i);
    });

    it("answers follow-up questions accurately for in-transit and delivered shipments", async () => {
        const pickupRes = await request(baseUrl)
            .post("/api/assistant/chat")
            .set("Authorization", `Bearer ${customerAToken}`)
            .send({ shipmentId: shipmentA.trackingNumber, question: "Has my shipment been picked up?" })
            .expect(200);
        expect(pickupRes.body.data.reply).toMatch(/yes.*picked up/i);

        const destRes = await request(baseUrl)
            .post("/api/assistant/chat")
            .set("Authorization", `Bearer ${customerAToken}`)
            .send({ shipmentId: shipmentA.trackingNumber, question: "What is my destination?" })
            .expect(200);
        expect(destRes.body.data.reply).toContain("Hyderabad");

        const deliveredRes = await request(baseUrl)
            .post("/api/assistant/chat")
            .set("Authorization", `Bearer ${customerAToken}`)
            .send({ shipmentId: shipmentDelivered.trackingNumber, question: "Has my shipment been delivered?" })
            .expect(200);
        expect(deliveredRes.body.data.reply).toMatch(/yes.*delivered/i);
    });
});
