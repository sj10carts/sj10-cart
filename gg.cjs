// fix_markaz_discount_price.cjs
// Run inside: E:\all mine projects\sj cart git
const fs = require('fs');
const path = require('path');

const ctrlPath = path.join(process.cwd(), 'controllers', 'markazController.js');
let code = fs.readFileSync(ctrlPath, 'utf8').replace(/\r\n/g, '\n');

const oldBlock = `          title = product.title || product.name || '';
          salePrice = parseInt(product.price || 0, 10);
          originalPrice = parseInt(product.oldPrice || product.originalPrice || 0, 10);`;

const newBlock = `          title = product.title || product.name || '';
          const pRaw = parseInt(product.price || 0, 10);
          const pDisc = parseInt(
            product.discountedPrice ?? product.discounted_price ?? product.salePrice ??
            product.sale_price ?? product.finalPrice ?? product.offerPrice ?? product.sellingPrice ?? 0,
            10
          );
          const pOld = parseInt(product.oldPrice || product.originalPrice || product.regularPrice || 0, 10);
          if (pDisc > 0 && pDisc < (pRaw || 9999999)) {
            salePrice = pDisc;
            originalPrice = pOld || pRaw;
          } else {
            salePrice = pRaw;
            originalPrice = pOld;
          }`;

if (!code.includes(oldBlock)) {
  console.error('❌ Could not locate oldBlock in cart controllers/markazController.js');
  process.exit(1);
}
code = code.replace(oldBlock, newBlock);

code = code.replace(
  `    if (!salePrice) {
      const m = $('body').text().match(/(?:PKR|Rs\\.?)\\s*([\\d,]+)/i);
      if (m) salePrice = parseInt(m[1].replace(/,/g, ''), 10);
    }`,
  `    const bodyText = $('body').text();
    const doorSplit = bodyText.split(/to pay at your door/i)[0] || bodyText;
    const priceSection = doorSplit.slice(Math.max(0, doorSplit.length - 500));
    const htmlPrices = [...priceSection.matchAll(/(?:PKR|Rs\\.?)\\s*([\\d,]+)/gi)]
      .map((m) => parseInt(m[1].replace(/,/g, ''), 10))
      .filter((n) => n >= 50 && n < 500000);
    if (htmlPrices.length > 0) {
      const lowestHtmlPrice = Math.min(...htmlPrices);
      const highestHtmlPrice = Math.max(...htmlPrices);
      if (!salePrice || (lowestHtmlPrice > 0 && lowestHtmlPrice < salePrice)) {
        salePrice = lowestHtmlPrice;
      }
      if (highestHtmlPrice > salePrice && (!originalPrice || originalPrice < highestHtmlPrice)) {
        originalPrice = highestHtmlPrice;
      }
    }`
);

fs.writeFileSync(ctrlPath, code, 'utf8');
console.log('✅ Fixed discounted salePrice detection in Cart Backend!');