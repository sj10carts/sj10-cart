// patch_cart_internal_scrape.cjs
// Run inside: YOUR CART BACKEND ROOT FOLDER (e.g. sj cart git)
const fs = require('fs');
const path = require('path');

const ROOT = process.cwd();
if (!fs.existsSync(path.join(ROOT, 'controllers', 'markazController.js')) || !fs.existsSync(path.join(ROOT, 'api', 'index.js'))) {
  console.error('❌ Please run this inside your CART BACKEND root folder!');
  process.exit(1);
}

const src = fs.readFileSync(__filename, 'utf8').replace(/\r\n/g, '\n');
const beginMarker = '/*__PAYLOAD_BEGIN__\n';
const endMarker = '\n__PAYLOAD_END__*/';
const payload = src.slice(src.indexOf(beginMarker) + beginMarker.length, src.indexOf(endMarker));

const parts = {};
for (const chunk of payload.split('===PART: ')) {
  if (!chunk.trim()) continue;
  const idx = chunk.indexOf('\n');
  parts[chunk.slice(0, idx).trim()] = chunk.slice(idx + 1).trimEnd();
}

// 1. Patch api/index.js (allow x-update-internal-key in CORS & bypass botBlocker for Oracle worker)
const apiIndexPath = path.join(ROOT, 'api', 'index.js');
let apiIndex = fs.readFileSync(apiIndexPath, 'utf8').replace(/\r\n/g, '\n');
if (!apiIndex.includes('x-update-internal-key')) {
  apiIndex = apiIndex.replace('x-internal-api-key', 'x-internal-api-key, x-update-internal-key');
  apiIndex = apiIndex.replace(
    'if (badBots.test(userAgent) && !goodBots.test(userAgent)) {',
    'if (req.headers["x-update-internal-key"]) return next();\n    if (badBots.test(userAgent) && !goodBots.test(userAgent)) {'
  );
  fs.writeFileSync(apiIndexPath, apiIndex, 'utf8');
  console.log('  [OK] Patched api/index.js');
}

// 2. Patch routes/markazRoutes.js (mount /internal-scrape BEFORE authSupplier)
const routePath = path.join(ROOT, 'routes', 'markazRoutes.js');
let routes = fs.readFileSync(routePath, 'utf8').replace(/\r\n/g, '\n');
if (!routes.includes('/internal-scrape')) {
  routes = routes.replace(
    'router.use(authSupplier);',
    parts.INTERNAL_ROUTE + '\n\nrouter.use(authSupplier);'
  );
  fs.writeFileSync(routePath, routes, 'utf8');
  console.log('  [OK] Patched routes/markazRoutes.js');
}

// 3. Patch controllers/markazController.js (add clean internalScrapeMarkaz without Similar Products images)
const ctrlPath = path.join(ROOT, 'controllers', 'markazController.js');
let ctrl = fs.readFileSync(ctrlPath, 'utf8').replace(/\r\n/g, '\n');
if (!ctrl.includes('exports.internalScrapeMarkaz')) {
  ctrl = ctrl.trimEnd() + '\n\n' + parts.INTERNAL_SCRAPER + '\n';
}
// Fix -VAR on variants & stale redis key in Cart Backend too
ctrl = ctrl.replaceAll('`${sku}-VAR`', '`${sku}-V1`');
ctrl = ctrl.replaceAll('homepage_master_cache_v5', 'homepage_master_cache_v8');
fs.writeFileSync(ctrlPath, ctrl, 'utf8');
console.log('  [OK] Patched controllers/markazController.js');

console.log('\n🎉 Cart Backend Patched! Make sure UPDATE_INTERNAL_KEY is in .env and deploy to Vercel!\n');
process.exit(0);

/*__PAYLOAD_BEGIN__
===PART: INTERNAL_ROUTE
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

===PART: INTERNAL_SCRAPER
exports.internalScrapeMarkaz = async (req, res) => {
  try {
    const { url } = req.body;
    if (!url || !String(url).includes('markaz.app')) {
      return res.status(400).json({ message: 'Valid Markaz URL required' });
    }

    const markazCodeId = (String(url).match(/\/(\d+)(?:\?.*)?$/) || ['', ''])[1];
    if (markazCodeId && req.body.mode !== 'updater') {
      const checkMarkaz = await db.oracle.query('SELECT id FROM products WHERE markaz_code = $1 LIMIT 1', [markazCodeId]);
      if (checkMarkaz.rows.length > 0) {
        return res.status(200).json({ isDuplicate: true, message: 'Product already exists in system' });
      }
    }

    const response = await axios.get(url, {
      headers: {
        'User-Agent': userAgents[0],
        Accept: 'text/html,application/xhtml+xml'
      },
      httpsAgent,
      timeout: 9000,
      validateStatus: () => true
    });

    if (response.status === 404 || response.status >= 500 || !response.data) {
      return res.json({ deletedOnMarkaz: true, inStock: false });
    }

    const html = response.data;
    const $ = cheerio.load(html);

    let title = '';
    let salePrice = 0;
    let originalPrice = 0;
    let images = [];
    let variants = [];
    let description = '';
    let inStock = true;
    let markazCategoryPath = [];

    // 1. Primary extraction from __NEXT_DATA__ JSON (100% accurate gallery & category)
    try {
      const nextRaw = $('#__NEXT_DATA__').html();
      if (nextRaw) {
        const nextData = JSON.parse(nextRaw);
        const pageProps = nextData?.props?.pageProps || {};
        const product = pageProps.product || pageProps.initialData?.product;
        if (product) {
          title = product.title || product.name || '';
          salePrice = parseInt(product.price || 0, 10);
          originalPrice = parseInt(product.oldPrice || product.originalPrice || 0, 10);
          description = product.description || product.longDescription || '';
          if (product.status === 'out_of_stock' || product.quantity === 0 || product.inStock === false) {
            inStock = false;
          }
          if (Array.isArray(product.images)) {
            images = product.images
              .map((img) => (typeof img === 'string' ? img : img.url || img.src || img.original))
              .filter((u) => u && u.startsWith('http'));
          }
          if (Array.isArray(product.categories)) {
            markazCategoryPath = product.categories.map((c) => c.name || c).filter(Boolean);
          } else if (product.categoryName) {
            markazCategoryPath = [product.categoryName];
          }
        }
      }
    } catch (_) {}

    // 2. Breadcrumb extraction from HTML (e.g. Home / Shop / Cosmetics / Bundles)
    if (markazCategoryPath.length === 0) {
      const crumbs = [];
      $('a[href*="/shop/"]').each((_, el) => {
        const href = $(el).attr('href') || '';
        const txt = $(el).text().trim();
        if (
          txt &&
          txt.length < 35 &&
          !['home', 'shop', 'all'].includes(txt.toLowerCase()) &&
          (href.includes('/home-page/') || href.includes('/category/')) &&
          !$(el).closest('nav, header, footer').length
        ) {
          crumbs.push(txt);
        }
      });
      if (crumbs.length > 0) {
        markazCategoryPath = [...new Set(crumbs)].slice(0, 3);
      }
    }

    // 3. Remove "Similar products" & "Keep browsing" sections before HTML fallback scanning!
    $('section, div').each((_, el) => {
      const heading = $(el).children('h1, h2, h3, p, div').first().text().trim().toLowerCase();
      if (heading === 'similar products' || heading === 'keep browsing') {
        $(el).remove();
      }
    });
    $('a[href*="/product/"]').remove();

    // 4. Safe Gallery Images Fallback (ONLY images belonging to this product, NO related cards!)
    if (images.length === 0) {
      if (markazCodeId) {
        $('img').each((_, el) => {
          const src = $(el).attr('src') || $(el).attr('data-src') || '';
          if (src.startsWith('http') && src.includes(markazCodeId) && !src.includes('logo') && !src.includes('icon')) {
            images.push(src);
          }
        });
      }
      if (images.length === 0) {
        const ogImg = $('meta[property="og:image"]').attr('content');
        if (ogImg && ogImg.startsWith('http')) images.push(ogImg);

        $('img').not('footer *, nav *, header *').each((_, el) => {
          const src = $(el).attr('src') || $(el).attr('data-src') || '';
          if (src.startsWith('http') && src.includes('/products/') && !src.includes('logo') && !src.includes('icon')) {
            images.push(src);
          }
        });
      }
    }
    images = [...new Set(images)].slice(0, 6);

    if (!title) title = $('h1').first().text().trim();
    title = title.replace(/ – Markaz| - Markaz App/gi, '').trim();

    if (!salePrice) {
      const m = $('body').text().match(/(?:PKR|Rs\.?)\s*([\d,]+)/i);
      if (m) salePrice = parseInt(m[1].replace(/,/g, ''), 10);
    }

    if (!title || !salePrice) {
      return res.json({ deletedOnMarkaz: true, inStock: false });
    }

    const mainOutOfStockBtn = $('button').filter(function () {
      const t = $(this).text().toLowerCase();
      return t.includes('out of stock') || t.includes('sold out');
    }).length > 0;
    const buyBtnExists = $('button:contains("Add to bag"), button:contains("Buy now")').length > 0;
    if (mainOutOfStockBtn || (!buyBtnExists && title)) {
      inStock = false;
    }

    if (!description || description.length < 40) {
      const pTexts = [];
      $('p, span, div').not('footer *, nav *, header *, script, style, form *').each((_, el) => {
        const txt = $(el).text().trim();
        if (txt.length > 40 && txt.length < 1500 && !txt.includes('{') && !txt.includes('PKR') && !isBoilerplate(txt)) {
          pTexts.push(txt);
        }
      });
      description = pTexts.sort((a, b) => b.length - a.length)[0] || '';
    }

    const specs = [];
    $('div, p, li, span').not('footer *, nav *, header *').each((_, el) => {
      const txt = $(el).text().trim();
      if (/^(Material|Texture|Skin Types|Color|Product Feature|Package Includes|Volume|Weight|Set Of|Note):\s*.+/i.test(txt) && !isBoilerplate(txt)) {
        specs.push(txt);
      }
    });

    let finalDescription = (specs.length > 0 ? 'Highlights:\n' + [...new Set(specs)].join('\n') + '\n\n' : '') + description;
    finalDescription = finalDescription
      .replace(/(?:product\s+)?code\s*:\s*[\w\d-]+/gi, '')
      .replace(/sku\s*:\s*[\w\d-]+/gi, '')
      .replace(/product\s+id\s*:\s*[\w\d-]+/gi, '')
      .replace(/\n\s*\n+/g, '\n\n')
      .trim();

    let fColors = [];
    let fSizes = [];
    $('div, span, label').not('footer *, nav *, header *').each((_, el) => {
      const txt = $(el).text().trim();
      if (/^(Color|Size)\s*:$/i.test(txt)) {
        $(el).parent().find('button, span').each((__, chip) => {
          const val = $(chip).text().trim();
          if (val && val.length < 25 && val !== txt && !val.includes('PKR') && !val.includes('Rs') && val.length > 0) {
            if (/Color/i.test(txt)) fColors.push(val);
            else fSizes.push(val);
          }
        });
      }
    });

    fColors = [...new Set(fColors)];
    fSizes = [...new Set(fSizes)];
    if (fColors.length > 0 && fSizes.length > 0) {
      fColors.forEach((c) => fSizes.forEach((s) => variants.push({ color: c, size: s, price: salePrice })));
    } else if (fColors.length > 0) {
      fColors.forEach((c) => variants.push({ color: c, size: '', price: salePrice }));
    } else if (fSizes.length > 0) {
      fSizes.forEach((s) => variants.push({ color: '', size: s, price: salePrice }));
    } else {
      variants.push({ color: '', size: '', price: salePrice });
    }

    res.json({
      title: toTitleCase(title),
      salePrice,
      cutPrice: originalPrice || Math.round(salePrice * 1.2),
      images,
      variants,
      description: finalDescription || 'Premium Quality Product',
      markaz_product_code: markazCodeId,
      markazCategoryPath,
      inStock,
      deletedOnMarkaz: false
    });
  } catch (err) {
    res.status(500).json({ message: 'Internal scrape failed: ' + err.message });
  }
};
__PAYLOAD_END__*/