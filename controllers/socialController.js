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
