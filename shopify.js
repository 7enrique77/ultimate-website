const SHOPIFY_DOMAIN = 'nvemg5-0e.myshopify.com';
const STOREFRONT_TOKEN = '61cb859fe15ee96bd4d3f2766e349a4c';
const API_VERSION = '2024-10';
const ENDPOINT = `https://${SHOPIFY_DOMAIN}/api/${API_VERSION}/graphql.json`;

async function shopifyFetch(query, variables) {
  const res = await fetch(ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Shopify-Storefront-Access-Token': STOREFRONT_TOKEN,
    },
    body: JSON.stringify({ query, variables }),
  });
  const json = await res.json();
  if (json.errors) {
    throw new Error(json.errors.map((e) => e.message).join(', '));
  }
  return json.data;
}

function variantGid(id) {
  return `gid://shopify/ProductVariant/${id}`;
}

// This store has no classic /contact route (no Online Store theme), so the only
// native Shopify signup path is the Storefront API's customerCreate, which requires
// a password. We generate a random one the customer never sees or needs - the point
// is the Customer record + acceptsMarketing consent, not a login. Fails silently if
// the email already has an account (treated as already subscribed).
async function subscribeToShopifyNewsletter(email) {
  const randomPassword = Array.from(crypto.getRandomValues(new Uint8Array(18)), (b) => b.toString(36)).join('').slice(0, 24) + 'Aa1!';
  const query = `
    mutation customerCreate($input: CustomerCreateInput!) {
      customerCreate(input: $input) {
        customer { id }
        customerUserErrors { field message code }
      }
    }
  `;
  try {
    await shopifyFetch(query, {
      input: { email, password: randomPassword, acceptsMarketing: true },
    });
  } catch (err) {
    /* already a customer, or a transient error - not worth surfacing to the visitor */
  }
}

function sellingPlanGid(id) {
  return `gid://shopify/SellingPlan/${id}`;
}

async function fetchVariant(variantId) {
  const query = `
    query getVariant($id: ID!) {
      node(id: $id) {
        ... on ProductVariant {
          id
          title
          availableForSale
          price { amount currencyCode }
          image { url altText }
          product {
            id
            title
            descriptionHtml
            images(first: 10) {
              edges { node { url altText } }
            }
          }
          sellingPlanAllocations(first: 10) {
            edges {
              node {
                sellingPlan { id name }
                checkoutChargeAmount { amount currencyCode }
              }
            }
          }
        }
      }
    }
  `;
  const data = await shopifyFetch(query, { id: variantGid(variantId) });
  return data.node;
}

const CART_FIELDS = `
  id
  checkoutUrl
  totalQuantity
  discountCodes { code applicable }
  buyerIdentity { email }
  discountAllocations {
    discountedAmount { amount currencyCode }
    ... on CartCodeDiscountAllocation { code }
  }
  cost {
    subtotalAmount { amount currencyCode }
    totalAmount { amount currencyCode }
  }
  lines(first: 50) {
    edges {
      node {
        id
        quantity
        cost {
          subtotalAmount { amount currencyCode }
          amountPerQuantity { amount currencyCode }
          compareAtAmountPerQuantity { amount currencyCode }
        }
        discountAllocations {
          discountedAmount { amount currencyCode }
          ... on CartCodeDiscountAllocation { code }
        }
        sellingPlanAllocation {
          sellingPlan { name }
        }
        merchandise {
          ... on ProductVariant {
            id
            title
            price { amount currencyCode }
            image { url altText }
            product { title }
          }
        }
      }
    }
  }
`;

function buildLine(variantId, quantity, sellingPlanId) {
  const line = {
    merchandiseId: variantGid(variantId),
    quantity,
  };
  if (sellingPlanId) {
    line.sellingPlanId = sellingPlanGid(sellingPlanId);
  }
  return line;
}

async function cartCreate(variantId, quantity, sellingPlanId, discountCodes, email) {
  const query = `
    mutation cartCreate($input: CartInput!) {
      cartCreate(input: $input) {
        cart { ${CART_FIELDS} }
        userErrors { field message }
      }
    }
  `;
  const input = { lines: [buildLine(variantId, quantity, sellingPlanId)] };
  if (discountCodes && discountCodes.length) {
    input.discountCodes = discountCodes;
  }
  if (email) {
    input.buyerIdentity = { email };
  }
  const data = await shopifyFetch(query, { input });
  const result = data.cartCreate;
  if (result.userErrors.length) {
    throw new Error(result.userErrors.map((e) => e.message).join(', '));
  }
  return result.cart;
}

async function cartGet(cartId) {
  const query = `
    query getCart($id: ID!) {
      cart(id: $id) { ${CART_FIELDS} }
    }
  `;
  const data = await shopifyFetch(query, { id: cartId });
  return data.cart;
}

async function cartLinesAdd(cartId, variantId, quantity, sellingPlanId) {
  const query = `
    mutation cartLinesAdd($cartId: ID!, $lines: [CartLineInput!]!) {
      cartLinesAdd(cartId: $cartId, lines: $lines) {
        cart { ${CART_FIELDS} }
        userErrors { field message }
      }
    }
  `;
  const data = await shopifyFetch(query, {
    cartId,
    lines: [buildLine(variantId, quantity, sellingPlanId)],
  });
  const result = data.cartLinesAdd;
  if (result.userErrors.length) {
    throw new Error(result.userErrors.map((e) => e.message).join(', '));
  }
  return result.cart;
}

async function cartLinesUpdate(cartId, lineId, quantity) {
  const query = `
    mutation cartLinesUpdate($cartId: ID!, $lines: [CartLineUpdateInput!]!) {
      cartLinesUpdate(cartId: $cartId, lines: $lines) {
        cart { ${CART_FIELDS} }
        userErrors { field message }
      }
    }
  `;
  const data = await shopifyFetch(query, { cartId, lines: [{ id: lineId, quantity }] });
  const result = data.cartLinesUpdate;
  if (result.userErrors.length) {
    throw new Error(result.userErrors.map((e) => e.message).join(', '));
  }
  return result.cart;
}

async function cartDiscountCodesUpdate(cartId, discountCodes) {
  const query = `
    mutation cartDiscountCodesUpdate($cartId: ID!, $discountCodes: [String!]) {
      cartDiscountCodesUpdate(cartId: $cartId, discountCodes: $discountCodes) {
        cart { ${CART_FIELDS} }
        userErrors { field message }
      }
    }
  `;
  const data = await shopifyFetch(query, { cartId, discountCodes });
  const result = data.cartDiscountCodesUpdate;
  if (result.userErrors.length) {
    throw new Error(result.userErrors.map((e) => e.message).join(', '));
  }
  return result.cart;
}

// Cart attributes are copied onto the order by Shopify (Order.customAttributes),
// which is how ad tracking tags (utm_*) survive the headless storefront.
async function cartAttributesUpdate(cartId, attributes) {
  const query = `
    mutation cartAttributesUpdate($cartId: ID!, $attributes: [AttributeInput!]!) {
      cartAttributesUpdate(cartId: $cartId, attributes: $attributes) {
        cart { ${CART_FIELDS} }
        userErrors { field message }
      }
    }
  `;
  const data = await shopifyFetch(query, { cartId, attributes });
  const result = data.cartAttributesUpdate;
  if (result.userErrors.length) {
    throw new Error(result.userErrors.map((e) => e.message).join(', '));
  }
  return result.cart;
}

// Attaching the email lets Shopify check customer-limited codes (WELCOME40 is for
// email subscribers only) and prefills the email at checkout.
async function cartBuyerIdentityUpdate(cartId, email) {
  const query = `
    mutation cartBuyerIdentityUpdate($cartId: ID!, $buyerIdentity: CartBuyerIdentityInput!) {
      cartBuyerIdentityUpdate(cartId: $cartId, buyerIdentity: $buyerIdentity) {
        cart { ${CART_FIELDS} }
        userErrors { field message }
      }
    }
  `;
  const data = await shopifyFetch(query, { cartId, buyerIdentity: { email } });
  const result = data.cartBuyerIdentityUpdate;
  if (result.userErrors.length) {
    throw new Error(result.userErrors.map((e) => e.message).join(', '));
  }
  return result.cart;
}

async function cartLinesRemove(cartId, lineId) {
  const query = `
    mutation cartLinesRemove($cartId: ID!, $lineIds: [ID!]!) {
      cartLinesRemove(cartId: $cartId, lineIds: $lineIds) {
        cart { ${CART_FIELDS} }
        userErrors { field message }
      }
    }
  `;
  const data = await shopifyFetch(query, { cartId, lineIds: [lineId] });
  const result = data.cartLinesRemove;
  if (result.userErrors.length) {
    throw new Error(result.userErrors.map((e) => e.message).join(', '));
  }
  return result.cart;
}
