// routes/markazRoutes.js (Carts Backend)
const express = require('express');
const router = express.Router();
const markazController = require('../controllers/markazController');
const authSupplier = require('../middleware/authSupplier');

// 🔒 Protect all Markaz routes with verified Supplier JWT
const verifyInternalWorkerKey = (req, res, next) => {
  const expected = (process.env.UPDATE_INTERNAL_KEY || '').trim();
  const incoming = (req.headers['x-update-internal-key'] || '').toString().trim();
  if (!expected) {
    return res.status(503).json({ message: 'UPDATE_INTERNAL_KEY not configured on scraper.' });
  }
  if (!incoming || incoming !== expected) {
    return res.status(403).json({ message: 'Invalid UPDATE_INTERNAL_KEY.' });
  }
  next();
};
router.post('/internal-scrape', verifyInternalWorkerKey, markazController.internalScrapeMarkaz);

router.use(authSupplier);

router.post('/scrape', markazController.scrapeMarkaz);
router.post('/save', markazController.saveProduct);
router.get('/team', markazController.getTeam);
router.post('/bulk-save', markazController.bulkSaveProducts);
router.get('/sync-counters', markazController.syncAllSuppliersProductCounts);

module.exports = router;