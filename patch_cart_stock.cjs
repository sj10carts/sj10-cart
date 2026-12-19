const fs = require('fs');
const path = require('path');

function patch(rel, fn) {
  const full = path.join(process.cwd(), rel);
  if (!fs.existsSync(full)) {
    console.log('  [MISS]', rel);
    return;
  }
  const orig = fs.readFileSync(full, 'utf8').replace(/\r\n/g, '\n');
  const next = fn(orig);
  if (next !== orig) {
    fs.writeFileSync(full, next, 'utf8');
    console.log('  [OK] Patched', rel);
  } else {
    console.log('  [SKIP] Already patched or no match:', rel);
  }
}

// 1. discountSectionController.js -> add quantity + safe expiry filter + 5-min edge cache
patch('controllers/discountSectionController.js', (s) => {
  s = s.replace(
    '/* V2_DISCOUNT_FIXES */ SELECT id, title, slug, sku, price, discounted_price, image_urls, image_url, video_url, supplier_id',
    '/* V2_DISCOUNT_FIXES */ SELECT id, title, slug, sku, price, discounted_price, quantity, image_urls, image_url, video_url, supplier_id'
  );
  s = s.replace(
    "p.has_video = (p.video_url && p.video_url.length > 5) || p.image_urls.some(u => typeof u === 'string' && u.includes('.mp4'));",
    "p.quantity = parseInt(p.quantity ?? 0, 10) || 0;\n    p.has_video = (p.video_url && p.video_url.length > 5) || p.image_urls.some(u => typeof u === 'string' && u.includes('.mp4'));"
  );
  s = s.replaceAll(
    "const CACHE_HEADER = 'public, max-age=3600, s-maxage=2592000, stale-while-revalidate=86400';",
    "const CACHE_HEADER = 'public, max-age=60, s-maxage=300, stale-while-revalidate=60';"
  );
  s = s.replace(
    'const sectionsData = await Promise.all(discounts.map(async (discount) => {',
    `const nowMs = Date.now();
        const activeDiscounts = discounts.filter((d) => {
            const exp = d.expiration || d.end_time || d.end_date;
            if (!exp) return true;
            const dt = new Date(exp).getTime();
            return Number.isNaN(dt) || dt > nowMs;
        });

        const sectionsData = await Promise.all(activeDiscounts.map(async (discount) => {`
  );
  return s;
});

// 2. exploreController.js -> expose q (stock) + bump Redis key v8 -> v9
patch('controllers/exploreController.js', (s) => {
  s = s.replace('explore_feed_v8_', 'explore_feed_v9_');
  s = s.replace(
    "promo: isPromoted\n            };",
    "promo: isPromoted,\n                q: parseInt(p.quantity ?? 0, 10) || 0\n            };"
  );
  return s;
});

// 3. productCardController.js -> add quantity + q + bump Redis key v6 -> v7
patch('controllers/productCardController.js', (s) => {
  s = s.replace('product_cards_v6_', 'product_cards_v7_');
  s = s.replace(
    'SELECT id, title, slug, sku, price, discounted_price, image_url, image_urls, video_url, supplier_id',
    'SELECT id, title, slug, sku, price, discounted_price, quantity, image_url, image_urls, video_url, supplier_id'
  );
  s = s.replace(
    "hv: hasVideo \n            };",
    "hv: hasVideo,\n                q: parseInt(p.quantity ?? 0, 10) || 0\n            };"
  );
  return s;
});

// 4. shopController.js -> add quantity + bump Redis key v5 -> v6
patch('controllers/shopController.js', (s) => {
  s = s.replace('supplier_products_v5_', 'supplier_products_v6_');
  s = s.replace(
    'SELECT id, title, slug, sku, price, discounted_price, image_url, image_urls, video_url, created_at',
    'SELECT id, title, slug, sku, price, discounted_price, quantity, image_url, image_urls, video_url, created_at'
  );
  s = s.replace(
    "has_video: hasVideo\n            };",
    "has_video: hasVideo,\n                quantity: parseInt(p.quantity ?? 0, 10) || 0\n            };"
  );
  return s;
});

// 5. markazController.js -> fix stale homepage_master_cache_v5 invalidation
patch('controllers/markazController.js', (s) => {
  return s.replaceAll(
    'redis.del("homepage_master_cache_v5")',
    'redis.del("homepage_master_cache_v8")'
  );
});

// 6. socialController.js -> prevent crash because db.users is not defined in cart backend
patch('controllers/socialController.js', (s) => {
  return s.replace(
    'const [userRows] = await db.users.query("SELECT full_name, profile_pic FROM users WHERE id = ?", [userId]);',
    'let userRows = [];\n            if (db.users) {\n                [userRows] = await db.users.query("SELECT full_name, profile_pic FROM users WHERE id = ?", [userId]);\n            }'
  );
});

console.log('\n[DONE] cart-backend patched! Commit & deploy to Vercel/server.');