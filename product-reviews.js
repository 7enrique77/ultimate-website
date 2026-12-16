// Product page reviews, loaded live from Judge.me.
// Judge.me writes each product's published reviews into a Shopify metafield
// (judgeme.review_widget_ssr_html, readable by the storefront). Our three drinks are
// grouped in Judge.me, so every product's copy holds all reviews, and Judge.me only
// refreshes a product's copy when that product gets a review. We merge all three
// copies, then keep only the reviews written for this page's drink. Mix & Match shows
// every drink's reviews, each tagged with the flavor it was written for. If anything
// fails, the reviews already written into the page stay as they are.

const JUDGEME_PRODUCTS = {
  '7494981156949': 'ULTIMATÉ PURE',
  '7494981189717': 'ULTIMATÉ ORIGINAL',
  '7511292674133': 'MIX & MATCH',
};
const JUDGEME_PRODUCT_IDS = Object.keys(JUDGEME_PRODUCTS);
const MIX_PRODUCT_ID = '7511292674133';
const FLAVOR_LABELS = {
  'ULTIMATÉ PURE': 'Pure',
  'ULTIMATÉ ORIGINAL': 'Original',
  'MIX & MATCH': 'Mix & Match',
};
const REVIEWS_SHOWN = 5;

function setupReviewsShowMore() {
  const list = document.getElementById('reviews-list');
  const oldBtn = document.getElementById('reviews-more');
  if (!list || !oldBtn) return;
  // Replace the button so earlier click handlers don't pile up.
  const btn = oldBtn.cloneNode(true);
  oldBtn.replaceWith(btn);
  const items = list.querySelectorAll('.review-card');
  items.forEach((item, i) => { item.hidden = i >= REVIEWS_SHOWN; });
  btn.hidden = items.length <= REVIEWS_SHOWN;
  btn.addEventListener('click', () => {
    items.forEach((item) => { item.hidden = false; });
    btn.hidden = true;
  });
}

async function fetchJudgemeHtml(productId) {
  const query = `
    query reviews($id: ID!) {
      product(id: $id) {
        metafield(namespace: "judgeme", key: "review_widget_ssr_html") { value }
      }
    }
  `;
  const data = await shopifyFetch(query, { id: `gid://shopify/Product/${productId}` });
  return data.product && data.product.metafield ? data.product.metafield.value : '';
}

function parseJudgemeReviews(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  return Array.from(doc.querySelectorAll('.jdgm-rev[data-review-id]')).map((el) => {
    const text = (sel) => {
      const node = el.querySelector(sel);
      return node ? node.textContent.replace(/\s+/g, ' ').trim() : '';
    };
    const ratingEl = el.querySelector('.jdgm-rev__rating');
    const timeEl = el.querySelector('.jdgm-rev__timestamp');
    const photos = Array.from(el.querySelectorAll('.jdgm-rev__pic-link')).map((a) => {
      const img = a.querySelector('img');
      return { full: a.getAttribute('href'), thumb: img ? img.getAttribute('data-src') || img.getAttribute('src') : a.getAttribute('href') };
    });
    return {
      id: el.getAttribute('data-review-id'),
      product: (el.getAttribute('data-product-title') || '').trim().toUpperCase(),
      rating: Math.max(0, Math.min(5, Number(ratingEl ? ratingEl.getAttribute('data-score') : 5) || 5)),
      date: timeEl ? timeEl.getAttribute('datetime') : '',
      author: text('.jdgm-rev__author') || 'Anonymous',
      title: text('.jdgm-rev__title'),
      body: text('.jdgm-rev__body'),
      photos: photos.filter((p) => p.full && /^https:\/\//.test(p.full)),
    };
  });
}

function buildReviewCard(review, showFlavor) {
  const card = document.createElement('article');
  card.className = 'review-card review-card-stacked';

  const head = document.createElement('div');
  head.className = 'review-head';
  const stars = document.createElement('div');
  stars.className = 'review-stars';
  stars.setAttribute('aria-label', `${review.rating} out of 5 stars`);
  stars.textContent = '★'.repeat(review.rating) + '☆'.repeat(5 - review.rating);
  head.appendChild(stars);
  const flavor = FLAVOR_LABELS[review.product];
  if (showFlavor && flavor) {
    const tag = document.createElement('span');
    tag.className = 'review-flavor';
    tag.textContent = `Flavor: ${flavor}`;
    head.appendChild(tag);
  }
  card.appendChild(head);

  if (review.title) {
    const title = document.createElement('p');
    title.className = 'review-title';
    title.textContent = review.title;
    card.appendChild(title);
  }

  if (review.body) {
    const body = document.createElement('p');
    body.className = 'review-body';
    body.textContent = review.body;
    card.appendChild(body);
  }

  if (review.photos.length) {
    const pics = document.createElement('div');
    pics.className = 'review-photos';
    review.photos.forEach((photo) => {
      const link = document.createElement('a');
      link.href = photo.full;
      link.target = '_blank';
      link.rel = 'noopener nofollow';
      const img = document.createElement('img');
      img.src = photo.thumb;
      img.alt = `Photo from ${review.author}`;
      img.loading = 'lazy';
      link.appendChild(img);
      pics.appendChild(link);
    });
    card.appendChild(pics);
  }

  const author = document.createElement('p');
  author.className = 'review-author';
  author.textContent = `— ${review.author}`;
  card.appendChild(author);

  return card;
}

function renderReviewsSummary(reviews) {
  const section = document.querySelector('section.reviews');
  let summary = section.querySelector('.reviews-summary');
  if (!summary) {
    summary = document.createElement('div');
    summary.className = 'reviews-summary';
    summary.innerHTML = '<span class="reviews-summary-stars" aria-hidden="true">★★★★★</span><span class="reviews-summary-score"></span><span class="reviews-summary-count"></span>';
    section.querySelector('.reviews-title').after(summary);
  }
  const average = reviews.reduce((sum, r) => sum + r.rating, 0) / reviews.length;
  summary.querySelector('.reviews-summary-score').textContent = average.toFixed(1);
  summary.querySelector('.reviews-summary-count').textContent = `${reviews.length} review${reviews.length === 1 ? '' : 's'}`;
}

async function loadLiveReviews() {
  const list = document.getElementById('reviews-list');
  const section = document.querySelector('section.reviews[data-product-id]');
  const pageProduct = section ? JUDGEME_PRODUCTS[section.dataset.productId] : null;
  if (!list || !pageProduct || typeof shopifyFetch !== 'function') return;
  const isMix = section.dataset.productId === MIX_PRODUCT_ID;
  try {
    const pages = await Promise.all(JUDGEME_PRODUCT_IDS.map((id) => fetchJudgemeHtml(id).catch(() => '')));
    const byKey = new Map();
    pages.forEach((html) => {
      parseJudgemeReviews(html).forEach((review) => {
        // Same review id in several products' copies, or the same person submitting twice.
        const key = `${review.author.toLowerCase()}|${review.body.toLowerCase()}`;
        if (!byKey.has(key) && ![...byKey.values()].some((r) => r.id === review.id)) byKey.set(key, review);
      });
    });
    const reviews = [...byKey.values()]
      .filter((r) => isMix ? Boolean(FLAVOR_LABELS[r.product]) : r.product === pageProduct.toUpperCase())
      .filter((r) => r.body || r.title)
      .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    if (!reviews.length) return;

    list.innerHTML = '';
    reviews.forEach((review) => list.appendChild(buildReviewCard(review, isMix)));
    renderReviewsSummary(reviews);
    if (!document.getElementById('reviews-more')) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'reviews-more';
      btn.id = 'reviews-more';
      btn.textContent = 'SHOW MORE REVIEWS';
      list.after(btn);
    }
    setupReviewsShowMore();
  } catch (err) {
    /* keep the reviews written into the page */
  }
}

setupReviewsShowMore();
loadLiveReviews();
