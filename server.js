require("dotenv").config();
const express = require("express");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const TelegramBot = require("node-telegram-bot-api");

const app = express();
app.use(express.json({ limit: "200kb" }));


const PORT = Number(process.env.PORT || 3000);
const TOKEN = process.env.BOT_TOKEN;
const ADMIN_CHAT_ID = process.env.ADMIN_CHAT_ID;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
const WEBAPP_URL = process.env.WEBAPP_URL;
const REQUIRE_INIT = String(process.env.REQUIRE_TELEGRAM_INIT_DATA).toLowerCase() === "true";
const PRODUCTS_FILE = path.join(__dirname, "products.json");

let bot = null;
if (TOKEN && TOKEN !== "PASTE_YOUR_BOTFATHER_TOKEN_HERE") {
  bot = new TelegramBot(TOKEN, { polling: true });
  bot.onText(/\/start/, async (msg) => {
    const chatId = msg.chat.id;
    const opts = WEBAPP_URL && WEBAPP_URL.startsWith("https://")
      ? { reply_markup: { keyboard: [[{ text: "Открыть DLRT SHOP", web_app: { url: WEBAPP_URL } }]], resize_keyboard: true } }
      : {};
    await bot.sendMessage(chatId, "Добро пожаловать в DLRT SHOP! Открой каталог кнопкой ниже.", opts);
  });
  bot.onText(/\/id/, (msg) => {
    bot.sendMessage(msg.chat.id, `Твой Telegram ID: ${msg.chat.id}`);
  });
  bot.on("polling_error", (err) => console.error("Telegram polling:", err.message));
} else {
  console.warn("BOT_TOKEN is not configured. Website preview will work; Telegram bot will not start.");
}

function readProducts() {
  return JSON.parse(fs.readFileSync(PRODUCTS_FILE, "utf8"));
}
function verifyTelegramInitData(initData) {
  if (!TOKEN || !initData) return false;
  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  if (!hash) return false;
  params.delete("hash");
  const dataCheckString = [...params.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");
  const secretKey = crypto.createHmac("sha256", "WebAppData").update(TOKEN).digest();
  const calculated = crypto.createHmac("sha256", secretKey).update(dataCheckString).digest("hex");
  try {
    return crypto.timingSafeEqual(Buffer.from(calculated, "hex"), Buffer.from(hash, "hex"));
  } catch {
    return false;
  }
}
function requireTelegram(req, res, next) {
  if (!REQUIRE_INIT) return next();
  const initData = req.get("X-Telegram-Init-Data");
  if (!verifyTelegramInitData(initData)) {
    return res.status(401).json({ error: "Откройте магазин через Telegram." });
  }
  next();
}
app.get("/api/products", (req, res) => {
  try {
    res.json(readProducts().filter(p => p.available !== false));
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Не удалось загрузить каталог." });
  }
});
app.post("/api/orders", requireTelegram, async (req, res) => {
  const { customerName, phone, comment, items } = req.body || {};
  if (!customerName || !phone || !Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: "Заполните имя, телефон и добавьте товары в корзину." });
  }
  if (String(customerName).length > 100 || String(phone).length > 40 || String(comment || "").length > 1000) {
    return res.status(400).json({ error: "Проверьте длину введённых данных." });
  }
  const products = readProducts();
  const normalized = [];
  for (const item of items) {
    const product = products.find(p => p.id === item.id && p.available !== false);
    const quantity = Math.max(0, Math.min(99, Math.floor(Number(item.quantity))));
    if (!product || !quantity) return res.status(400).json({ error: "Один из товаров недоступен. Обновите каталог." });
    normalized.push({ product, quantity });
  }
  const total = normalized.reduce((sum, x) => sum + x.product.price * x.quantity, 0);
  const orderNo = `DLRT-${Date.now().toString().slice(-8)}`;
  const lines = normalized.map(({ product, quantity }) =>
    `• ${product.name} × ${quantity} — ${(product.price * quantity).toLocaleString("ru-RU")} ₽`
  );
  const message = [
    `🛍 НОВЫЙ ЗАКАЗ ${orderNo}`,
    "",
    ...lines,
    "",
    `Итого: ${total.toLocaleString("ru-RU")} ₽`,
    "",
    `👤 Покупатель: ${customerName}`,
    `📞 Телефон: ${phone}`,
    comment ? `💬 Комментарий: ${comment}` : "",
    "",
    "Свяжись с покупателем для подтверждения заказа."
  ].filter(Boolean).join("\n");

  if (!bot || !ADMIN_CHAT_ID) {
    console.log("ORDER (configure BOT_TOKEN and ADMIN_CHAT_ID to receive in Telegram):\n" + message);
    return res.status(503).json({ error: "Приём заявок пока не настроен. Администратору нужно добавить настройки Telegram." });
  }
  try {
    await bot.sendMessage(ADMIN_CHAT_ID, message);
    res.json({ ok: true, orderNo });
  } catch (e) {
    console.error("Order delivery failed:", e.message);
    res.status(500).json({ error: "Не удалось отправить заказ. Попробуйте позже." });
  }
});

function requireAdmin(req, res, next) {
  const supplied = req.get("X-Admin-Password") || "";
  if (!ADMIN_PASSWORD || ADMIN_PASSWORD.length < 12) {
    return res.status(503).json({ error: "Админ-пароль не настроен. Укажи ADMIN_PASSWORD (не менее 12 символов)." });
  }
  const a = Buffer.from(supplied);
  const b = Buffer.from(ADMIN_PASSWORD);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return res.status(401).json({ error: "Неверный пароль администратора." });
  }
  next();
}
app.post("/api/admin/login", (req, res) => {
  const supplied = String(req.body?.password || "");
  if (!ADMIN_PASSWORD || ADMIN_PASSWORD.length < 12) {
    return res.status(503).json({ error: "Сначала настрой ADMIN_PASSWORD в переменных окружения." });
  }
  const a = Buffer.from(supplied), b = Buffer.from(ADMIN_PASSWORD);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return res.status(401).json({ error: "Неверный пароль." });
  }
  res.json({ ok: true });
});
app.get("/api/admin/products", requireAdmin, (req, res) => res.json(readProducts()));
app.post("/api/admin/products", requireAdmin, (req, res) => {
  const { id, name, category, price, description, image, available } = req.body || {};
  if (!name || !category || !Number.isFinite(Number(price)) || Number(price) < 0 || !image) {
    return res.status(400).json({ error: "Заполни название, категорию, цену и ссылку на фото." });
  }
  if (!/^https:\/\/.+/i.test(String(image))) return res.status(400).json({ error: "Ссылка на фото должна начинаться с https://." });
  const list = readProducts();
  const productId = id || `p${Date.now()}`;
  const existing = list.findIndex(p => p.id === productId);
  const item = { id: productId, name: String(name).slice(0,120), category: String(category).slice(0,80),
    price: Number(price), description: String(description || "").slice(0,500),
    image: String(image), available: available !== false };
  if (existing >= 0) list[existing] = item; else list.push(item);
  fs.writeFileSync(PRODUCTS_FILE, JSON.stringify(list, null, 2), "utf8");
  res.json({ ok: true, product: item });
});
app.delete("/api/admin/products/:id", requireAdmin, (req, res) => {
  const list = readProducts();
  const next = list.filter(p => p.id !== req.params.id);
  if (next.length === list.length) return res.status(404).json({ error: "Товар не найден." });
  fs.writeFileSync(PRODUCTS_FILE, JSON.stringify(next, null, 2), "utf8");
  res.json({ ok: true });
});

app.get("/", (_, res) => res.sendFile(path.join(__dirname, "index.html")));
app.get("/admin.html", (_, res) => res.sendFile(path.join(__dirname, "admin.html")));
app.get("/health", (_, res) => res.json({ ok: true, shop: "DLRT SHOP" }));
app.get("*", (_, res) => res.sendFile(path.join(__dirname, "public", "index.html")));

app.listen(PORT, () => console.log(`DLRT SHOP listening on port ${PORT}`));
