const express = require('express');
const path = require('path');
const { createCfHeadersMiddleware } = require('./cf-headers-middleware');
const { mountDistStatic } = require('./serve-dist');

const distDir = path.join(__dirname, '../dist');
const PORT = process.env.PORT || 3000;

const app = express();
app.use(createCfHeadersMiddleware(path.join(distDir, '_headers')));
mountDistStatic(app, distDir, {
    setHeaders(res, filePath) {
        if (filePath.endsWith('.js') || filePath.endsWith('.mjs')) {
            res.setHeader('Content-Type', 'application/javascript; charset=UTF-8');
        }
    },
});

app.get('/{*path}', (req, res, next) => {
    if (path.extname(req.path)) return next();
    res.sendFile(path.join(distDir, 'index.html'));
});

app.listen(PORT, () => {
    console.log(`Production preview → http://localhost:${PORT}`);
});
