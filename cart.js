const CART_ID_KEY = 'ultimate_cart_id';
const PROMO_CODE_KEY = 'ultimate_promo_code';
const PROMO_EMAIL_KEY = 'ultimate_promo_email';

function getCartId() {
  return localStorage.getItem(CART_ID_KEY);
}

function setCartId(id) {
  localStorage.setItem(CART_ID_KEY, id);
}

function getStoredPromoCode() {
  return localStorage.getItem(PROMO_CODE_KEY);
}

function getStoredPromoEmail() {
  return localStorage.getItem(PROMO_EMAIL_KEY);
}

// WELCOME40 only works for email subscribers, so the cart needs the email the visitor
// gave in the popup. Shopify then checks it and prefills it at checkout.
async function ensureCartEmail(cart) {
  const email = getStoredPromoEmail();
  if (!cart || !email) return cart;
  const current = cart.buyerIdentity && cart.buyerIdentity.email;
  if (current && current.toLowerCase() === email.toLowerCase()) return cart;
  try {
    return (await cartBuyerIdentityUpdate(cart.id, email)) || cart;
  } catch (err) {
    return cart;
  }
}

// --- Creator links: drinkultimate.com/?discount=CODE (or /discount/CODE, see vercel.json) ---
// Saves the creator's code so it's applied to the cart automatically, and hides the WELCOME40 popup
// for that visitor so the creator keeps the sale.
const CREATOR_CODE_KEY = 'ultimate_creator_code';

(function captureDiscountFromUrl() {
  try {
    const params = new URLSearchParams(window.location.search);
    const raw = params.get('discount');
    if (!raw) return;
    const code = raw.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 50);
    if (!code) return;
    localStorage.setItem(PROMO_CODE_KEY, code);
    localStorage.setItem(CREATOR_CODE_KEY, code);
    params.delete('discount');
    const qs = params.toString();
    history.replaceState(null, '', window.location.pathname + (qs ? `?${qs}` : '') + window.location.hash);
  } catch (err) {
    /* a bad link should never break the page */
  }
})();

function hasCode(cart, code) {
  return (cart.discountCodes || []).some((d) => d.applicable && d.code.toUpperCase() === code.toUpperCase());
}

// Makes sure the saved code is the one on the cart. If the new code doesn't apply,
// puts back whatever code was working before so the shopper never loses a discount.
async function ensurePromoCode(cart) {
  const promoCode = getStoredPromoCode();
  if (!cart || !promoCode || hasCode(cart, promoCode)) return cart;
  const previous = (cart.discountCodes || []).filter((d) => d.applicable).map((d) => d.code);
  try {
    const updated = await cartDiscountCodesUpdate(cart.id, [promoCode]);
    if (updated && hasCode(updated, promoCode)) return updated;
    if (previous.length) return (await cartDiscountCodesUpdate(cart.id, previous)) || cart;
    return updated || cart;
  } catch (err) {
    return cart;
  }
}

// --- Ad tracking: carry utm_* tags (and Meta's fbclid) from the landing URL into the Shopify cart ---
// Last click wins; tags older than 30 days are ignored. Never blocks or breaks the cart.
const UTM_KEY = 'ultimate_utm';
const UTM_TAGGED_CART_KEY = 'ultimate_utm_tagged_cart';
const UTM_PARAMS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'fbclid'];
const UTM_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

(function captureUtmFromUrl() {
  try {
    const params = new URLSearchParams(window.location.search);
    const found = {};
    UTM_PARAMS.forEach((key) => {
      const value = params.get(key);
      if (value) found[key] = value.slice(0, 250);
    });
    if (Object.keys(found).length) {
      found.landing_page = window.location.pathname;
      found.captured_at = new Date().toISOString();
      localStorage.setItem(UTM_KEY, JSON.stringify(found));
    }
  } catch (err) {
    /* tracking is best-effort */
  }
})();

function getStoredUtm() {
  try {
    const data = JSON.parse(localStorage.getItem(UTM_KEY));
    if (!data || !data.captured_at) return null;
    if (Date.now() - Date.parse(data.captured_at) > UTM_MAX_AGE_MS) return null;
    return data;
  } catch (err) {
    return null;
  }
}

async function tagCartWithUtm(cart) {
  const utm = getStoredUtm();
  if (!cart || !utm) return cart;
  const tagKey = `${cart.id}|${utm.captured_at}`;
  if (localStorage.getItem(UTM_TAGGED_CART_KEY) === tagKey) return cart;
  try {
    const attributes = Object.entries(utm).map(([key, value]) => ({ key, value: String(value) }));
    const updated = await cartAttributesUpdate(cart.id, attributes);
    localStorage.setItem(UTM_TAGGED_CART_KEY, tagKey);
    return updated || cart;
  } catch (err) {
    return cart;
  }
}

function formatCartMoney(amount, currencyCode) {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: currencyCode }).format(amount);
}

const cartDrawer = document.createElement('div');
cartDrawer.className = 'cart-drawer';
cartDrawer.innerHTML = `
  <div class="cart-drawer-overlay" id="cart-overlay"></div>
  <div class="cart-drawer-panel">
    <div class="cart-drawer-header">
      <h2 class="cart-drawer-title">YOUR CART</h2>
      <button type="button" class="cart-drawer-close" id="cart-close" aria-label="Close cart">&times;</button>
    </div>
    <div class="cart-drawer-lines" id="cart-lines"></div>
    <div class="cart-drawer-footer">
      <p class="cart-drawer-promo" id="cart-promo" hidden></p>
      <div class="cart-drawer-discounts" id="cart-discounts"></div>
      <div class="cart-drawer-subtotal">
        <span>Subtotal</span>
        <span><s class="cart-price-original" id="cart-subtotal-original" hidden></s> <span id="cart-subtotal">$0.00</span></span>
      </div>
      <button type="button" class="cart-drawer-checkout" id="cart-checkout">CHECKOUT</button>
    </div>
  </div>
`;
document.body.appendChild(cartDrawer);

const cartOverlay = document.getElementById('cart-overlay');
const cartLinesEl = document.getElementById('cart-lines');
const cartPromoEl = document.getElementById('cart-promo');
const cartSubtotalEl = document.getElementById('cart-subtotal');
const cartSubtotalOriginalEl = document.getElementById('cart-subtotal-original');
const cartDiscountsEl = document.getElementById('cart-discounts');
const cartCheckoutBtn = document.getElementById('cart-checkout');
const cartCloseBtn = document.getElementById('cart-close');
const cartCountEls = document.querySelectorAll('.navbar-cart-count');
const cartToggleEls = document.querySelectorAll('.navbar-cart');

let currentCart = null;

function openCartDrawer() {
  cartDrawer.classList.add('cart-drawer-open');
}

function closeCartDrawer() {
  cartDrawer.classList.remove('cart-drawer-open');
}

// Regular price for the line: the one-time price (Shopify's compare-at for subscription
// lines), or the variant price, times quantity.
function lineOriginalAmount(line) {
  const unit = Math.max(
    Number(line.merchandise.price.amount),
    line.cost && line.cost.compareAtAmountPerQuantity ? Number(line.cost.compareAtAmountPerQuantity.amount) : 0
  );
  return unit * line.quantity;
}

// What the line costs after subscription savings and any code applied to this line.
function lineFinalAmount(line) {
  if (!line.cost) return Number(line.merchandise.price.amount) * line.quantity;
  const lineDiscounts = (line.discountAllocations || []).reduce((sum, d) => sum + Number(d.discountedAmount.amount), 0);
  return Number(line.cost.subtotalAmount.amount) - lineDiscounts;
}

function linePriceHtml(line) {
  const currency = line.merchandise.price.currencyCode;
  const original = lineOriginalAmount(line);
  const final = lineFinalAmount(line);
  if (original - final > 0.005) {
    return `<s class="cart-price-original">${formatCartMoney(original, currency)}</s> ${formatCartMoney(final, currency)}`;
  }
  return formatCartMoney(final, currency);
}

// One row per applied code with how much it takes off, whether Shopify puts the
// discount on the whole cart (WELCOME40) or on single lines.
function renderDiscountRows(cart, currency) {
  const savedByCode = {};
  const add = (d) => {
    if (!d.code) return;
    savedByCode[d.code] = (savedByCode[d.code] || 0) + Number(d.discountedAmount.amount);
  };
  (cart.discountAllocations || []).forEach(add);
  cart.lines.edges.forEach(({ node }) => (node.discountAllocations || []).forEach(add));
  cartDiscountsEl.innerHTML = '';
  Object.entries(savedByCode).forEach(([code, amount]) => {
    if (amount <= 0) return;
    const row = document.createElement('div');
    row.className = 'cart-drawer-discount';
    row.innerHTML = `<span>Code ${code}</span><span>&minus;${formatCartMoney(amount, currency)}</span>`;
    cartDiscountsEl.appendChild(row);
  });
}

function renderCart(cart) {
  currentCart = cart;

  const totalQuantity = cart ? cart.totalQuantity : 0;
  cartCountEls.forEach((el) => {
    el.textContent = totalQuantity;
    el.hidden = totalQuantity === 0;
  });

  const codes = cart && cart.discountCodes ? cart.discountCodes : [];
  const appliedCode = codes.find((d) => d.applicable);
  const pendingCode = codes.find((d) => !d.applicable);
  if (appliedCode) {
    cartPromoEl.hidden = true; // shown as its own row with the amount saved, see renderDiscountRows
  } else if (pendingCode && totalQuantity > 0) {
    const isWelcomeCode = typeof PROMO_CODE !== 'undefined' && pendingCode.code.toUpperCase() === PROMO_CODE;
    // WELCOME40 is limited in Shopify to 12-can subscriptions.
    const hasEligibleLine = cart.lines.edges.some(
      ({ node }) => node.sellingPlanAllocation && /^12\b/.test(node.merchandise.title)
    );
    if (isWelcomeCode && !hasEligibleLine) {
      cartPromoEl.textContent = `Code ${pendingCode.code} applies to 12-can subscriptions`;
    } else if (isWelcomeCode) {
      cartPromoEl.textContent = `Code ${pendingCode.code} is for email subscribers. Use the email you signed up with at checkout.`;
    } else {
      cartPromoEl.textContent = `Code ${pendingCode.code} doesn't apply to this cart`;
    }
    cartPromoEl.hidden = false;
  } else {
    cartPromoEl.hidden = true;
  }

  if (!cart || cart.lines.edges.length === 0) {
    cartLinesEl.innerHTML = '<p class="cart-drawer-empty">Your cart is empty.</p>';
    cartDiscountsEl.innerHTML = '';
    cartSubtotalOriginalEl.hidden = true;
    cartSubtotalEl.textContent = formatCartMoney(0, 'USD');
    cartCheckoutBtn.disabled = true;
    return;
  }

  cartCheckoutBtn.disabled = false;
  const currency = cart.cost.totalAmount.currencyCode;
  const total = Number(cart.cost.totalAmount.amount);
  const originalTotal = cart.lines.edges.reduce((sum, { node }) => sum + lineOriginalAmount(node), 0);
  cartSubtotalEl.textContent = formatCartMoney(total, currency);
  cartSubtotalOriginalEl.textContent = formatCartMoney(originalTotal, currency);
  cartSubtotalOriginalEl.hidden = !(originalTotal - total > 0.005);
  renderDiscountRows(cart, currency);

  cartLinesEl.innerHTML = '';
  cart.lines.edges.forEach(({ node: line }) => {
    const merch = line.merchandise;
    const planName = line.sellingPlanAllocation ? line.sellingPlanAllocation.sellingPlan.name : null;

    const row = document.createElement('div');
    row.className = 'cart-line';
    row.innerHTML = `
      <img class="cart-line-image" src="${merch.image ? merch.image.url : ''}" alt="${merch.image ? merch.image.altText || '' : ''}">
      <div class="cart-line-info">
        <p class="cart-line-title">${merch.product.title}</p>
        <p class="cart-line-variant">${merch.title}${planName ? ' &middot; ' + planName : ''}</p>
        <div class="cart-line-quantity">
          <button type="button" class="cart-line-qty-btn" data-action="decrease">&minus;</button>
          <span>${line.quantity}</span>
          <button type="button" class="cart-line-qty-btn" data-action="increase">+</button>
        </div>
      </div>
      <div class="cart-line-side">
        <p class="cart-line-price">${linePriceHtml(line)}</p>
        <button type="button" class="cart-line-remove" data-action="remove">Remove</button>
      </div>
    `;

    row.querySelector('[data-action="decrease"]').addEventListener('click', () => {
      const newQty = line.quantity - 1;
      if (newQty <= 0) {
        handleRemoveLine(line.id);
      } else {
        handleUpdateLine(line.id, newQty);
      }
    });
    row.querySelector('[data-action="increase"]').addEventListener('click', () => {
      handleUpdateLine(line.id, line.quantity + 1);
    });
    row.querySelector('[data-action="remove"]').addEventListener('click', () => {
      handleRemoveLine(line.id);
    });

    cartLinesEl.appendChild(row);
  });
}

async function handleUpdateLine(lineId, quantity) {
  const cart = await cartLinesUpdate(getCartId(), lineId, quantity);
  renderCart(cart);
}

async function handleRemoveLine(lineId) {
  const cart = await cartLinesRemove(getCartId(), lineId);
  renderCart(cart);
}

async function addToCart(variantId, quantity, sellingPlanId) {
  const cartId = getCartId();
  const promoCode = getStoredPromoCode();
  let cart;
  if (cartId) {
    try {
      cart = await cartLinesAdd(cartId, variantId, quantity, sellingPlanId);
      cart = await ensureCartEmail(cart);
      cart = await ensurePromoCode(cart);
    } catch (err) {
      cart = null;
    }
  }
  if (!cart) {
    cart = await cartCreate(variantId, quantity, sellingPlanId, promoCode ? [promoCode] : null, getStoredPromoEmail());
    setCartId(cart.id);
  }
  cart = await tagCartWithUtm(cart);
  renderCart(cart);
  openCartDrawer();
}

async function applyPromoCodeToCart(code) {
  const cartId = getCartId();
  if (!cartId) return;
  try {
    let cart = await cartGet(cartId);
    cart = await ensureCartEmail(cart);
    cart = await cartDiscountCodesUpdate(cartId, [code]);
    renderCart(cart);
  } catch (err) {
    /* cart will pick up the code on the next line added */
  }
}

cartToggleEls.forEach((btn) => btn.addEventListener('click', () => openCartDrawer()));
cartOverlay.addEventListener('click', closeCartDrawer);
cartCloseBtn.addEventListener('click', closeCartDrawer);
cartCheckoutBtn.addEventListener('click', () => {
  if (currentCart) {
    window.location.href = currentCart.checkoutUrl;
  }
});

(async function initCart() {
  const cartId = getCartId();
  if (!cartId) {
    renderCart(null);
    return;
  }
  try {
    let cart = await cartGet(cartId);
    cart = await ensureCartEmail(cart);
    cart = await ensurePromoCode(cart);
    cart = await tagCartWithUtm(cart);
    renderCart(cart);
  } catch (err) {
    renderCart(null);
  }
})();
