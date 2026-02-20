// ============================
// Project 2 (MA Payment Mock) - Frontend-only + localStorage "DB"
// Pages: checkout.html, orders.html, warehouse.html
// ============================

const API = {
  tokenUrl: "https://capstoneproject.proxy.beeceptor.com/oauth/token",
  authorizeUrl: "https://capstoneproject.proxy.beeceptor.com/authorize",
  merchantId: "ksuCapstone",
  secretKey: "P@ymentP@ss!"
};

// ---------- Local "DB" ----------
const DB_KEYS = {
  orders: "p2_orders",
  auths: "p2_authorizations",
  settlements: "p2_settlements",
  settings: "p2_settings" // for ui toggle, etc.
};

function nowIso() {
  return new Date().toISOString();
}

function loadJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function saveJson(key, value) {
  localStorage.setItem(key, JSON.stringify(value));
}

function ensureDb() {
  if (!localStorage.getItem(DB_KEYS.orders)) saveJson(DB_KEYS.orders, []);
  if (!localStorage.getItem(DB_KEYS.auths)) saveJson(DB_KEYS.auths, []);
  if (!localStorage.getItem(DB_KEYS.settlements)) saveJson(DB_KEYS.settlements, []);
  if (!localStorage.getItem(DB_KEYS.settings)) saveJson(DB_KEYS.settings, { warehouseEnabled: false });
}

function getOrders() { return loadJson(DB_KEYS.orders, []); }
function getAuths() { return loadJson(DB_KEYS.auths, []); }
function getSettlements() { return loadJson(DB_KEYS.settlements, []); }
function getSettings() { return loadJson(DB_KEYS.settings, { warehouseEnabled: false }); }

function upsertOrder(order) {
  const orders = getOrders();
  const idx = orders.findIndex(o => o.orderId === order.orderId);
  if (idx >= 0) orders[idx] = { ...orders[idx], ...order };
  else orders.unshift(order);
  saveJson(DB_KEYS.orders, orders);
}

function insertAuth(authRecord) {
  const auths = getAuths();
  auths.unshift(authRecord);
  saveJson(DB_KEYS.auths, auths);
}

function insertSettlement(settleRecord) {
  const settles = getSettlements();
  settles.unshift(settleRecord);
  saveJson(DB_KEYS.settlements, settles);
}

function latestAuthForOrder(orderId) {
  const auths = getAuths().filter(a => a.orderId === orderId);
  return auths.length ? auths[0] : null;
}

function latestSettlementForOrder(orderId) {
  const settles = getSettlements().filter(s => s.orderId === orderId);
  return settles.length ? settles[0] : null;
}

// ---------- Utilities ----------
function randInt(min, max) { // inclusive
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function genOrderId() {
  const stamp = Date.now().toString(36).toUpperCase();
  const r = randInt(1000, 9999);
  return `ORD${r}${stamp}`.slice(0, 12);
}

function money(n) {
  const x = Number(n);
  return isFinite(x) ? x.toFixed(2) : "0.00";
}

function detectCardType(panDigitsOnly) {
  // Regex examples aligned to Milestone 2 doc
  const visa = /^4[0-9]{12}(?:[0-9]{3})?$/;
  const mc = /^(5[1-5][0-9]{14}|2(2[2-9][0-9]{12}|[3-6][0-9]{13}|7[01][0-9]{12}|720[0-9]{12}))$/;
  const amex = /^3[47][0-9]{13}$/;

  if (visa.test(panDigitsOnly)) return "Visa";
  if (mc.test(panDigitsOnly)) return "Mastercard";
  if (amex.test(panDigitsOnly)) return "AmEx";
  return "Unknown";
}

function maskPan(panDigitsOnly) {
  const last4 = panDigitsOnly.slice(-4);
  return `**** **** **** ${last4}`;
}

function onlyDigits(s) {
  return (s || "").replace(/\D/g, "");
}

function isExpired(cardMonth, cardYear) {
  const m = Number(cardMonth);
  const y = Number(cardYear);

  if (!m || !y || m < 1 || m > 12) return true;

  // Expiration valid through last day of exp month
  const expDate = new Date(y, m, 0, 23, 59, 59, 999); // day 0 of next month = last day of month
  return expDate < new Date();
}

function showNotice(el, type, msg) {
  if (!el) return;
  el.className = `notice ${type}`;
  el.textContent = msg;
  el.style.display = "block";
}

function clearNotice(el) {
  if (!el) return;
  el.style.display = "none";
  el.textContent = "";
  el.className = "notice";
}

// ---------- Page Nav / Toggle ----------
function initNav(activePageName) {
  ensureDb();

  // Highlight active tab
  const tabs = document.querySelectorAll(".tab");
  tabs.forEach(t => {
    if (t.dataset.page === activePageName) t.classList.add("active");
  });

  // Warehouse toggle persists in settings (UI toggled requirement)
  const toggle = document.getElementById("warehouseToggle");
  if (toggle) {
    const settings = getSettings();
    toggle.checked = !!settings.warehouseEnabled;
    toggle.addEventListener("change", () => {
      const s = getSettings();
      s.warehouseEnabled = toggle.checked;
      saveJson(DB_KEYS.settings, s);
      // If we're on warehouse page, show/hide content immediately
      const gate = document.getElementById("warehouseGate");
      if (gate) gate.style.display = toggle.checked ? "block" : "none";
    });
  }
}

// ---------- MA Endpoint Calls ----------
async function fetchToken() {
  // Token endpoint expects merchantId & secretKey (per MA PDF)
  const res = await fetch(API.tokenUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      merchantId: API.merchantId,
      secretKey: API.secretKey
    })
  });

  // If server returns non-2xx, treat as failure
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`TOKEN_HTTP_${res.status}${text ? `: ${text}` : ""}`);
  }

  // Response shape may vary; attempt robust extraction
  const data = await res.json().catch(() => ({}));
  const token =
    data.authorizationToken ||
    data.AuthorizationToken ||
    data.access_token ||
    data.token ||
    data.oauthToken ||
    data.oAuthToken ||
    null;

  if (!token || typeof token !== "string") {
    throw new Error("TOKEN_MISSING_FIELD");
  }
  return token;
}

async function authorizePayment(token, payload) {
  // Authorize endpoint: token required in Authorization header (per MA PDF)
  const res = await fetch(API.authorizeUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": token
    },
    body: JSON.stringify(payload)
  });

  if (!res.ok) {
    // 500 must be supported as failure outcome
    if (res.status >= 500) {
      throw new Error(`AUTH_SERVER_${res.status}`);
    }
    const text = await res.text().catch(() => "");
    throw new Error(`AUTH_HTTP_${res.status}${text ? `: ${text}` : ""}`);
  }

  const data = await res.json().catch(() => ({}));
  return data;
}

// Normalize provider responses into internal statuses + reasons aligned to milestone tables
function normalizeAuthResponse(resp) {
  const s = JSON.stringify(resp || {}).toLowerCase();

  // Try common explicit fields first
  const outcome =
    (resp && (resp.outcome || resp.Outcome || resp.status || resp.Status || resp.result || resp.Result)) || "";
  const outcomeLower = String(outcome).toLowerCase();

  // Match against known external response categories
  const isAuthorized = outcomeLower.includes("authorized") || s.includes("authorized") || s.includes("payment authorized");
  const isInsuff = outcomeLower.includes("insufficient") || s.includes("insufficient");
  const isInvalidCard = outcomeLower.includes("invalid card") || s.includes("invalid card") || s.includes("incorrect card");
  const isExpired = outcomeLower.includes("expired") || s.includes("expired");
  const isInvalidCvv = outcomeLower.includes("cvv") && (outcomeLower.includes("invalid") || s.includes("invalid cvv"));

  if (isAuthorized) {
    return { authStatus: "AUTHORIZED", userMessage: "Payment Authorized", declineReason: null, errorType: null };
  }
  if (isInsuff) {
    return { authStatus: "DECLINED", userMessage: "Payment declined. Please use another card.", declineReason: "INSUFFICIENT_FUNDS", errorType: null };
  }
  if (isInvalidCard) {
    return { authStatus: "DECLINED", userMessage: "Invalid card information.", declineReason: "INVALID_CARD", errorType: null };
  }
  if (isExpired) {
    return { authStatus: "DECLINED", userMessage: "Card has expired.", declineReason: "EXPIRED_CARD", errorType: null };
  }
  if (isInvalidCvv) {
    return { authStatus: "DECLINED", userMessage: "Invalid security code", declineReason: "INVALID_CVV", errorType: null };
  }

  // Fallback: unknown but treat as AUTH_FAILED (system)
  return { authStatus: "AUTH_FAILED", userMessage: "System error. Please try again.", declineReason: null, errorType: "SYSTEM_ERROR" };
}

// ---------- Checkout Page ----------
function initCheckoutPage() {
  initNav("checkout");

  const notice = document.getElementById("checkoutNotice");

  const form = document.getElementById("checkoutForm");
  const btnGenOrder = document.getElementById("btnGenOrder");
  const btnGenCard = document.getElementById("btnGenCard");

  const orderIdEl = document.getElementById("orderId");
  const priceEl = document.getElementById("orderPrice");
  const taxEl = document.getElementById("orderTax");
  const shipEl = document.getElementById("orderShip");
  const totalEl = document.getElementById("orderTotal");

  const fNameEl = document.getElementById("firstName");
  const lNameEl = document.getElementById("lastName");
  const addressEl = document.getElementById("address");
  const zipEl = document.getElementById("zip");

  const panEl = document.getElementById("cardNumber");
  const monthEl = document.getElementById("cardMonth");
  const yearEl = document.getElementById("cardYear");
  const cvvEl = document.getElementById("cvv");

  const cardTypeEl = document.getElementById("cardType");
  const maskedEl = document.getElementById("maskedPan");

  // Mask as user types (UI only; never store full PAN)
  panEl.addEventListener("input", () => {
    const digits = onlyDigits(panEl.value);
    const ct = detectCardType(digits);
    cardTypeEl.value = ct;
    maskedEl.value = digits.length >= 4 ? maskPan(digits) : "";
  });

  btnGenOrder.addEventListener("click", () => {
    clearNotice(notice);

    const orderId = genOrderId();

    // Simple, explicit totals (system-generated vars)
    const price = randInt(20, 160) + 0.99;
    const tax = +(price * 0.08).toFixed(2);
    const ship = 5.00;
    const total = +(price + tax + ship).toFixed(2);

    orderIdEl.value = orderId;
    priceEl.value = money(price);
    taxEl.value = money(tax);
    shipEl.value = money(ship);
    totalEl.value = money(total);

    // Create/update order in local DB immediately in CREATED state
    upsertOrder({
      orderId,
      customerName: "",
      orderTotal: total,
      createdAt: nowIso(),
      paymentStatus: "INITIATED",
      orderStatus: "CREATED"
    });

    showNotice(notice, "info", `Generated order ${orderId}. Fill customer + card details, then submit authorization.`);
  });

  btnGenCard.addEventListener("click", () => {
    clearNotice(notice);

    // Use *mock* card numbers only (per MA guidance).
    // We intentionally do NOT guarantee specific outcomes (Beeceptor is weighted).
    const mockCards = [
      // Visa 16
      "4111111111111111",
      // Mastercard 16
      "5555555555554444",
      // AmEx 15
      "378282246310005"
    ];
    const digits = mockCards[randInt(0, mockCards.length - 1)];
    const ct = detectCardType(digits);

    panEl.value = digits; // visible mock
    cardTypeEl.value = ct;
    maskedEl.value = maskPan(digits);

    // Future expiry by default
    const futureYear = new Date().getFullYear() + randInt(1, 4);
    const futureMonth = String(randInt(1, 12)).padStart(2, "0");
    monthEl.value = futureMonth;
    yearEl.value = String(futureYear);

    cvvEl.value = ct === "AmEx" ? String(randInt(1000, 9999)) : String(randInt(100, 999));
    zipEl.value = zipEl.value || "30144";
    addressEl.value = addressEl.value || "1000 Chastain Rd NW, Kennesaw, GA";
    fNameEl.value = fNameEl.value || "TJ";
    lNameEl.value = lNameEl.value || "Stubbs";

    showNotice(notice, "info", `Generated mock ${ct} card details (mock values only).`);
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    clearNotice(notice);

    // Required fields not blank
    const required = [
      { el: orderIdEl, name: "Order ID (generate order details first)" },
      { el: priceEl, name: "Order Price" },
      { el: totalEl, name: "Order Total" },
      { el: fNameEl, name: "First Name" },
      { el: lNameEl, name: "Last Name" },
      { el: addressEl, name: "Address" },
      { el: zipEl, name: "Zip Code" },
      { el: panEl, name: "Card Number" },
      { el: monthEl, name: "Card Month" },
      { el: yearEl, name: "Card Year" },
      { el: cvvEl, name: "CVV" }
    ];

    for (const r of required) {
      if (!String(r.el.value || "").trim()) {
        showNotice(notice, "error", `Validation error: ${r.name} is required.`);
        return;
      }
    }

    // Expired validation
    const expMonth = String(monthEl.value).padStart(2, "0");
    const expYear = String(yearEl.value).trim();
    if (isExpired(expMonth, expYear)) {
      showNotice(notice, "error", "Validation error: Card has expired.");
      return;
    }

    // Card type detection must be Visa/MC/AmEx (not Unknown)
    const panDigits = onlyDigits(panEl.value);
    const cardType = detectCardType(panDigits);
    if (cardType === "Unknown") {
      showNotice(notice, "error", "Validation error: Card type could not be detected (Visa, Mastercard, AmEx only).");
      return;
    }

    // Masking requirement (UI/logs): never store full PAN
    const masked = maskPan(panDigits);
    const last4 = panDigits.slice(-4);

    // Basic CVV rules: AmEx 4 digits, others 3 digits
    const cvvDigits = onlyDigits(cvvEl.value);
    if (cardType === "AmEx" && cvvDigits.length !== 4) {
      showNotice(notice, "error", "Validation error: AmEx CVV must be 4 digits.");
      return;
    }
    if (cardType !== "AmEx" && cvvDigits.length !== 3) {
      showNotice(notice, "error", "Validation error: CVV must be 3 digits.");
      return;
    }

    const orderId = String(orderIdEl.value).trim();
    const requestedAmount = Number(totalEl.value);

    // Set status to pending prior to API calls
    upsertOrder({
      orderId,
      customerName: `${String(fNameEl.value).trim()} ${String(lNameEl.value).trim()}`.trim(),
      orderTotal: requestedAmount,
      createdAt: (getOrders().find(o => o.orderId === orderId)?.createdAt) || nowIso(),
      paymentStatus: "INITIATED",
      orderStatus: "PAYMENT_PENDING",
      cardType,
      maskedCard: masked,
      last4
    });

    showNotice(notice, "info", "Requesting OAuth token...");

    let token;
    try {
      token = await fetchToken();
    } catch (err) {
      // Token failures → AUTH_FAILED with user-friendly message (per milestone 2)
      upsertOrder({ orderId, paymentStatus: "ERROR", orderStatus: "PAYMENT_FAILED" });
      insertAuth({
        orderId,
        transactionAt: nowIso(),
        authToken: null,
        authTokenConcat: null,
        authAmount: requestedAmount,
        authExpiration: null,
        authStatus: "AUTH_FAILED",
        declineReason: null,
        errorType: "TOKEN_ERROR",
        userMessage: "Payment service currently unavailable. Please try again."
      });
      showNotice(notice, "error", "Token failure: Payment service currently unavailable. Please try again.");
      return;
    }

    showNotice(notice, "info", "Submitting authorization request...");

    // Authorize request body aligned to MA PDF sample (mock fields)
    const authorizePayload = {
      OrderId: orderId,
      CardDetails: {
        CardNumber: panDigits,     // mock value
        CardMonth: expMonth,
        CardYear: expYear,
        CCV: cvvDigits
      },
      RequestedAmount: requestedAmount
    };

    try {
      const resp = await authorizePayment(token, authorizePayload);
      const normalized = normalizeAuthResponse(resp);

      // Build auth record (authToken must be stored as OrderId + '_' + returnedToken)
      const authTokenConcat = `${orderId}_${token}`;

      // Authorization expiration: simple demo value (now + 7 days) since provider response shape is unknown
      const authExp = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

      insertAuth({
        orderId,
        transactionAt: nowIso(),
        authToken: token,
        authTokenConcat,
        authAmount: requestedAmount,
        authExpiration: authExp,
        authStatus: normalized.authStatus,
        declineReason: normalized.declineReason,
        errorType: normalized.errorType,
        userMessage: normalized.userMessage,
        rawResponse: resp
      });

      if (normalized.authStatus === "AUTHORIZED") {
        upsertOrder({
          orderId,
          paymentStatus: "AUTHORIZED",
          orderStatus: "PAYMENT_AUTHORIZED",
          authAmount: requestedAmount,
          authExpiration: authExp
        });
        showNotice(notice, "success", "Payment Authorized. Order is eligible for warehouse settlement.");
      } else if (normalized.authStatus === "DECLINED") {
        upsertOrder({ orderId, paymentStatus: "DECLINED", orderStatus: "PAYMENT_FAILED" });
        showNotice(notice, "error", normalized.userMessage);
      } else {
        upsertOrder({ orderId, paymentStatus: "ERROR", orderStatus: "PAYMENT_FAILED" });
        showNotice(notice, "error", normalized.userMessage);
      }
    } catch (err) {
      // 500 error outcome and general failures
      const authTokenConcat = `${orderId}_${token}`;
      insertAuth({
        orderId,
        transactionAt: nowIso(),
        authToken: token,
        authTokenConcat,
        authAmount: requestedAmount,
        authExpiration: null,
        authStatus: "AUTH_FAILED",
        declineReason: null,
        errorType: String(err.message || "SYSTEM_ERROR"),
        userMessage: "System error. Please try again."
      });
      upsertOrder({ orderId, paymentStatus: "ERROR", orderStatus: "PAYMENT_FAILED" });
      showNotice(notice, "error", "Authorization failed (system error). Please try again.");
    }
  });
}

// ---------- Orders Page ----------
function initOrdersPage() {
  initNav("orders");

  const tableBody = document.getElementById("ordersTbody");
  const filterEl = document.getElementById("filter");
  const sortEl = document.getElementById("sortBy");
  const notice = document.getElementById("ordersNotice");
  const btnReset = document.getElementById("btnResetData");

  function render() {
    clearNotice(notice);

    const orders = getOrders();
    if (!orders.length) {
      showNotice(notice, "info", "No orders yet. Go to Checkout and generate an order.");
    }

    const filter = String(filterEl.value || "").trim().toLowerCase();
    let rows = orders.slice();

    if (filter) {
      rows = rows.filter(o => {
        const joined = [
          o.orderId,
          o.customerName,
          o.paymentStatus,
          o.orderStatus,
          o.cardType,
          o.last4
        ].join(" ").toLowerCase();
        return joined.includes(filter);
      });
    }

    const sortBy = sortEl.value;
    rows.sort((a,b) => {
      if (sortBy === "createdAt_desc") return String(b.createdAt).localeCompare(String(a.createdAt));
      if (sortBy === "createdAt_asc") return String(a.createdAt).localeCompare(String(b.createdAt));
      if (sortBy === "total_desc") return Number(b.orderTotal||0) - Number(a.orderTotal||0);
      if (sortBy === "total_asc") return Number(a.orderTotal||0) - Number(b.orderTotal||0);
      if (sortBy === "status") return String(a.paymentStatus||"").localeCompare(String(b.paymentStatus||""));
      return 0;
    });

    tableBody.innerHTML = "";
    for (const o of rows) {
      const auth = latestAuthForOrder(o.orderId);
      const settle = latestSettlementForOrder(o.orderId);

      const payBadge = badgeForPayment(o.paymentStatus);
      const ordBadge = badgeForOrder(o.orderStatus);
      const settleBadge = settle ? badgeForSettlement(settle.settleStatus) : `<span class="badge warn">Not settled</span>`;

      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td class="mono">${escapeHtml(o.orderId || "")}</td>
        <td>${escapeHtml(o.customerName || "")}<div class="small">${escapeHtml(o.address || "")}</div></td>
        <td>$${money(o.orderTotal || 0)}</td>
        <td>${payBadge}<div class="small">${escapeHtml(o.cardType || "")} ${o.last4 ? `•••• ${escapeHtml(o.last4)}` : ""}</div></td>
        <td>${ordBadge}</td>
        <td>
          ${auth ? `<div class="small mono">${escapeHtml(auth.authStatus)}</div>` : `<div class="small">—</div>`}
          ${auth?.declineReason ? `<div class="small">${escapeHtml(auth.declineReason)}</div>` : ""}
          ${auth?.errorType ? `<div class="small">${escapeHtml(auth.errorType)}</div>` : ""}
        </td>
        <td>
          ${settle ? `${settleBadge}<div class="small mono">${escapeHtml(settle.settlementId)}</div>` : settleBadge}
          ${settle?.reason ? `<div class="small">${escapeHtml(settle.reason)}</div>` : ""}
        </td>
        <td class="small">${escapeHtml(o.createdAt ? new Date(o.createdAt).toLocaleString() : "")}</td>
      `;
      tableBody.appendChild(tr);
    }
  }

  filterEl.addEventListener("input", render);
  sortEl.addEventListener("change", render);

  btnReset.addEventListener("click", () => {
    if (!confirm("Clear all local demo data (orders/authorizations/settlements)?")) return;
    saveJson(DB_KEYS.orders, []);
    saveJson(DB_KEYS.auths, []);
    saveJson(DB_KEYS.settlements, []);
    render();
  });

  render();
}

function badgeForPayment(status) {
  const s = String(status || "").toUpperCase();
  if (s === "AUTHORIZED") return `<span class="badge ok">AUTHORIZED</span>`;
  if (s === "DECLINED") return `<span class="badge bad">DECLINED</span>`;
  if (s === "ERROR") return `<span class="badge bad">ERROR</span>`;
  if (s === "INITIATED") return `<span class="badge warn">INITIATED</span>`;
  return `<span class="badge">${escapeHtml(s || "—")}</span>`;
}
function badgeForOrder(status) {
  const s = String(status || "").toUpperCase();
  if (s === "COMPLETED") return `<span class="badge ok">COMPLETED</span>`;
  if (s.includes("FAILED")) return `<span class="badge bad">${escapeHtml(s)}</span>`;
  if (s.includes("AUTHORIZED")) return `<span class="badge ok">${escapeHtml(s)}</span>`;
  if (s.includes("PENDING")) return `<span class="badge warn">${escapeHtml(s)}</span>`;
  return `<span class="badge">${escapeHtml(s || "—")}</span>`;
}
function badgeForSettlement(status) {
  const s = String(status || "").toUpperCase();
  if (s === "SETTLED") return `<span class="badge ok">SETTLED</span>`;
  if (s === "SETTLEMENT_FAILED") return `<span class="badge bad">SETTLEMENT_FAILED</span>`;
  return `<span class="badge">${escapeHtml(s || "—")}</span>`;
}
function escapeHtml(str){
  return String(str)
    .replaceAll("&","&amp;")
    .replaceAll("<","&lt;")
    .replaceAll(">","&gt;")
    .replaceAll('"',"&quot;")
    .replaceAll("'","&#039;");
}

// ---------- Warehouse Page ----------
function initWarehousePage() {
  initNav("warehouse");

  const settings = getSettings();
  const gate = document.getElementById("warehouseGate");
  gate.style.display = settings.warehouseEnabled ? "block" : "none";

  const notice = document.getElementById("warehouseNotice");
  const form = document.getElementById("warehouseForm");
  const orderIdEl = document.getElementById("w_orderId");
  const settleAmtEl = document.getElementById("w_settleAmount");
  const authInfoEl = document.getElementById("authInfo");

  const btnLookup = document.getElementById("btnLookup");

  function renderAuthInfo(orderId) {
    authInfoEl.innerHTML = "";
    if (!orderId) return;

    const order = getOrders().find(o => o.orderId === orderId);
    const auth = latestAuthForOrder(orderId);
    if (!order) {
      authInfoEl.innerHTML = `<div class="small">Order not found.</div>`;
      return;
    }
    const settle = latestSettlementForOrder(orderId);

    authInfoEl.innerHTML = `
      <div class="small">
        <div><span class="mono">${escapeHtml(orderId)}</span> — $${money(order.orderTotal || 0)}</div>
        <div>Payment: ${badgeForPayment(order.paymentStatus)} &nbsp; Order: ${badgeForOrder(order.orderStatus)}</div>
        <div>Latest Auth: ${auth ? `<span class="mono">${escapeHtml(auth.authStatus)}</span> ($${money(auth.authAmount||0)})` : "—"}</div>
        <div>Latest Settlement: ${settle ? `<span class="mono">${escapeHtml(settle.settleStatus)}</span> ($${money(settle.settleAmount||0)})` : "—"}</div>
      </div>
    `;
  }

  btnLookup.addEventListener("click", () => {
    clearNotice(notice);
    const orderId = String(orderIdEl.value || "").trim();
    if (!orderId) {
      showNotice(notice, "error", "Enter an Order ID to look up.");
      return;
    }
    renderAuthInfo(orderId);
  });

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    clearNotice(notice);

    const orderId = String(orderIdEl.value || "").trim();
    const settleAmount = Number(settleAmtEl.value);

    if (!orderId) {
      showNotice(notice, "error", "Order ID is required.");
      return;
    }
    if (!isFinite(settleAmount) || settleAmount <= 0) {
      showNotice(notice, "error", "Final settlement amount must be a positive number.");
      return;
    }

    const order = getOrders().find(o => o.orderId === orderId);
    if (!order) {
      showNotice(notice, "error", "Order not found.");
      return;
    }

    const auth = latestAuthForOrder(orderId);
    if (!auth || auth.authStatus !== "AUTHORIZED") {
      // BR-04: Settlement permitted only when latest authorization status is AUTHORIZED
      insertSettlement({
        settlementId: `SET${randInt(1000,9999)}${Date.now().toString(36).toUpperCase()}`.slice(0, 14),
        orderId,
        settleAmount,
        settledAt: nowIso(),
        settleStatus: "SETTLEMENT_FAILED",
        reason: "NO_VALID_AUTHORIZATION"
      });
      showNotice(notice, "error", "Settlement rejected: order does not have a valid AUTHORIZED payment.");
      renderAuthInfo(orderId);
      return;
    }

    // BR-05: approve only if settleAmount <= authAmount
    const authAmount = Number(auth.authAmount || 0);
    if (settleAmount > authAmount) {
      insertSettlement({
        settlementId: `SET${randInt(1000,9999)}${Date.now().toString(36).toUpperCase()}`.slice(0, 14),
        orderId,
        settleAmount,
        settledAt: nowIso(),
        settleStatus: "SETTLEMENT_FAILED",
        reason: "EXCEEDS_AUTH_AMOUNT"
      });
      showNotice(notice, "error", "Settlement rejected: final amount exceeds authorized amount.");
      renderAuthInfo(orderId);
      return;
    }

    // Approve settlement
    insertSettlement({
      settlementId: `SET${randInt(1000,9999)}${Date.now().toString(36).toUpperCase()}`.slice(0, 14),
      orderId,
      settleAmount,
      settledAt: nowIso(),
      settleStatus: "SETTLED",
      reason: null
    });

    // Update order statuses
    upsertOrder({
      orderId,
      paymentStatus: "CAPTURED",
      orderStatus: "COMPLETED"
    });

    showNotice(notice, "success", "Settlement approved. Order marked COMPLETED.");
    renderAuthInfo(orderId);
  });
}

// ---------- Boot per page ----------
document.addEventListener("DOMContentLoaded", () => {
  // Each page sets window.PAGE = "checkout" | "orders" | "warehouse"
  const page = window.PAGE;
  if (page === "checkout") initCheckoutPage();
  if (page === "orders") initOrdersPage();
  if (page === "warehouse") initWarehousePage();
});
