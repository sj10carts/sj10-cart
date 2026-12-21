// upgrade_markaz_rsc_scraper.cjs
// Run inside: E:\all mine projects\sj cart git
const fs = require('fs');
const path = require('path');

const ctrlPath = path.join(process.cwd(), 'controllers', 'markazController.js');
let code = fs.readFileSync(ctrlPath, 'utf8').replace(/\r\n/g, '\n');

const marker = 'exports.internalScrapeMarkaz = async (req, res) => {';
const idx = code.indexOf(marker);
if (idx === -1) {
  console.error('❌ exports.internalScrapeMarkaz not found!');
  process.exit(1);
}

const newInternalScraper = `exports.internalScrapeMarkaz = async (req, res) => {
  try {
    const { url } = req.body;
    if (!url || !String(url).includes('markaz.app')) {
      return res.status(400).json({ message: 'Valid Markaz URL required' });
    }

    const markazCodeId = (String(url).match(/\\/(\\d+)(?:\\?.*)?$/) || ['', ''])[1];
    if (markazCodeId && req.body.mode !== 'updater') {
      const checkMarkaz = await db.oracle.query('SELECT id FROM products WHERE markaz_code = $1 LIMIT 1', [markazCodeId]);
      if (checkMarkaz.rows.length > 0) {
        return res.status(200).json({ isDuplicate: true, message: 'Product already exists in system' });
      }
    }

    const ua = userAgents[Math.floor(Math.random() * userAgents.length)];
    const response = await axios.get(url, {
      headers: {
        'User-Agent': ua,
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
        'Cache-Control': 'no-cache'
      },
      httpsAgent,
      timeout: 12000,
      validateStatus: () => true
    });

    if (response.status === 403 || response.status === 429) {
      return res.json({ rateLimited: true, markazStatus: response.status, reason: 'Markaz HTTP ' + response.status });
    }
    if (response.status === 404 || response.status === 410) {
      return res.json({ deletedOnMarkaz: true, inStock: false, markazStatus: response.status, reason: 'Markaz HTTP ' + response.status });
    }
    if (response.status >= 500 || !response.data) {
      return res.json({ rateLimited: true, markazStatus: response.status, reason: 'Markaz server HTTP ' + response.status });
    }
    const html = String(response.data);
    if (/just a moment|attention required|cf-browser-verification/i.test(html)) {
      return res.json({ rateLimited: true, markazStatus: 403, reason: 'Cloudflare challenge' });
    }

    const $ = cheerio.load(html);
    let title = '';
    let salePrice = 0;
    let originalPrice = 0;
    let images = [];
    let variants = [];
    let description = '';
    let inStock = true;
    let markazCategoryPath = [];

    // 1. Extract exact price & oldPrice from Next.js App Router RSC payload
    const unescapedHtml = html.replace(/\\\\"/g, '"');
    const rscPriceMatch = unescapedHtml.match(/"price"\\s*:\\s*(\\d{2,7})/);
    const rscOldMatch = unescapedHtml.match(/"oldPrice"\\s*:\\s*(\\d{2,7})/);
    if (rscPriceMatch) salePrice = parseInt(rscPriceMatch[1], 10);
    if (rscOldMatch) originalPrice = parseInt(rscOldMatch[1], 10);

    // Extract product's own gallery images from RSC JSON (urls containing static.markaz.app & markazCodeId)
    if (markazCodeId) {
      const codeImgRegex = new RegExp('https://static\\\\.markaz\\\\.app/[^"\\\\s<>]+' + markazCodeId + '[^"\\\\s<>]+\\\\.(?:webp|jpg|jpeg|png)', 'gi');
      const rscImgs = unescapedHtml.match(codeImgRegex) || [];
      images.push(...rscImgs);
    }

    // 2. Fallback to __NEXT_DATA__ if present
    try {
      const nextRaw = $('#__NEXT_DATA__').html();
      if (nextRaw) {
        const nextData = JSON.parse(nextRaw);
        const product = nextData?.props?.pageProps?.product || nextData?.props?.pageProps?.initialData?.product;
        if (product) {
          title = product.title || product.name || title;
          description = product.description || product.longDescription || '';
          const pRaw = parseInt(product.price || 0, 10);
          const pDisc = parseInt(product.discountedPrice ?? product.discounted_price ?? product.salePrice ?? 0, 10);
          if (pDisc > 0 && pDisc < (pRaw || 9999999)) {
            salePrice = pDisc;
            originalPrice = parseInt(product.oldPrice || pRaw, 10);
          } else if (pRaw > 0 && !salePrice) {
            salePrice = pRaw;
            originalPrice = parseInt(product.oldPrice || 0, 10);
          }
          if (Array.isArray(product.images)) {
            images.push(...product.images.map((img) => (typeof img === 'string' ? img : img.url || img.src || img.original)).filter((u) => u && u.startsWith('http')));
          }
        }
      }
    } catch (_) {}

    // 3. Breadcrumb extraction BEFORE stripping nav
    const crumbs = [];
    $('a[href*="/shop/"]').each((_, el) => {
      const href = $(el).attr('href') || '';
      const txt = $(el).text().trim();
      if (
        txt && txt.length < 35 &&
        !['home', 'shop', 'all'].includes(txt.toLowerCase()) &&
        (href.includes('/home-page/') || href.includes('/category/')) &&
        !$(el).closest('nav, header, footer').length
      ) {
        crumbs.push(txt);
      }
    });
    if (crumbs.length > 0) markazCategoryPath = [...new Set(crumbs)].slice(0, 3);

    // 4. Clean DOM (strip scripts, header, nav, footer & Similar Products)
    $('script, style, header, nav, footer').remove();
    $('section, div').each((_, el) => {
      const heading = $(el).children('h1, h2, h3, p, div').first().text().trim().toLowerCase();
      if (heading === 'similar products' || heading === 'keep browsing') {
        $(el).remove();
      }
    });
    $('a[href*="/product/"]').remove();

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
        $('img').each((_, el) => {
          const src = $(el).attr('src') || $(el).attr('data-src') || '';
          if (src.startsWith('http') && src.includes('/products/') && !src.includes('logo') && !src.includes('icon')) {
            images.push(src);
          }
        });
      }
    }
    images = [...new Set(images)].slice(0, 6);

    if (!title) title = $('h1').first().text().trim();
    if (!title) {
      const ogTitle = $('meta[property="og:title"]').attr('content') || '';
      title = ogTitle.replace(/—\\s*PKR.*$/i, '').replace(/– Markaz| - Markaz App/gi, '').trim();
    }
    title = title.replace(/– Markaz| - Markaz App/gi, '').trim();

    const visibleText = $('body').text().replace(/\\s+/g, ' ').trim();
    if (!salePrice) {
      const pMatch = visibleText.match(/Price\\s*(?:Rs\\.?|PKR)\\s*([\\d,]+)/i) || visibleText.match(/(?:Rs\\.?|PKR)\\s*([\\d,]+)/i);
      if (pMatch) salePrice = parseInt(pMatch[1].replace(/,/g, ''), 10);
    }
    if (!originalPrice) {
      const wasMatch = visibleText.match(/was\\s*(?:Rs\\.?|PKR)\\s*([\\d,]+)/i);
      if (wasMatch) originalPrice = parseInt(wasMatch[1].replace(/,/g, ''), 10);
    }

    if (!title || !salePrice) {
      return res.json({
        deletedOnMarkaz: true,
        inStock: false,
        markazStatus: response.status,
        reason: !title ? 'No title on page' : 'No price on page'
      });
    }

    const mainOutOfStockBtn = $('button').filter(function () {
      const t = $(this).text().toLowerCase();
      return t.includes('out of stock') || t.includes('sold out');
    }).length > 0;
    const buyBtnExists = $('button').filter(function () {
      const t = $(this).text().toLowerCase();
      return t.includes('add to bag') || t.includes('buy now') || t === 'add';
    }).length > 0;
    if (mainOutOfStockBtn || (!buyBtnExists && /out of stock|sold out/i.test(visibleText))) {
      inStock = false;
    }

    if (!description || description.length < 40) {
      const pTexts = [];
      $('p, span, div').each((_, el) => {
        const txt = $(el).text().trim();
        if (txt.length > 40 && txt.length < 1500 && !txt.includes('{') && !txt.includes('PKR') && !isBoilerplate(txt)) {
          pTexts.push(txt);
        }
      });
      description = pTexts.sort((a, b) => b.length - a.length)[0] || '';
    }

    const specs = [];
    $('div, p, li, span').each((_, el) => {
      const txt = $(el).text().trim();
      if (/^(Material|Texture|Skin Types|Color|Product Feature|Package Includes|Volume|Weight|Set Of|Note):\\s*.+/i.test(txt) && !isBoilerplate(txt)) {
        specs.push(txt);
      }
    });

    let finalDescription = (specs.length > 0 ? 'Highlights:\\n' + [...new Set(specs)].join('\\n') + '\\n\\n' : '') + description;
    finalDescription = finalDescription
      .replace(/(?:product\\s+)?code\\s*:\\s*[\\w\\d-]+/gi, '')
      .replace(/sku\\s*:\\s*[\\w\\d-]+/gi, '')
      .replace(/product\\s+id\\s*:\\s*[\\w\\d-]+/gi, '')
      .replace(/\\n\\s*\\n+/g, '\\n\\n')
      .trim();

    let fColors = [];
    let fSizes = [];
    $('div, span, label').each((_, el) => {
      const txt = $(el).text().trim();
      if (/^(Color|Size)\\s*:$/i.test(txt)) {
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
      cutPrice: originalPrice > salePrice ? originalPrice : Math.round(salePrice * 1.2),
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
`;

code = code.slice(0, idx) + newInternalScraper;
fs.writeFileSync(ctrlPath, code, 'utf8');
console.log('✅ Upgraded Cart Backend internalScrapeMarkaz to Next.js App Router (RSC)!');