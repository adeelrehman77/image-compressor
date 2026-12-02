const fs = require('fs');
const os = require('os');
const path = require('path');

const MINIMAL_JPEG = Buffer.from(
    '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAX/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCdABmX/9k=',
    'base64'
);

const MINIMAL_PDF = `%PDF-1.4
1 0 obj<< /Type /Catalog /Pages 2 0 R >>endobj
2 0 obj<< /Type /Pages /Kids [3 0 R] /Count 1 >>endobj
3 0 obj<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R >>endobj
4 0 obj<< /Length 44 >>stream
BT /F1 12 Tf 50 100 Td (Page1) Tj ET
endstream
endobj
xref
0 5
0000000000 65535 f 
0000000009 00000 n 
0000000058 00000 n 
0000000115 00000 n 
0000000214 00000 n 
trailer<< /Size 5 /Root 1 0 R >>
startxref
308
%%EOF`;

async function writeTestImage(destPath) {
    try {
        const sharp = require('sharp');
        await sharp({
            create: { width: 200, height: 150, channels: 3, background: { r: 79, g: 70, b: 229 } },
        })
            .jpeg()
            .toFile(destPath);
    } catch {
        fs.writeFileSync(destPath, MINIMAL_JPEG);
    }
}

/**
 * Synthetic ID-style portrait (no real person): soft oval head + torso on a light
 * backdrop. Face detection may miss it; makers still open the manual framing path.
 */
async function writeSyntheticPortrait(destPath) {
    try {
        const sharp = require('sharp');
        const w = 600;
        const h = 800;
        const svg = Buffer.from(`
<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
  <rect width="100%" height="100%" fill="#F2F4F6"/>
  <ellipse cx="300" cy="620" rx="210" ry="260" fill="#2F4A63"/>
  <ellipse cx="300" cy="290" rx="145" ry="175" fill="#E8C4A8"/>
  <ellipse cx="300" cy="210" rx="150" ry="90" fill="#3A2A22"/>
  <ellipse cx="255" cy="285" rx="14" ry="10" fill="#2A211C"/>
  <ellipse cx="345" cy="285" rx="14" ry="10" fill="#2A211C"/>
  <path d="M270 340 Q300 365 330 340" fill="none" stroke="#B07A5C" stroke-width="6" stroke-linecap="round"/>
</svg>`);
        await sharp(svg).jpeg({ quality: 90 }).toFile(destPath);
    } catch {
        await writeTestImage(destPath);
    }
}

async function writeTestWebp(destPath) {
    try {
        const sharp = require('sharp');
        await sharp({
            create: { width: 120, height: 120, channels: 3, background: { r: 40, g: 120, b: 200 } },
        })
            .webp()
            .toFile(destPath);
        return true;
    } catch {
        return false;
    }
}

/** Photorealistic ID portrait that TinyFaceDetector reliably finds (studio / checker QA). */
const REALISTIC_FACE_FIXTURE = path.join(__dirname, 'fixtures', 'qa-id-portrait-face.jpg');

function createQaFixtures() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexuscompress-qa-'));
    const image = path.join(dir, 'test.jpg');
    const portrait = path.join(dir, 'portrait.jpg');
    const facePortrait = path.join(dir, 'face-portrait.jpg');
    const webp = path.join(dir, 'test.webp');
    const svg = path.join(dir, 'test.svg');
    const pdf1 = path.join(dir, 'page1.pdf');
    const pdf2 = path.join(dir, 'page2.pdf');

    fs.writeFileSync(svg, '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><!-- comment --><metadata>x</metadata><rect width="100" height="100" fill="blue"/></svg>');
    fs.writeFileSync(pdf1, MINIMAL_PDF);
    fs.writeFileSync(pdf2, MINIMAL_PDF.replace('Page1', 'Page2'));

    return {
        dir,
        image,
        portrait,
        facePortrait,
        webp,
        svg,
        pdf1,
        pdf2,
        async ready() {
            await writeTestImage(image);
            await writeSyntheticPortrait(portrait);
            if (fs.existsSync(REALISTIC_FACE_FIXTURE)) {
                fs.copyFileSync(REALISTIC_FACE_FIXTURE, facePortrait);
            } else {
                // Fallback: still produce a file so uploadFile does not throw.
                await writeSyntheticPortrait(facePortrait);
            }
            const ok = await writeTestWebp(webp);
            if (!ok) this.webp = null;
        },
        cleanup() {
            fs.rmSync(dir, { recursive: true, force: true });
        },
    };
}

module.exports = {
    writeTestImage,
    writeSyntheticPortrait,
    createQaFixtures,
    MINIMAL_JPEG,
    REALISTIC_FACE_FIXTURE,
};
