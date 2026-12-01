// routes/markazRoutes.js (Carts Backend)
const express = require('express');
const router = express.Router();
const markazController = require('../controllers/markazController');
const authSupplier = require('../middleware/authSupplier');

// 🔒 Protect all Markaz routes with verified Supplier JWT
router.use(authSupplier);

router.post('/scrape', markazController.scrapeMarkaz);
router.post('/save', markazController.saveProduct);
router.get('/team', markazController.getTeam);
router.post('/bulk-save', markazController.bulkSaveProducts);
router.get('/sync-counters', markazController.syncAllSuppliersProductCounts);

module.exports = router;