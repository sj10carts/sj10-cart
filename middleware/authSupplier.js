// middleware/authSupplier.js
const jwt = require('jsonwebtoken');

const authSupplier = (req, res, next) => {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];

    if (!token) {
        return res.status(401).json({ message: "Supplier access denied. Please login first." });
    }

    const secret = process.env.SUPPLIER_JWT_SECRET || process.env.JWT_SECRET;
    if (!secret) {
        console.error("🔴 JWT Secret missing in Cart Backend .env!");
        return res.status(500).json({ message: "Server auth configuration error." });
    }

    jwt.verify(token, secret, (err, decoded) => {
        if (err || !decoded?.id) {
            return res.status(403).json({ message: "Invalid or expired supplier token." });
        }
        req.supplier = { id: decoded.id, email: decoded.email || null };
        next();
    });
};

module.exports = authSupplier;