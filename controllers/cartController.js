const db = require('../config/database');
const { calculateDeliveryFee } = require('../utils/deliveryCalculator');
const { calculateCommission, getFeeConfig } = require('../utils/commissionCalculator');

const fetchProductsFromOracle = async (productIds) => {
  if (!productIds || productIds.length === 0) return [];
  const uniqueIds = [...new Set(productIds)].filter(Boolean);
  try {
    const placeholders = uniqueIds.map((_, i) => '$' + (i + 1)).join(',');
    const res = await db.oracle.query(
      'SELECT id, title, slug, sku, price, discounted_price, image_urls, image_url, supplier_id, package_information, colors, sizes, status, quantity FROM products WHERE id IN (' + placeholders + ')',
      uniqueIds
    );
    return res.rows || [];
  } catch (e) {
    console.error('Oracle Fetch Products Error (Cart):', e.message);
    return [];
  }
};

const fetchVariantsFromOracle = async (variantIds) => {
  const uniqueIds = [...new Set(variantIds)]
    .filter((id) => id && id !== 'null' && id !== 'undefined')
    .map((id) => String(id).trim());
  if (uniqueIds.length === 0) return [];
  try {
    const placeholders = uniqueIds.map((_, i) => '$' + (i + 1)).join(',');
    const res = await db.oracle.query(
      'SELECT id, product_id, price, image_url, custom_color, custom_size, stock FROM variants WHERE id IN (' + placeholders + ')',
      uniqueIds
    );
    return res.rows || [];
  } catch (e) {
    console.error('Oracle Fetch Variants Error (Cart):', e.message);
    return [];
  }
};

function isProductInStock(product, variant) {
  if (!product) return { inStock: false, availableStock: 0 };
  const statusStr = String(product.status || '').toLowerCase().trim();
  if (statusStr === 'out_of_stock') return { inStock: false, availableStock: 0 };

  const pQty = product.quantity !== null && product.quantity !== undefined ? Number(product.quantity) : 100;
  if (variant) {
    const vStock = variant.stock !== null && variant.stock !== undefined ? Number(variant.stock) : pQty;
    const finalStock = Math.max(0, vStock);
    return { inStock: finalStock > 0 && pQty > 0, availableStock: finalStock };
  }
  const finalStock = Math.max(0, pQty);
  return { inStock: finalStock > 0, availableStock: finalStock };
}

exports.getFeesConfig = (req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=60, s-maxage=60');
  res.status(200).json(getFeeConfig());
};

exports.getCart = async (req, res) => {
  try {
    const userId = req.user.id;
    const [cartItems] = await db.carts.query(
      'SELECT * FROM cart WHERE user_id = ? ORDER BY created_at DESC',
      [userId]
    );

    if (cartItems.length === 0) return res.status(200).json([]);

    const productIds = cartItems.map((item) => item.product_id);
    const variantIds = [];

    cartItems.forEach((item) => {
      try {
        let opts = item.options;
        if (typeof opts === 'string') { try { opts = JSON.parse(opts); } catch (e) {} }
        if (typeof opts === 'string') { try { opts = JSON.parse(opts); } catch (e) {} }
        if (opts && opts.variantId) variantIds.push(opts.variantId);
      } catch (e) {}
    });

    const [products, variants] = await Promise.all([
      fetchProductsFromOracle(productIds),
      fetchVariantsFromOracle(variantIds)
    ]);

    const productMap = new Map(products.map((p) => [String(p.id).trim(), p]));
    const variantMap = new Map(variants.map((v) => [String(v.id).trim(), v]));

    const supplierIds = [...new Set(products.map((p) => p.supplier_id).filter(Boolean))];
    const supplierMap = new Map();
    if (supplierIds.length > 0) {
      try {
        const [sups] = await db.suppliers.query(
          'SELECT id, brand_name, full_name FROM suppliers WHERE id IN (?)',
          [supplierIds]
        );
        sups.forEach((s) => supplierMap.set(String(s.id).trim(), s.brand_name || s.full_name || 'SJ10 Official'));
      } catch (e) {}
    }

    const processedCart = cartItems.map((item) => {
      const product = productMap.get(String(item.product_id).trim());
      let parsedOptions = {};
      try {
        parsedOptions = typeof item.options === 'string' ? JSON.parse(item.options) : (item.options || {});
        if (typeof parsedOptions === 'string') parsedOptions = JSON.parse(parsedOptions);
      } catch (e) { parsedOptions = {}; }

      let unitPrice = parseFloat((product && (product.discounted_price || product.price)) || 0);
      let imageUrls = [];
      try {
        if (product && product.image_urls) {
          imageUrls = typeof product.image_urls === 'string' ? JSON.parse(product.image_urls) : product.image_urls;
        } else if (product && product.image_url) {
          imageUrls = [product.image_url];
        }
      } catch (e) { imageUrls = []; }

      let finalColor = product && product.colors ? String(product.colors).replace(/[\[\]"]/g, '') : 'Standard';
      let finalSize = product && product.sizes ? String(product.sizes).replace(/[\[\]"]/g, '') : 'Standard';

      let validVariant = null;
      const vId = parsedOptions.variantId ? String(parsedOptions.variantId).trim() : null;
      if (vId && product) {
        const candidate = variantMap.get(vId);
        // Verify variant actually belongs to this product!
        if (candidate && String(candidate.product_id).trim() === String(product.id).trim()) {
          validVariant = candidate;
          unitPrice = parseFloat(validVariant.price || unitPrice);
          if (validVariant.image_url) imageUrls = [validVariant.image_url, ...imageUrls];
          if (validVariant.custom_color && validVariant.custom_color !== 'null') finalColor = validVariant.custom_color;
          if (validVariant.custom_size && validVariant.custom_size !== 'null') finalSize = validVariant.custom_size;
        }
      }

      const { inStock, availableStock } = isProductInStock(product, validVariant);
      const deliveryFee = calculateDeliveryFee((product && product.package_information) || '');
      const commission = calculateCommission(unitPrice);
      const supplierId = product && product.supplier_id ? String(product.supplier_id).trim() : null;
      const realBrandName = supplierId ? (supplierMap.get(supplierId) || 'SJ10 Official') : 'SJ10 Official';
      const itemProfit = Math.max(0, Math.round(parseFloat(item.profit) || 0));

      return {
        cart_item_id: item.id,
        quantity: Math.max(1, Math.min(99, parseInt(item.quantity, 10) || 1)),
        product_id: item.product_id,
        slug: (product && product.slug) || null,
        sku: (product && product.sku) || null,
        title: (product && product.title) || 'Product Unavailable',
        price: unitPrice,
        profit: itemProfit,
        is_resell: Boolean(parsedOptions.is_resell || itemProfit > 0),
        in_stock: inStock,
        stock_status: inStock ? 'in_stock' : 'out_of_stock',
        available_stock: availableStock,
        package_information: (product && product.package_information) || null,
        image_urls: imageUrls,
        options: {
          ...parsedOptions,
          color: finalColor,
          size: finalSize
        },
        delivery_fee: deliveryFee,
        system_commission: commission,
        supplier_id: supplierId,
        supplier: {
          id: supplierId,
          brand_name: realBrandName
        }
      };
    });

    res.status(200).json(processedCart);
  } catch (error) {
    console.error('GetCart Error:', error.message);
    res.status(500).json({ message: 'Failed to fetch cart.' });
  }
};

exports.addItemToCart = async (req, res) => {
  try {
    const userId = req.user.id;
    const { productId, quantity, options, profit } = req.body;
    if (!productId) return res.status(400).json({ message: 'Missing productId' });

    const safeQty = Math.max(1, Math.min(99, parseInt(quantity, 10) || 1));

    let finalOptions = options;
    if (typeof options === 'string') {
      try { finalOptions = JSON.parse(options); } catch (e) { finalOptions = {}; }
    }
    const optionsObj = finalOptions && typeof finalOptions === 'object' ? { ...finalOptions } : {};
    const isResellExplicitOff = optionsObj.is_resell === false;
    const userProfit = isResellExplicitOff ? 0 : Math.max(0, Math.round(parseFloat(profit) || 0));
    if (userProfit > 0) optionsObj.is_resell = true;
    optionsObj.profit = userProfit;

    // 1. Verify Product & Stock in Oracle DB
    const prodRes = await db.oracle.query(
      'SELECT id, title, status, quantity FROM products WHERE id = $1 LIMIT 1',
      [String(productId).trim()]
    );
    if (!prodRes.rows || prodRes.rows.length === 0) {
      return res.status(404).json({ message: 'Product not found.' });
    }
    const product = prodRes.rows[0];

    let variant = null;
    if (optionsObj.variantId && optionsObj.variantId !== 'null' && optionsObj.variantId !== 'undefined') {
      const varRes = await db.oracle.query(
        'SELECT id, product_id, stock FROM variants WHERE id = $1 LIMIT 1',
        [String(optionsObj.variantId).trim()]
      );
      if (!varRes.rows || varRes.rows.length === 0) {
        return res.status(400).json({ message: 'Selected variant does not exist.' });
      }
      variant = varRes.rows[0];
      if (String(variant.product_id).trim() !== String(product.id).trim()) {
        return res.status(400).json({ message: 'Invalid variant for this product.' });
      }
    }

    const { inStock } = isProductInStock(product, variant);
    if (!inStock) {
      return res.status(400).json({
        code: 'OUT_OF_STOCK',
        message: 'Sorry, this product is currently out of stock.'
      });
    }

    const optionsString = JSON.stringify(optionsObj);
    const [existingItems] = await db.carts.query(
      'SELECT * FROM cart WHERE user_id = ? AND product_id = ? AND options = ?',
      [userId, String(productId).trim(), optionsString]
    );

    if (existingItems.length > 0) {
      const item = existingItems[0];
      await db.carts.execute(
        'UPDATE cart SET quantity = LEAST(99, quantity + ?), profit = ? WHERE id = ?',
        [safeQty, userProfit, item.id]
      );
    } else {
      await db.carts.execute(
        'INSERT INTO cart (user_id, product_id, quantity, options, profit) VALUES (?, ?, ?, ?, ?)',
        [userId, String(productId).trim(), safeQty, optionsString, userProfit]
      );
    }
    res.status(200).json({ success: true, message: 'Added to bag' });
  } catch (error) {
    console.error('AddToCart Error:', error.message);
    res.status(500).json({ message: 'Failed to add item to bag.' });
  }
};

exports.updateCartItem = async (req, res) => {
  try {
    const userId = req.user.id;
    const { cartItemId } = req.params;
    const { quantity, profit, is_resell } = req.body;

    const [rows] = await db.carts.query(
      'SELECT * FROM cart WHERE id = ? AND user_id = ? LIMIT 1',
      [cartItemId, userId]
    );
    if (rows.length === 0) return res.status(404).json({ message: 'Cart item not found.' });

    const existing = rows[0];
    let opts = {};
    try {
      opts = typeof existing.options === 'string' ? JSON.parse(existing.options) : (existing.options || {});
      if (typeof opts === 'string') opts = JSON.parse(opts);
    } catch (e) { opts = {}; }

    // Verify stock if updating quantity upwards
    if (quantity !== undefined) {
      const prodRes = await db.oracle.query(
        'SELECT id, status, quantity FROM products WHERE id = $1 LIMIT 1',
        [String(existing.product_id).trim()]
      );
      const product = prodRes.rows && prodRes.rows[0];
      let variant = null;
      if (opts.variantId) {
        const varRes = await db.oracle.query(
          'SELECT id, product_id, stock FROM variants WHERE id = $1 LIMIT 1',
          [String(opts.variantId).trim()]
        );
        if (varRes.rows && varRes.rows[0] && String(varRes.rows[0].product_id) === String(existing.product_id)) {
          variant = varRes.rows[0];
        }
      }
      const { inStock } = isProductInStock(product, variant);
      if (!inStock) {
        return res.status(400).json({ code: 'OUT_OF_STOCK', message: 'This item is currently out of stock.' });
      }
    }

    const nextQty = quantity !== undefined ? Math.max(1, Math.min(99, parseInt(quantity, 10) || 1)) : existing.quantity;
    let nextProfit = profit !== undefined ? Math.max(0, Math.round(parseFloat(profit) || 0)) : Math.max(0, Math.round(parseFloat(existing.profit || 0)));

    if (typeof is_resell === 'boolean') {
      opts.is_resell = is_resell;
      if (!is_resell && profit === undefined) nextProfit = 0;
    }
    if (nextProfit > 0) opts.is_resell = true;
    opts.profit = nextProfit;

    await db.carts.execute(
      'UPDATE cart SET quantity = ?, profit = ?, options = ? WHERE id = ? AND user_id = ?',
      [nextQty, nextProfit, JSON.stringify(opts), cartItemId, userId]
    );

    res.status(200).json({ success: true, quantity: nextQty, profit: nextProfit, is_resell: Boolean(opts.is_resell) });
  } catch (error) {
    console.error('UpdateCartItem Error:', error.message);
    res.status(500).json({ message: 'Failed to update cart item.' });
  }
};

exports.removeItemFromCart = async (req, res) => {
  try {
    await db.carts.execute('DELETE FROM cart WHERE id = ? AND user_id = ?', [req.params.cartItemId, req.user.id]);
    res.status(200).json({ message: 'Removed' });
  } catch (error) {
    res.status(500).json({ message: 'Failed' });
  }
};
