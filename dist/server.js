"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
require("dotenv/config");
const express_1 = __importDefault(require("express"));
const cors_1 = __importDefault(require("cors"));
const mongoose_1 = __importDefault(require("mongoose"));
const whatsapp_web_js_1 = require("whatsapp-web.js");
const qrcode_1 = __importDefault(require("qrcode"));
const app = (0, express_1.default)();
const PORT = process.env.PORT || 3001;
// Middleware
app.use((0, cors_1.default)());
app.use(express_1.default.json());
// MongoDB connection
const MONGODB_URI = process.env.MONGODB_URI;
if (MONGODB_URI) {
    mongoose_1.default.connect(MONGODB_URI)
        .then(() => console.log('Connected to MongoDB'))
        .catch(err => console.error('MongoDB connection error:', err));
}
else {
    console.warn('MONGODB_URI not provided. MongoDB connection skipped.');
}
// WhatsApp Session Schema
const SessionSchema = new mongoose_1.default.Schema({
    sessionId: { type: String, required: true, unique: true },
    session: { type: String, required: true },
    updatedAt: { type: Date, default: Date.now },
});
const Session = mongoose_1.default.models.WhatsAppSession || mongoose_1.default.model('WhatsAppSession', SessionSchema);
let client = null;
let state = { status: 'disconnected' };
// Load session from MongoDB
async function loadSession() {
    try {
        const sessionDoc = await Session.findOne({ sessionId: 'wedding-platform' });
        if (sessionDoc && sessionDoc.session) {
            return JSON.parse(sessionDoc.session);
        }
    }
    catch (error) {
        console.error('Error loading session:', error);
    }
    return null;
}
// Save session to MongoDB
async function saveSession(session) {
    try {
        await Session.findOneAndUpdate({ sessionId: 'wedding-platform' }, { session: JSON.stringify(session), updatedAt: new Date() }, { upsert: true });
        console.log('Session saved to MongoDB');
    }
    catch (error) {
        console.error('Error saving session:', error);
    }
}
// Delete session from MongoDB
async function deleteSession() {
    try {
        await Session.deleteOne({ sessionId: 'wedding-platform' });
        console.log('Session deleted from MongoDB');
    }
    catch (error) {
        console.error('Error deleting session:', error);
    }
}
// Initialize WhatsApp client
async function initializeClient() {
    if (client && state.status === 'ready') {
        return state;
    }
    // Destroy existing client
    if (client) {
        try {
            await client.destroy();
        }
        catch (e) {
            // Ignore
        }
    }
    state = { status: 'connecting' };
    try {
        const existingSession = await loadSession();
        client = new whatsapp_web_js_1.Client({
            session: existingSession || undefined,
            puppeteer: {
                headless: true,
                args: [
                    '--no-sandbox',
                    '--disable-setuid-sandbox',
                    '--disable-dev-shm-usage',
                    '--disable-accelerated-2d-canvas',
                    '--no-first-run',
                    '--no-zygote',
                    '--disable-gpu',
                ],
            },
        });
        // QR Code event
        client.on('qr', async (qr) => {
            console.log('QR Code received');
            try {
                const qrDataUrl = await qrcode_1.default.toDataURL(qr);
                state = { status: 'qr_ready', qrCode: qrDataUrl };
            }
            catch (err) {
                console.error('Error generating QR:', err);
            }
        });
        // Authenticated event
        client.on('authenticated', async (session) => {
            console.log('WhatsApp authenticated');
            state = { status: 'authenticated' };
            if (session) {
                await saveSession(session);
            }
        });
        // Ready event
        client.on('ready', () => {
            console.log('WhatsApp ready');
            const info = client?.info;
            state = {
                status: 'ready',
                sessionInfo: {
                    pushname: info?.pushname,
                    wid: info?.wid?.user,
                },
            };
        });
        // Auth failure
        client.on('auth_failure', (msg) => {
            console.error('Auth failure:', msg);
            state = { status: 'error', error: 'Authentication failed: ' + msg };
        });
        // Disconnected
        client.on('disconnected', (reason) => {
            console.log('Disconnected:', reason);
            state = { status: 'disconnected' };
            client = null;
        });
        await client.initialize();
        return state;
    }
    catch (error) {
        console.error('Error initializing:', error);
        state = { status: 'error', error: error.message };
        return state;
    }
}
// Format phone number for WhatsApp
function formatPhoneNumber(phone) {
    let cleaned = phone.replace(/\D/g, '');
    if (cleaned.startsWith('0')) {
        cleaned = '972' + cleaned.substring(1);
    }
    else if (!cleaned.startsWith('972')) {
        cleaned = '972' + cleaned;
    }
    return cleaned;
}
// Routes
// Health check / Ping (for warmup)
app.get('/ping', (req, res) => {
    res.json({
        status: 'ok',
        whatsappStatus: state.status,
        timestamp: new Date().toISOString()
    });
});
// Get status
app.get('/status', (req, res) => {
    res.json(state);
});
// Initialize WhatsApp
app.post('/initialize', async (req, res) => {
    try {
        const result = await initializeClient();
        res.json(result);
    }
    catch (error) {
        res.status(500).json({ error: error.message });
    }
});
// Disconnect
app.post('/disconnect', async (req, res) => {
    try {
        if (client) {
            await client.logout();
            await client.destroy();
            client = null;
        }
        await deleteSession();
        state = { status: 'disconnected' };
        res.json({ success: true });
    }
    catch (error) {
        res.status(500).json({ error: error.message });
    }
});
// Send single message
app.post('/send', async (req, res) => {
    try {
        if (!client || state.status !== 'ready') {
            return res.status(400).json({ error: 'WhatsApp not connected' });
        }
        const { phone, message } = req.body;
        const formattedNumber = formatPhoneNumber(phone);
        const chatId = `${formattedNumber}@c.us`;
        const isRegistered = await client.isRegisteredUser(chatId);
        if (!isRegistered) {
            return res.status(400).json({ error: `Number ${phone} not on WhatsApp` });
        }
        const result = await client.sendMessage(chatId, message);
        res.json({ success: true, messageId: result.id.id });
    }
    catch (error) {
        res.status(500).json({ error: error.message });
    }
});
// Send bulk messages
app.post('/send-bulk', async (req, res) => {
    try {
        if (!client || state.status !== 'ready') {
            return res.status(400).json({ error: 'WhatsApp not connected' });
        }
        const { messages, delayMs = 5000 } = req.body;
        const results = [];
        let successful = 0;
        let failed = 0;
        for (let i = 0; i < messages.length; i++) {
            const { phone, message, guestId, guestName } = messages[i];
            try {
                const formattedNumber = formatPhoneNumber(phone);
                const chatId = `${formattedNumber}@c.us`;
                const isRegistered = await client.isRegisteredUser(chatId);
                if (!isRegistered) {
                    failed++;
                    results.push({ guestId, guestName, success: false, error: 'Not on WhatsApp' });
                    continue;
                }
                const result = await client.sendMessage(chatId, message);
                successful++;
                results.push({ guestId, guestName, success: true, messageId: result.id.id });
            }
            catch (err) {
                failed++;
                results.push({ guestId, guestName, success: false, error: err.message });
            }
            // Delay between messages
            if (i < messages.length - 1) {
                await new Promise(resolve => setTimeout(resolve, delayMs));
            }
        }
        res.json({
            results,
            summary: { total: messages.length, successful, failed },
        });
    }
    catch (error) {
        res.status(500).json({ error: error.message });
    }
});
// Start server
app.listen(PORT, () => {
    console.log(`WhatsApp server running on port ${PORT}`);
});
