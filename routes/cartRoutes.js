const router = require('express').Router();
const controller = require('../controllers/cartController');
const auth = require('../middleware/authenticateUser');

router.get('/fees-config', controller.getFeesConfig);

router.use(auth);
router.get('/', controller.getCart);
router.post('/', controller.addItemToCart);
router.patch('/:cartItemId', controller.updateCartItem);
router.put('/:cartItemId', controller.updateCartItem);
router.delete('/:cartItemId', controller.removeItemFromCart);

module.exports = router;
