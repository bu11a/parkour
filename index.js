// Функция Vercel: все запросы /api/* сюда направляет vercel.json
const { handle } = require('../lib/api');
module.exports = (req, res) => handle(req, res);
