// fix_scraper_diagnosis.cjs
// Run inside: E:\all mine projects\sj cart git
const fs = require('fs');
const path = require('path');

const ctrlPath = path.join(process.cwd(), 'controllers', 'markazController.js');
let code = fs.readFileSync(ctrlPath, 'utf8').replace(/\r\n/g, '\n');

code = code.replace(
  `    const response = await axios.get(url, {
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
    }`,
  `    const ua = userAgents[Math.floor(Math.random() * userAgents.length)];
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
    if (typeof response.data === 'string' && /just a moment|attention required|cf-browser-verification/i.test(response.data)) {
      return res.json({ rateLimited: true, markazStatus: 403, reason: 'Cloudflare challenge' });
    }`
);

code = code.replace(
  `    const bodyText = $('body').text();
    const doorSplit = bodyText.split(/to pay at your door/i)[0] || bodyText;
    const priceSection = doorSplit.slice(Math.max(0, doorSplit.length - 500));`,
  `    const bodyText = $('body').text();
    const hasDoor = /to pay at your door/i.test(bodyText);
    const priceSection = hasDoor
      ? bodyText.split(/to pay at your door/i)[0].slice(-500)
      : bodyText.slice(0, 3500);`
);

fs.writeFileSync(ctrlPath, code, 'utf8');
console.log('✅ Fixed Cart Backend scraper (rate-limit shield + price fallback)!');