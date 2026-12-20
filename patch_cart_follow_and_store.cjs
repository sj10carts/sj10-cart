const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(__filename, 'utf8').replace(/\r\n/g, '\n');
const beginMarker = '/*__PAYLOAD_BEGIN__\n';
const endMarker = '\n__PAYLOAD_END__*/';
const beginIdx = src.indexOf(beginMarker);
const endIdx = src.indexOf(endMarker);

if (beginIdx === -1 || endIdx === -1 || endIdx <= beginIdx) {
  console.error('[ERROR] Payload markers not found.');
  process.exit(1);
}

const raw = src.slice(beginIdx + beginMarker.length, endIdx);

for (const chunk of raw.split('===FILE: ')) {
  if (!chunk.trim()) continue;
  const idx = chunk.indexOf('\n');
  const rel = chunk.slice(0, idx).trim();
  const body = chunk.slice(idx + 1).trimEnd() + '\n';
  const out = path.join(process.cwd(), rel);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, body, 'utf8');
  console.log('  [OK] Written', rel);
}

function patch(rel, fn) {
  const full = path.join(process.cwd(), rel);
  if (!fs.existsSync(full)) {
    console.log('  [SKIP] Not found', rel);
    return;
  }
  const orig = fs.readFileSync(full, 'utf8').replace(/\r\n/g, '\n');
  const next = fn(orig);
  if (next !== orig) {
    fs.writeFileSync(full, next, 'utf8');
    console.log('  [OK] Patched', rel);
  } else {
    console.log('  [OK] Already up-to-date', rel);
  }
}

// 1. Mount missing /api/social routes in api/index.js (FIXES FOLLOW 404!)
patch('api/index.js', (s) => {
  if (!s.includes("require('../routes/socialRoutes')")) {
    s = s.replace(
      "const shopRoutes = require('../routes/shopRoutes');",
      "const shopRoutes = require('../routes/shopRoutes');\nconst socialRoutes = require('../routes/socialRoutes');"
    );
  }
  if (!s.includes("app.use('/api/social'")) {
    s = s.replace(
      "app.use('/api/shops', shopRoutes);",
      "app.use('/api/shops', shopRoutes);\napp.use('/api/social', socialRoutes);"
    );
  }
  return s;
});

// 2. Fix minor relative path + MeiliSearch typo in api/checkProduct.js
patch('api/checkProduct.js', (s) => {
  s = s.replace("require('./config/database')", "require('../config/database')");
  s = s.replace(
    'meiliPkg.Meilisearch || meiliPkg.Meilisearch',
    'meiliPkg.Meilisearch || meiliPkg.MeiliSearch'
  );
  return s;
});

console.log('\n[DONE] SJ CART BACKEND PATCHED! Commit & deploy to Vercel/server.');
console.log('Verify .env has the exact same JWT_SECRET as orders.sj10.pk!');
process.exit(0);

/*__PAYLOAD_BEGIN__
===FILE: controllers/socialController.js
// controllers/socialController.js (Cart & Social Backend)
const db = require('../config/database');
const redis = require('../config/redis');
const axios = require('axios');

const ORDERS_BACKEND_URL = (process.env.ORDERS_BACKEND_URL || 'https://orders.sj10.pk').replace(/\/$/, '');
const INTERNAL_API_KEY = (process.env.INTERNAL_API_KEY || 'Sj10_Internal_AounAbbas_!@2025_#_TopSecret').replace(/['"]/g, '').trim();

const sendSocialNotification = async (payload) => {
    try {
        await axios.post(`${ORDERS_BACKEND_URL}/api/internal/notify/broadcast`, {
            userIds: [payload.recipientId],
            title: payload.title,
            body: payload.body,
            url: payload.url || '/profile/followed-shops',
            imageUrl: payload.image || null
        }, {
            headers: {
                'x-internal-api-key': INTERNAL_API_KEY,
                'Content-Type': 'application/json'
            },
            timeout: 5000
        });
    } catch (err) {
        console.warn(`[Social Push Warning] ${payload.recipientId}:`, err.response?.data?.message || err.message);
    }
};

// ==============================================================
// 1. GET FOLLOW STATUS
// ==============================================================
exports.getFollowStatus = async (req, res) => {
    try {
        const userId = req.user.id;
        const supplierId = String(req.params.id || '').trim();
        if (!supplierId) {
            return res.status(400).json({ error: 'Missing supplier ID' });
        }

        const [rows] = await db.social.query(
            'SELECT 1 FROM supplier_followers WHERE user_id = ? AND supplier_id = ? LIMIT 1',
            [userId, supplierId]
        );

        res.setHeader('Cache-Control', 'private, no-cache, no-store, must-revalidate');
        res.status(200).json({ isFollowing: rows.length > 0 });
    } catch (error) {
        console.error('Get Follow Status Error:', error.message);
        res.status(500).json({ error: 'Server Error' });
    }
};

// ==============================================================
// 2. TOGGLE FOLLOW (Safe Transaction + Redis Purge + Updated Count)
// ==============================================================
exports.toggleFollow = async (req, res) => {
    let socialConnection, suppliersConnection;

    try {
        const userId = req.user.id;
        const supplierId = String(req.params.id || '').trim();
        if (!supplierId) {
            return res.status(400).json({ error: 'Missing supplier ID' });
        }

        socialConnection = await db.social.getConnection();
        suppliersConnection = await db.suppliers.getConnection();

        await socialConnection.beginTransaction();
        await suppliersConnection.beginTransaction();

        const [existing] = await socialConnection.query(
            'SELECT id FROM supplier_followers WHERE user_id = ? AND supplier_id = ? LIMIT 1',
            [userId, supplierId]
        );

        let isFollowing = false;

        if (existing.length > 0) {
            await socialConnection.execute(
                'DELETE FROM supplier_followers WHERE user_id = ? AND supplier_id = ?',
                [userId, supplierId]
            );
            await suppliersConnection.execute(
                'UPDATE suppliers SET followers_count = GREATEST(COALESCE(followers_count, 0) - 1, 0) WHERE id = ?',
                [supplierId]
            );
            isFollowing = false;
        } else {
            try {
                await socialConnection.execute(
                    'INSERT INTO supplier_followers (user_id, supplier_id, created_at) VALUES (?, ?, NOW())',
                    [userId, supplierId]
                );
            } catch (insErr) {
                // Fallback if created_at column does not exist or duplicate race occurs
                if (insErr.code === 'ER_BAD_FIELD_ERROR') {
                    await socialConnection.execute(
                        'INSERT INTO supplier_followers (user_id, supplier_id) VALUES (?, ?)',
                        [userId, supplierId]
                    );
                } else if (insErr.code === 'ER_DUP_ENTRY') {
                    isFollowing = true;
                } else {
                    throw insErr;
                }
            }
            if (!isFollowing) {
                await suppliersConnection.execute(
                    'UPDATE suppliers SET followers_count = COALESCE(followers_count, 0) + 1 WHERE id = ?',
                    [supplierId]
                );
                isFollowing = true;
            }
        }

        await socialConnection.commit();
        await suppliersConnection.commit();

        // Fetch fresh real followers_count for instant UI sync
        let followersCount = null;
        try {
            const [cntRows] = await db.suppliers.query(
                'SELECT COALESCE(followers_count, 0) AS followers_count FROM suppliers WHERE id = ? LIMIT 1',
                [supplierId]
            );
            if (cntRows && cntRows.length > 0) {
                followersCount = parseInt(cntRows[0].followers_count, 10) || 0;
            }
        } catch (_) {}

        // Safe Redis cache purge
        try {
            if (redis && redis.isOpen) {
                await redis.del(`supplier_followers_v3_${supplierId}`);
            }
        } catch (_) {}

        // Async push notifications (fire-and-forget so API responds fast)
        if (isFollowing) {
            (async () => {
                try {
                    let userRows = [];
                    if (db.users) {
                        [userRows] = await db.users.query(
                            'SELECT full_name, profile_pic FROM users WHERE id = ? LIMIT 1',
                            [userId]
                        );
                    }
                    const [supRows] = await db.suppliers.query(
                        'SELECT brand_name, full_name, profile_pic FROM suppliers WHERE id = ? LIMIT 1',
                        [supplierId]
                    );
                    const user = userRows[0] || { full_name: 'A Customer', profile_pic: null };
                    const supplier = supRows[0] || { brand_name: 'SJ10 Store', profile_pic: null };
                    const storeName = supplier.brand_name || supplier.full_name || 'SJ10 Store';

                    sendSocialNotification({
                        recipientId: supplierId,
                        recipientType: 'supplier',
                        title: 'Naya Follower Mila!',
                        body: `${user.full_name} ne aapke store ko follow kiya hai.`,
                        image: user.profile_pic || 'https://www.sj10.pk/default-avatar.png',
                        url: '/profile/followed-shops'
                    });

                    sendSocialNotification({
                        recipientId: userId,
                        recipientType: 'user',
                        title: 'Store Follow Ho Gaya!',
                        body: `Aapne "${storeName}" ko follow kar liya hai.`,
                        image: supplier.profile_pic || 'https://www.sj10.pk/default-store.png',
                        url: '/profile/followed-shops'
                    });
                } catch (_) {}
            })();
        }

        res.setHeader('Cache-Control', 'private, no-cache, no-store, must-revalidate');
        res.status(200).json({
            success: true,
            message: isFollowing ? 'Followed successfully.' : 'Unfollowed.',
            isFollowing,
            followersCount
        });
    } catch (error) {
        if (socialConnection) {
            try { await socialConnection.rollback(); } catch (_) {}
        }
        if (suppliersConnection) {
            try { await suppliersConnection.rollback(); } catch (_) {}
        }
        console.error('Toggle Follow Error:', error.message);
        res.status(500).json({ error: 'Server Error', message: error.message });
    } finally {
        if (socialConnection) socialConnection.release();
        if (suppliersConnection) suppliersConnection.release();
    }
};

===FILE: controllers/shopController.js
const db = require('../config/database');
const redis = require('../config/redis');

const parseImages = (rawUrls, fallbackUrl) => {
    let imageList = [];
    try {
        if (Array.isArray(rawUrls)) {
            imageList = rawUrls;
        } else if (typeof rawUrls === 'string' && rawUrls.trim().startsWith('[')) {
            const parsed = JSON.parse(rawUrls.trim());
            if (Array.isArray(parsed)) imageList = parsed;
        } else if (rawUrls && typeof rawUrls === 'string') {
            imageList = [rawUrls];
        }
    } catch (_) {}

    if (imageList.length === 0 && fallbackUrl) {
        imageList = [fallbackUrl];
    }
    imageList = imageList.filter((u) => u && String(u).trim().length > 4);
    return {
        imageList,
        firstImage: imageList[0] || fallbackUrl || ''
    };
};

// ======================================================
// 1. GET FOLLOWED SHOPS (Private — NEVER cache!)
// ======================================================
exports.getFollowedShops = async (req, res) => {
    try {
        const userId = req.user.id;
        let follows = [];
        try {
            const [rows] = await db.social.query(
                'SELECT supplier_id FROM supplier_followers WHERE user_id = ? ORDER BY created_at DESC',
                [userId]
            );
            follows = rows;
        } catch (err) {
            const [rows] = await db.social.query(
                'SELECT supplier_id FROM supplier_followers WHERE user_id = ?',
                [userId]
            );
            follows = rows;
        }

        res.setHeader('Cache-Control', 'private, no-cache, no-store, must-revalidate');
        if (!follows || follows.length === 0) {
            return res.status(200).json([]);
        }

        const supplierIds = [...new Set(follows.map((f) => f.supplier_id).filter(Boolean))];
        if (supplierIds.length === 0) return res.status(200).json([]);

        const [shops] = await db.suppliers.query(
            `SELECT id, brand_name, full_name, profile_pic, verified_status,
                    COALESCE(followers_count, 0) AS followers_count,
                    COALESCE(total_products, 0) AS total_products
             FROM suppliers
             WHERE id IN (?)`,
            [supplierIds]
        );

        // Preserve followed order
        const shopMap = new Map(shops.map((s) => [String(s.id), s]));
        const ordered = supplierIds
            .map((id) => shopMap.get(String(id)))
            .filter(Boolean)
            .map((s) => ({
                ...s,
                name: s.brand_name || s.full_name || 'SJ10 Store',
                followers_count: parseInt(s.followers_count, 10) || 0,
                total_products: parseInt(s.total_products, 10) || 0
            }));

        res.status(200).json(ordered);
    } catch (error) {
        console.error('Followed Shops Error:', error.message);
        res.status(500).json({ message: 'Failed to fetch followed shops' });
    }
};

// ======================================================
// 2. GET FLAGSHIP SUPPLIER STORE PRODUCTS
//    - Promoted products pinned FIRST (active paid ads)
//    - Real Top Categories from db.inventory.categories (sorted by product count DESC)
//    - Full filters: categoryId, search, sort, hasVideo, onSale
//    - Safe 5-min CDN cache (not 30 days!)
// ======================================================
exports.getSupplierProducts = async (req, res) => {
    const { id } = req.params;
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(80, Math.max(1, parseInt(req.query.limit, 10) || 40));
    const offset = (page - 1) * limit;
    const {
        sort = 'smart_ranking',
        search = '',
        categoryId = '',
        hasVideo = '',
        onSale = ''
    } = req.query;

    const cleanSearch = String(search || '').trim();
    const cleanCatId = String(categoryId || '').trim();
    const onlyVideo = hasVideo === 'true';
    const onlySale = onSale === 'true';

    const cacheKey = `supplier_store_v7_${id}_p${page}_l${limit}_s${sort}_c${cleanCatId}_v${onlyVideo ? 1 : 0}_o${onlySale ? 1 : 0}_q${encodeURIComponent(cleanSearch)}`;
    const CACHE_HEADER = 'public, max-age=60, s-maxage=300, stale-while-revalidate=60';

    try {
        // 1. Safe Redis Cache Read
        try {
            if (redis && redis.isOpen) {
                const cached = await redis.get(cacheKey);
                if (cached) {
                    res.setHeader('Cache-Control', CACHE_HEADER);
                    return res.status(200).json(JSON.parse(cached));
                }
            }
        } catch (_) {}

        // 2. Fetch active promoted product IDs + supplier verified status in parallel from TiDB
        let promotedIds = [];
        let supplierMeta = { verified_status: 'unverified', brand_name: 'SJ10 Store' };

        await Promise.all([
            db.inventory
                ? db.inventory
                    .query(
                        `SELECT product_id FROM promoted_products
                         WHERE payment_status = 'paid'
                           AND start_date <= NOW()
                           AND end_date >= NOW()`
                    )
                    .then(([rows]) => {
                        promotedIds = (rows || []).map((r) => String(r.product_id));
                    })
                    .catch(() => {})
                : Promise.resolve(),
            db.suppliers
                ? db.suppliers
                    .query(
                        'SELECT verified_status, brand_name FROM suppliers WHERE id = ? LIMIT 1',
                        [id]
                    )
                    .then(([rows]) => {
                        if (rows && rows[0]) supplierMeta = rows[0];
                    })
                    .catch(() => {})
                : Promise.resolve()
        ]);

        const promotedSet = new Set(promotedIds);
        const isSupVerified = String(supplierMeta.verified_status || '').toLowerCase() === 'verified';

        // 3. Build Oracle Postgres WHERE clause
        let whereSql = `WHERE status = 'in_stock' AND supplier_id = $1`;
        const whereParams = [id];
        let pIdx = 2;

        if (cleanSearch) {
            whereSql += ` AND (title ILIKE $${pIdx} OR sku ILIKE $${pIdx})`;
            whereParams.push(`%${cleanSearch.toLowerCase()}%`);
            pIdx++;
        }

        if (cleanCatId && cleanCatId !== 'all') {
            whereSql += ` AND category_id::text = $${pIdx}`;
            whereParams.push(cleanCatId);
            pIdx++;
        }

        if (onlyVideo) {
            whereSql += ` AND ((video_url IS NOT NULL AND video_url != '') OR image_urls LIKE '%.mp4%')`;
        }

        if (onlySale) {
            whereSql += ` AND discounted_price IS NOT NULL AND discounted_price > 0 AND discounted_price < price`;
        }

        // 4. ORDER BY with Promoted products pinned FIRST!
        let orderSql = '';
        const queryParams = [...whereParams];
        let promoExpr = '1';

        if (promotedIds.length > 0) {
            promoExpr = `CASE WHEN id::text = ANY($${pIdx}::text[]) THEN 0 ELSE 1 END`;
            queryParams.push(promotedIds);
            pIdx++;
        }

        if (sort === 'price_low') {
            orderSql = `ORDER BY COALESCE(NULLIF(discounted_price, 0), price) ASC, created_at DESC`;
        } else if (sort === 'price_high') {
            orderSql = `ORDER BY COALESCE(NULLIF(discounted_price, 0), price) DESC, created_at DESC`;
        } else if (sort === 'newest') {
            orderSql = `ORDER BY ${promoExpr} ASC, created_at DESC`;
        } else {
            // Default smart_ranking / most_reviewed: Promoted FIRST -> Viral Views -> Newest!
            orderSql = `ORDER BY ${promoExpr} ASC, COALESCE(views, 0) DESC, created_at DESC`;
        }

        const dataSql = `
            SELECT id, title, slug, sku, price, discounted_price, quantity, views,
                   category_id, image_url, image_urls, video_url, created_at
            FROM products
            ${whereSql}
            ${orderSql}
            LIMIT $${pIdx} OFFSET $${pIdx + 1}
        `;
        const dataParams = [...queryParams, limit, offset];

        const countSql = `SELECT COUNT(*)::int AS total FROM products ${whereSql}`;

        // Fetch Top Categories of THIS supplier (by product count DESC) on page 1
        const topCatSql = `
            SELECT category_id,
                   COUNT(*)::int AS product_count,
                   (ARRAY_AGG(image_url ORDER BY COALESCE(views, 0) DESC, created_at DESC))[1] AS sample_image
            FROM products
            WHERE status = 'in_stock' AND supplier_id = $1 AND category_id IS NOT NULL
            GROUP BY category_id
            ORDER BY product_count DESC
            LIMIT 15
        `;

        const [dataRes, countRes, topCatRes] = await Promise.all([
            db.oracle.query(dataSql, dataParams),
            db.oracle.query(countSql, whereParams),
            page === 1
                ? db.oracle.query(topCatSql, [id]).catch(() => ({ rows: [] }))
                : Promise.resolve({ rows: [] })
        ]);

        const rawProducts = dataRes.rows || [];
        const totalCount = parseInt(countRes.rows?.[0]?.total || 0, 10);

        // 5. Resolve real category names & images from db.inventory.categories
        const catIdsNeeded = [
            ...new Set([
                ...(topCatRes.rows || []).map((c) => c.category_id),
                ...rawProducts.map((p) => p.category_id)
            ].filter((v) => v !== null && v !== undefined && String(v).trim() !== ''))
        ];

        const categoryInfoMap = new Map();
        if (catIdsNeeded.length > 0 && db.inventory) {
            try {
                const [catRows] = await db.inventory.query(
                    'SELECT id, name, slug, image_url FROM categories WHERE id IN (?)',
                    [catIdsNeeded]
                );
                (catRows || []).forEach((c) => {
                    categoryInfoMap.set(String(c.id), {
                        id: String(c.id),
                        name: c.name || 'Category',
                        slug: c.slug || '',
                        image_url: c.image_url || ''
                    });
                });
            } catch (catErr) {
                console.warn('Categories enrich warning (db.inventory):', catErr.message);
            }
        }

        const topCategories = (topCatRes.rows || [])
            .map((row) => {
                const meta = categoryInfoMap.get(String(row.category_id));
                if (!meta) return null;
                return {
                    id: meta.id,
                    name: meta.name,
                    slug: meta.slug,
                    image_url: meta.image_url || row.sample_image || '',
                    count: parseInt(row.product_count, 10) || 0
                };
            })
            .filter(Boolean);

        if (rawProducts.length === 0) {
            const emptyRes = {
                products: [],
                promotedProducts: [],
                topCategories,
                totalCount,
                hasMore: false
            };
            res.setHeader('Cache-Control', CACHE_HEADER);
            return res.status(200).json(emptyRes);
        }

        // 6. Enrich ratings & favorites from TiDB
        const pIds = rawProducts.map((p) => p.id);
        const ratingMap = new Map();
        const favoriteMap = new Map();

        await Promise.all([
            db.reviews
                ? db.reviews
                    .query(
                        'SELECT product_id, avg_rating, review_count FROM product_ratings WHERE product_id IN (?)',
                        [pIds]
                    )
                    .then(([rows]) => {
                        (rows || []).forEach((r) => ratingMap.set(String(r.product_id), r));
                    })
                    .catch(() => {})
                : Promise.resolve(),
            db.social
                ? db.social
                    .query(
                        'SELECT product_id, COUNT(*) AS f_count FROM product_favorites WHERE product_id IN (?) GROUP BY product_id',
                        [pIds]
                    )
                    .then(([rows]) => {
                        (rows || []).forEach((f) => favoriteMap.set(String(f.product_id), parseInt(f.f_count, 10) || 0));
                    })
                    .catch(() => {})
                : Promise.resolve()
        ]);

        let finalProducts = rawProducts.map((p) => {
            const { imageList, firstImage } = parseImages(p.image_urls, p.image_url);
            const rInfo = ratingMap.get(String(p.id)) || { avg_rating: 0, review_count: 0 };
            const favCount = favoriteMap.get(String(p.id)) || 0;
            const catMeta = categoryInfoMap.get(String(p.category_id));
            const isPromo = promotedSet.has(String(p.id));
            const hasVid =
                (p.video_url && String(p.video_url).trim().length > 5) ||
                imageList.some((u) => typeof u === 'string' && u.toLowerCase().includes('.mp4'));
            const price = parseFloat(p.price || 0);
            const dpRaw = parseFloat(p.discounted_price || 0);
            const dp = dpRaw > 0 ? dpRaw : price;

            return {
                id: p.id,
                title: p.title,
                slug: p.slug,
                sku: p.sku || '',
                price,
                discounted_price: dp,
                image_urls: imageList,
                image_url: firstImage,
                img: firstImage,
                t: p.title,
                s: p.slug,
                p: price,
                dp,
                v: isSupVerified,
                supplier_verified: isSupVerified,
                b: supplierMeta.brand_name || 'SJ10 Store',
                r: parseFloat(rInfo.avg_rating || 0),
                rc: parseInt(rInfo.review_count || 0, 10),
                avg_rating: parseFloat(rInfo.avg_rating || 0),
                review_count: parseInt(rInfo.review_count || 0, 10),
                favorites: favCount,
                views: parseInt(p.views || 0, 10) || 0,
                hv: hasVid,
                has_video: hasVid,
                promo: isPromo,
                is_promoted: isPromo,
                quantity: parseInt(p.quantity ?? 0, 10) || 0,
                q: parseInt(p.quantity ?? 0, 10) || 0,
                category_id: p.category_id ? String(p.category_id) : null,
                category_name: catMeta ? catMeta.name : null,
                created_at: p.created_at
            };
        });

        if (sort === 'most_reviewed') {
            finalProducts.sort((a, b) => {
                if (b.is_promoted !== a.is_promoted) return (b.is_promoted ? 1 : 0) - (a.is_promoted ? 1 : 0);
                if (b.review_count !== a.review_count) return b.review_count - a.review_count;
                return b.views - a.views;
            });
        }

        const promotedProducts =
            page === 1 && !cleanCatId && !cleanSearch && !onlyVideo && !onlySale
                ? finalProducts.filter((p) => p.is_promoted).slice(0, 12)
                : [];

        const hasMore = offset + rawProducts.length < totalCount;
        const responseData = {
            products: finalProducts,
            promotedProducts,
            topCategories,
            totalCount,
            hasMore
        };

        // 7. Safe Redis Save (5 minutes)
        try {
            if (redis && redis.isOpen) {
                await redis.setEx(cacheKey, 300, JSON.stringify(responseData));
            }
        } catch (_) {}

        res.setHeader('Cache-Control', CACHE_HEADER);
        res.status(200).json(responseData);
    } catch (error) {
        console.error('Supplier Products Error:', error.message);
        res.status(500).json({ products: [], promotedProducts: [], topCategories: [], error: 'Server Error' });
    }
};
__PAYLOAD_END__*/