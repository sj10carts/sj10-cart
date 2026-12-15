const db = require('../config/database');
const { calculateDeliveryFee } = require('../utils/deliveryCalculator');
const { calculateCommission, getFeeConfig } = require('../utils/commissionCalculator');

const fetchProductsFromOracle = async (productIds) => {
  if (!productIds || productIds.length === 0) return [];
  const uniqueIds = [...new Set(productIds)].filter(Boolean);
  try {
    const placeholders = uniqueIds.map((_, i) => '$' + (i + 1)).join(',');
    const res = await db.oracle.query(
      'SELECT id, title, slug, sku, price, discounted_price, image_urls, image_url, supplier_id, package_information, colors, sizes FROM products WHERE id IN (' + placeholders + ')',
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
      'SELECT id, price, image_url, custom_color, custom_size FROM variants WHERE id IN (' + placeholders + ')',
      uniqueIds
    );
    return res.rows || [];
  } catch (e) {
    console.error('Oracle Fetch Variants Error (Cart):', e.message);
    return [];
  }
};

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

      const vId = parsedOptions.variantId ? String(parsedOptions.variantId).trim() : null;
      if (vId) {
        const variant = variantMap.get(vId);
        if (variant) {
          unitPrice = parseFloat(variant.price || unitPrice);
          if (variant.image_url) imageUrls = [variant.image_url, ...imageUrls];
          if (variant.custom_color && variant.custom_color !== 'null') finalColor = variant.custom_color;
          if (variant.custom_size && variant.custom_size !== 'null') finalSize = variant.custom_size;
        }
      }

      const deliveryFee = calculateDeliveryFee((product && product.package_information) || '');
      const commission = calculateCommission(unitPrice);
      const supplierId = product && product.supplier_id ? String(product.supplier_id).trim() : null;
      const realBrandName = supplierId ? (supplierMap.get(supplierId) || 'SJ10 Official') : 'SJ10 Official';
      const itemProfit = parseFloat(item.profit) || 0;

      return {
        cart_item_id: item.id,
        quantity: item.quantity,
        product_id: item.product_id,
        slug: (product && product.slug) || null,
        sku: (product && product.sku) || null,
        title: (product && product.title) || 'Product Unavailable',
        price: unitPrice,
        profit: itemProfit,
        is_resell: Boolean(parsedOptions.is_resell || itemProfit > 0),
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
    if (!productId || !quantity) return res.status(400).json({ message: 'Missing fields' });

    const userProfit = Math.max(0, parseFloat(profit) || 0);
    let finalOptions = options;
    if (typeof options === 'string') {
      try { finalOptions = JSON.parse(options); } catch (e) { finalOptions = {}; }
    }
    const optionsObj = finalOptions && typeof finalOptions === 'object' ? { ...finalOptions } : {};
    if (userProfit > 0) optionsObj.is_resell = true;

    const optionsString = JSON.stringify(optionsObj);
    const [existingItems] = await db.carts.query(
      'SELECT * FROM cart WHERE user_id = ? AND product_id = ? AND options = ?',
      [userId, productId, optionsString]
    );

    if (existingItems.length > 0) {
      const item = existingItems[0];
      await db.carts.execute(
        'UPDATE cart SET quantity = quantity + ?, profit = ? WHERE id = ?',
        [parseInt(quantity, 10), userProfit, item.id]
      );
    } else {
      await db.carts.execute(
        'INSERT INTO cart (user_id, product_id, quantity, options, profit) VALUES (?, ?, ?, ?, ?)',
        [userId, productId, parseInt(quantity, 10), optionsString, userProfit]
      );
    }
    res.status(200).json({ message: 'Added' });
  } catch (error) {
    console.error('AddToCart Error:', error.message);
    res.status(500).json({ message: 'Failed to add' });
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

    const nextQty = quantity !== undefined ? Math.max(1, Math.min(99, parseInt(quantity, 10) || 1)) : existing.quantity;
    const nextProfit = profit !== undefined ? Math.max(0, parseFloat(profit) || 0) : parseFloat(existing.profit || 0);

    if (typeof is_resell === 'boolean') opts.is_resell = is_resell;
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
